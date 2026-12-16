import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Command, Meal, State } from '../contract'
import { detectStateChanges } from '../src/lib/domainView'
import {
  AI_API_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
  authenticate,
  buildCommandMutation,
  callAi,
  fetchState,
  getConfig,
  isCurrentSession,
  photoUrl,
  shouldRunCommandRetry,
  type SessionToken,
} from '../src/lib/api'
import {
  clearIdentityStorage,
  decideScopedDraftWrite,
  emptyDraftWriteGuard,
  readScopedJson,
  removeScopedKey,
  scopedStorageKey,
  storageIdentityOf,
  writeScopedJson,
  type DraftWriteGuard,
} from '../src/lib/storage'
import { shouldAcceptSyncedState, sessionIdentityKey } from '../src/state/AppContext'
import {
  parseStoredDishDraft,
  resolveEditDraftBaseVersion,
  serializeStoredDishDraft,
  type DishFormState,
  type StoredDishDraft,
} from '../src/components/DishEditorDrawer'

describe('双人餐单提示', () => {
  const meal: Meal = {
    id: 'older', date: '2026-07-11', slot: 'dinner', by: 'm2', note: '', requestedIds: ['d'],
    dishIds: ['d'], reply: '', status: 'accepted', version: 2, createdAt: '', updatedAt: '',
    completedAt: null, snapshots: [], shopping: [], memories: [],
  }
  const current = stateFixture({ meals: [meal] })
  const confirmed: Meal = { ...meal, status: 'confirmed', version: 3 }

  test('新单与其他餐单的改动同时到达，查看指向新单', () => {
    const requested: Meal = { ...meal, id: 'incoming', date: '2026-07-12', status: 'requested' }
    const notice = detectStateChanges(current, stateFixture({ meals: [confirmed, requested] }))
    expect(notice).toMatchObject({ route: '/tonight', mealId: requested.id })
    expect(notice?.text).toContain('点好了晚餐')
    expect(detectStateChanges(current, stateFixture({ meals: [confirmed] }))?.mealId).toBe(meal.id)
  })

  test('一次刷新间已撤回的点单不提醒接单，纯换菜不宣称有留言', () => {
    const cancelled: Meal = { ...meal, id: 'withdrawn', status: 'cancelled' }
    expect(detectStateChanges(current, stateFixture({ meals: [meal, cancelled] }))).toBeNull()
    const adjusted = { ...meal, dishIds: ['d2'], version: 3 }
    expect(detectStateChanges(current, stateFixture({ meals: [adjusted] })))
      .toEqual({ text: '主厨调整了菜单', route: '/tonight', mealId: meal.id })
  })
})

class MemoryStorage implements Storage {
  private readonly data = new Map<string, string>()
  get length() {
    return this.data.size
  }
  clear() {
    this.data.clear()
  }
  getItem(key: string) {
    return this.data.has(key) ? this.data.get(key)! : null
  }
  key(index: number) {
    return Array.from(this.data.keys())[index] ?? null
  }
  removeItem(key: string) {
    this.data.delete(key)
  }
  setItem(key: string, value: string) {
    this.data.set(key, String(value))
  }
}

function installWindowStorage() {
  const localStorage = new MemoryStorage()
  const sessionStorage = new MemoryStorage()
  ;(globalThis as unknown as { window: unknown }).window = { localStorage, sessionStorage }
  return { localStorage, sessionStorage }
}

function stateFixture(overrides: Partial<State> & { memberId?: string } = {}): State {
  const { memberId = 'm1', ...rest } = overrides
  return {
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
    ...rest,
  }
}

function formFixture(title = '番茄滑蛋'): DishFormState {
  return {
    title,
    category: '素菜',
    photo: null,
    description: '',
    minutesText: '10',
    servingsText: '2',
    signature: false,
    ingredients: [
      { key: 'row-1', name: '鸡蛋', quantityText: '2', unit: '个', note: '' },
    ],
    steps: ['打蛋', '翻炒'],
  }
}

function draftFixture(overrides: Partial<StoredDishDraft> = {}): StoredDishDraft {
  return {
    form: formFixture(),
    aiText: '',
    aiPhoto: null,
    baseVersion: 3,
    ...overrides,
  }
}

describe('本机存储身份隔离', () => {
  let storage: MemoryStorage

  beforeEach(() => {
    storage = installWindowStorage().localStorage
  })

  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window
  })

  test('托盘与草稿按餐厅+成员分键，历史全局键不参与读取', () => {
    const a = storageIdentityOf(stateFixture())
    const b = storageIdentityOf(stateFixture({ id: 'r2' }))
    const c = storageIdentityOf(stateFixture({ memberId: 'm2' }))

    expect(scopedStorageKey(a, 'tray')).not.toBe(scopedStorageKey(b, 'tray'))
    expect(scopedStorageKey(a, 'tray')).not.toBe(scopedStorageKey(c, 'tray'))

    storage.setItem('lanlan:tray:v1', JSON.stringify({ dishIds: ['legacy-dish'] }))
    storage.setItem('lanlan:draft:dish:create', JSON.stringify({ form: formFixture('旧全局草稿') }))

    expect(readScopedJson(a, 'tray', null)).toBeNull()
    expect(readScopedJson(a, 'draft:dish:create', null)).toBeNull()

    writeScopedJson(a, 'tray', { dishIds: ['dish-a'] })
    writeScopedJson(c, 'tray', { dishIds: ['dish-c'] })
    expect(readScopedJson(a, 'tray', null)).toEqual({ dishIds: ['dish-a'] })
    expect(readScopedJson(c, 'tray', null)).toEqual({ dishIds: ['dish-c'] })
    expect(readScopedJson(b, 'tray', null)).toBeNull()
    // 旧全局键保持原样，不会被当成任何身份的数据
    expect(storage.getItem('lanlan:tray:v1')).toContain('legacy-dish')
  })

  test('退出只清理当前身份的个人记录，保留其他成员与未归属历史键', () => {
    const a = storageIdentityOf(stateFixture())
    const c = storageIdentityOf(stateFixture({ memberId: 'm2' }))
    writeScopedJson(a, 'tray', { dishIds: ['dish-a'] })
    writeScopedJson(a, 'draft:dish:create', draftFixture())
    writeScopedJson(c, 'tray', { dishIds: ['dish-c'] })
    writeScopedJson(c, 'draft:dish:edit:d1', draftFixture())
    storage.setItem('lanlan:tray:v1', 'legacy')
    removeScopedKey(a, 'draft:dish:create')
    window.sessionStorage.setItem(scopedStorageKey(a, 'adjust:meal1'), '我的修改')
    window.sessionStorage.setItem(scopedStorageKey(c, 'journal:all'), '对方的位置')

    clearIdentityStorage(a)

    expect(readScopedJson(a, 'tray', null)).toBeNull()
    expect(readScopedJson(a, 'draft:dish:create', null)).toBeNull()
    expect(readScopedJson(c, 'tray', null)).toEqual({ dishIds: ['dish-c'] })
    expect(readScopedJson(c, 'draft:dish:edit:d1', null)).not.toBeNull()
    expect(storage.getItem('lanlan:tray:v1')).toBe('legacy')
    expect(window.sessionStorage.getItem(scopedStorageKey(a, 'adjust:meal1'))).toBeNull()
    expect(window.sessionStorage.getItem(scopedStorageKey(c, 'journal:all'))).toBe('对方的位置')
  })
})

describe('草稿恢复与未编辑不落盘', () => {
  test('打开抽屉未编辑不写；编辑只写一次；下一次打开水合帧不写', () => {
    const key = scopedStorageKey(storageIdentityOf(stateFixture()), 'draft:dish:create')
    const initial = serializeStoredDishDraft(draftFixture())
    let guard: DraftWriteGuard = {
      loadedKey: key,
      loadedSerialized: initial,
      pendingKey: key,
      pendingSerialized: initial,
    }

    // 同一提交里仍带着旧表单的帧：水合未完成，跳过
    const stale = decideScopedDraftWrite(guard, key, serializeStoredDishDraft(draftFixture({ form: formFixture('旧表单') })))
    expect(stale.write).toBe(false)
    guard = stale.guard

    // 水合完成后的首帧：与载入内容一致，不写
    const hydrated = decideScopedDraftWrite(guard, key, initial)
    expect(hydrated.write).toBe(false)
    guard = hydrated.guard
    expect(guard.pendingKey).toBeNull()

    // 再次渲染相同内容仍不写
    expect(decideScopedDraftWrite(guard, key, initial).write).toBe(false)

    // 用户编辑后才写
    const edited = serializeStoredDishDraft(draftFixture({ form: formFixture('番茄滑蛋（改）') }))
    const wrote = decideScopedDraftWrite(guard, key, edited)
    expect(wrote.write).toBe(true)
    guard = wrote.guard

    // 同一编辑内容不会重复写
    expect(decideScopedDraftWrite(guard, key, edited).write).toBe(false)

    // 切换到另一个身份的键：当前守卫不匹配，不写
    const otherKey = scopedStorageKey(storageIdentityOf(stateFixture({ memberId: 'm2' })), 'draft:dish:create')
    expect(decideScopedDraftWrite(guard, otherKey, edited).write).toBe(false)
    expect(decideScopedDraftWrite(emptyDraftWriteGuard(), key, edited).write).toBe(false)
    expect(decideScopedDraftWrite(guard, null, edited).write).toBe(false)
  })

  test('编辑草稿沿用开始编辑时的 baseVersion，不抬到服务端最新版本', () => {
    expect(resolveEditDraftBaseVersion(3, 5)).toBe(3)
    expect(resolveEditDraftBaseVersion(null, 5)).toBe(5)
    expect(resolveEditDraftBaseVersion(0, 5)).toBe(5)
    expect(resolveEditDraftBaseVersion(1.5, 5)).toBe(5)
  })

  test('损坏/缺少基线版本的草稿被拒绝，不恢复旧表单', () => {
    const valid = draftFixture({ baseVersion: 2 })
    expect(parseStoredDishDraft(valid)).toEqual(valid)
    expect(parseStoredDishDraft({ ...valid, baseVersion: null })).toEqual({ ...valid, baseVersion: null })
    expect(parseStoredDishDraft({ ...valid, baseVersion: undefined })).toBeNull()
    expect(parseStoredDishDraft({ ...valid, form: { ...valid.form, ingredients: 'broken' } })).toBeNull()
    expect(parseStoredDishDraft({ form: valid.form, aiText: '', aiPhoto: null })).toBeNull()
    expect(parseStoredDishDraft('not-an-object')).toBeNull()
  })
})

describe('迟到响应与同身份旧 revision', () => {
  test('旧 revision 不能覆盖新值，跨身份状态一律拒绝', () => {
    const current = stateFixture({ revision: 5 })
    expect(shouldAcceptSyncedState(current, stateFixture({ revision: 4 }))).toBe(false)
    expect(shouldAcceptSyncedState(current, stateFixture({ revision: 5 }))).toBe(true)
    expect(shouldAcceptSyncedState(current, stateFixture({ revision: 6 }))).toBe(true)
    expect(shouldAcceptSyncedState(current, stateFixture({ revision: 9, memberId: 'm2' }))).toBe(false)
    expect(shouldAcceptSyncedState(current, stateFixture({ revision: 9, id: 'r2' }))).toBe(false)
    expect(shouldAcceptSyncedState(null, current)).toBe(true)
  })

  test('登出/401/换号后会话 token 失效，迟到同步/401 不再生效', () => {
    const a = stateFixture()
    const sessionA: SessionToken = { epoch: 1, identityKey: sessionIdentityKey(a) }
    const live = { epoch: 1, identityKey: sessionIdentityKey(a) }
    expect(isCurrentSession(sessionA, live)).toBe(true)

    // 登出：epoch 递增且身份清空
    expect(isCurrentSession(sessionA, { epoch: 2, identityKey: null })).toBe(false)
    // 同一身份重新登录：新 epoch，旧迟到响应仍不能覆盖
    expect(isCurrentSession(sessionA, { epoch: 2, identityKey: sessionIdentityKey(a) })).toBe(false)
    // 换号登录：身份不同
    const b = stateFixture({ memberId: 'm2' })
    expect(isCurrentSession(sessionA, { epoch: 2, identityKey: sessionIdentityKey(b) })).toBe(false)
    expect(sessionIdentityKey(a)).not.toBe(sessionIdentityKey(b))
  })
})

describe('命令重试复用原始请求包', () => {
  test('重试保留原 requestId 与原 revision+command，不取当前修订', () => {
    const command: Command = { type: 'addDish', dish: { title: '番茄滑蛋' } }
    const mutation = buildCommandMutation('req-1', 4, command)
    // 客户端状态已前进到 revision 6，重试仍必须发送原包
    const retried = buildCommandMutation(mutation.requestId, mutation.revision, mutation.command)
    expect(retried).toEqual({ requestId: 'req-1', revision: 4, command })
    expect(JSON.stringify(retried)).toBe(JSON.stringify(mutation))
    expect(mutation.revision).not.toBe(6)
  })

  test('跨账号/登出/重新登录后旧重试回调不可重放', () => {
    const a = stateFixture()
    const command: Command = { type: 'profile', name: '新名字', avatar: null }
    const retry = {
      session: { epoch: 1, identityKey: sessionIdentityKey(a) },
      mutation: buildCommandMutation('req-retry', 2, command),
    }
    expect(shouldRunCommandRetry(retry, { epoch: 1, identityKey: sessionIdentityKey(a) })).toBe(true)
    expect(shouldRunCommandRetry(retry, { epoch: 2, identityKey: null })).toBe(false)
    expect(shouldRunCommandRetry(retry, { epoch: 2, identityKey: sessionIdentityKey(a) })).toBe(false)
    expect(
      shouldRunCommandRetry(retry, {
        epoch: 1,
        identityKey: sessionIdentityKey(stateFixture({ memberId: 'm2' })),
      }),
    ).toBe(false)
  })
})

describe('API 请求超时与取消', () => {
  const abortError = () => {
    const err = new Error('Aborted')
    err.name = 'AbortError'
    return err
  }

  function hangingFetch() {
    return vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal
          if (!signal) return
          if (signal.aborted) reject(abortError())
          else signal.addEventListener('abort', () => reject(abortError()), { once: true })
        }),
    )
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  test('普通 API 挂起在请求超时后失败，不无限等待', async () => {
    vi.stubGlobal('fetch', hangingFetch())
    const promise = fetchState()
    const assertion = expect(promise).rejects.toMatchObject({
      status: 0,
      code: 'TIMEOUT',
      message: '请求超时，请检查网络后重试',
    })
    let settled = false
    void promise.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await assertion
    expect(settled).toBe(true)
  })

  test('AI 请求使用更长的超时上限，仍会有限结束', async () => {
    vi.stubGlobal('fetch', hangingFetch())
    const promise = callAi({ task: 'draft', text: '番茄滑蛋', consent: false })
    const assertion = expect(promise).rejects.toMatchObject({ status: 0, code: 'TIMEOUT' })
    let settled = false
    void promise.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(AI_API_TIMEOUT_MS - REQUEST_TIMEOUT_MS - 1000)
    await assertion
    expect(settled).toBe(true)
  })

  test('调用方取消返回 ABORTED，而不是超时或网络错误', async () => {
    vi.stubGlobal('fetch', hangingFetch())
    const controller = new AbortController()
    const promise = callAi({ task: 'draft', text: '番茄滑蛋', consent: false }, controller.signal)
    const assertion = expect(promise).rejects.toMatchObject({ status: 0, code: 'ABORTED' })
    controller.abort()
    await assertion
  })

  test('网络失败映射为 NETWORK_ERROR，正常响应会清理超时计时器', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
    await expect(fetchState()).rejects.toMatchObject({ status: 0, code: 'NETWORK_ERROR' })

    const okFetch = vi.fn(
      () =>
        Promise.resolve(
          new Response(JSON.stringify(stateFixture({ revision: 7 })), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
    )
    vi.stubGlobal('fetch', okFetch)
    await expect(fetchState()).resolves.toMatchObject({ revision: 7 })
    // 若计时器未清理，推进时间后不应产生额外副作用/未处理拒绝
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1000)
    expect(okFetch).toHaveBeenCalledTimes(1)
  })
})

describe('API 前缀与单店错误展示', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('前端请求统一走 /lanlan-api，透传 registrationClosed 并展示 409 中文引导', async () => {
    const calls: string[] = []
    const closedMessage = '本站仅开放一家餐厅，已有餐厅开张，无法再新建。请使用已有账号登录，或凭主厨分享的邀请码入座。'
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      calls.push(url)
      if (url === '/lanlan-api/config') {
        return new Response(JSON.stringify({ setupRequired: true, registrationClosed: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url === '/lanlan-api/auth') {
        return new Response(JSON.stringify({ error: 'REGISTRATION_CLOSED', message: closedMessage }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url === '/lanlan-api/state') {
        return new Response(JSON.stringify(stateFixture()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error(`unexpected ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(getConfig()).resolves.toEqual({ setupRequired: true, registrationClosed: true })
    await expect(
      authenticate({ action: 'create', username: 'chef', password: 'password123' }),
    ).rejects.toMatchObject({ status: 409, code: 'REGISTRATION_CLOSED', message: closedMessage })
    await expect(fetchState()).resolves.toMatchObject({ id: 'r1' })
    expect(calls).toEqual(['/lanlan-api/config', '/lanlan-api/auth', '/lanlan-api/state'])
    expect(photoUrl('ph_1')).toBe('/lanlan-api/photo/ph_1')
    expect(photoUrl('ph_1', 'thumb')).toBe('/lanlan-api/photo/ph_1?size=thumb')
  })
})
