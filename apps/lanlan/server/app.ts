import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import multipart from '@fastify/multipart'
import rateLimit from '@fastify/rate-limit'
import fastifyStatic from '@fastify/static'
import type {
  AiInput,
  AiResult,
  AuthInput,
  Command,
  Mutation,
  Person,
  PublicConfig,
  Restaurant,
  State,
} from '../contract'
import { applyCommand, aiCapabilities, assist } from './modules'
import { readMealDate } from './meal-date'
import { openDatabase, transaction, type Db } from './db'
import { HttpError, translateModuleError } from './errors'
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  burnPasswordCheck,
  createSessionToken,
  hashPassword,
  hashSessionToken,
  parseCookies,
  serializeClearSessionCookie,
  serializeSessionCookie,
  verifyPassword,
} from './auth'
import { MAX_IMAGE_BYTES, processImage } from './media'
import {
  isHashedEntryAssetPath,
  loadPrecompressedAssets,
  negotiateEncoding,
  type PrecompressedAsset,
} from './static-assets'
import { STATE_COMPRESS_MIN_BYTES, compressStateBody, isCompressibleState } from './state-transfer'

type RestaurantRow = {
  id: string
  revision: number
  doc: string
  invite_code: string | null
  invite_expires_at: string | null
  created_at: string
  updated_at: string
}

type AuthContext = {
  userId: string
  restaurantId: string
  actor: Person
  tokenHash: string
  row: RestaurantRow
}

type MemberAuth = {
  userId: string
  restaurantId: string
  tokenHash: string
  revision: number
}

type UserRow = {
  id: string
  restaurant_id: string
  username: string
  password_hash: string
  created_at: string
}

export type BuildAppOptions = {
  dbPath: string
  setupCode?: string
  secureCookie?: boolean
  distDir?: string
  singleRestaurant?: boolean
}

const DEFAULT_RESTAURANT_NAME = '兰兰餐厅'
const DEFAULT_HOURS = '主厨下班后'
const DEFAULT_CHEF_NAME = '森几'
const DEFAULT_TASTER_NAME = '晓兰'
const INVITE_TTL_MS = 24 * 60 * 60 * 1000
const USERNAME_RE = /^[A-Za-z0-9_-]{3,32}$/
const MAX_NICKNAME_LENGTH = 30
const MAX_RESTAURANT_NAME_LENGTH = 40
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const REQUEST_ID_MAX = 200
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isApiPath(pathname: string): boolean {
  return pathname === '/lanlan-api' || pathname.startsWith('/lanlan-api/')
}

function isLegacyApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/')
}

function pathnameOf(url: string | undefined): string {
  const raw = url || '/'
  const q = raw.indexOf('?')
  return q < 0 ? raw : raw.slice(0, q)
}

/** 首次匿名启动的 state 请求不带期望成员头；仅这类 401 可附带公开配置。 */
function isInitialAnonymousStateRequest(req: FastifyRequest): boolean {
  return (
    req.method === 'GET' &&
    pathnameOf(req.url) === '/lanlan-api/state' &&
    req.headers['x-lanlan-member'] === undefined
  )
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function safeEqualText(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest()
  const hb = createHash('sha256').update(b).digest()
  let diff = 0
  for (let i = 0; i < ha.length; i += 1) diff |= ha[i] ^ hb[i]
  return diff === 0
}

/** 稳定序列化，用于幂等请求内容比对（对象键顺序无关）。 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const entries = Object.keys(value as Record<string, unknown>)
    .sort()
    .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
  return `{${entries.join(',')}}`
}

function randomId(prefix: string, bytes = 16): string {
  return `${prefix}_${randomBytes(bytes).toString('base64url')}`
}

function generateInviteCode(): string {
  let code = ''
  for (let i = 0; i < 8; i += 1) {
    code += INVITE_ALPHABET[randomBytes(1)[0] % INVITE_ALPHABET.length]
  }
  return code
}

function generateUniqueInviteCode(db: Db): string {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const code = generateInviteCode()
    const existing = db.prepare('SELECT 1 AS ok FROM restaurants WHERE invite_code = ?').get(code)
    if (!existing) return code
  }
  throw new Error('邀请码生成失败')
}

function parseDoc(row: RestaurantRow): Restaurant {
  const parsed = JSON.parse(row.doc) as Restaurant
  if (!isPlainObject(parsed)) throw new Error('餐厅文档损坏')
  return parsed
}

function pickPerson(person: Person): Person {
  return {
    id: String(person.id),
    role: person.role === 'chef' ? 'chef' : 'taster',
    name: String(person.name),
    avatar: typeof person.avatar === 'string' ? person.avatar : null,
  }
}

/** 只暴露契约内的餐厅字段，避免内部凭据或额外字段随文档泄漏。 */
function toClientRestaurant(doc: Restaurant): Restaurant {
  const raw = doc as unknown as Record<string, unknown>
  const members = Array.isArray(raw.members) ? (raw.members as Person[]).map(pickPerson) : []
  return {
    id: String(doc.id),
    name: String(doc.name),
    hours: String(doc.hours),
    pantry: Array.isArray(raw.pantry) ? (raw.pantry as string[]) : [],
    members,
    dishes: Array.isArray(raw.dishes) ? doc.dishes : [],
    meals: Array.isArray(raw.meals) ? doc.meals.map(readMealDate) : [],
    wishes: Array.isArray(raw.wishes) ? doc.wishes : [],
    feedback: Array.isArray(raw.feedback) ? doc.feedback : [],
    favorites: isPlainObject(raw.favorites) ? (doc.favorites as Record<string, string[]>) : {},
  }
}

function buildState(row: RestaurantRow, userId: string, now = Date.now()): State {
  const restaurant = toClientRestaurant(parseDoc(row))
  const me = restaurant.members.find((member) => member.id === userId)
  if (!me) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录')
  const inviteActive =
    me.role === 'chef' &&
    restaurant.members.length < 2 &&
    typeof row.invite_code === 'string' &&
    row.invite_code.length > 0 &&
    typeof row.invite_expires_at === 'string' &&
    Date.parse(row.invite_expires_at) > now
  const invite = inviteActive
    ? { code: row.invite_code as string, expiresAt: row.invite_expires_at as string }
    : null
  const caps = aiCapabilities()
  const ai = { text: Boolean(caps?.text), vision: Boolean(caps?.vision) }
  return { ...restaurant, me: { ...me }, revision: Number(row.revision), invite, ai }
}

function translateSqliteUnique(err: unknown): HttpError | undefined {
  if (err instanceof HttpError) return err
  const message = err instanceof Error ? err.message : ''
  if (message.includes('UNIQUE constraint failed: users.username')) {
    return new HttpError(409, 'USERNAME_TAKEN', '账号已被使用')
  }
  if (message.includes('UNIQUE constraint failed: restaurants.invite_code')) {
    return new HttpError(409, 'INVITE_CONFLICT', '邀请码生成冲突，请重试')
  }
  return undefined
}

function validateUsername(value: unknown): string {
  if (typeof value !== 'string' || !USERNAME_RE.test(value)) {
    throw new HttpError(400, 'INVALID_USERNAME', '账号需为 3–32 位英文、数字、下划线或短横线')
  }
  return value.toLowerCase()
}

function validatePassword(value: unknown): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'INVALID_PASSWORD', '口令需为 8–128 个字符')
  }
  const length = Array.from(value).length
  if (length < 8 || length > 128) {
    throw new HttpError(400, 'INVALID_PASSWORD', '口令需为 8–128 个字符')
  }
  return value
}

function optionalName(value: unknown, fallback: string, label: string, max: number): string {
  if (value === undefined) return fallback
  if (typeof value !== 'string') throw new HttpError(400, 'INVALID_INPUT', `${label}格式不正确`)
  const trimmed = value.trim()
  if (!trimmed) return fallback
  if (Array.from(trimmed).length > max) {
    throw new HttpError(400, 'INVALID_INPUT', `${label}不能超过 ${max} 个字符`)
  }
  return trimmed
}

function originMatchesHost(origin: string, host: string | undefined): boolean {
  if (!host) return false
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    return parsed.host.toLowerCase() === host.toLowerCase()
  } catch {
    return false
  }
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  if (!options || typeof options.dbPath !== 'string' || !options.dbPath.trim()) {
    throw new Error('dbPath 不能为空')
  }
  const dbPath = options.dbPath === ':memory:' ? ':memory:' : path.resolve(options.dbPath)
  const setupCode =
    typeof options.setupCode === 'string' && options.setupCode.length > 0 ? options.setupCode : undefined
  const secureCookie = Boolean(options.secureCookie)
  const singleRestaurant = Boolean(options.singleRestaurant)

  const db = openDatabase(dbPath)
  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024, trustProxy: false })
  app.addHook('onClose', async () => {
    db.close()
  })

  const findSession = db.prepare(
    'SELECT s.user_id, s.expires_at, u.restaurant_id FROM sessions s LEFT JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?',
  )
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?')

  // 所有写路径依赖自定义头挡跨站请求；Origin / Sec-Fetch-Site 也可拒绝跨站读取。
  app.addHook('onRequest', async (req) => {
    const pathname = pathnameOf(req.url)
    if (!isApiPath(pathname)) return
    const origin = req.headers.origin
    if (origin !== undefined) {
      const value = Array.isArray(origin) ? origin[0] : origin
      if (typeof value !== 'string' || !originMatchesHost(value, req.headers.host)) {
        throw new HttpError(403, 'CROSS_ORIGIN', '请求来源不受信任')
      }
    }
    const fetchSite = req.headers['sec-fetch-site']
    if (fetchSite !== undefined) {
      const value = Array.isArray(fetchSite) ? fetchSite[0] : fetchSite
      if (value && value !== 'same-origin' && value !== 'none') {
        throw new HttpError(403, 'CROSS_ORIGIN', '请求来源不受信任')
      }
    }
    if (req.method === 'OPTIONS') {
      throw new HttpError(403, 'CROSS_ORIGIN', '请求来源不受信任')
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const header = req.headers['x-lanlan']
      const value = Array.isArray(header) ? header[0] : header
      if (value !== '1') {
        throw new HttpError(403, 'CSRF_HEADER', '请求来源校验失败，请刷新页面后重试')
      }
      const contentType = String(req.headers['content-type'] || '').toLowerCase()
      if (pathname === '/lanlan-api/photo') {
        if (!contentType.startsWith('multipart/form-data')) {
          throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', '请使用图片上传表单')
        }
      } else if (!contentType.startsWith('application/json')) {
        throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求格式不支持')
      }
    }
    // 页面装入 state 后会声明期望成员；Cookie 已换成别的登录身份时一律 401，不执行任何业务操作。
    const memberHeader = req.headers['x-lanlan-member']
    if (memberHeader !== undefined) {
      const expectedMember = typeof memberHeader === 'string' ? memberHeader : ''
      const cookieToken = parseCookies(req.headers.cookie)[SESSION_COOKIE]
      const tokenHash = cookieToken ? hashSessionToken(cookieToken) : ''
      const session = tokenHash
        ? (findSession.get(tokenHash) as
            | { user_id: string; expires_at: number; restaurant_id: string | null }
            | undefined)
        : undefined
      if (!session) {
        throw new HttpError(401, 'SESSION_CHANGED', '登录身份已变化，请重新登录')
      }
      if (Number(session.expires_at) <= Date.now()) {
        deleteSession.run(tokenHash)
        throw new HttpError(401, 'SESSION_CHANGED', '登录身份已变化，请重新登录')
      }
      if (!expectedMember || !session.restaurant_id || session.user_id !== expectedMember) {
        throw new HttpError(401, 'SESSION_CHANGED', '登录身份已变化，请重新登录')
      }
    }
  })

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    // 入口能从手机公网打开，登录页、深链接和照片都不需要被搜索引擎收录。
    reply.header('X-Robots-Tag', 'noindex, nofollow')
    reply.header('Referrer-Policy', 'same-origin')
    reply.header('Content-Security-Policy', CONTENT_SECURITY_POLICY)
    reply.header('X-Frame-Options', 'DENY')
    reply.header('Cross-Origin-Resource-Policy', 'same-origin')
    const pathname = pathnameOf(req.url)
    if (pathname.startsWith('/lanlan-api/photo/')) {
      reply.header('Cache-Control', 'private, no-store')
    } else if (isApiPath(pathname)) {
      reply.header('Cache-Control', 'no-store')
    } else if (reply.statusCode === 200) {
      if (isHashedEntryAssetPath(pathname)) {
        reply.header('Cache-Control', 'public, max-age=31536000, immutable')
      } else if (pathname === '/sw.js') {
        reply.header('Cache-Control', 'no-cache')
      } else if (String(reply.getHeader('content-type') || '').toLowerCase().startsWith('text/html')) {
        reply.header('Cache-Control', 'no-cache')
      }
    }
    return payload
  })

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof HttpError) {
      if (err.statusCode === 401 && isInitialAnonymousStateRequest(req)) {
        return reply.code(401).send({ error: err.code, message: err.message, config: readPublicConfig() })
      }
      return reply.code(err.statusCode).send({ error: err.code, message: err.message })
    }
    const e = err as { code?: unknown; statusCode?: unknown }
    const code = typeof e?.code === 'string' ? e.code : ''
    if (code === 'FST_REQ_FILE_TOO_LARGE') {
      return reply.code(413).send({ error: 'FILE_TOO_LARGE', message: '图片不能超过 10 MB' })
    }
    if (code === 'FST_FILES_LIMIT') {
      return reply.code(400).send({ error: 'MULTIPLE_FILES', message: '一次只能上传一张图片' })
    }
    if (code === 'FST_INVALID_MULTIPART_CONTENT_TYPE') {
      return reply.code(415).send({ error: 'UNSUPPORTED_MEDIA_TYPE', message: '请使用图片上传表单' })
    }
    if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      return reply.code(415).send({ error: 'UNSUPPORTED_MEDIA_TYPE', message: '请求格式不支持' })
    }
    if (code === 'FST_ERR_CTP_INVALID_JSON_BODY' || code === 'FST_ERR_CTP_EMPTY_JSON_BODY') {
      return reply.code(400).send({ error: 'INVALID_JSON', message: '请求内容格式不正确' })
    }
    if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply.code(413).send({ error: 'PAYLOAD_TOO_LARGE', message: '提交内容过大' })
    }
    const status = typeof e?.statusCode === 'number' ? e.statusCode : 500
    if (status === 429) {
      return reply.code(429).send({ error: 'RATE_LIMITED', message: '操作太快了，请稍后再试' })
    }
    if (status === 403) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: '没有执行该操作的权限' })
    }
    if (status === 413) {
      return reply.code(413).send({ error: 'PAYLOAD_TOO_LARGE', message: '提交内容过大' })
    }
    if (status === 415) {
      return reply.code(415).send({ error: 'UNSUPPORTED_MEDIA_TYPE', message: '请求格式不支持' })
    }
    if (status === 404) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '未找到请求的内容' })
    }
    if (status >= 400 && status < 500) {
      return reply.code(status).send({ error: 'INVALID_REQUEST', message: '请求内容格式不正确' })
    }
    req.log.error(err)
    return reply.code(500).send({ error: 'INTERNAL_ERROR', message: '服务器暂时无法处理请求，请稍后重试' })
  })

  await app.register(rateLimit, {
    global: true,
    max: 1000,
    timeWindow: '1 minute',
    errorResponseBuilder: (_req, context) => {
      const err = new Error('操作太快了，请稍后再试') as Error & { statusCode: number; code: string }
      err.statusCode = context.statusCode
      err.code = 'RATE_LIMITED'
      return err
    },
  })

  await app.register(multipart, {
    throwFileSizeLimit: true,
    limits: {
      fileSize: MAX_IMAGE_BYTES,
      files: 1,
      fields: 5,
      parts: 8,
    },
  })

  const findMemberRevision = db.prepare(
    "SELECT r.revision FROM restaurants r WHERE r.id = ? AND json_type(r.doc, '$.members') = 'array' AND EXISTS (SELECT 1 FROM json_each(r.doc, '$.members') m WHERE json_extract(m.value, '$.id') = ?)",
  )
  const findAnyRestaurant = db.prepare('SELECT 1 AS ok FROM restaurants LIMIT 1')
  const readPublicConfig = (): PublicConfig =>
    singleRestaurant && findAnyRestaurant.get()
      ? { setupRequired: setupCode !== undefined, registrationClosed: true }
      : { setupRequired: setupCode !== undefined }
  const findPhotoBytes = db.prepare('SELECT restaurant_id, mime, bytes AS data FROM photos WHERE id = ?')
  const findPhotoThumb = db.prepare('SELECT restaurant_id, mime, thumb AS data FROM photos WHERE id = ?')

  /** 只校验会话、用户、餐厅与成员关系，不读取整本餐厅文档。 */
  const authenticateMember = (req: FastifyRequest): MemberAuth => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE]
    if (!token || token.length < 20 || token.length > 200) {
      throw new HttpError(401, 'UNAUTHENTICATED', '请先登录')
    }
    const tokenHash = hashSessionToken(token)
    const session = findSession.get(tokenHash) as
      | { user_id: string; expires_at: number; restaurant_id: string | null }
      | undefined
    if (!session) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录')
    if (Number(session.expires_at) <= Date.now()) {
      deleteSession.run(tokenHash)
      throw new HttpError(401, 'SESSION_EXPIRED', '登录已过期，请重新登录')
    }
    if (!session.restaurant_id) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录')
    const member = findMemberRevision.get(session.restaurant_id, session.user_id) as
      | { revision: number }
      | undefined
    if (!member) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录')
    return {
      userId: session.user_id,
      restaurantId: session.restaurant_id,
      tokenHash,
      revision: Number(member.revision),
    }
  }

  const authenticate = (req: FastifyRequest): AuthContext => {
    const session = authenticateMember(req)
    const row = db
      .prepare(
        'SELECT id, revision, doc, invite_code, invite_expires_at, created_at, updated_at FROM restaurants WHERE id = ?',
      )
      .get(session.restaurantId) as RestaurantRow | undefined
    if (!row) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录')
    const doc = parseDoc(row)
    const member = doc.members.find((item) => item.id === session.userId)
    if (!member) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录')
    return {
      userId: session.userId,
      restaurantId: session.restaurantId,
      actor: pickPerson(member),
      tokenHash: session.tokenHash,
      row,
    }
  }

  const issueSession = (userId: string, nowMs: number): string => {
    const token = createSessionToken()
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowMs)
    db.prepare(
      'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
    ).run(hashSessionToken(token), userId, nowMs + SESSION_TTL_MS, new Date(nowMs).toISOString())
    return token
  }

  const sendState = (reply: FastifyReply, token: string, state: State): State => {
    reply.header('set-cookie', serializeSessionCookie(token, secureCookie))
    return state
  }

  /**
   * 仅 /state 与 /command 的成功 State 走这里：两成员已绑定且无有效邀请码、
   * 原文达到阈值时按 Accept-Encoding 异步压缩；未协商或压缩失败返回原文。
   */
  const sendStateResponse = async (req: FastifyRequest, reply: FastifyReply, state: State) => {
    if (!isCompressibleState(state)) return state
    const raw = Buffer.from(JSON.stringify(state))
    reply.header('Content-Type', 'application/json; charset=utf-8')
    if (raw.length < STATE_COMPRESS_MIN_BYTES) {
      reply.header('Content-Length', String(raw.length))
      return reply.send(raw)
    }
    reply.header('Vary', 'Accept-Encoding')
    const encoding = negotiateEncoding(req.headers['accept-encoding'])
    if (encoding) {
      try {
        const compressed = await compressStateBody(raw, encoding)
        reply.header('Content-Encoding', encoding)
        reply.header('Content-Length', String(compressed.length))
        return reply.send(compressed)
      } catch {
        // 压缩失败回退到已构造并保存的状态原文，不让写操作结果误报失败。
      }
    }
    reply.header('Content-Length', String(raw.length))
    return reply.send(raw)
  }

  const handleCreate = async (reply: FastifyReply, body: Record<string, unknown>): Promise<State> => {
    if (setupCode !== undefined) {
      const provided = body.setupCode
      if (typeof provided !== 'string' || !safeEqualText(provided, setupCode)) {
        throw new HttpError(403, 'SETUP_CODE_INVALID', '开店码不正确')
      }
    }
    const username = validateUsername(body.username)
    const password = validatePassword(body.password)
    const chefName = optionalName(body.name, DEFAULT_CHEF_NAME, '昵称', MAX_NICKNAME_LENGTH)
    const restaurantName = optionalName(body.restaurant, DEFAULT_RESTAURANT_NAME, '餐厅名称', MAX_RESTAURANT_NAME_LENGTH)

    const passwordHash = await hashPassword(password)
    const nowMs = Date.now()
    const nowIso = new Date(nowMs).toISOString()
    const userId = randomId('p')
    const restaurantId = randomId('r')
    const inviteExpiresAt = new Date(nowMs + INVITE_TTL_MS).toISOString()

    try {
      const { token, state } = transaction(db, () => {
        if (singleRestaurant && findAnyRestaurant.get()) {
          throw new HttpError(
            409,
            'REGISTRATION_CLOSED',
            '本站仅开放一家餐厅，已有餐厅开张，无法再新建。请使用已有账号登录，或凭主厨分享的邀请码入座。',
          )
        }
        const taken = db.prepare('SELECT 1 AS ok FROM users WHERE username = ?').get(username)
        if (taken) throw new HttpError(409, 'USERNAME_TAKEN', '账号已被使用')
        const uniqueCode = generateUniqueInviteCode(db)
        const doc: Restaurant = {
          id: restaurantId,
          name: restaurantName,
          hours: DEFAULT_HOURS,
          pantry: [],
          members: [{ id: userId, role: 'chef', name: chefName, avatar: null }],
          dishes: [],
          meals: [],
          wishes: [],
          favorites: { [userId]: [] },
        }
        const docJson = JSON.stringify(doc)
        db.prepare(
          'INSERT INTO restaurants (id, revision, doc, invite_code, invite_expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ).run(restaurantId, 0, docJson, uniqueCode, inviteExpiresAt, nowIso, nowIso)
        db.prepare(
          'INSERT INTO users (id, restaurant_id, username, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
        ).run(userId, restaurantId, username, passwordHash, nowIso)
        const token = issueSession(userId, nowMs)
        const row: RestaurantRow = {
          id: restaurantId,
          revision: 0,
          doc: docJson,
          invite_code: uniqueCode,
          invite_expires_at: inviteExpiresAt,
          created_at: nowIso,
          updated_at: nowIso,
        }
        return { token, state: buildState(row, userId, nowMs) }
      })
      return sendState(reply, token, state)
    } catch (err) {
      const mapped = translateSqliteUnique(err)
      if (mapped) throw mapped
      throw err
    }
  }

  const handleJoin = async (reply: FastifyReply, body: Record<string, unknown>): Promise<State> => {
    const username = validateUsername(body.username)
    const password = validatePassword(body.password)
    const tasterName = optionalName(body.name, DEFAULT_TASTER_NAME, '昵称', MAX_NICKNAME_LENGTH)
    if (typeof body.code !== 'string' || !body.code.trim()) {
      throw new HttpError(400, 'INVALID_INPUT', '请填写邀请码')
    }
    const inviteCode = body.code.trim().toUpperCase()
    if (inviteCode.length > 64) throw new HttpError(400, 'INVITE_INVALID', '邀请码无效或已过期')

    const passwordHash = await hashPassword(password)
    const nowMs = Date.now()
    const nowIso = new Date(nowMs).toISOString()
    const userId = randomId('p')

    try {
      const { token, state } = transaction(db, () => {
        const row = db
          .prepare(
            'SELECT id, revision, doc, invite_code, invite_expires_at, created_at, updated_at FROM restaurants WHERE invite_code = ?',
          )
          .get(inviteCode) as RestaurantRow | undefined
        if (!row || !row.invite_expires_at || Date.parse(row.invite_expires_at) <= nowMs) {
          throw new HttpError(400, 'INVITE_INVALID', '邀请码无效或已过期')
        }
        const doc = parseDoc(row)
        if (doc.members.length >= 2) {
          throw new HttpError(409, 'INVITE_FULL', '两位成员都已加入，不能再邀请')
        }
        const taken = db.prepare('SELECT 1 AS ok FROM users WHERE username = ?').get(username)
        if (taken) throw new HttpError(409, 'USERNAME_TAKEN', '账号已被使用')

        doc.members.push({ id: userId, role: 'taster', name: tasterName, avatar: null })
        doc.favorites = { ...(doc.favorites || {}), [userId]: [] }
        const newRevision = Number(row.revision) + 1
        const docJson = JSON.stringify(doc)
        db.prepare(
          'UPDATE restaurants SET revision = ?, doc = ?, invite_code = NULL, invite_expires_at = NULL, updated_at = ? WHERE id = ?',
        ).run(newRevision, docJson, nowIso, row.id)
        db.prepare(
          'INSERT INTO users (id, restaurant_id, username, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
        ).run(userId, row.id, username, passwordHash, nowIso)
        const token = issueSession(userId, nowMs)
        const updatedRow: RestaurantRow = {
          ...row,
          revision: newRevision,
          doc: docJson,
          invite_code: null,
          invite_expires_at: null,
          updated_at: nowIso,
        }
        return { token, state: buildState(updatedRow, userId, nowMs) }
      })
      return sendState(reply, token, state)
    } catch (err) {
      const mapped = translateSqliteUnique(err)
      if (mapped) throw mapped
      throw err
    }
  }

  const handleLogin = async (reply: FastifyReply, body: Record<string, unknown>): Promise<State> => {
    const username = validateUsername(body.username)
    const password = validatePassword(body.password)
    const user = db
      .prepare('SELECT id, restaurant_id, username, password_hash, created_at FROM users WHERE username = ?')
      .get(username) as UserRow | undefined
    if (!user) {
      await burnPasswordCheck(password)
      throw new HttpError(401, 'INVALID_CREDENTIALS', '账号或口令不正确')
    }
    const ok = await verifyPassword(password, user.password_hash)
    if (!ok) throw new HttpError(401, 'INVALID_CREDENTIALS', '账号或口令不正确')

    const nowMs = Date.now()
    const token = issueSession(user.id, nowMs)
    const row = db
      .prepare(
        'SELECT id, revision, doc, invite_code, invite_expires_at, created_at, updated_at FROM restaurants WHERE id = ?',
      )
      .get(user.restaurant_id) as RestaurantRow | undefined
    if (!row) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录')
    return sendState(reply, token, buildState(row, user.id, nowMs))
  }

  // ---- 公共与认证接口 ----

  app.get('/health', async () => ({ ok: true }))

  app.get('/lanlan-api/config', async (): Promise<PublicConfig> => readPublicConfig())

  app.post(
    '/lanlan-api/auth',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      if (!isPlainObject(req.body)) throw new HttpError(400, 'INVALID_INPUT', '请填写账号信息')
      const body = req.body as Record<string, unknown>
      const input = body as unknown as AuthInput
      if (input.action === 'create') return handleCreate(reply, body)
      if (input.action === 'join') return handleJoin(reply, body)
      if (input.action === 'login') return handleLogin(reply, body)
      throw new HttpError(400, 'INVALID_INPUT', '不支持的账号操作')
    },
  )

  app.post('/lanlan-api/logout', async (req, reply) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE]
    if (token) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashSessionToken(token))
    }
    reply.header('set-cookie', serializeClearSessionCookie(secureCookie))
    return { ok: true }
  })

  app.get('/lanlan-api/state', async (req, reply) => {
    const auth = authenticate(req)
    return sendStateResponse(req, reply, buildState(auth.row, auth.userId))
  })

  app.get('/lanlan-api/revision', async (req) => {
    const auth = authenticateMember(req)
    return { revision: auth.revision }
  })

  app.post(
    '/lanlan-api/command',
    { config: { rateLimit: { max: 300, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const auth = authenticate(req)
      if (!isPlainObject(req.body)) throw new HttpError(400, 'INVALID_INPUT', '操作内容不正确')
      const body = req.body as Record<string, unknown>
      const mutation = body as Partial<Mutation>
      if (
        typeof mutation.requestId !== 'string' ||
        mutation.requestId.length === 0 ||
        mutation.requestId.length > REQUEST_ID_MAX ||
        mutation.requestId.trim().length === 0
      ) {
        throw new HttpError(400, 'INVALID_REQUEST_ID', '请求编号不正确')
      }
      if (
        typeof mutation.revision !== 'number' ||
        !Number.isInteger(mutation.revision) ||
        mutation.revision < 0
      ) {
        throw new HttpError(400, 'INVALID_INPUT', '版本信息不正确')
      }
      if (!isPlainObject(mutation.command) || typeof (mutation.command as Command).type !== 'string') {
        throw new HttpError(400, 'INVALID_INPUT', '操作内容不正确')
      }
      const requestId = mutation.requestId
      const revision = mutation.revision
      const command = mutation.command as Command
      const requestHash = sha256Hex(canonicalJson({ revision, command }))

      try {
        const state = transaction(db, () => {
          const row = db
            .prepare(
              'SELECT id, revision, doc, invite_code, invite_expires_at, created_at, updated_at FROM restaurants WHERE id = ?',
            )
            .get(auth.restaurantId) as RestaurantRow | undefined
          if (!row) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录')

          // 先查幂等记录，再校验版本：同一请求重放不会因版本已前进而误报冲突。
          const existing = db
            .prepare('SELECT actor_id, request_hash FROM idempotency WHERE restaurant_id = ? AND request_id = ?')
            .get(auth.restaurantId, requestId) as { actor_id: string; request_hash: string } | undefined
          if (existing) {
            if (existing.actor_id !== auth.userId || existing.request_hash !== requestHash) {
              throw new HttpError(409, 'REQUEST_CONFLICT', '请求编号已用于其他操作，请刷新后重试')
            }
            return buildState(row, auth.userId)
          }

          if (Number(row.revision) !== revision) {
            throw new HttpError(409, 'REVISION_CONFLICT', '数据已更新，请先同步最新内容再试')
          }

          const doc = parseDoc(row)
          const member = doc.members.find((item) => item.id === auth.userId)
          if (!member) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录')
          const actor = pickPerson(member)

          let nextInviteCode = row.invite_code
          let nextInviteExpires = row.invite_expires_at
          if (command.type === 'invite') {
            if (actor.role !== 'chef') throw new HttpError(403, 'FORBIDDEN', '只有主厨可以重置邀请码')
            if (doc.members.length >= 2) {
              throw new HttpError(409, 'INVITE_CLOSED', '两位成员都已加入，不能再邀请')
            }
            nextInviteCode = generateUniqueInviteCode(db)
            nextInviteExpires = new Date(Date.now() + INVITE_TTL_MS).toISOString()
          } else {
            const ownsPhoto = (id: string): boolean => {
              if (typeof id !== 'string' || id.length === 0 || id.length > 100) return false
              const found = db
                .prepare('SELECT 1 AS ok FROM photos WHERE id = ? AND restaurant_id = ?')
                .get(id, auth.restaurantId)
              return Boolean(found)
            }
            applyCommand(doc, actor, command, ownsPhoto)
          }

          const now = new Date()
          const newRevision = Number(row.revision) + 1
          const docJson = JSON.stringify(doc)
          db.prepare(
            'UPDATE restaurants SET revision = ?, doc = ?, invite_code = ?, invite_expires_at = ?, updated_at = ? WHERE id = ?',
          ).run(newRevision, docJson, nextInviteCode, nextInviteExpires, now.toISOString(), auth.restaurantId)
          db.prepare(
            'INSERT INTO idempotency (restaurant_id, request_id, actor_id, request_hash, created_revision, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          ).run(
            auth.restaurantId,
            requestId,
            auth.userId,
            requestHash,
            newRevision,
            now.toISOString(),
          )
          const updatedRow: RestaurantRow = {
            ...row,
            revision: newRevision,
            doc: docJson,
            invite_code: nextInviteCode,
            invite_expires_at: nextInviteExpires,
            updated_at: now.toISOString(),
          }
          return buildState(updatedRow, auth.userId)
        })
        return sendStateResponse(req, reply, state)
      } catch (err) {
        throw translateModuleError(err)
      }
    },
  )

  app.post(
    '/lanlan-api/photo',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req) => {
      const auth = authenticate(req)
      let buffer: Buffer | undefined
      try {
        for await (const part of req.parts()) {
          if (part.type !== 'file') continue
          if (part.fieldname !== 'file') {
            part.file.resume()
            throw new HttpError(400, 'INVALID_UPLOAD', '请使用 file 字段上传一张图片')
          }
          if (buffer !== undefined) {
            part.file.resume()
            throw new HttpError(400, 'MULTIPLE_FILES', '一次只能上传一张图片')
          }
          buffer = await part.toBuffer()
          if (part.file.truncated) {
            throw new HttpError(413, 'FILE_TOO_LARGE', '图片不能超过 10 MB')
          }
        }
      } catch (err) {
        if (err instanceof HttpError) throw err
        const code = (err as { code?: unknown })?.code
        if (code === 'FST_REQ_FILE_TOO_LARGE') {
          throw new HttpError(413, 'FILE_TOO_LARGE', '图片不能超过 10 MB')
        }
        if (code === 'FST_FILES_LIMIT') {
          throw new HttpError(400, 'MULTIPLE_FILES', '一次只能上传一张图片')
        }
        throw new HttpError(400, 'INVALID_UPLOAD', '图片上传内容不正确')
      }
      if (!buffer || buffer.length === 0) {
        throw new HttpError(400, 'NO_FILE', '请选择一张图片')
      }
      if (buffer.length > MAX_IMAGE_BYTES) {
        throw new HttpError(413, 'FILE_TOO_LARGE', '图片不能超过 10 MB')
      }
      let processed
      try {
        processed = await processImage(buffer)
      } catch {
        throw new HttpError(415, 'INVALID_IMAGE', '仅支持 JPEG、PNG 或 WebP 图片')
      }
      const id = randomId('ph', 18)
      db.prepare(
        'INSERT INTO photos (id, restaurant_id, mime, width, height, bytes, thumb, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        id,
        auth.restaurantId,
        processed.mime,
        processed.width,
        processed.height,
        processed.bytes,
        processed.thumb,
        new Date().toISOString(),
      )
      return { id }
    },
  )

  app.get('/lanlan-api/photo/:id', async (req, reply) => {
    const auth = authenticateMember(req)
    const params = req.params as { id: string }
    const id = params.id
    if (typeof id !== 'string' || id.length > 100) {
      throw new HttpError(404, 'PHOTO_NOT_FOUND', '图片不存在')
    }
    const query = req.query as { size?: string } | undefined
    const statement = query?.size === 'thumb' ? findPhotoThumb : findPhotoBytes
    const row = statement.get(id) as
      | { restaurant_id: string; mime: string; data: Uint8Array }
      | undefined
    if (!row) throw new HttpError(404, 'PHOTO_NOT_FOUND', '图片不存在')
    if (row.restaurant_id !== auth.restaurantId) {
      throw new HttpError(403, 'FORBIDDEN', '无权查看该图片')
    }
    const body = Buffer.from(row.data)
    reply.header('Content-Type', row.mime || 'image/jpeg')
    reply.header('Content-Length', String(body.length))
    return reply.send(body)
  })

  app.post(
    '/lanlan-api/ai',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req) => {
      const auth = authenticate(req)
      if (!isPlainObject(req.body)) throw new HttpError(400, 'INVALID_INPUT', '请说明需要的帮助')
      const input = req.body as unknown as AiInput
      if (input.task !== 'draft' && input.task !== 'recommend') {
        throw new HttpError(400, 'INVALID_INPUT', '请说明需要的帮助')
      }
      const doc = parseDoc(auth.row)
      const member = doc.members.find((item) => item.id === auth.userId)
      if (!member) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录')
      const actor = pickPerson(member)
      const readPhoto = (id: string): Buffer | undefined => {
        if (typeof id !== 'string' || id.length === 0 || id.length > 100) return undefined
        const photo = db
          .prepare('SELECT bytes FROM photos WHERE id = ? AND restaurant_id = ?')
          .get(id, auth.restaurantId) as { bytes: Uint8Array } | undefined
        return photo ? Buffer.from(photo.bytes) : undefined
      }
      try {
        const result: AiResult = await assist(toClientRestaurant(doc), actor, input, readPhoto)
        return result
      } catch (err) {
        throw translateModuleError(err)
      }
    },
  )

  app.get(
    '/lanlan-api/export',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const auth = authenticate(req)
      const doc = parseDoc(auth.row)
      const member = doc.members.find((item) => item.id === auth.userId)
      if (!member) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录')
      if (member.role !== 'chef') {
        throw new HttpError(403, 'FORBIDDEN', '只有主厨可以导出家庭数据')
      }
      const restaurant = toClientRestaurant(doc)
      const exportedAt = new Date()
      const shanghaiDate = new Date(exportedAt.getTime() + 8 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10)
        .replace(/-/g, '')
      reply.header('Content-Type', 'application/json; charset=utf-8')
      reply.header(
        'Content-Disposition',
        `attachment; filename="lanlan-export-${shanghaiDate}.json"`,
      )
      return {
        format: 'lanlan-export',
        version: 1,
        exportedAt: exportedAt.toISOString(),
        restaurant,
      }
    },
  )

  // ---- 静态前端：只服务 dist ----

  const distAbsolute = options.distDir ? path.resolve(options.distDir) : undefined
  const distReady = Boolean(distAbsolute && fs.existsSync(distAbsolute) && fs.statSync(distAbsolute).isDirectory())
  const precompressedAssets: Map<string, PrecompressedAsset> =
    distReady && distAbsolute ? loadPrecompressedAssets(distAbsolute) : new Map()
  if (precompressedAssets.size > 0) {
    // 仅接管启动时已预压缩的入口哈希资源；其余静态文件仍由 @fastify/static 处理。
    app.addHook('onRequest', async (req, reply) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return
      const asset = precompressedAssets.get(pathnameOf(req.url))
      if (!asset) return
      const encoding = negotiateEncoding(req.headers['accept-encoding'])
      const body = encoding === 'br' ? asset.br : encoding === 'gzip' ? asset.gzip : asset.raw
      reply.header('Content-Type', asset.contentType)
      reply.header('Vary', 'Accept-Encoding')
      reply.header('Content-Length', String(body.length))
      if (encoding) reply.header('Content-Encoding', encoding)
      if (req.method === 'HEAD') return reply.code(200).send()
      return reply.code(200).send(body)
    })
  }
  if (distReady && distAbsolute) {
    await app.register(fastifyStatic, {
      root: distAbsolute,
      prefix: '/',
      wildcard: true,
      index: 'index.html',
    })
  }

  app.setNotFoundHandler((req, reply) => {
    const pathname = pathnameOf(req.url)
    if (isApiPath(pathname) || isLegacyApiPath(pathname)) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '接口不存在' })
    }
    if (
      distReady &&
      (req.method === 'GET' || req.method === 'HEAD') &&
      !path.extname(pathname)
    ) {
      return reply.type('text/html; charset=utf-8').sendFile('index.html')
    }
    return reply.code(404).send({ error: 'NOT_FOUND', message: '未找到请求的内容' })
  })

  return app
}
