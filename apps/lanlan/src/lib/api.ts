import type {
  AiInput,
  AiResult,
  ApiFailure,
  AuthInput,
  Command,
  Mutation,
  PublicConfig,
  State,
} from '../../contract'

const API_BASE = '/lanlan-api'

export class ApiError extends Error {
  status: number
  code: string
  config?: PublicConfig

  constructor(status: number, code: string, message: string, config?: PublicConfig) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    if (config) this.config = config
  }
}

export const REQUEST_TIMEOUT_MS = 15_000
export const AI_API_TIMEOUT_MS = 65_000
export const UPLOAD_TIMEOUT_MS = 60_000
export const EXPORT_TIMEOUT_MS = 60_000

const MEMBER_HEADER = 'X-Lanlan-Member'
let expectedMemberId: string | null = null

/** 成功装入 state 后绑定当前成员；后续请求携带期望成员，供服务端识别跨标签换号。 */
export function setExpectedMemberId(memberId: string | null): void {
  expectedMemberId = memberId
}

function memberHeaders(path: string): Record<string, string> {
  if (!expectedMemberId || path === `${API_BASE}/auth` || path === `${API_BASE}/config`) return {}
  return { [MEMBER_HEADER]: expectedMemberId }
}

export type SessionToken = {
  epoch: number
  identityKey: string
}

export type LiveSession = {
  epoch: number
  identityKey: string | null
}

/** 迟到的同步/命令/401 响应只有仍属于发起时那个登录会话才能生效。 */
export function isCurrentSession(expected: SessionToken, current: LiveSession): boolean {
  return expected.epoch === current.epoch && expected.identityKey === current.identityKey
}

/** 一次命令只构造一个原始包（requestId + revision + command）；重试必须原样复用。 */
export function buildCommandMutation(requestId: string, revision: number, command: Command): Mutation {
  return { requestId, revision, command }
}

/** 重试回调绑定发起时的会话；登出/换号/重新登录后旧回调不可跨账号重放。 */
export function shouldRunCommandRetry(
  retry: { session: SessionToken; mutation: Mutation },
  current: LiveSession,
): boolean {
  return isCurrentSession(retry.session, current)
}

type RequestTimeout = {
  signal: AbortSignal
  timedOut: () => boolean
  cleanup: () => void
}

function createRequestTimeout(external: AbortSignal | undefined, timeoutMs: number): RequestTimeout {
  const controller = new AbortController()
  let timedOut = false
  const onExternalAbort = () => controller.abort()
  if (external) {
    if (external.aborted) controller.abort()
    else external.addEventListener('abort', onExternalAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer)
      external?.removeEventListener('abort', onExternalAbort)
    },
  }
}

function errorName(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'name' in err) {
    return String((err as { name?: unknown }).name ?? '')
  }
  return ''
}

type FailureMessages = {
  timeout: string
  aborted: string
  network: string
}

function mapRequestFailure(
  err: unknown,
  timeout: RequestTimeout,
  external: AbortSignal | undefined,
  messages: FailureMessages,
): ApiError {
  if (err instanceof ApiError) return err
  if (timeout.timedOut()) return new ApiError(0, 'TIMEOUT', messages.timeout)
  if (external?.aborted || errorName(err) === 'AbortError') {
    return new ApiError(0, 'ABORTED', messages.aborted)
  }
  if (err instanceof SyntaxError) {
    return new ApiError(0, 'INVALID_RESPONSE', '服务返回的数据无法解析，请稍后重试')
  }
  return new ApiError(0, 'NETWORK_ERROR', messages.network)
}

const JSON_FAILURE_MESSAGES: FailureMessages = {
  timeout: '请求超时，请检查网络后重试',
  aborted: '已取消本次请求',
  network: '网络连接不畅，请检查网络后重试',
}

export function createRequestId(): string {
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16)
      crypto.getRandomValues(bytes)
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    }
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function photoUrl(id: string, size?: 'thumb'): string {
  const encoded = encodeURIComponent(id)
  return size === 'thumb' ? `${API_BASE}/photo/${encoded}?size=thumb` : `${API_BASE}/photo/${encoded}`
}

async function parseErrorResponse(res: Response, acceptBootConfig = false): Promise<ApiError> {
  const contentType = res.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    try {
      const data = (await res.json()) as Partial<ApiFailure> & { config?: unknown }
      if (typeof data.message === 'string' && data.message.trim()) {
        const config =
          acceptBootConfig && res.status === 401 ? parsePublicConfig(data.config) : null
        return new ApiError(
          res.status,
          data.error ?? `HTTP_${res.status}`,
          data.message,
          config ?? undefined,
        )
      }
    } catch {
      // fall through
    }
  }
  if (res.status === 401) {
    return new ApiError(401, 'UNAUTHORIZED', '登录状态已失效，请重新登录')
  }
  if (res.status === 403) {
    return new ApiError(403, 'FORBIDDEN', '当前身份无法执行这项操作')
  }
  if (res.status === 409) {
    return new ApiError(409, 'CONFLICT', '数据刚刚发生了更新，请刷新核对')
  }
  if (res.status === 413) {
    return new ApiError(413, 'PAYLOAD_TOO_LARGE', '图片体积超过 10 MiB 限制')
  }
  if (res.status === 415) {
    return new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', '仅支持 JPEG、PNG 或 WebP 图片')
  }
  if (res.status === 429) {
    return new ApiError(429, 'RATE_LIMITED', '操作太快啦，稍等几秒再试试')
  }
  return new ApiError(res.status, `HTTP_${res.status}`, `服务请求失败（${res.status}），请稍后重试`)
}

/** 严格只接受 /config 暴露的两个布尔项；类型不符返回 null 以回退 GET config。 */
function parsePublicConfig(value: unknown): PublicConfig | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.setupRequired !== 'boolean') return null
  if (raw.registrationClosed === undefined) return { setupRequired: raw.setupRequired }
  if (typeof raw.registrationClosed !== 'boolean') return null
  return { setupRequired: raw.setupRequired, registrationClosed: raw.registrationClosed }
}

async function requestJson<T>(
  path: string,
  options: {
    method: 'GET' | 'POST'
    body?: unknown
    signal?: AbortSignal
    timeoutMs?: number
    acceptBootConfig?: boolean
  },
): Promise<T> {
  const headers: Record<string, string> = { ...memberHeaders(path) }
  if (options.method === 'POST') {
    headers['X-Lanlan'] = '1'
    headers['Content-Type'] = 'application/json'
  }
  const acceptBootConfig =
    options.acceptBootConfig === true &&
    options.method === 'GET' &&
    path === `${API_BASE}/state` &&
    headers[MEMBER_HEADER] === undefined
  const timeout = createRequestTimeout(options.signal, options.timeoutMs ?? REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(path, {
      method: options.method,
      credentials: 'same-origin',
      headers,
      body: options.method === 'POST' ? JSON.stringify(options.body ?? {}) : undefined,
      signal: timeout.signal,
    })
    if (!res.ok) {
      throw await parseErrorResponse(res, acceptBootConfig)
    }
    return (await res.json()) as T
  } catch (err) {
    throw mapRequestFailure(err, timeout, options.signal, JSON_FAILURE_MESSAGES)
  } finally {
    timeout.cleanup()
  }
}

export async function getConfig(): Promise<PublicConfig> {
  return requestJson<PublicConfig>(`${API_BASE}/config`, { method: 'GET' })
}

export async function authenticate(input: AuthInput): Promise<State> {
  return requestJson<State>(`${API_BASE}/auth`, { method: 'POST', body: input })
}

export async function logout(): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>(`${API_BASE}/logout`, { method: 'POST', body: {} })
}

export async function fetchState(
  signal?: AbortSignal,
  options: { acceptBootConfig?: boolean } = {},
): Promise<State> {
  return requestJson<State>(`${API_BASE}/state`, {
    method: 'GET',
    signal,
    acceptBootConfig: options.acceptBootConfig,
  })
}

export async function fetchRevision(signal?: AbortSignal): Promise<{ revision: number }> {
  return requestJson<{ revision: number }>(`${API_BASE}/revision`, { method: 'GET', signal })
}

export async function sendCommand(mutation: Mutation): Promise<State> {
  return requestJson<State>(`${API_BASE}/command`, { method: 'POST', body: mutation })
}

export async function callAi(input: AiInput, signal?: AbortSignal): Promise<AiResult> {
  return requestJson<AiResult>(`${API_BASE}/ai`, {
    method: 'POST',
    body: input,
    signal,
    timeoutMs: AI_API_TIMEOUT_MS,
  })
}

const ACCEPTED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp'])
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024

function isSupportedImageFile(file: File): boolean {
  if (ACCEPTED_MIME.has(file.type)) return true
  return /\.(jpe?g|png|webp)$/i.test(file.name)
}

async function compressImageIfNeeded(file: File, maxEdge: number): Promise<Blob> {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
    return file
  }
  try {
    const bitmap = await createImageBitmap(file)
    const longest = Math.max(bitmap.width, bitmap.height)
    const shouldScale = longest > maxEdge || file.size > 1.5 * 1024 * 1024
    if (!shouldScale && ACCEPTED_MIME.has(file.type)) {
      bitmap.close()
      return file
    }
    const scale = longest > maxEdge ? maxEdge / longest : 1
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      bitmap.close()
      return file
    }
    ctx.drawImage(bitmap, 0, 0, width, height)
    bitmap.close()

    const targetType = file.type === 'image/png' && file.size <= 3 * 1024 * 1024 ? 'image/png' : 'image/jpeg'
    const blob = await new Promise<Blob | null>(resolve => {
      canvas.toBlob(resolve, targetType, 0.84)
    })
    if (!blob) return file
    if (blob.size >= file.size && ACCEPTED_MIME.has(file.type) && file.size <= MAX_UPLOAD_BYTES) {
      return file
    }
    return blob
  } catch {
    return file
  }
}

const UPLOAD_FAILURE_MESSAGES: FailureMessages = {
  timeout: '照片上传超时，请检查网络后重试',
  aborted: '已取消上传',
  network: '照片上传失败，请检查网络后重试',
}

function uploadCancelledError(): ApiError {
  return new ApiError(0, 'ABORTED', UPLOAD_FAILURE_MESSAGES.aborted)
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(uploadCancelledError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(uploadCancelledError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      err => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

export async function uploadPhoto(file: File, signal?: AbortSignal, purpose: 'avatar' | 'photo' = 'photo'): Promise<{ id: string }> {
  if (signal?.aborted) throw uploadCancelledError()
  if (!isSupportedImageFile(file)) {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', '请选择 JPEG、PNG 或 WebP 格式的照片')
  }
  // 压缩会 await；在压缩开始前锁定期望成员，期间换号后不得以新身份上传。
  const expectedMember = expectedMemberId
  const processed = await abortable(compressImageIfNeeded(file, purpose === 'avatar' ? 512 : 1600), signal)
  if (signal?.aborted) throw uploadCancelledError()
  if (expectedMemberId !== expectedMember) {
    throw new ApiError(401, 'SESSION_CHANGED', '登录身份已变化，请重新登录')
  }
  if (processed.size > MAX_UPLOAD_BYTES) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', '照片压缩后仍超过 10 MiB，请换一张小一点的图片')
  }
  const form = new FormData()
  const ext = processed.type === 'image/png' ? 'png' : processed.type === 'image/webp' ? 'webp' : 'jpg'
  form.append('file', processed, `photo.${ext}`)

  const timeout = createRequestTimeout(signal, UPLOAD_TIMEOUT_MS)
  try {
    const res = await fetch(`${API_BASE}/photo`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'X-Lanlan': '1',
        ...(expectedMember ? { [MEMBER_HEADER]: expectedMember } : {}),
      },
      body: form,
      signal: timeout.signal,
    })
    if (!res.ok) {
      throw await parseErrorResponse(res)
    }
    const data = (await res.json()) as { id: string }
    if (expectedMemberId !== expectedMember) {
      throw new ApiError(401, 'SESSION_CHANGED', '登录身份已变化，请重新登录')
    }
    return data
  } catch (err) {
    throw mapRequestFailure(err, timeout, signal, UPLOAD_FAILURE_MESSAGES)
  } finally {
    timeout.cleanup()
  }
}

export async function exportRestaurantJson(filenamePrefix: string): Promise<void> {
  const timeout = createRequestTimeout(undefined, EXPORT_TIMEOUT_MS)
  const messages: FailureMessages = {
    timeout: '导出超时，请检查网络后重试',
    aborted: '已取消导出',
    network: '导出连接失败，请检查网络后重试',
  }
  let blob: Blob
  try {
    const res = await fetch(`${API_BASE}/export`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: memberHeaders(`${API_BASE}/export`),
      signal: timeout.signal,
    })
    if (!res.ok) {
      throw await parseErrorResponse(res)
    }
    blob = await res.blob()
  } catch (err) {
    throw mapRequestFailure(err, timeout, undefined, messages)
  } finally {
    timeout.cleanup()
  }
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${filenamePrefix || 'lanlan-restaurant'}-export.json`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
