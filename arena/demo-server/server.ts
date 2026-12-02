/**
 * 料理图鉴 · 公开演示服务（无数据库、样例数据、限流）。
 *
 * 职责：
 *  1. 托管 H5 体验版静态文件（作品可访问链接的落地页）。
 *  2. 提供 POST /api/agent —— 用千问模型驱动同一套家庭料理智能体，
 *     请求携带样例家庭数据，响应只返回候选菜单，不写任何真实家庭数据。
 *
 * 环境变量：DASHSCOPE_API_KEY、OPENAI_BASE_URL、AGENT_MODEL、PORT、H5_DIR、ALLOWED_ORIGIN
 */
import {closeSync, createReadStream, fsyncSync, openSync, readFileSync, renameSync, statSync, writeFileSync} from 'node:fs'
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http'
import {isIP} from 'node:net'
import {dirname, extname, join, resolve, sep} from 'node:path'
import {createOpenAiCompatibleClient, runFamilyAgent} from '@cooking-atlas/family-agent'
import type {FamilyAgentData, FamilyProfile, LlmUsage} from '@cooking-atlas/family-agent'
import type {Recipe} from '@cooking-atlas/shared'

const PORT = Number(process.env.PORT || 8091)
const HOST = process.env.ARENA_CONTAINER_NETWORK === '1' ? '0.0.0.0' : '127.0.0.1'
const TRUST_LOOPBACK_PROXY = process.env.TRUST_LOOPBACK_PROXY === '1'
const H5_DIR = process.env.H5_DIR || join(process.cwd(), 'h5')
const ORIGIN = process.env.ALLOWED_ORIGIN || '*'
const MODEL = process.env.AGENT_MODEL || 'qwen-plus'
const WINDOW_MS = 60_000
const MAX_PER_WINDOW = integerSetting('RATE_LIMIT_PER_MINUTE', 3, 0)
const MAX_PER_DAY = integerSetting('RATE_LIMIT_PER_DAY', 20, 0)
const MAX_BODY = 256 * 1024
const MAX_TOTAL_TOKENS = integerSetting('MAX_TOTAL_TOKENS', 200_000, 0)
const MAX_DAILY_TOKENS = integerSetting('MAX_DAILY_TOKENS', 80_000, 0)
const MAX_TOKENS_PER_CALL = integerSetting('MAX_TOKENS_PER_CALL', 900, 128)
const MAX_STEPS = Math.min(10, integerSetting('MAX_STEPS', 6, 2))
const RESERVE_TOKENS_PER_RUN = integerSetting('RESERVE_TOKENS_PER_RUN', 20_000, 1000)
const USAGE_FILE = process.env.USAGE_FILE || join(process.cwd(), 'usage.json')
const PROMPT_TEMPLATE_TOKENS = 1024

function integerSetting(name: string, fallback: number, minimum: number): number {
  const value = Number(process.env[name] || fallback)
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`${name} 必须为不小于 ${minimum} 的整数`)
  return value
}

type Usage = {totalTokens: number; day: string; dayTokens: number; calls: number; updatedAt: string}
class DemoGuardError extends Error {
  constructor(readonly code: 'DEMO_BUDGET_EXHAUSTED' | 'DEMO_USAGE_UNAVAILABLE', detail: string) {
    super(detail)
  }
}

let usageRecord: Usage | undefined
let usageFailure: DemoGuardError | undefined

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function failUsage(error: unknown): never {
  console.error('用量记录不可用：', error)
  usageFailure = new DemoGuardError('DEMO_USAGE_UNAVAILABLE', '演示用量记录不可用，模型调用已暂停')
  throw usageFailure
}

function loadUsage(day: string): Usage {
  let text: string
  try {
    text = readFileSync(USAGE_FILE, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {totalTokens: 0, day, dayTokens: 0, calls: 0, updatedAt: ''}
    }
    throw error
  }
  const raw = JSON.parse(text) as Usage | null
  if (!raw || !isTokenCount(raw.totalTokens) || !isTokenCount(raw.dayTokens) || raw.dayTokens > raw.totalTokens ||
      !isTokenCount(raw.calls) || typeof raw.updatedAt !== 'string' ||
      typeof raw.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.day) ||
      new Date(raw.day).toISOString().slice(0, 10) !== raw.day) {
    throw new Error('用量记录格式无效')
  }
  return raw
}

function currentUsage(now = new Date()): Usage {
  if (usageFailure) throw usageFailure
  const day = now.toISOString().slice(0, 10)
  try {
    usageRecord ??= loadUsage(day)
  } catch (error) {
    failUsage(error)
  }
  // 查询不滚动已落盘的记录。跨日返回的模型尝试仍结算在发出日。
  return day > usageRecord.day ? {...usageRecord, day, dayTokens: 0} : usageRecord
}

function saveUsage(usage: Usage, now = new Date()) {
  const updated = {...usage, updatedAt: now.toISOString()}
  try {
    writeFileSync(USAGE_FILE + '.tmp', JSON.stringify(updated), {encoding: 'utf8', mode: 0o600, flush: true})
    renameSync(USAGE_FILE + '.tmp', USAGE_FILE)
    if (process.platform === 'linux') {
      const directory = openSync(dirname(USAGE_FILE), 'r')
      try {
        fsyncSync(directory)
      } finally {
        closeSync(directory)
      }
    }
  } catch (error) {
    failUsage(error)
  }
  usageRecord = updated
}

function hasBudget(usage: Usage, required: number): boolean {
  return required <= MAX_TOTAL_TOKENS - usage.totalTokens && required <= MAX_DAILY_TOKENS - usage.dayTokens
}

function budgetExhausted(usage: Usage, required: number): DemoGuardError {
  return new DemoGuardError('DEMO_BUDGET_EXHAUSTED',
    `演示额度不足：今日已用 ${usage.dayTokens}/${MAX_DAILY_TOKENS}，累计 ${usage.totalTokens}/${MAX_TOTAL_TOKENS} tokens；本次需要预留 ${required} tokens。`)
}

function reportedTokens(usage?: LlmUsage): number | undefined {
  if (!usage) return undefined
  const {prompt_tokens, completion_tokens, total_tokens} = usage
  if ([prompt_tokens, completion_tokens, total_tokens].some(value => value !== undefined && !isTokenCount(value))) return undefined
  const sum = (prompt_tokens ?? 0) + (completion_tokens ?? 0)
  if (!Number.isSafeInteger(sum)) return undefined
  if (total_tokens && total_tokens >= sum) return total_tokens
  if (prompt_tokens && completion_tokens !== undefined) return sum
  return undefined
}

function reserveAttempt(before: Usage, reservedTokens: number, countRun: boolean, now: Date) {
  const reserved = {
    ...before,
    totalTokens: before.totalTokens + reservedTokens,
    dayTokens: before.dayTokens + reservedTokens,
    calls: before.calls + Number(countRun),
  }
  saveUsage(reserved, now)
  return (usage?: LlmUsage) => {
    const tokens = reportedTokens(usage)
    if (tokens === undefined || tokens === reservedTokens) return
    const totalTokens = before.totalTokens + tokens
    if (!Number.isSafeInteger(totalTokens)) failUsage(new Error('模型报告的用量过大'))
    saveUsage({...reserved, totalTokens, dayTokens: before.dayTokens + tokens})
  }
}

function budgetSummary(usage: Usage) {
  return {
    totalTokens: usage.totalTokens, totalLimit: MAX_TOTAL_TOKENS,
    dayTokens: usage.dayTokens, dayLimit: MAX_DAILY_TOKENS,
    reservePerRun: RESERVE_TOKENS_PER_RUN,
  }
}

type Bucket = {windowStart: number; count: number; dayStart: number; dayCount: number}
const buckets = new Map<string, Bucket>()
let agentRunning = false
let nextBucketCleanup = 0

function clientIp(req: IncomingMessage): string {
  const peer = req.socket.remoteAddress || 'unknown'
  const realIp = req.headers['x-real-ip']
  // Nginx binds its upstream connection to 127.0.0.2. Local tunnels connect
  // from 127.0.0.1 and must never supply the address used for accounting.
  if (TRUST_LOOPBACK_PROXY && peer === '127.0.0.2' && typeof realIp === 'string' && isIP(realIp)) return realIp
  return peer
}

function allowed(key: string): boolean {
  const now = Date.now()
  const dayStart = new Date(now).setHours(0, 0, 0, 0)
  if (now >= nextBucketCleanup) {
    for (const [k, b] of buckets) {
      if (b.dayStart < dayStart && now - b.windowStart >= WINDOW_MS) buckets.delete(k)
    }
    nextBucketCleanup = now + WINDOW_MS
  }
  let bucket = buckets.get(key)
  if (!bucket) {
    bucket = {windowStart: now, count: 0, dayStart, dayCount: 0}
    buckets.set(key, bucket)
  }
  if (now - bucket.windowStart >= WINDOW_MS) {
    bucket.windowStart = now
    bucket.count = 0
  }
  if (bucket.dayStart < dayStart) {
    bucket.dayStart = dayStart
    bucket.dayCount = 0
  }
  if (bucket.count >= MAX_PER_WINDOW || bucket.dayCount >= MAX_PER_DAY) return false
  bucket.count += 1
  bucket.dayCount += 1
  return true
}

function json(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': ORIGIN,
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'POST, GET, OPTIONS',
  })
  res.end(text)
}

function guardResponse(res: ServerResponse, error: DemoGuardError) {
  json(res, error.code === 'DEMO_BUDGET_EXHAUSTED' ? 429 : 503, {error: error.code, detail: error.message})
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('BODY_TOO_LARGE'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function stripRecipe(raw: any, index: number): Recipe | null {
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id || `demo-${index}`).slice(0, 40)
  const title = String(raw.title || '').slice(0, 60)
  if (!title) return null
  const ingredients = Array.isArray(raw.ingredients)
    ? raw.ingredients.filter((x: any) => x && typeof x.name === 'string').slice(0, 50).map((x: any) => ({
      name: String(x.name).slice(0, 40),
      quantity: typeof x.quantity === 'number' && Number.isFinite(x.quantity) ? x.quantity : null,
      unit: String(x.unit || '适量').slice(0, 12),
      note: typeof x.note === 'string' ? x.note.slice(0, 120) : undefined,
    }))
    : []
  const steps = Array.isArray(raw.steps)
    ? raw.steps.filter((x: any) => x && typeof x.content === 'string').slice(0, 40).map((x: any) => ({content: String(x.content).slice(0, 500)}))
    : []
  return {
    id,
    spaceId: 'family-demo',
    title,
    category: String(raw.category || '家常菜').slice(0, 12),
    coverUrl: '',
    servings: Math.max(1, Math.min(20, Number(raw.servings) || 2)),
    cookingMinutes: Math.max(0, Math.min(600, Number(raw.cookingMinutes) || 0)),
    difficulty: String(raw.difficulty || '待补充').slice(0, 12),
    description: String(raw.description || '').slice(0, 300),
    ingredients,
    steps,
    createdBy: 'sample',
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    source: 'manual',
    version: 1,
  }
}

function parseData(raw: any, bundled: FamilyAgentData): FamilyAgentData {
  if (!raw || typeof raw !== 'object') return bundled
  const recipesRaw: unknown[] = Array.isArray(raw.recipes) ? raw.recipes.slice(0, 30) : []
  const recipes = recipesRaw.map(stripRecipe).filter((x): x is Recipe => !!x)
  if (!recipes.length) return bundled
  const p = raw.profile && typeof raw.profile === 'object' ? raw.profile : {}
  const members = Array.isArray(p.members)
    ? p.members.slice(0, 10).map((m: any, i: number) => ({
      id: String(m?.id || `m${i}`).slice(0, 20),
      name: String(m?.name || `成员${i + 1}`).slice(0, 20),
      role: m?.role ? String(m.role).slice(0, 20) : undefined,
      ageGroup: m?.ageGroup ? String(m.ageGroup).slice(0, 20) : undefined,
    }))
    : bundled.profile.members
  const restrictions = Array.isArray(p.restrictions)
    ? p.restrictions.slice(0, 20).filter((r: any) => r && r.ingredient).map((r: any) => ({
      memberName: String(r.memberName || '').slice(0, 20),
      ingredient: String(r.ingredient).slice(0, 20),
      type: r.type === 'allergy' ? 'allergy' as const : 'avoid' as const,
      severity: r.severity === 'strict' ? 'strict' as const : 'mild' as const,
    }))
    : bundled.profile.restrictions
  const profile: FamilyProfile = {
    spaceId: 'family-demo',
    spaceName: String(p.spaceName || bundled.profile.spaceName).slice(0, 40),
    members: members.length ? members : bundled.profile.members,
    tastes: Array.isArray(p.tastes) ? p.tastes.filter((x: any) => typeof x === 'string').slice(0, 10).map((x: string) => x.slice(0, 60)) : bundled.profile.tastes,
    restrictions,
    pantry: Array.isArray(p.pantry) ? p.pantry.filter((x: any) => typeof x === 'string').slice(0, 20).map((x: string) => x.slice(0, 20)) : bundled.profile.pantry,
    budget: typeof p.budget === 'number' && Number.isFinite(p.budget) ? p.budget : undefined,
    defaultServings: Math.max(1, Math.min(20, Number(p.defaultServings) || bundled.profile.defaultServings)),
    notes: typeof p.notes === 'string' ? p.notes.slice(0, 200) : undefined,
  }
  const recipeIds = new Set(recipes.map(recipe => recipe.id))
  const pendingRequests = Array.isArray(raw.pendingRequests)
    ? raw.pendingRequests.slice(0, 30).flatMap((entry: any) => {
      if (!entry || !Array.isArray(entry.recipeIds)) return []
      const requested = [...new Set<string>(entry.recipeIds.slice(0, 30).filter((id: unknown) => typeof id === 'string' && recipeIds.has(id)))]
      return requested.length ? [{
        memberName: typeof entry.memberName === 'string' ? entry.memberName.slice(0, 20) : '',
        recipeIds: requested,
        note: typeof entry.note === 'string' ? entry.note.slice(0, 200) : undefined,
      }] : []
    }) : []
  return {
    recipes,
    profile,
    favoriteRecipeIds: Array.isArray(raw.favoriteRecipeIds) ? raw.favoriteRecipeIds.filter((x: any) => typeof x === 'string').slice(0, 30) : [],
    recentRecipeIds: Array.isArray(raw.recentRecipeIds) ? raw.recentRecipeIds.filter((x: any) => typeof x === 'string').slice(0, 30) : [],
    pendingRequests,
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
}

function serveStatic(res: ServerResponse, pathname: string) {
  const root = resolve(H5_DIR)
  if (!statSync(root, {throwIfNoEntry: false})?.isDirectory()) {
    json(res, 503, {error: 'H5_NOT_BUILT', detail: 'H5_DIR 不存在，请先构建 H5 体验版'})
    return
  }
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    json(res, 400, {error: 'INVALID_PATH'})
    return
  }
  const candidate = resolve(root, '.' + decoded)
  if (decoded.includes('\0') || (candidate !== root && !candidate.startsWith(root + sep))) {
    json(res, 400, {error: 'INVALID_PATH'})
    return
  }
  const info = statSync(candidate, {throwIfNoEntry: false})
  const target = info?.isFile() ? candidate : join(info?.isDirectory() ? candidate : root, 'index.html')
  const stream = createReadStream(target)
  stream.on('error', () => {
    if (res.headersSent) res.destroy()
    else json(res, 404, {error: 'NOT_FOUND'})
  })
  res.on('close', () => stream.destroy())
  stream.on('open', () => {
    res.writeHead(200, {
      'content-type': MIME[extname(target).toLowerCase()] || 'application/octet-stream',
      'cache-control': /index\.html$/.test(target) ? 'no-cache' : 'public, max-age=3600',
    })
    stream.pipe(res)
  })
}

function loadBundledData(): FamilyAgentData {
  const root = process.env.AGENT_DATA_DIR || join(process.cwd(), 'data')
  const recipes = JSON.parse(readFileSync(join(root, 'demo-recipes.json'), 'utf8')) as Recipe[]
  const profile = JSON.parse(readFileSync(join(root, 'demo-profile.json'), 'utf8')) as FamilyProfile
  return {
    recipes,
    profile,
    favoriteRecipeIds: ['r01', 'r06'],
    recentRecipeIds: ['r07'],
    pendingRequests: [],
  }
}

let bundled: FamilyAgentData
try {
  bundled = loadBundledData()
} catch (error) {
  console.error('样例数据加载失败：', error)
  process.exit(1)
}

const server = createServer(async (req, res) => {
  let url: URL
  try {
    url = new URL(req.url || '/', 'http://localhost')
  } catch {
    json(res, 400, {error: 'INVALID_PATH'})
    return
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': ORIGIN,
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'POST, GET, OPTIONS',
    })
    res.end()
    return
  }
  if (url.pathname === '/api/health') {
    try {
      const usage = currentUsage()
      json(res, 200, {
        ok: true,
        service: 'cooking-atlas-arena-demo',
        model: MODEL,
        recipes: bundled.recipes.length,
        usage: {...budgetSummary(usage), calls: usage.calls, active: agentRunning},
      })
    } catch (error) {
      if (!(error instanceof DemoGuardError)) throw error
      guardResponse(res, error)
    }
    return
  }
  if (url.pathname === '/api/agent' && req.method === 'POST') {
    const ip = clientIp(req)
    if (!allowed(ip)) {
      json(res, 429, {error: 'RATE_LIMITED', detail: '请求过于频繁，请稍后再试'})
      return
    }
    const apiKey = process.env.DASHSCOPE_API_KEY || ''
    if (!apiKey) {
      json(res, 503, {error: 'MODEL_NOT_CONFIGURED', detail: '演示服务未配置模型密钥'})
      return
    }
    let request: string
    let data: FamilyAgentData
    try {
      const body = JSON.parse(await readBody(req))
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('请求体必须为 JSON 对象')
      request = typeof body.request === 'string' ? body.request.trim() : ''
      if (!request) {
        json(res, 400, {error: 'REQUEST_REQUIRED'})
        return
      }
      if (request.length > 500) {
        json(res, 400, {error: 'REQUEST_TOO_LONG', detail: '请将本餐需求控制在 500 字以内，并保留完整的忌口与过敏要求。'})
        return
      }
      data = parseData(body.data, bundled)
    } catch (error) {
      json(res, 400, {error: 'INVALID_BODY', detail: String((error as Error).message || error)})
      return
    }
    if (res.destroyed) return
    if (agentRunning) {
      json(res, 429, {error: 'DEMO_BUSY', detail: '另一个配餐正在进行，请稍后再试'})
      return
    }
    agentRunning = true
    const started = Date.now()
    try {
      const initialUsage = currentUsage()
      if (!hasBudget(initialUsage, RESERVE_TOKENS_PER_RUN)) throw budgetExhausted(initialUsage, RESERVE_TOKENS_PER_RUN)

      let firstAttempt = true
      let budgetError: DemoGuardError | undefined
      const llm = createOpenAiCompatibleClient({
        baseUrl: process.env.OPENAI_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey,
        model: MODEL,
        timeoutMs: 120_000,
        maxRetries: 2,
        log: message => console.log('[model]', message),
        beforeAttempt: (body, maxTokens) => {
          if (!isTokenCount(maxTokens) || maxTokens === 0 || maxTokens > MAX_TOKENS_PER_CALL) {
            failUsage(new Error('模型请求缺少有效的输出 token 上限'))
          }
          // 完整 UTF-8 请求覆盖消息、工具定义与累计工具结果，另预留服务端模板开销。
          const reservedTokens = Buffer.byteLength(body, 'utf8') + PROMPT_TEMPLATE_TOKENS + maxTokens
          const now = new Date()
          const usage = currentUsage(now)
          if (!hasBudget(usage, reservedTokens)) {
            budgetError = budgetExhausted(usage, reservedTokens)
            throw budgetError
          }
          const settle = reserveAttempt(usage, reservedTokens, firstAttempt, now)
          firstAttempt = false
          return settle
        },
      })
      const run = await runFamilyAgent({llm, data, request, mode: 'interactive', maxSteps: MAX_STEPS, maxTokensPerCall: MAX_TOKENS_PER_CALL})
      if (budgetError) throw budgetError
      if (run.reasonCode === 'clarification_required') {
        json(res, 422, {error: 'AGENT_NEEDS_CLARIFICATION', detail: run.reason || run.reply})
        return
      }
      const usage = currentUsage()
      console.log(`[agent] ${ip} ${Date.now() - started}ms calls=${run.model.calls} tokens=${run.model.totalTokens} status=${run.status} fallback=${run.usedFallback}`)
      json(res, 200, {
        status: run.status,
        reply: run.reply,
        proposal: run.proposal,
        model: {
          name: run.model.name,
          calls: run.model.calls,
          totalTokens: run.model.totalTokens,
          errors: run.model.errors,
        },
        trace: run.trace.map(step => ({index: step.index, type: step.type, name: step.name, detail: step.detail.slice(0, 300), ms: step.ms})),
        usedFallback: run.usedFallback,
        tokenBudget: budgetSummary(usage),
      })
    } catch (error) {
      if (error instanceof DemoGuardError) {
        guardResponse(res, error)
      } else {
        console.error('[agent] failed', error)
        json(res, 502, {error: 'AGENT_FAILED', detail: String((error as Error).message || error).slice(0, 500)})
      }
    } finally {
      agentRunning = false
    }
    return
  }
  if (req.method === 'GET') {
    try {
      serveStatic(res, url.pathname)
    } catch {
      json(res, 500, {error: 'STATIC_FILE_UNAVAILABLE'})
    }
    return
  }
  json(res, 405, {error: 'METHOD_NOT_ALLOWED'})
})

server.listen(PORT, HOST, () => {
  console.log(`料理图鉴演示服务已启动：http://${HOST}:${PORT}，H5_DIR=${H5_DIR}，模型=${MODEL}`)
})
