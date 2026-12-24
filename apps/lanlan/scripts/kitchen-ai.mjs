import { createHash, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const HOST = '127.0.0.1'
export const PORT = 44319
export const UPSTREAM_URL = 'http://127.0.0.1:3425/v1/chat/completions'
export const MODEL = 'auto/deepseek-flash'

export const DRAFT_SYSTEM_PREFIX = '你是本餐厅的菜谱整理助手。'
export const RECOMMEND_SYSTEM_PREFIX = '你是本餐厅的配餐与许愿菜研究助手。'

const ROUTE = '/v1/chat/completions'
const SYSTEM_PREFIXES = [DRAFT_SYSTEM_PREFIX, RECOMMEND_SYSTEM_PREFIX]

const MIN_LINK_KEY_LENGTH = 32
const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_MAX_BODY_BYTES = 14 * 1024 * 1024
const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024
const DEFAULT_MAX_CONCURRENT = 2
const DEFAULT_MAX_REQUESTS_PER_WINDOW = 30
const DEFAULT_WINDOW_MS = 60_000

const MAX_SYSTEM_CHARS = 4096
const MAX_USER_TEXT_CHARS = 128 * 1024
const MAX_CONTENT_PARTS = 4
const MAX_RESPONSE_CONTENT_CHARS = 200_000
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const IMAGE_DATA_URL_PREFIX = 'data:image/jpeg;base64,'
const MAX_IMAGE_BASE64_CHARS = Math.ceil(MAX_IMAGE_BYTES / 3) * 4
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/

const OUTPUT_BUDGET = 2048
const REQUEST_KEYS = new Set(['model', 'messages', 'temperature', 'stream', 'max_tokens'])
const SYSTEM_KEYS = new Set(['role', 'content'])
const USER_KEYS = new Set(['role', 'content'])
const TEXT_PART_KEYS = new Set(['type', 'text'])
const IMAGE_PART_KEYS = new Set(['type', 'image_url'])
const IMAGE_URL_KEYS = new Set(['url'])

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

function hasOnlyKeys(value, allowed) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return false
  }
  return true
}

function safeEqual(a, b) {
  const left = createHash('sha256').update(a, 'utf8').digest()
  const right = createHash('sha256').update(b, 'utf8').digest()
  return timingSafeEqual(left, right)
}

function assertKeys(linkKey, localKey) {
  if (typeof localKey !== 'string' || localKey.length === 0) {
    throw new Error('LANLAN_LOCAL_KEY 缺失')
  }
  if (typeof linkKey !== 'string' || linkKey.length < MIN_LINK_KEY_LENGTH) {
    throw new Error('LANLAN_LINK_KEY 长度不足')
  }
  if (safeEqual(linkKey, localKey)) {
    throw new Error('LANLAN_LINK_KEY 不能与 LANLAN_LOCAL_KEY 相同')
  }
}

export function readEntryConfig(env = process.env) {
  const localKey = typeof env.LANLAN_LOCAL_KEY === 'string' ? env.LANLAN_LOCAL_KEY : ''
  const linkKey = typeof env.LANLAN_LINK_KEY === 'string' ? env.LANLAN_LINK_KEY : ''
  assertKeys(linkKey, localKey)
  return { linkKey, localKey }
}

function resolveUpstream(rawUrl) {
  let url
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error('上游地址无效')
  }
  if (
    url.protocol !== 'http:' ||
    url.hostname !== HOST ||
    url.pathname !== ROUTE ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error('上游地址无效')
  }
  return url
}

function isValidImageDataUrl(url) {
  if (typeof url !== 'string' || !url.startsWith(IMAGE_DATA_URL_PREFIX)) return false
  const base64 = url.slice(IMAGE_DATA_URL_PREFIX.length)
  if (base64.length === 0 || base64.length > MAX_IMAGE_BASE64_CHARS) return false
  if (base64.length % 4 !== 0 || !BASE64_RE.test(base64)) return false
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  const bytes = (base64.length / 4) * 3 - padding
  return bytes > 0 && bytes <= MAX_IMAGE_BYTES
}

function validateUserContent(content) {
  if (typeof content === 'string') {
    if (content.length === 0 || content.length > MAX_USER_TEXT_CHARS) return null
    return content
  }
  if (!Array.isArray(content) || content.length === 0 || content.length > MAX_CONTENT_PARTS) return null
  const parts = []
  let totalText = 0
  let imageCount = 0
  let hasText = false
  for (const part of content) {
    if (!isRecord(part)) return null
    if (part.type === 'text') {
      if (!hasOnlyKeys(part, TEXT_PART_KEYS) || typeof part.text !== 'string') return null
      totalText += part.text.length
      if (totalText > MAX_USER_TEXT_CHARS) return null
      if (part.text.length > 0) hasText = true
      parts.push({ type: 'text', text: part.text })
    } else if (part.type === 'image_url') {
      if (!hasOnlyKeys(part, IMAGE_PART_KEYS)) return null
      imageCount += 1
      if (imageCount > 1) return null
      if (!isRecord(part.image_url) || !hasOnlyKeys(part.image_url, IMAGE_URL_KEYS)) return null
      if (!isValidImageDataUrl(part.image_url.url)) return null
      parts.push({ type: 'image_url', image_url: { url: part.image_url.url } })
    } else {
      return null
    }
  }
  if (!hasText && imageCount === 0) return null
  return parts
}

function validateMessages(messages) {
  if (!Array.isArray(messages) || messages.length !== 2) return null
  const [system, user] = messages
  if (
    !isRecord(system) ||
    !hasOnlyKeys(system, SYSTEM_KEYS) ||
    system.role !== 'system' ||
    typeof system.content !== 'string' ||
    system.content.length === 0 ||
    system.content.length > MAX_SYSTEM_CHARS ||
    !SYSTEM_PREFIXES.some((prefix) => system.content.startsWith(prefix))
  ) {
    return null
  }
  if (!isRecord(user) || !hasOnlyKeys(user, USER_KEYS) || user.role !== 'user') return null
  const content = validateUserContent(user.content)
  if (content === null) return null
  return [
    { role: 'system', content: system.content },
    { role: 'user', content },
  ]
}

function parseChatRequest(raw) {
  if (!isRecord(raw) || !hasOnlyKeys(raw, REQUEST_KEYS)) return null
  if ('model' in raw && raw.model !== MODEL) return null
  if ('max_tokens' in raw && raw.max_tokens !== OUTPUT_BUDGET) return null
  if ('stream' in raw && raw.stream !== false) return null
  let temperature = 0.2
  if ('temperature' in raw) {
    if (
      typeof raw.temperature !== 'number' ||
      !Number.isFinite(raw.temperature) ||
      raw.temperature < 0 ||
      raw.temperature > 2
    ) {
      return null
    }
    temperature = raw.temperature
  }
  const messages = validateMessages(raw.messages)
  if (messages === null) return null
  return { messages, temperature }
}

function extractContent(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(data) || !Array.isArray(data.choices) || data.choices.length === 0) return null
  const first = data.choices[0]
  if (!isRecord(first) || !isRecord(first.message)) return null
  const content = first.message.content
  let result = ''
  if (typeof content === 'string') {
    result = content
  } else if (Array.isArray(content)) {
    result = content
      .map((part) => (typeof part === 'string' ? part : isRecord(part) && typeof part.text === 'string' ? part.text : ''))
      .join('')
  } else {
    return null
  }
  if (!result.trim() || result.length > MAX_RESPONSE_CONTENT_CHARS) return null
  return result
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.headersSent || res.destroyed) return
  const text = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  })
  res.end(text)
}

function sendError(res, status, code, message, extraHeaders) {
  sendJson(res, status, { error: { code, message } }, extraHeaders)
}

function readBody(req, limit) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('aborted', onAborted)
      resolve(result)
    }
    const onData = (chunk) => {
      size += chunk.length
      if (size > limit) {
        req.pause()
        finish({ ok: false, tooLarge: true })
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => finish({ ok: true, buffer: Buffer.concat(chunks, size) })
    const onError = () => finish({ ok: false, tooLarge: false })
    const onAborted = () => finish({ ok: false, tooLarge: false })
    req.on('data', onData)
    req.once('end', onEnd)
    req.once('error', onError)
    req.once('aborted', onAborted)
  })
}

function startUpstreamCall({ upstream, localKey, payload, timeoutMs, maxResponseBytes }) {
  let req
  let timer
  let settled = false
  let abort = () => {}

  const promise = new Promise((resolve) => {
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      req?.destroy()
      resolve(result)
    }
    abort = () => finish({ ok: false, kind: 'aborted' })

    const body = Buffer.from(payload, 'utf8')
    try {
      req = http.request(
        {
          host: HOST,
          port: upstream.port || 80,
          path: ROUTE,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': body.length,
            Authorization: `Bearer ${localKey}`,
          },
        },
        (res) => {
          if (res.statusCode === undefined || res.statusCode < 200 || res.statusCode >= 300) {
            res.resume()
            finish({ ok: false, kind: 'failed' })
            return
          }
          const declared = res.headers['content-length']
          if (declared !== undefined) {
            const length = Number(declared)
            if (Number.isFinite(length) && length > maxResponseBytes) {
              res.destroy()
              finish({ ok: false, kind: 'too_large' })
              return
            }
          }
          const chunks = []
          let size = 0
          res.on('data', (chunk) => {
            if (settled) return
            size += chunk.length
            if (size > maxResponseBytes) {
              res.destroy()
              finish({ ok: false, kind: 'too_large' })
              return
            }
            chunks.push(chunk)
          })
          res.on('end', () => {
            if (settled) return
            const content = extractContent(Buffer.concat(chunks, size).toString('utf8'))
            if (content === null) finish({ ok: false, kind: 'invalid' })
            else finish({ ok: true, content })
          })
          res.on('error', () => finish({ ok: false, kind: 'failed' }))
          res.on('aborted', () => finish({ ok: false, kind: 'failed' }))
        },
      )
      req.on('error', () => finish({ ok: false, kind: 'failed' }))
      timer = setTimeout(() => finish({ ok: false, kind: 'timeout' }), timeoutMs)
      req.end(body)
    } catch {
      finish({ ok: false, kind: 'failed' })
    }
  })

  return { promise, abort }
}

export function createKitchenAiServer(options = {}) {
  const { linkKey, localKey } = options
  assertKeys(linkKey, localKey)
  const upstream = resolveUpstream(options.upstreamUrl ?? UPSTREAM_URL)
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES
  const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT
  const maxRequestsPerWindow = options.maxRequestsPerWindow ?? DEFAULT_MAX_REQUESTS_PER_WINDOW
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS

  let activeCount = 0
  let windowStart = Date.now()
  let windowCount = 0

  const takeUsage = () => {
    const now = Date.now()
    if (now - windowStart >= windowMs) {
      windowStart = now
      windowCount = 0
    }
    if (windowCount >= maxRequestsPerWindow) return false
    windowCount += 1
    return true
  }

  const authorized = (header) => {
    if (typeof header !== 'string') return false
    const match = /^Bearer ([^\s]+)$/i.exec(header)
    return match !== null && safeEqual(match[1], linkKey)
  }

  const handle = async (req, res) => {
    let url
    try {
      url = new URL(req.url ?? '', `http://${HOST}`)
    } catch {
      sendError(res, 404, 'NOT_FOUND', '接口不存在')
      return
    }
    if (url.pathname !== ROUTE || url.search) {
      sendError(res, 404, 'NOT_FOUND', '接口不存在')
      return
    }
    if (req.method !== 'POST') {
      sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST', { Allow: 'POST' })
      return
    }
    if (!authorized(req.headers.authorization)) {
      sendError(res, 401, 'UNAUTHORIZED', '鉴权失败')
      return
    }
    const contentType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : ''
    if (contentType.split(';')[0].trim().toLowerCase() !== 'application/json') {
      sendError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', '仅支持 application/json')
      return
    }
    const declared = req.headers['content-length']
    if (declared !== undefined) {
      const length = Number(declared)
      if (!Number.isFinite(length) || length < 0) {
        sendError(res, 400, 'INVALID_REQUEST', '请求不合规')
        return
      }
      if (length > maxBodyBytes) {
        req.resume()
        sendError(res, 413, 'PAYLOAD_TOO_LARGE', '请求体过大', { Connection: 'close' })
        return
      }
    }

    const body = await readBody(req, maxBodyBytes)
    if (!body.ok) {
      if (body.tooLarge) {
        req.resume()
        sendError(res, 413, 'PAYLOAD_TOO_LARGE', '请求体过大', { Connection: 'close' })
      }
      return
    }

    let raw
    try {
      raw = JSON.parse(body.buffer.toString('utf8'))
    } catch {
      sendError(res, 400, 'INVALID_JSON', '请求不是合法 JSON')
      return
    }
    const parsed = parseChatRequest(raw)
    if (parsed === null) {
      sendError(res, 400, 'INVALID_REQUEST', '请求不符合白名单格式')
      return
    }
    if (activeCount >= maxConcurrent) {
      sendError(res, 429, 'TOO_MANY_CONCURRENT', '并发请求过多')
      return
    }
    if (!takeUsage()) {
      sendError(res, 429, 'USAGE_LIMIT', '请求用量已达上限')
      return
    }

    activeCount += 1
    const payload = JSON.stringify({
      model: MODEL,
      messages: parsed.messages,
      temperature: parsed.temperature,
      max_tokens: OUTPUT_BUDGET,
      stream: false,
    })
    const call = startUpstreamCall({ upstream, localKey, payload, timeoutMs, maxResponseBytes })
    const onClose = () => {
      if (!res.writableEnded) call.abort()
    }
    res.on('close', onClose)
    try {
      const result = await call.promise
      if (res.destroyed) return
      if (result.ok) {
        sendJson(res, 200, { choices: [{ message: { content: result.content } }] })
      } else if (result.kind === 'timeout') {
        sendError(res, 504, 'UPSTREAM_TIMEOUT', '本机模型响应超时')
      } else {
        sendError(res, 502, 'UPSTREAM_FAILED', '本机模型调用失败')
      }
    } finally {
      activeCount -= 1
      res.off('close', onClose)
    }
  }

  return http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) sendError(res, 500, 'INTERNAL_ERROR', '服务内部错误')
    })
  })
}

export async function startKitchenAiServer(options = {}) {
  const server = createKitchenAiServer(options)
  const port = options.port ?? PORT
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, HOST)
  })
  const address = server.address()
  const boundPort = typeof address === 'object' && address !== null ? address.port : port
  const close = () =>
    new Promise((resolve) => {
      if (!server.listening) {
        resolve()
        return
      }
      server.close(() => resolve())
      server.closeAllConnections?.()
    })
  return { server, host: HOST, port: boundPort, url: `http://${HOST}:${boundPort}`, close }
}

const isMain = (() => {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return import.meta.url === pathToFileURL(path.resolve(entry)).href
  } catch {
    return false
  }
})()

if (isMain) {
  try {
    const { linkKey, localKey } = readEntryConfig(process.env)
    const bridge = await startKitchenAiServer({ linkKey, localKey, port: PORT })
    console.log(`兰兰本机模型桥接已启动: ${bridge.url}`)
    const shutdown = () => {
      bridge.close().finally(() => process.exit(0))
    }
    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
  } catch {
    console.error('兰兰本机模型桥接启动失败: 密钥配置无效或监听失败')
    process.exit(1)
  }
}
