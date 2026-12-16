import type {
  AiInput,
  AiResult,
  ApiFailure,
  AuthInput,
  Mutation,
  State,
} from '../../contract'

export class ApiError extends Error {
  status: number
  code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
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
  return size === 'thumb' ? `/api/photo/${encoded}?size=thumb` : `/api/photo/${encoded}`
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  const contentType = res.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    try {
      const data = (await res.json()) as Partial<ApiFailure>
      if (typeof data.message === 'string' && data.message.trim()) {
        return new ApiError(res.status, data.error ?? `HTTP_${res.status}`, data.message)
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

async function requestJson<T>(
  path: string,
  options: {
    method: 'GET' | 'POST'
    body?: unknown
    signal?: AbortSignal
  },
): Promise<T> {
  const headers: Record<string, string> = {}
  if (options.method === 'POST') {
    headers['X-Lanlan'] = '1'
    headers['Content-Type'] = 'application/json'
  }
  let res: Response
  try {
    res = await fetch(path, {
      method: options.method,
      credentials: 'same-origin',
      headers,
      body: options.method === 'POST' ? JSON.stringify(options.body ?? {}) : undefined,
      signal: options.signal,
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError(0, 'ABORTED', '已取消本次请求')
    }
    throw new ApiError(0, 'NETWORK_ERROR', '网络连接不畅，请检查网络后重试')
  }
  if (!res.ok) {
    throw await parseErrorResponse(res)
  }
  return (await res.json()) as T
}

export async function getConfig(): Promise<{ setupRequired: boolean }> {
  return requestJson<{ setupRequired: boolean }>('/api/config', { method: 'GET' })
}

export async function authenticate(input: AuthInput): Promise<State> {
  return requestJson<State>('/api/auth', { method: 'POST', body: input })
}

export async function logout(): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>('/api/logout', { method: 'POST', body: {} })
}

export async function fetchState(signal?: AbortSignal): Promise<State> {
  return requestJson<State>('/api/state', { method: 'GET', signal })
}

export async function fetchRevision(signal?: AbortSignal): Promise<{ revision: number }> {
  return requestJson<{ revision: number }>('/api/revision', { method: 'GET', signal })
}

export async function sendCommand(mutation: Mutation): Promise<State> {
  return requestJson<State>('/api/command', { method: 'POST', body: mutation })
}

export async function callAi(input: AiInput, signal?: AbortSignal): Promise<AiResult> {
  return requestJson<AiResult>('/api/ai', { method: 'POST', body: input, signal })
}

const ACCEPTED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp'])
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024

function isSupportedImageFile(file: File): boolean {
  if (ACCEPTED_MIME.has(file.type)) return true
  return /\.(jpe?g|png|webp)$/i.test(file.name)
}

async function compressImageIfNeeded(file: File): Promise<Blob> {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
    return file
  }
  try {
    const bitmap = await createImageBitmap(file)
    const maxEdge = 1600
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

export async function uploadPhoto(file: File): Promise<{ id: string }> {
  if (!isSupportedImageFile(file)) {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', '请选择 JPEG、PNG 或 WebP 格式的照片')
  }
  const processed = await compressImageIfNeeded(file)
  if (processed.size > MAX_UPLOAD_BYTES) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', '照片压缩后仍超过 10 MiB，请换一张小一点的图片')
  }
  const form = new FormData()
  const ext = processed.type === 'image/png' ? 'png' : processed.type === 'image/webp' ? 'webp' : 'jpg'
  form.append('file', processed, `photo.${ext}`)

  let res: Response
  try {
    res = await fetch('/api/photo', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'X-Lanlan': '1',
      },
      body: form,
    })
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', '照片上传失败，请检查网络后重试')
  }
  if (!res.ok) {
    throw await parseErrorResponse(res)
  }
  return (await res.json()) as { id: string }
}

export async function exportRestaurantJson(filenamePrefix: string): Promise<void> {
  let res: Response
  try {
    res = await fetch('/api/export', {
      method: 'GET',
      credentials: 'same-origin',
    })
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', '导出连接失败，请检查网络后重试')
  }
  if (!res.ok) {
    throw await parseErrorResponse(res)
  }
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${filenamePrefix || 'lanlan-restaurant'}-export.json`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
