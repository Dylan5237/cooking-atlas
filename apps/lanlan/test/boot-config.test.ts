// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as NodeSqlite from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { State } from '../contract'
import { buildApp } from '../server/app'
import { setExpectedMemberId } from '../src/lib/api'
import { AppProvider, useApp } from '../src/state/AppContext'

const nodeRequire = createRequire(import.meta.url)
const { DatabaseSync } = nodeRequire('node:sqlite') as typeof NodeSqlite

type App = ReturnType<typeof useApp>
let currentApp: App | null = null

function Probe() {
  currentApp = useApp()
  return null
}

const mounted: Root[] = []
const cleanups: Array<() => Promise<void> | void> = []

async function openServer(options: { setupCode?: string; singleRestaurant?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'lanlan-boot-'))
  const dbPath = join(dir, 'lanlan.sqlite')
  const app = await buildApp({ dbPath, ...options })
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  cleanups.push(async () => {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { app, origin, dbPath }
}

async function createChef(app: FastifyInstance, setupCode?: string) {
  const payload: Record<string, unknown> = {
    action: 'create',
    username: 'boot_chef',
    password: 'password123',
  }
  if (setupCode) payload.setupCode = setupCode
  const res = await app.inject({
    method: 'POST',
    url: '/lanlan-api/auth',
    payload,
    headers: { 'content-type': 'application/json', 'x-lanlan': '1' },
  })
  expect(res.statusCode).toBe(200)
  const raw = res.headers['set-cookie']
  const line = Array.isArray(raw) ? raw[0] : raw
  return { cookie: String(line).split(';')[0], state: res.json() as State }
}

async function waitForBoot(target: App['bootStatus']) {
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    if (currentApp && currentApp.bootStatus === target) return currentApp
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
    })
  }
  throw new Error(
    `boot status ${currentApp?.bootStatus} did not reach ${target}: ${currentApp?.bootError}`,
  )
}

async function mountBoot(
  origin: string,
  options: {
    cookie?: string
    transform?: (url: string, res: Response) => Promise<Response> | Response
  } = {},
) {
  const requests: string[] = []
  const realFetch = globalThis.fetch.bind(globalThis)
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = raw.startsWith('/') ? origin + raw : raw
    requests.push(new URL(url).pathname)
    const headers: Record<string, string> = { ...(init?.headers as Record<string, string> | undefined) }
    if (options.cookie) headers.Cookie = options.cookie
    // jsdom 的 AbortSignal 与 Node fetch 跨 realm，测试中不带取消信号。
    const { signal: _signal, ...rest } = init ?? {}
    const res = await realFetch(url, { ...rest, headers })
    return options.transform ? options.transform(url, res) : res
  })
  vi.stubGlobal('fetch', fetchMock)
  setExpectedMemberId(null)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  currentApp = null
  await act(async () => {
    root.render(createElement(AppProvider, null, createElement(Probe)))
  })
  const app = await waitForBoot('unauthenticated')
  return { requests, app }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.localStorage.clear()
  window.sessionStorage.clear()
})

afterEach(async () => {
  for (const root of mounted.splice(0)) {
    await act(async () => root.unmount())
  }
  document.body.innerHTML = ''
  currentApp = null
  setExpectedMemberId(null)
  while (cleanups.length > 0) {
    await Promise.resolve(cleanups.pop()!())
  }
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

test('真实 HTTP：单店已开时首次匿名启动只发一次 state，401 配置直接进入欢迎页并隐藏开店', async () => {
  const { app: server, origin } = await openServer({
    setupCode: 'OPEN-BOOT-NEW',
    singleRestaurant: true,
  })
  await createChef(server, 'OPEN-BOOT-NEW')

  const { requests, app } = await mountBoot(origin)

  expect(requests).toEqual(['/lanlan-api/state'])
  expect(app.bootStatus).toBe('unauthenticated')
  expect(app.state).toBeNull()
  expect(app.setupRequired).toBe(true)
  expect(app.registrationClosed).toBe(true)
})

test('真实 HTTP：旧版 401 无 config 时回退 GET config 后进入欢迎页', async () => {
  const { app: server, origin } = await openServer({
    setupCode: 'OPEN-BOOT-OLD',
    singleRestaurant: true,
  })
  await createChef(server, 'OPEN-BOOT-OLD')

  const { requests, app } = await mountBoot(origin, {
    transform: async (url, res) => {
      if (url.endsWith('/lanlan-api/state') && res.status === 401) {
        const body = (await res.json()) as { error: string; message: string }
        return new Response(JSON.stringify({ error: body.error, message: body.message }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      }
      return res
    },
  })

  expect(requests).toEqual(['/lanlan-api/state', '/lanlan-api/config'])
  expect(app.bootStatus).toBe('unauthenticated')
  expect(app.setupRequired).toBe(true)
  expect(app.registrationClosed).toBe(true)
})

test('真实 HTTP：401 附带字段类型不对的 config 时忽略并回退 GET config', async () => {
  const { app: server, origin } = await openServer({
    setupCode: 'OPEN-BOOT-BAD',
    singleRestaurant: true,
  })
  await createChef(server, 'OPEN-BOOT-BAD')

  const { requests, app } = await mountBoot(origin, {
    transform: async (url, res) => {
      if (url.endsWith('/lanlan-api/state') && res.status === 401) {
        const body = (await res.json()) as { error: string; message: string }
        return new Response(
          JSON.stringify({
            error: body.error,
            message: body.message,
            config: { setupRequired: 'yes', registrationClosed: 1 },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        )
      }
      return res
    },
  })

  expect(requests).toEqual(['/lanlan-api/state', '/lanlan-api/config'])
  expect(app.bootStatus).toBe('unauthenticated')
  expect(app.setupRequired).toBe(true)
  expect(app.registrationClosed).toBe(true)
})

test('真实 HTTP：会话失效的过期 Cookie 首开仍只发一次 state 并进入欢迎页', async () => {
  const { app: server, origin, dbPath } = await openServer({ setupCode: 'OPEN-BOOT-EXP' })
  const chef = await createChef(server, 'OPEN-BOOT-EXP')
  const token = chef.cookie.slice('lanlan_session='.length)
  const tokenHash = createHash('sha256').update(token).digest('hex')
  const db = new DatabaseSync(dbPath)
  db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(Date.now() - 1000, tokenHash)
  db.close()

  const { requests, app } = await mountBoot(origin, { cookie: chef.cookie })

  expect(requests).toEqual(['/lanlan-api/state'])
  expect(app.bootStatus).toBe('unauthenticated')
  expect(app.setupRequired).toBe(true)
  expect(app.registrationClosed).toBe(false)
})
