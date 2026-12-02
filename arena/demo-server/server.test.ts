import {EventEmitter} from 'node:events'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync} from 'node:fs'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>
type Usage = {day: string; totalTokens: number; dayTokens: number; calls: number; updatedAt: string}
const http = vi.hoisted(() => ({handler: undefined as Handler | undefined, listen: vi.fn()}))
vi.mock('node:http', () => ({
  createServer(handler: Handler) {
    http.handler = handler
    return {listen: http.listen}
  },
}))

let workDir: string
let usageFile: string
const fetchModel = vi.fn<typeof fetch>()
const today = () => new Date().toISOString().slice(0, 10)

function beginRequest(path = '/api/agent', headers = {}, peer = '127.0.0.1') {
  const req = Object.assign(new EventEmitter(), {
    url: path, method: path === '/api/agent' ? 'POST' : 'GET', headers, socket: {remoteAddress: peer},
  })
  const result = {status: 0, body: {} as Record<string, any>}
  const res = {
    writeHead(status: number) {
      result.status = status
    },
    end(body: string) {
      result.body = JSON.parse(body)
    },
  }
  const completed = http.handler!(req as unknown as IncomingMessage, res as unknown as ServerResponse).then(() => result)
  return {
    completed,
    finish(body: unknown = {request: '今晚四人吃什么？'}) {
      req.emit('data', Buffer.from(JSON.stringify(body)))
      req.emit('end')
      return completed
    },
  }
}

function savedUsage(): Usage {
  return JSON.parse(readFileSync(usageFile, 'utf8'))
}

function seedUsage(totalTokens: number, dayTokens: number) {
  writeFileSync(usageFile, JSON.stringify({
    day: today(), totalTokens, dayTokens, calls: 4, updatedAt: new Date().toISOString(),
  }))
}

function modelReply(usage?: Record<string, unknown>, withTool = false): Response {
  const tool_calls = withTool
    ? [{id: 'profile', type: 'function', function: {name: 'get_family_profile', arguments: '{}'}}]
    : undefined
  return Response.json({choices: [{message: {content: '晚餐建议', tool_calls}}], usage})
}

function assertPrepaid(init: RequestInit | undefined, alreadyPaid = 0): number {
  expect(init?.redirect).toBe('error')
  const body = String(init?.body)
  const sent = JSON.parse(body)
  expect(sent.tools.length).toBeGreaterThan(0)
  expect(sent.max_tokens).toBe(900)
  const reserved = savedUsage().totalTokens - alreadyPaid
  expect(reserved).toBeGreaterThanOrEqual(Buffer.byteLength(body, 'utf8') + sent.max_tokens)
  return reserved
}

beforeEach(() => {
  vi.resetModules()
  http.listen.mockClear()
  workDir = mkdtempSync(join(tmpdir(), 'cooking-atlas-demo-budget-'))
  usageFile = join(workDir, 'usage.json')
  vi.stubEnv('USAGE_FILE', usageFile)
  vi.stubEnv('AGENT_DATA_DIR', fileURLToPath(new URL('../agent/data', import.meta.url)))
  vi.stubEnv('DASHSCOPE_API_KEY', 'offline-test-key')
  vi.stubEnv('OPENAI_BASE_URL', 'https://model.invalid/v1')
  vi.stubEnv('ARENA_CONTAINER_NETWORK', '0')
  vi.stubEnv('TRUST_LOOPBACK_PROXY', '0')
  vi.stubEnv('MAX_TOTAL_TOKENS', '200000')
  vi.stubEnv('MAX_DAILY_TOKENS', '80000')
  vi.stubEnv('MAX_TOKENS_PER_CALL', '900')
  vi.stubEnv('RESERVE_TOKENS_PER_RUN', '20000')
  vi.stubEnv('RATE_LIMIT_PER_MINUTE', '20')
  vi.stubEnv('RATE_LIMIT_PER_DAY', '20')
  fetchModel.mockReset()
  vi.stubGlobal('fetch', fetchModel)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  for (const path of [usageFile, usageFile + '.tmp']) {
    if (existsSync(path) && statSync(path).isDirectory()) rmdirSync(path)
    else rmSync(path, {force: true})
  }
  rmdirSync(workDir)
})

describe('演示服务模型用量闸门', () => {
  it('读取并校验请求后只允许一个运行，发出 HTTP 前账本已有预扣', async () => {
    await import('./server')
    expect(http.listen).toHaveBeenCalledWith(expect.any(Number), '127.0.0.1', expect.any(Function))
    let completeModel!: (response: Response) => void
    const modelResponse = new Promise<Response>(resolve => { completeModel = resolve })
    fetchModel.mockImplementationOnce((_url, init) => {
      assertPrepaid(init)
      return modelResponse
    })

    const slowBody = beginRequest()
    const active = beginRequest().finish()
    await vi.waitFor(() => expect(fetchModel).toHaveBeenCalledTimes(1))
    expect((await beginRequest('/api/health').completed).body.usage.active).toBe(true)
    expect(await beginRequest().finish(null)).toMatchObject({status: 400, body: {error: 'INVALID_BODY'}})
    expect(await slowBody.finish()).toMatchObject({status: 429, body: {error: 'DEMO_BUSY'}})
    completeModel(modelReply({prompt_tokens: 100, completion_tokens: 17, total_tokens: 117}))
    expect((await active).status).toBe(200)
    expect(savedUsage()).toMatchObject({totalTokens: 117, dayTokens: 117, calls: 1})
    expect((await beginRequest('/api/health').completed).body.usage.active).toBe(false)
    expect(fetchModel).toHaveBeenCalledTimes(1)
  })

  it('重试再次写入预扣，错误与缺失 usage 都保留全额', async () => {
    await import('./server')
    let firstReserved = 0
    let secondReserved = 0
    fetchModel.mockImplementationOnce(async (_url, init) => {
      firstReserved = assertPrepaid(init)
      return new Response('busy', {status: 503, headers: {'retry-after': '0.001'}})
    }).mockImplementationOnce(async (_url, init) => {
      secondReserved = assertPrepaid(init, firstReserved)
      return modelReply()
    })
    expect((await beginRequest().finish()).status).toBe(200)
    expect(fetchModel).toHaveBeenCalledTimes(2)
    expect(firstReserved).toBe(secondReserved)
    expect(savedUsage()).toMatchObject({
      totalTokens: firstReserved + secondReserved, dayTokens: firstReserved + secondReserved, calls: 1,
    })
  })

  it.each(['daily', 'total'])('逐次预扣受 %s 额度约束，重启后保留扣款', async limit => {
    await import('./server')
    let firstReserved = 0
    fetchModel.mockImplementationOnce(async (_url, init) => {
      firstReserved = assertPrepaid(init)
      return modelReply({total_tokens: 10})
    })
    expect((await beginRequest().finish()).status).toBe(200)

    const ceiling = limit === 'daily' ? 80_000 : 200_000
    const used = ceiling - firstReserved
    vi.stubEnv('RESERVE_TOKENS_PER_RUN', '1000')
    seedUsage(used, limit === 'daily' ? used : 100)
    vi.resetModules()
    await import('./server')
    fetchModel.mockClear()
    fetchModel.mockImplementationOnce(async (_url, init) => {
      assertPrepaid(init, used)
      return new Response('busy', {status: 503, headers: {'retry-after': '0.001'}})
    })

    const denied = {status: 429, body: {error: 'DEMO_BUDGET_EXHAUSTED'}}
    expect(await beginRequest().finish()).toMatchObject(denied)
    expect(savedUsage().totalTokens).toBe(ceiling)
    expect(savedUsage().calls).toBe(5)
    vi.resetModules()
    await import('./server')
    expect(await beginRequest().finish()).toMatchObject(denied)
    expect(fetchModel).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['MAX_DAILY_TOKENS', '250', 'dayLimit'],
    ['MAX_TOTAL_TOKENS', '0', 'totalLimit'],
  ])('尊重显式低额度或停用配置 %s', async (setting, limit, field) => {
    vi.stubEnv(setting, limit)
    await import('./server')
    expect((await beginRequest('/api/health').completed).body.usage[field]).toBe(Number(limit))
    expect(await beginRequest().finish()).toMatchObject({status: 429, body: {error: 'DEMO_BUDGET_EXHAUSTED'}})
    expect(fetchModel).not.toHaveBeenCalled()
    expect(existsSync(usageFile)).toBe(false)
  })

  it('跨 UTC 日期的尝试按发出日结算，下一次预扣新一日', async () => {
    vi.useFakeTimers({toFake: ['Date']})
    vi.setSystemTime(new Date('2026-12-02T23:59:59.000Z'))
    seedUsage(12_000, 2_000)
    await import('./server')
    fetchModel.mockImplementationOnce(async (_url, init) => {
      const reserved = assertPrepaid(init, 12_000)
      vi.setSystemTime(new Date('2026-12-03T00:00:01.000Z'))
      const health = await beginRequest('/api/health').completed
      expect(health.body.usage).toMatchObject({totalTokens: 12_000 + reserved, dayTokens: 0, active: true})
      expect(savedUsage()).toMatchObject({day: '2026-12-02', dayTokens: 2_000 + reserved})
      return modelReply({total_tokens: 80}, true)
    }).mockImplementationOnce(async (_url, init) => {
      const reserved = assertPrepaid(init, 12_080)
      expect(savedUsage()).toMatchObject({day: '2026-12-03', dayTokens: reserved})
      return modelReply({prompt_tokens: 47, completion_tokens: 3})
    })
    expect((await beginRequest().finish()).status).toBe(200)
    expect(fetchModel).toHaveBeenCalledTimes(2)
    expect(savedUsage()).toMatchObject({day: '2026-12-03', totalTokens: 12_130, dayTokens: 50, calls: 5})
  })

  it.each(['reserve', 'settlement'])('写入失败期间停止新增模型尝试（%s）', async stage => {
    await import('./server')
    let reserved = 0
    if (stage === 'reserve') mkdirSync(usageFile + '.tmp')
    fetchModel.mockImplementationOnce(async (_url, init) => {
      reserved = assertPrepaid(init)
      mkdirSync(usageFile + '.tmp')
      return modelReply({total_tokens: 10})
    })
    const unavailable = {status: 503, body: {error: 'DEMO_USAGE_UNAVAILABLE'}}
    expect(await beginRequest().finish()).toMatchObject(unavailable)
    rmdirSync(usageFile + '.tmp')
    expect(await beginRequest().finish()).toMatchObject(unavailable)
    expect(await beginRequest('/api/health').completed).toMatchObject(unavailable)
    if (stage === 'settlement') {
      expect(savedUsage().totalTokens).toBe(reserved)
      expect(fetchModel).toHaveBeenCalledTimes(1)
    } else {
      expect(fetchModel).not.toHaveBeenCalled()
    }
  })

  it('损坏的历史账本不能作为空账本继续运行', async () => {
    writeFileSync(usageFile, JSON.stringify({totalTokens: -1}))
    await import('./server')
    expect(await beginRequest().finish()).toMatchObject({status: 503, body: {error: 'DEMO_USAGE_UNAVAILABLE'}})
    expect(fetchModel).not.toHaveBeenCalled()
    expect(readFileSync(usageFile, 'utf8')).toBe('{"totalTokens":-1}')
  })

  it('只使用已启用的回环代理提供的合法地址进行计数', async () => {
    vi.stubEnv('TRUST_LOOPBACK_PROXY', '1')
    vi.stubEnv('RATE_LIMIT_PER_MINUTE', '1')
    await import('./server')
    fetchModel.mockImplementation(async () => modelReply({total_tokens: 10}))
    const send = (realIp: string, forwarded: string, peer = '127.0.0.2') => beginRequest('/api/agent', {
      'x-real-ip': realIp, 'x-forwarded-for': forwarded,
    }, peer).finish()
    expect((await send('192.0.2.1', '198.51.100.1')).status).toBe(200)
    expect(await send('192.0.2.1', '198.51.100.2')).toMatchObject({status: 429, body: {error: 'RATE_LIMITED'}})
    expect((await send('192.0.2.2', '198.51.100.2')).status).toBe(200)
    expect((await send('192.0.2.3', '198.51.100.3', '203.0.113.1')).status).toBe(200)
    expect(await send('192.0.2.4', '198.51.100.4', '203.0.113.1')).toMatchObject({status: 429, body: {error: 'RATE_LIMITED'}})
    expect((await send('192.0.2.5', '', '127.0.0.1')).status).toBe(200)
    expect(await send('192.0.2.6', '', '127.0.0.1')).toMatchObject({status: 429, body: {error: 'RATE_LIMITED'}})
    expect(fetchModel).toHaveBeenCalledTimes(4)
  })

  it('过敏对象不清时向页面返回澄清原因，过长需求整体退回', async () => {
    await import('./server')
    expect(await beginRequest().finish({request: '孩子对某种食材过敏，请安排晚餐。'})).toMatchObject({
      status: 422, body: {error: 'AGENT_NEEDS_CLARIFICATION', detail: expect.stringContaining('食材')},
    })
    expect(await beginRequest().finish({request: '菜'.repeat(500) + '鸡蛋过敏'})).toMatchObject({
      status: 400, body: {error: 'REQUEST_TOO_LONG'},
    })
    expect(fetchModel).not.toHaveBeenCalled()
  })

  it('家庭点菜传给智能体，只保留当前图鉴中的 ID', async () => {
    await import('./server')
    fetchModel.mockImplementation(async () => modelReply({total_tokens: 10}))
    const response = await beginRequest().finish({
      request: '今晚四人吃什么？',
      data: {
        recipes: [{id: 'local-dish', title: '番茄汤'}],
        pendingRequests: [
          {memberName: '小明', recipeIds: ['local-dish', 'local-dish']},
          {memberName: '失效点菜人', recipeIds: ['deleted-dish']},
        ],
      },
    })
    expect(response.status).toBe(200)
    const prompt = JSON.parse(String(fetchModel.mock.calls[0][1]?.body)).messages.find((m: {role: string}) => m.role === 'user').content
    expect(prompt.match(/小明想吃番茄汤/g)).toHaveLength(1)
    expect(prompt).not.toContain('失效点菜人')
  })
})
