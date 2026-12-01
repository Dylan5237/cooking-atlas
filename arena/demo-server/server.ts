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
import {createReadStream, existsSync, readFileSync, renameSync, statSync, writeFileSync} from 'node:fs'
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http'
import {extname, join, normalize} from 'node:path'
import {createOpenAiCompatibleClient, runFamilyAgent} from '@cooking-atlas/family-agent'
import type {FamilyAgentData, FamilyProfile} from '@cooking-atlas/family-agent'
import type {Recipe} from '@cooking-atlas/shared'

const PORT = Number(process.env.PORT || 8091)
const H5_DIR = process.env.H5_DIR || join(process.cwd(), 'h5')
const ORIGIN = process.env.ALLOWED_ORIGIN || '*'
const MODEL = process.env.AGENT_MODEL || 'qwen-plus'
const WINDOW_MS = 60_000
const MAX_PER_WINDOW = Number(process.env.RATE_LIMIT_PER_MINUTE || 3)
const MAX_PER_DAY = Number(process.env.RATE_LIMIT_PER_DAY || 20)
const MAX_BODY = 256 * 1024
// 公网演示的累计用量闸门：独立受控 Key + 单次 max_tokens + 每日/总量上限。
const MAX_TOTAL_TOKENS = Math.max(1000, Number(process.env.MAX_TOTAL_TOKENS || 200_000))
const MAX_DAILY_TOKENS = Math.max(1000, Number(process.env.MAX_DAILY_TOKENS || 80_000))
const MAX_TOKENS_PER_CALL = Math.max(128, Number(process.env.MAX_TOKENS_PER_CALL || 900))
const MAX_STEPS = Math.max(2, Math.min(10, Number(process.env.MAX_STEPS || 6)))
// 单次预占：并发/重试时先扣住一次运行的最大可能用量，结束后按实际用量结算。
const RESERVE_TOKENS_PER_RUN = Math.max(1000, Number(process.env.RESERVE_TOKENS_PER_RUN || 20_000))
const USAGE_FILE = process.env.USAGE_FILE || join(process.cwd(), 'usage.json')

type Usage = {totalTokens: number; day: string; dayTokens: number; calls: number; updatedAt: string}
const today = () => new Date().toISOString().slice(0, 10)
function loadUsage(): Usage {
  try {
    const raw = JSON.parse(readFileSync(USAGE_FILE, 'utf8')) as Partial<Usage>
    return {
      totalTokens: Number(raw.totalTokens) || 0,
      day: raw.day === today() ? raw.day : today(),
      dayTokens: raw.day === today() ? Number(raw.dayTokens) || 0 : 0,
      calls: Number(raw.calls) || 0,
      updatedAt: String(raw.updatedAt || ''),
    }
  } catch {
    return {totalTokens: 0, day: today(), dayTokens: 0, calls: 0, updatedAt: ''}
  }
}
function saveUsage(usage: Usage) {
  usage.updatedAt = new Date().toISOString()
  try {
    writeFileSync(USAGE_FILE + '.tmp', JSON.stringify(usage), 'utf8')
    renameSync(USAGE_FILE + '.tmp', USAGE_FILE)
  } catch (error) {
    console.error('用量记录写入失败：', error)
  }
}

type Bucket = {windowStart: number; count: number; dayStart: number; dayCount: number}
const buckets = new Map<string, Bucket>()
let agentRunning = false

function allowed(key: string): boolean {
  const now = Date.now()
  let bucket = buckets.get(key)
  const dayStart = new Date().setHours(0, 0, 0, 0)
  if (!bucket) {
    bucket = {windowStart: now, count: 0, dayStart, dayCount: 0}
    buckets.set(key, bucket)
  }
  if (now - bucket.windowStart >= WINDOW_MS) {
    bucket.windowStart = now
    bucket.count = 0
  }
  if (bucket.dayStart !== dayStart) {
    bucket.dayStart = dayStart
    bucket.dayCount = 0
  }
  if (bucket.count >= MAX_PER_WINDOW || bucket.dayCount >= MAX_PER_DAY) return false
  bucket.count += 1
  bucket.dayCount += 1
  if (buckets.size > 5000) {
    for (const [k, b] of buckets) if (now - b.windowStart > 10 * 60_000) buckets.delete(k)
  }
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
  const recipesRaw = Array.isArray(raw.recipes) ? raw.recipes.slice(0, 30) : []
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
  return {
    recipes,
    profile,
    favoriteRecipeIds: Array.isArray(raw.favoriteRecipeIds) ? raw.favoriteRecipeIds.filter((x: any) => typeof x === 'string').slice(0, 30) : [],
    recentRecipeIds: Array.isArray(raw.recentRecipeIds) ? raw.recentRecipeIds.filter((x: any) => typeof x === 'string').slice(0, 30) : [],
    pendingRequests: [],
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

function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string) {
  if (!existsSync(H5_DIR)) {
    json(res, 503, {error: 'H5_NOT_BUILT', detail: 'H5_DIR 不存在，请先构建 H5 体验版'})
    return
  }
  const decoded = decodeURIComponent(pathname)
  const safePath = normalize(decoded).replace(/^([.][.][/\\])+/, '')
  const candidate = join(H5_DIR, safePath === '/' ? 'index.html' : safePath)
  const target = existsSync(candidate) && statSync(candidate).isFile() ? candidate
    : (existsSync(candidate) && statSync(candidate).isDirectory() && existsSync(join(candidate, 'index.html')) ? join(candidate, 'index.html') : null)
  if (!target) {
    const index = join(H5_DIR, 'index.html')
    if (existsSync(index)) {
      res.writeHead(200, {'content-type': MIME['.html'], 'cache-control': 'no-cache'})
      createReadStream(index).pipe(res)
      return
    }
    json(res, 404, {error: 'NOT_FOUND'})
    return
  }
  res.writeHead(200, {
    'content-type': MIME[extname(target).toLowerCase()] || 'application/octet-stream',
    'cache-control': /index\.html$/.test(target) ? 'no-cache' : 'public, max-age=3600',
  })
  createReadStream(target).pipe(res)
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
  const url = new URL(req.url || '/', 'http://localhost')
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
    const usage = loadUsage()
    json(res, 200, {
      ok: true,
      service: 'cooking-atlas-arena-demo',
      model: MODEL,
      recipes: bundled.recipes.length,
      usage: {totalTokens: usage.totalTokens, totalLimit: MAX_TOTAL_TOKENS, dayTokens: usage.dayTokens, dayLimit: MAX_DAILY_TOKENS, calls: usage.calls, reservePerRun: RESERVE_TOKENS_PER_RUN, active: agentRunning},
    })
    return
  }
  if (url.pathname === '/api/agent' && req.method === 'POST') {
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown'
    if (!allowed(ip)) {
      json(res, 429, {error: 'RATE_LIMITED', detail: '请求过于频繁，请稍后再试'})
      return
    }
    const apiKey = process.env.DASHSCOPE_API_KEY || ''
    if (!apiKey) {
      json(res, 503, {error: 'MODEL_NOT_CONFIGURED', detail: '演示服务未配置模型密钥'})
      return
    }
    if (agentRunning) {
      json(res, 429, {error: 'DEMO_BUSY', detail: '另一个配餐正在进行，请稍后再试'})
      return
    }
    const usage = loadUsage()
    if (usage.totalTokens + RESERVE_TOKENS_PER_RUN > MAX_TOTAL_TOKENS || usage.dayTokens + RESERVE_TOKENS_PER_RUN > MAX_DAILY_TOKENS) {
      json(res, 429, {
        error: 'DEMO_BUDGET_EXHAUSTED',
        detail: `演示额度不足：今日已用 ${usage.dayTokens}/${MAX_DAILY_TOKENS}，累计 ${usage.totalTokens}/${MAX_TOTAL_TOKENS} tokens；单次运行需预留 ${RESERVE_TOKENS_PER_RUN} tokens。`,
      })
      return
    }
    let body: any
    try {
      body = JSON.parse(await readBody(req))
    } catch (error) {
      json(res, 400, {error: 'INVALID_BODY', detail: String((error as Error).message || error)})
      return
    }
    const request = typeof body.request === 'string' ? body.request.trim().slice(0, 500) : ''
    if (!request) {
      json(res, 400, {error: 'REQUEST_REQUIRED'})
      return
    }
    const data = parseData(body.data, bundled)
    const started = Date.now()
    agentRunning = true
    try {
      const llm = createOpenAiCompatibleClient({
        baseUrl: process.env.OPENAI_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey,
        model: MODEL,
        timeoutMs: 120_000,
        maxRetries: 2,
        log: message => console.log('[model]', message),
      })
      const run = await runFamilyAgent({llm, data, request, mode: 'interactive', maxSteps: MAX_STEPS, maxTokensPerCall: MAX_TOKENS_PER_CALL})
      usage.totalTokens += run.model.totalTokens
      usage.dayTokens += run.model.totalTokens
      usage.calls += 1
      saveUsage(usage)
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
        tokenBudget: {totalTokens: usage.totalTokens, totalLimit: MAX_TOTAL_TOKENS, dayTokens: usage.dayTokens, dayLimit: MAX_DAILY_TOKENS, reservePerRun: RESERVE_TOKENS_PER_RUN},
      })
    } catch (error) {
      console.error('[agent] failed', error)
      json(res, 502, {error: 'AGENT_FAILED', detail: String((error as Error).message || error).slice(0, 500)})
    } finally {
      agentRunning = false
    }
    return
  }
  if (req.method === 'GET') {
    serveStatic(req, res, url.pathname)
    return
  }
  json(res, 405, {error: 'METHOD_NOT_ALLOWED'})
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`料理图鉴演示服务已启动：http://0.0.0.0:${PORT}，H5_DIR=${H5_DIR}，模型=${MODEL}`)
})
