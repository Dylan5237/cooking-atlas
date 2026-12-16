// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Meal, Mutation, ShoppingItem, State } from '../contract'
import { setExpectedMemberId } from '../src/lib/api'
import { AppProvider, useApp } from '../src/state/AppContext'

const chef = { id: 'chef', role: 'chef' as const, name: '森几', avatar: null }
const taster = { id: 'taster', role: 'taster' as const, name: '晓兰', avatar: null }

function confirmedMeal(overrides: Partial<Meal> = {}): Meal {
  return {
    id: 'meal-1',
    date: '2026-12-16',
    slot: 'dinner',
    by: 'taster',
    note: '',
    requestedIds: ['dish-1'],
    dishIds: ['dish-1'],
    reply: '',
    status: 'confirmed',
    version: 1,
    createdAt: '2026-12-16T10:00:00Z',
    updatedAt: '2026-12-16T10:00:00Z',
    completedAt: null,
    snapshots: [],
    memories: [],
    shopping: [
      { id: 'item-1', name: '鸡蛋', displayQuantity: '2 个', status: 'needed', dishIds: ['dish-1'] },
      { id: 'item-2', name: '番茄', displayQuantity: '1 个', status: 'needed', dishIds: ['dish-1'] },
    ],
    ...overrides,
  }
}

function makeState(overrides: Partial<State> = {}): State {
  return {
    id: 'rest-1',
    name: '兰兰餐厅',
    hours: '',
    pantry: [],
    members: [chef, taster],
    dishes: [],
    meals: [confirmedMeal()],
    wishes: [],
    favorites: {},
    me: chef,
    revision: 1,
    invite: null,
    ai: { text: true, vision: true },
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null),
    },
    json: async () => body,
  } as unknown as Response
}

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(res => {
    resolve = res
  })
  return { promise, resolve }
}

type World = {
  state: State
  revision: number
  calls: string[]
  mutations: Mutation[]
  revisionGate: (() => Promise<Response> | Response) | null
  stateGate: (() => Promise<Response> | Response) | null
  authState: State | null
  authFailure: { status: number; body: unknown } | null
}

function applyCommand(world: World, mutation: Mutation): State {
  const next = structuredClone(world.state)
  const command = mutation.command
  if (command.type === 'shop') {
    const meal = next.meals.find(entry => entry.id === command.id)
    const item = meal?.shopping.find(entry => entry.id === command.itemId)
    if (!meal || !item) throw new Error('missing shop target')
    item.status = command.status
    meal.version += 1
  } else if (command.type === 'extra') {
    const meal = next.meals.find(entry => entry.id === command.id)
    if (!meal) throw new Error('missing extra meal')
    meal.shopping.push({
      id: `extra-${next.revision}`,
      name: command.name,
      displayQuantity: '待核对',
      status: 'needed',
      dishIds: [],
    })
    meal.version += 1
  } else if (command.type === 'profile') {
    next.me = { ...next.me, name: command.name, avatar: command.avatar }
  } else {
    throw new Error(`unsupported command ${command.type}`)
  }
  next.revision = world.state.revision + 1
  world.state = next
  world.revision = next.revision
  return next
}

function makeWorld(initial: State): World {
  const world: World = {
    state: initial,
    revision: initial.revision,
    calls: [],
    mutations: [],
    revisionGate: null,
    stateGate: null,
    authState: null,
    authFailure: null,
  }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const path = raw.split('/lanlan-api/')[1]?.split('?')[0] ?? raw
    const method = init?.method ?? 'GET'
    if (method === 'GET' && path === 'state') {
      world.calls.push('state')
      const gate = world.stateGate
      world.stateGate = null
      return gate ? gate() : jsonResponse(world.state)
    }
    if (method === 'GET' && path === 'revision') {
      world.calls.push('revision')
      const gate = world.revisionGate
      world.revisionGate = null
      return gate ? gate() : jsonResponse({ revision: world.revision })
    }
    if (method === 'POST' && path === 'command') {
      const mutation = JSON.parse(String(init?.body ?? '{}')) as Mutation
      world.calls.push(`command:${mutation.command.type}`)
      world.mutations.push(mutation)
      return jsonResponse(applyCommand(world, mutation))
    }
    if (method === 'POST' && path === 'auth') {
      world.calls.push('auth')
      if (world.authFailure) return jsonResponse(world.authFailure.body, world.authFailure.status)
      const next = world.authState
      if (!next) return jsonResponse({ error: 'INVALID', message: '账号或口令不正确' }, 401)
      world.state = next
      world.revision = next.revision
      return jsonResponse(next)
    }
    if (method === 'POST' && path === 'logout') {
      world.calls.push('logout')
      return jsonResponse({ ok: true })
    }
    if (method === 'GET' && path === 'config') {
      world.calls.push('config')
      return jsonResponse({ setupRequired: false, registrationClosed: true })
    }
    throw new Error(`unexpected request ${method} ${raw}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return world
}

function publishExternal(world: World, mutate: (state: State) => void) {
  const next = structuredClone(world.state)
  mutate(next)
  next.revision = world.state.revision + 1
  world.state = next
  world.revision = next.revision
}

type App = ReturnType<typeof useApp>
let currentApp: App | null = null
const mounted: Root[] = []

function Probe() {
  currentApp = useApp()
  return null
}

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 0; i < 12; i += 1) await Promise.resolve()
  })
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
    for (let i = 0; i < 12; i += 1) await Promise.resolve()
  })
}

function setVisibility(value: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value })
}

async function mountApp(initial: State) {
  const world = makeWorld(initial)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  currentApp = null
  await act(async () => {
    root.render(
      <AppProvider>
        <Probe />
      </AppProvider>,
    )
  })
  await flush()
  const app = () => {
    if (!currentApp) throw new Error('AppProvider 尚未挂载')
    return currentApp
  }
  expect(app().bootStatus).toBe('ready')
  return { world, root, app }
}

async function sendShop(
  app: () => App,
  itemId: string,
  status: ShoppingItem['status'],
) {
  await act(async () => {
    const state = app().state!
    const meal = state.meals[0]
    const outcome = await app().executeCommand(
      { type: 'shop', id: meal.id, version: meal.version, itemId, status },
      { lockKey: `shop:${itemId}`, silentError: true },
    )
    expect(outcome.ok).toBe(true)
  })
}

async function sendExtra(app: () => App, name: string) {
  await act(async () => {
    const state = app().state!
    const meal = state.meals[0]
    const outcome = await app().executeCommand(
      { type: 'extra', id: meal.id, version: meal.version, name },
      { lockKey: `extra:${meal.id}`, silentError: true },
    )
    expect(outcome.ok).toBe(true)
  })
}

async function sendProfile(app: () => App, name: string) {
  await act(async () => {
    const outcome = await app().executeCommand(
      { type: 'profile', name, avatar: null },
      { silentError: true },
    )
    expect(outcome.ok).toBe(true)
  })
}

async function dispatchVisibility(value: 'visible' | 'hidden') {
  setVisibility(value)
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await flush()
}

async function dispatchNetwork(type: 'online' | 'offline') {
  await act(async () => {
    window.dispatchEvent(new Event(type))
  })
  await flush()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setVisibility('visible')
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
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setVisibility('visible')
  window.localStorage.clear()
  window.sessionStorage.clear()
})

test('成功采购变更后约 0.9 秒只做一次 revision 核对，连续勾选合并并拉到对方新数据', async () => {
  const { world, app } = await mountApp(makeState({ revision: 1 }))
  expect(app().state?.revision).toBe(1)
  world.calls.length = 0

  await sendShop(app, 'item-1', 'have')
  expect(world.calls).toEqual(['command:shop'])
  world.calls.length = 0
  await advance(500)
  expect(world.calls).toEqual([])

  await sendShop(app, 'item-2', 'have')
  world.calls.length = 0
  await advance(700)
  expect(world.calls).toEqual([])

  publishExternal(world, state => {
    const meal = state.meals[0]
    meal.version += 1
    meal.shopping.find(item => item.id === 'item-1')!.status = 'purchased'
  })
  await advance(200)

  expect(world.calls).toEqual(['revision', 'state'])
  expect(app().state?.revision).toBe(4)
  expect(app().state?.meals[0].shopping.find(item => item.id === 'item-1')?.status).toBe('purchased')
})

test('手动添加采购项同样触发短核对，普通资料命令不会额外核对', async () => {
  const { world, app } = await mountApp(makeState({ revision: 1 }))
  world.calls.length = 0

  await sendProfile(app, '森几新名')
  expect(world.calls).toEqual(['command:profile'])
  await advance(2000)
  expect(world.calls).toEqual(['command:profile'])

  await sendExtra(app, '小葱')
  expect(world.calls).toEqual(['command:profile', 'command:extra'])
  world.calls.length = 0
  await advance(899)
  expect(world.calls).toEqual([])
  await advance(1)
  expect(world.calls).toEqual(['revision'])
  expect(app().state?.meals[0].shopping.some(item => item.name === '小葱')).toBe(true)
})

test('保留 5 秒空闲轮询与回前台/恢复联网同步，隐藏和离线期间不额外追读', async () => {
  const { world, app } = await mountApp(makeState({ revision: 1 }))
  world.calls.length = 0

  await advance(4999)
  expect(world.calls).toEqual([])
  await advance(1)
  expect(world.calls).toEqual(['revision'])

  world.calls.length = 0
  await dispatchVisibility('hidden')
  await advance(10000)
  expect(world.calls).toEqual([])

  await dispatchVisibility('visible')
  expect(world.calls).toEqual(['revision'])

  world.calls.length = 0
  await sendShop(app, 'item-1', 'have')
  world.calls.length = 0
  await dispatchNetwork('offline')
  expect(app().isOnline).toBe(false)
  await advance(3000)
  expect(world.calls).toEqual([])

  publishExternal(world, state => {
    const meal = state.meals[0]
    meal.version += 1
    meal.note = '对方备注'
  })
  await dispatchNetwork('online')
  expect(app().isOnline).toBe(true)
  expect(world.calls).toEqual(['state'])
  expect(app().state?.revision).toBe(3)
  expect(app().state?.meals[0].note).toBe('对方备注')

  world.calls.length = 0
  await advance(2000)
  expect(world.calls).toEqual(['revision'])
})

test('慢网下短核对、5 秒轮询与回前台合并为单次 revision 请求，到达后同步新版本', async () => {
  const { world, app } = await mountApp(makeState({ revision: 1 }))
  world.calls.length = 0
  await sendShop(app, 'item-1', 'have')
  world.calls.length = 0

  const gate = deferred<Response>()
  world.revisionGate = () => gate.promise
  await advance(900)
  expect(world.calls).toEqual(['revision'])

  await advance(4100)
  expect(world.calls).toEqual(['revision'])
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await flush()
  expect(world.calls).toEqual(['revision'])

  await sendShop(app, 'item-2', 'have')
  await advance(900)
  expect(world.calls.filter(call => call === 'revision')).toHaveLength(1)
  expect(world.calls.filter(call => call === 'state')).toHaveLength(0)

  publishExternal(world, state => {
    const meal = state.meals[0]
    meal.version += 1
    meal.shopping.find(item => item.id === 'item-1')!.status = 'purchased'
  })
  await act(async () => {
    gate.resolve(jsonResponse({ revision: 4 }))
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 0; i < 16; i += 1) await Promise.resolve()
  })

  expect(app().state?.revision).toBe(4)
  expect(app().state?.meals[0].shopping.find(item => item.id === 'item-1')?.status).toBe('purchased')
  expect(world.calls.filter(call => call === 'revision')).toHaveLength(1)
  expect(world.calls.filter(call => call === 'state')).toHaveLength(1)
})

test('切换账号后旧会话迟到的 revision 结果不追读也不覆盖新身份，新会话轮询继续', async () => {
  const { world, app } = await mountApp(makeState({ revision: 1 }))
  world.calls.length = 0
  await sendShop(app, 'item-1', 'have')
  world.calls.length = 0

  const gate = deferred<Response>()
  world.revisionGate = () => gate.promise
  await advance(900)
  expect(world.calls).toEqual(['revision'])

  const switched = makeState({ revision: 1, me: taster })
  world.authState = switched
  await act(async () => {
    await app().loginOrJoin({ action: 'login', username: 'taster', password: 'password123' })
  })
  expect(app().state?.me?.id).toBe('taster')
  expect(app().state?.revision).toBe(1)
  world.calls.length = 0

  await act(async () => {
    gate.resolve(jsonResponse({ revision: 99 }))
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 0; i < 12; i += 1) await Promise.resolve()
  })
  expect(world.calls).toEqual([])
  expect(app().state?.me?.id).toBe('taster')
  expect(app().state?.revision).toBe(1)

  publishExternal(world, state => {
    const meal = state.meals[0]
    meal.version += 1
    meal.note = '新身份的变化'
  })
  await advance(4100)
  expect(world.calls).toEqual(['revision', 'state'])
  expect(app().state?.me?.id).toBe('taster')
  expect(app().state?.revision).toBe(2)
  expect(app().state?.meals[0].note).toBe('新身份的变化')
})

test('短核对遇 401 按原逻辑退回未登录并停止后续轮询', async () => {
  const { world, app } = await mountApp(makeState({ revision: 1 }))
  world.calls.length = 0
  await sendShop(app, 'item-1', 'have')
  world.calls.length = 0

  world.revisionGate = () =>
    jsonResponse({ error: 'UNAUTHORIZED', message: '登录状态已失效' }, 401)
  await advance(900)
  await flush()

  expect(app().bootStatus).toBe('unauthenticated')
  expect(app().state).toBeNull()
  expect(app().authNotice).toBe('会话已过期，请重新登录')

  world.calls.length = 0
  await advance(10000)
  expect(world.calls).toEqual([])
})

test('旧 revision 或跨身份回读都不能覆盖当前较新状态', async () => {
  const { world, app } = await mountApp(makeState({ revision: 5 }))
  world.calls.length = 0

  world.revision = 6
  world.stateGate = () =>
    jsonResponse(
      makeState({
        revision: 4,
        meals: [
          confirmedMeal({
            version: 2,
            shopping: [
              { id: 'item-1', name: '鸡蛋', displayQuantity: '2 个', status: 'purchased', dishIds: ['dish-1'] },
              { id: 'item-2', name: '番茄', displayQuantity: '1 个', status: 'needed', dishIds: ['dish-1'] },
            ],
          }),
        ],
      }),
    )
  await advance(5000)
  expect(world.calls).toEqual(['revision', 'state'])
  expect(app().state?.revision).toBe(5)
  expect(app().state?.meals[0].shopping.find(item => item.id === 'item-1')?.status).toBe('needed')

  world.calls.length = 0
  world.revision = 7
  world.stateGate = () =>
    jsonResponse(
      makeState({
        revision: 7,
        me: taster,
        meals: [
          confirmedMeal({
            version: 2,
            shopping: [
              { id: 'item-1', name: '鸡蛋', displayQuantity: '2 个', status: 'have', dishIds: ['dish-1'] },
              { id: 'item-2', name: '番茄', displayQuantity: '1 个', status: 'needed', dishIds: ['dish-1'] },
            ],
          }),
        ],
      }),
    )
  await advance(5000)
  expect(world.calls).toEqual(['revision', 'state'])
  expect(app().state?.me?.id).toBe('chef')
  expect(app().state?.revision).toBe(5)
  expect(app().state?.meals[0].shopping.find(item => item.id === 'item-1')?.status).toBe('needed')
})

test('隐藏期间才返回的 revision 结果不立刻追读，回到前台后再同步', async () => {
  const { world, app } = await mountApp(makeState({ revision: 1 }))
  world.calls.length = 0
  await sendShop(app, 'item-1', 'have')
  world.calls.length = 0

  const gate = deferred<Response>()
  world.revisionGate = () => gate.promise
  await advance(900)
  expect(world.calls).toEqual(['revision'])

  await dispatchVisibility('hidden')
  publishExternal(world, state => {
    const meal = state.meals[0]
    meal.version += 1
    meal.note = '隐藏期间对方更新'
  })
  await act(async () => {
    gate.resolve(jsonResponse({ revision: 3 }))
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 0; i < 12; i += 1) await Promise.resolve()
  })
  expect(world.calls).toEqual(['revision'])
  expect(app().state?.revision).toBe(2)
  expect(app().state?.meals[0].note).toBe('')

  await dispatchVisibility('visible')
  expect(world.calls).toEqual(['revision', 'revision', 'state'])
  expect(app().state?.revision).toBe(3)
  expect(app().state?.meals[0].note).toBe('隐藏期间对方更新')
})

test('卸载时清除待执行的短核对和空闲轮询', async () => {
  const { world, root, app } = await mountApp(makeState({ revision: 1 }))
  world.calls.length = 0
  await sendShop(app, 'item-1', 'have')
  expect(world.calls).toEqual(['command:shop'])

  await act(async () => root.unmount())
  world.calls.length = 0
  await advance(10000)
  expect(world.calls).toEqual([])
})

type BootRequest = { path: string; memberHeader: string | null }

async function bootWithFetch(
  handler: (path: string, request: BootRequest) => Promise<Response> | Response,
) {
  const requests: BootRequest[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const path = raw.split('/lanlan-api/')[1]?.split('?')[0] ?? raw
    const rawHeaders = (init?.headers ?? {}) as Record<string, string>
    const request: BootRequest = {
      path,
      memberHeader: rawHeaders['X-Lanlan-Member'] ?? rawHeaders['x-lanlan-member'] ?? null,
    }
    requests.push(request)
    return handler(path, request)
  })
  vi.stubGlobal('fetch', fetchMock)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  currentApp = null
  await act(async () => {
    root.render(
      <AppProvider>
        <Probe />
      </AppProvider>,
    )
  })
  await flush()
  const app = () => {
    if (!currentApp) throw new Error('AppProvider 尚未挂载')
    return currentApp
  }
  return { requests, calls: requests.map(request => request.path), app, root }
}

test('首次匿名启动 401 随附公开配置时只发一次请求，直接进入欢迎页', async () => {
  const { requests, calls, app } = await bootWithFetch(path => {
    if (path === 'state') {
      return jsonResponse(
        {
          error: 'UNAUTHENTICATED',
          message: '请先登录',
          config: { setupRequired: true, registrationClosed: true },
        },
        401,
      )
    }
    throw new Error(`unexpected ${path}`)
  })

  expect(calls).toEqual(['state'])
  expect(requests[0].memberHeader).toBeNull()
  expect(app().bootStatus).toBe('unauthenticated')
  expect(app().state).toBeNull()
  expect(app().setupRequired).toBe(true)
  expect(app().registrationClosed).toBe(true)
})

test('旧版 401 没有公开配置时仍回退 GET config', async () => {
  const { calls, app } = await bootWithFetch(path => {
    if (path === 'state') {
      return jsonResponse({ error: 'UNAUTHENTICATED', message: '请先登录' }, 401)
    }
    if (path === 'config') {
      return jsonResponse({ setupRequired: true, registrationClosed: true })
    }
    throw new Error(`unexpected ${path}`)
  })

  expect(calls).toEqual(['state', 'config'])
  expect(app().bootStatus).toBe('unauthenticated')
  expect(app().setupRequired).toBe(true)
  expect(app().registrationClosed).toBe(true)
})

test('401 随附公开配置字段类型不对时忽略并回退 GET config', async () => {
  const invalidConfigs: unknown[] = [
    { setupRequired: 'true' },
    { setupRequired: true, registrationClosed: 'yes' },
    'invalid',
    null,
    [],
  ]
  for (const config of invalidConfigs) {
    const { calls, app, root } = await bootWithFetch(path => {
      if (path === 'state') {
        return jsonResponse({ error: 'UNAUTHENTICATED', message: '请先登录', config }, 401)
      }
      if (path === 'config') {
        return jsonResponse({ setupRequired: false, registrationClosed: true })
      }
      throw new Error(`unexpected ${path}`)
    })
    expect(calls).toEqual(['state', 'config'])
    expect(app().bootStatus).toBe('unauthenticated')
    expect(app().setupRequired).toBe(false)
    expect(app().registrationClosed).toBe(true)
    mounted.pop()
    await act(async () => root.unmount())
  }
})

test('携带期望成员的 401 即使附带配置也不走快捷路径，仍回退 GET config', async () => {
  setExpectedMemberId('stale-member')
  const { requests, calls, app } = await bootWithFetch(path => {
    if (path === 'state') {
      return jsonResponse(
        {
          error: 'SESSION_CHANGED',
          message: '登录身份已变化，请重新登录',
          config: { setupRequired: false, registrationClosed: false },
        },
        401,
      )
    }
    if (path === 'config') {
      return jsonResponse({ setupRequired: true, registrationClosed: true })
    }
    throw new Error(`unexpected ${path}`)
  })

  expect(requests[0].memberHeader).toBe('stale-member')
  expect(calls).toEqual(['state', 'config'])
  expect(app().bootStatus).toBe('unauthenticated')
  expect(app().setupRequired).toBe(true)
  expect(app().registrationClosed).toBe(true)
})

test('普通启动错误保持 error 页且不额外请求 config', async () => {
  const { calls, app } = await bootWithFetch(path => {
    if (path === 'state') {
      return jsonResponse({ error: 'INTERNAL_ERROR', message: '服务器暂时无法处理请求，请稍后重试' }, 500)
    }
    throw new Error(`unexpected ${path}`)
  })

  expect(calls).toEqual(['state'])
  expect(app().bootStatus).toBe('error')
  expect(app().bootError).toBe('服务器暂时无法处理请求，请稍后重试')
})

test('已登录会话失效遇 401 仍按原逻辑刷新 GET config，不使用 401 附带配置', async () => {
  const { world, app } = await mountApp(makeState({ revision: 1 }))
  world.calls.length = 0
  world.revisionGate = () =>
    jsonResponse(
      {
        error: 'UNAUTHORIZED',
        message: '登录状态已失效',
        config: { setupRequired: true, registrationClosed: false },
      },
      401,
    )
  expect(app().setupRequired).toBe(false)
  expect(app().registrationClosed).toBe(false)

  await advance(5000)
  await flush()

  expect(world.calls).toEqual(['revision', 'config'])
  expect(app().bootStatus).toBe('unauthenticated')
  expect(app().state).toBeNull()
  expect(app().authNotice).toBe('会话已过期，请重新登录')
  expect(app().setupRequired).toBe(false)
  expect(app().registrationClosed).toBe(true)
})

test('退出后仍刷新公开配置，不依赖启动快捷路径', async () => {
  const { world, app } = await mountApp(makeState({ revision: 1 }))
  world.calls.length = 0
  await act(async () => {
    await app().signOut()
  })
  await flush()

  expect(world.calls).toEqual(['logout', 'config'])
  expect(app().bootStatus).toBe('unauthenticated')
  expect(app().setupRequired).toBe(false)
  expect(app().registrationClosed).toBe(true)
})

test('开店失败仍刷新公开配置，不依赖启动快捷路径', async () => {
  const { world, app } = await mountApp(makeState({ revision: 1 }))
  world.calls.length = 0
  world.authFailure = {
    status: 409,
    body: {
      error: 'REGISTRATION_CLOSED',
      message: '本站仅开放一家餐厅，已有餐厅开张，无法再新建。请使用已有账号登录，或凭主厨分享的邀请码入座。',
    },
  }
  expect(app().registrationClosed).toBe(false)

  await act(async () => {
    await expect(
      app().loginOrJoin({ action: 'create', username: 'new_chef', password: 'password123' }),
    ).rejects.toMatchObject({ status: 409, code: 'REGISTRATION_CLOSED' })
  })
  await flush()

  expect(world.calls).toEqual(['auth', 'config'])
  expect(app().registrationClosed).toBe(true)
  expect(app().bootStatus).toBe('ready')
})
