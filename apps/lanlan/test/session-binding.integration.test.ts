import { randomBytes, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as NodeSqlite from 'node:sqlite'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { State } from '../contract'
import { buildApp } from '../server/app'
import {
  authenticate,
  callAi,
  exportRestaurantJson,
  fetchRevision,
  fetchState,
  getConfig,
  logout,
  sendCommand,
  setExpectedMemberId,
  uploadPhoto,
} from '../src/lib/api'

const nodeRequire = createRequire(import.meta.url)
const { DatabaseSync } = nodeRequire('node:sqlite') as typeof NodeSqlite

type RequestOptions = {
  method?: string
  body?: BodyInit
  json?: unknown
  headers?: Record<string, string>
}

/** 同一浏览器的多个标签共享一份 Cookie；每个标签只通过 X-Lanlan-Member 声明自己装入的成员。 */
function createSharedBrowser(origin: string) {
  let cookie = ''
  async function request(path: string, options: RequestOptions = {}) {
    const headers: Record<string, string> = {
      Origin: origin,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(options.headers ?? {}),
    }
    let body = options.body
    if (options.json !== undefined) {
      headers['X-Lanlan'] = '1'
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(options.json)
    }
    const res = await fetch(`${origin}/lanlan-api/${path}`, {
      method: options.method ?? (body === undefined ? 'GET' : 'POST'),
      headers,
      body,
    })
    const setCookies =
      typeof (res.headers as { getSetCookie?: () => string[] }).getSetCookie === 'function'
        ? (res.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
        : [res.headers.get('set-cookie')].filter((value): value is string => Boolean(value))
    for (const raw of setCookies) {
      cookie = /Max-Age=0/i.test(raw) ? '' : raw.split(';')[0]
    }
    return res
  }
  return {
    request,
    get: (path: string, headers?: Record<string, string>) => request(path, { headers }),
    postJson: (path: string, payload: unknown, headers?: Record<string, string>) =>
      request(path, { json: payload, headers }),
    getCookie: () => cookie,
  }
}

const account = () => ({
  username: 'bind_' + randomBytes(5).toString('hex'),
  password: randomBytes(18).toString('base64url'),
})

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  setExpectedMemberId(null)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()!
    await Promise.resolve(cleanup())
  }
})

async function openRealApp() {
  const dir = await mkdtemp(join(tmpdir(), 'lanlan-bind-'))
  const dbPath = join(dir, 'lanlan.sqlite')
  const app = await buildApp({ dbPath, secureCookie: false })
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  cleanups.push(async () => {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { app, origin, dbPath }
}

describe('跨标签换号：真实服务端与共享 Cookie', () => {
  it('同 revision 不同身份时旧页面被 401 拒绝，不得改 B 餐厅、发 AI、上图、导出或登出；重新登录后恢复', async () => {
    const { origin, dbPath } = await openRealApp()
    const browser = createSharedBrowser(origin)
    const chefA = account()
    const chefB = account()

    const createdA = await browser.postJson('auth', { action: 'create', ...chefA, name: 'A主厨' })
    expect(createdA.status).toBe(200)
    const stateA = (await createdA.json()) as State

    // 旧页面首次装入 state 时不带期望成员头，浏览器图片标签同理。
    const firstLoad = await browser.get('state')
    expect(firstLoad.status).toBe(200)
    expect(((await firstLoad.json()) as State).id).toBe(stateA.id)

    // 另一标签退出并登录 B：共享 Cookie 变为 B，B 餐厅与 A 同为 revision 0。
    const createdB = await browser.postJson('auth', { action: 'create', ...chefB, name: 'B主厨' })
    expect(createdB.status).toBe(200)
    const stateB = (await createdB.json()) as State
    expect(stateB.revision).toBe(stateA.revision)
    expect(stateB.id).not.toBe(stateA.id)
    expect(stateB.me.id).not.toBe(stateA.me.id)

    const headerA = { 'X-Lanlan-Member': stateA.me.id }
    const headerB = { 'X-Lanlan-Member': stateB.me.id }

    // B 自己的页面带自己的成员头正常。
    const bOwn = await browser.get('state', headerB)
    expect(bOwn.status).toBe(200)
    expect(((await bOwn.json()) as State).me.id).toBe(stateB.me.id)

    // 旧页面轮询：rev 相同也不得放行；不带头才会按 Cookie 看到 B（证明头是拦截点）。
    const stalePoll = await browser.get('revision', headerA)
    expect(stalePoll.status).toBe(401)
    expect(((await stalePoll.json()) as { error: string }).error).toBe('SESSION_CHANGED')
    const barePoll = await browser.get('revision')
    expect(barePoll.status).toBe(200)
    expect(((await barePoll.json()) as { revision: number }).revision).toBe(stateB.revision)

    const staleState = await browser.get('state', headerA)
    expect(staleState.status).toBe(401)
    const staleBody = (await staleState.json()) as Record<string, unknown>
    expect(staleBody.error).toBe('SESSION_CHANGED')
    expect(staleBody.id).toBeUndefined()

    const staleCommand = await browser.postJson(
      'command',
      {
        requestId: randomUUID(),
        revision: stateB.revision,
        command: { type: 'addDish', dish: { title: '旧页面越权菜' } },
      },
      headerA,
    )
    expect(staleCommand.status).toBe(401)
    expect(((await staleCommand.json()) as { error: string }).error).toBe('SESSION_CHANGED')

    const staleAi = await browser.postJson(
      'ai',
      { task: 'recommend', text: '随便来点', consent: false },
      headerA,
    )
    expect(staleAi.status).toBe(401)
    const staleAiBody = (await staleAi.json()) as Record<string, unknown>
    expect(staleAiBody.error).toBe('SESSION_CHANGED')
    expect(staleAiBody.source).toBeUndefined()

    const jpeg = await sharp({
      create: { width: 24, height: 16, channels: 3, background: { r: 20, g: 40, b: 60 } },
    })
      .jpeg()
      .toBuffer()
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), 'old.jpg')
    const stalePhoto = await browser.request('photo', {
      method: 'POST',
      body: form,
      headers: { 'X-Lanlan': '1', ...headerA },
    })
    expect(stalePhoto.status).toBe(401)

    const staleExport = await browser.get('export', headerA)
    expect(staleExport.status).toBe(401)
    expect(((await staleExport.json()) as { error: string }).error).toBe('SESSION_CHANGED')

    const staleLogout = await browser.postJson('logout', {}, headerA)
    expect(staleLogout.status).toBe(401)
    expect(staleLogout.headers.get('set-cookie')).toBeNull()

    // B 的会话未被旧页面退出，餐厅也未被旧请求修改；照片与幂等记录均无写入。
    const bAfter = await browser.get('state', headerB)
    expect(bAfter.status).toBe(200)
    const bStateAfter = (await bAfter.json()) as State
    expect(bStateAfter.me.id).toBe(stateB.me.id)
    expect(bStateAfter.revision).toBe(0)
    expect(bStateAfter.dishes).toEqual([])
    expect(browser.getCookie()).toContain('lanlan_session=')

    const db = new DatabaseSync(dbPath)
    try {
      const photos = db.prepare('SELECT COUNT(*) AS n FROM photos').get() as { n: number }
      expect(photos.n).toBe(0)
      const idempotency = db
        .prepare('SELECT COUNT(*) AS n FROM idempotency WHERE restaurant_id = ?')
        .get(stateB.id) as { n: number }
      expect(idempotency.n).toBe(0)
    } finally {
      db.close()
    }

    // B 自己仍可正常写入。
    const bCommand = await browser.postJson(
      'command',
      {
        requestId: randomUUID(),
        revision: bStateAfter.revision,
        command: { type: 'addDish', dish: { title: 'B自己的菜' } },
      },
      headerB,
    )
    expect(bCommand.status).toBe(200)
    const bStateWritten = (await bCommand.json()) as State
    expect(bStateWritten.dishes.map(d => d.title)).toEqual(['B自己的菜'])
    expect(bStateWritten.revision).toBe(1)

    // 恢复：旧页面清空后重新登录 A（认证请求不带旧成员头），装入 A 身份后继续读写。
    const reloginA = await browser.postJson('auth', { action: 'login', ...chefA })
    expect(reloginA.status).toBe(200)
    const stateANew = (await reloginA.json()) as State
    expect(stateANew.id).toBe(stateA.id)
    expect(stateANew.me.id).toBe(stateA.me.id)
    expect(stateANew.revision).toBe(0)
    expect(stateANew.dishes).toEqual([])

    const recoveredPoll = await browser.get('revision', headerA)
    expect(recoveredPoll.status).toBe(200)
    expect(((await recoveredPoll.json()) as { revision: number }).revision).toBe(0)

    const recoveredCommand = await browser.postJson(
      'command',
      {
        requestId: randomUUID(),
        revision: stateANew.revision,
        command: { type: 'addDish', dish: { title: 'A恢复后的菜' } },
      },
      headerA,
    )
    expect(recoveredCommand.status).toBe(200)
    const aStateWritten = (await recoveredCommand.json()) as State
    expect(aStateWritten.id).toBe(stateA.id)
    expect(aStateWritten.dishes.map(d => d.title)).toEqual(['A恢复后的菜'])

    // A 的新 Cookie 下携带 B 的成员头同样被拒绝，头不能提升或切换权限。
    const swapped = await browser.get('state', headerB)
    expect(swapped.status).toBe(401)

    const reloginB = await browser.postJson('auth', { action: 'login', ...chefB })
    expect(reloginB.status).toBe(200)
    const stateBNew = (await reloginB.json()) as State
    expect(stateBNew.dishes.map(d => d.title)).toEqual(['B自己的菜'])
    expect(stateBNew.revision).toBe(1)
  })
})

describe('前端 API 层期望成员头', () => {
  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  const stateFixture = (memberId = 'm1'): State => ({
    id: 'r1',
    name: '兰兰餐厅',
    hours: '',
    pantry: [],
    members: [],
    dishes: [],
    meals: [],
    wishes: [],
    favorites: {},
    me: { id: memberId, role: 'chef', name: '森几', avatar: null },
    revision: 1,
    invite: null,
    ai: { text: false, vision: false },
  })

  function installFetchMock() {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input)
      if (url === '/lanlan-api/photo') return jsonResponse({ id: 'ph_1' })
      if (url === '/lanlan-api/export') return jsonResponse({ format: 'lanlan-export' })
      if (url === '/lanlan-api/config') return jsonResponse({ setupRequired: false })
      if (url === '/lanlan-api/auth') return jsonResponse(stateFixture())
      if (url === '/lanlan-api/ai') return jsonResponse({ source: 'local', message: 'ok' })
      if (url === '/lanlan-api/logout') return jsonResponse({ ok: true })
      if (url === '/lanlan-api/revision') return jsonResponse({ revision: 1 })
      return jsonResponse(stateFixture())
    })
    vi.stubGlobal('fetch', fetchMock)
    const headersOfLastCall = () => {
      const init = fetchMock.mock.calls.at(-1)?.[1] as RequestInit | undefined
      return new Headers(init?.headers)
    }
    return { fetchMock, headersOfLastCall }
  }

  it('装入 state 后后续读写与退出均携带当前成员头；认证与配置不带；清空后恢复原行为', async () => {
    const { headersOfLastCall } = installFetchMock()
    setExpectedMemberId('m1')

    await fetchState()
    expect(headersOfLastCall().get('X-Lanlan-Member')).toBe('m1')

    await fetchRevision()
    expect(headersOfLastCall().get('X-Lanlan-Member')).toBe('m1')

    await sendCommand({ requestId: 'req-1', revision: 1, command: { type: 'profile', name: '森几', avatar: null } })
    expect(headersOfLastCall().get('X-Lanlan-Member')).toBe('m1')
    expect(headersOfLastCall().get('X-Lanlan')).toBe('1')

    await callAi({ task: 'recommend', text: '清淡', consent: false })
    expect(headersOfLastCall().get('X-Lanlan-Member')).toBe('m1')

    const file = new File([new Uint8Array([1, 2, 3])], 'photo.jpg', { type: 'image/jpeg' })
    await uploadPhoto(file)
    expect(headersOfLastCall().get('X-Lanlan-Member')).toBe('m1')

    await logout()
    expect(headersOfLastCall().get('X-Lanlan-Member')).toBe('m1')

    vi.useFakeTimers()
    try {
      const anchor = { href: '', download: '', click: vi.fn(), remove: vi.fn() }
      vi.stubGlobal('document', {
        createElement: vi.fn(() => anchor),
        body: { appendChild: vi.fn() },
      })
      await exportRestaurantJson('lanlan')
      expect(headersOfLastCall().get('X-Lanlan-Member')).toBe('m1')
      vi.advanceTimersByTime(1000)
    } finally {
      vi.useRealTimers()
    }

    await authenticate({ action: 'login', username: 'chef_a', password: 'password123' })
    expect(headersOfLastCall().get('X-Lanlan-Member')).toBeNull()

    await getConfig()
    expect(headersOfLastCall().get('X-Lanlan-Member')).toBeNull()

    setExpectedMemberId('m2')
    await fetchRevision()
    expect(headersOfLastCall().get('X-Lanlan-Member')).toBe('m2')

    setExpectedMemberId(null)
    await fetchState()
    expect(headersOfLastCall().get('X-Lanlan-Member')).toBeNull()
    await logout()
    expect(headersOfLastCall().get('X-Lanlan-Member')).toBeNull()
  })
})

describe('前端 API 层与真实服务端：轮询 401 后恢复', () => {
  function installSharedCookieFetch(origin: string) {
    const realFetch = globalThis.fetch.bind(globalThis)
    let cookie = ''
    const sharedFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' && input.startsWith('/') ? origin + input : String(input)
      const headers = new Headers(init?.headers)
      if (cookie) headers.set('Cookie', cookie)
      headers.set('Origin', origin)
      const res = await realFetch(url, { ...init, headers })
      const setCookies =
        typeof (res.headers as { getSetCookie?: () => string[] }).getSetCookie === 'function'
          ? (res.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
          : [res.headers.get('set-cookie')].filter((value): value is string => Boolean(value))
      for (const raw of setCookies) {
        cookie = /Max-Age=0/i.test(raw) ? '' : raw.split(';')[0]
      }
      return res
    }
    vi.stubGlobal('fetch', sharedFetch)
    return { getCookie: () => cookie }
  }

  it('旧页面轮询/命令/AI/退出被 401 拒绝且不影响 B，重新登录后恢复读写', async () => {
    const { origin } = await openRealApp()
    const { getCookie } = installSharedCookieFetch(origin)
    const chefA = account()
    const chefB = account()

    // 旧页面首次装入 A（无期望成员头），随后绑定 A。
    const stateA0 = await authenticate({ action: 'create', ...chefA, name: 'A主厨' })
    const stateA = await fetchState()
    expect(stateA.id).toBe(stateA0.id)
    setExpectedMemberId(stateA.me.id)

    // 另一标签登录 B，共享 Cookie 切到 B；两餐厅同为 revision 0。
    const stateB = await authenticate({ action: 'create', ...chefB, name: 'B主厨' })
    expect(stateB.id).not.toBe(stateA.id)
    expect(stateB.revision).toBe(stateA.revision)

    // 旧页面轮询、状态、命令、AI、退出都通过 API 层带 A 成员头，被真实服务端一致 401。
    await expect(fetchRevision()).rejects.toMatchObject({ status: 401, code: 'SESSION_CHANGED' })
    await expect(fetchState()).rejects.toMatchObject({ status: 401, code: 'SESSION_CHANGED' })
    await expect(
      sendCommand({
        requestId: randomUUID(),
        revision: stateB.revision,
        command: { type: 'addDish', dish: { title: '旧页面越权菜' } },
      }),
    ).rejects.toMatchObject({ status: 401, code: 'SESSION_CHANGED' })
    await expect(callAi({ task: 'recommend', text: '随便来点', consent: false })).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_CHANGED',
    })
    await expect(logout()).rejects.toMatchObject({ status: 401, code: 'SESSION_CHANGED' })
    expect(getCookie()).toContain('lanlan_session=')

    // 401 后旧页面清空本地绑定：Cookie 仍是 B 且会话未被旧退出删掉，B 餐厅无写入。
    setExpectedMemberId(null)
    const bStill = await fetchState()
    expect(bStill.id).toBe(stateB.id)
    expect(bStill.me.id).toBe(stateB.me.id)
    expect(bStill.revision).toBe(stateB.revision)
    expect(bStill.dishes).toEqual([])

    // 恢复：旧页面重新登录 A，认证请求不带旧成员头；装入新 state 后再绑定 A。
    const reloginA = await authenticate({ action: 'login', ...chefA })
    expect(reloginA.id).toBe(stateA.id)
    setExpectedMemberId(reloginA.me.id)
    const { revision } = await fetchRevision()
    expect(revision).toBe(reloginA.revision)
    const recovered = await fetchState()
    expect(recovered.me.id).toBe(stateA.me.id)
    const written = await sendCommand({
      requestId: randomUUID(),
      revision: recovered.revision,
      command: { type: 'addDish', dish: { title: 'A恢复后的菜' } },
    })
    expect(written.id).toBe(stateA.id)
    expect(written.dishes.map(d => d.title)).toEqual(['A恢复后的菜'])

    // B 的餐厅仍保持空且 revision 未变。
    const stateBFinal = await authenticate({ action: 'login', ...chefB })
    expect(stateBFinal.id).toBe(stateB.id)
    expect(stateBFinal.revision).toBe(stateB.revision)
    expect(stateBFinal.dishes).toEqual([])
  })
})
