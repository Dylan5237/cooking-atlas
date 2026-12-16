// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { MemoryEditorDrawer } from '../src/components/MemoryEditorDrawer'
import { useApp, type CommandOutcome } from '../src/state/AppContext'
import { ApiError } from '../src/lib/api'
import type { Command, Meal, Memory, Person, State } from '../contract'

vi.mock('../src/state/AppContext', () => ({ useApp: vi.fn() }))

const meal: Meal = {
  id: 'dinner', date: '2026-12-16', slot: 'dinner', by: 'taster', note: '', reply: '',
  status: 'completed', version: 5, requestedIds: ['soup'], dishIds: ['soup', 'rice'],
  snapshots: [{ id: 'soup', title: '排骨汤', photo: null }, { id: 'rice', title: '米饭', photo: null }],
  shopping: [], memories: [], createdAt: '', updatedAt: '', completedAt: '2026-12-16T12:00:00Z',
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

test.each(['chef', 'taster'] as const)('%s 在同一页面打开、关闭、重开餐后记事并按菜保存', async role => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const me: Person = { id: role, role, name: role, avatar: null }
  const state: State = {
    id: 'home', me, name: '兰兰餐厅', hours: '', members: [me],
    pantry: [], dishes: [], meals: [meal], wishes: [], favorites: {}, revision: 12,
    invite: null, ai: { text: false, vision: false },
  }
  const executeCommand = vi.fn().mockResolvedValue({ ok: true, state })
  vi.mocked(useApp).mockReturnValue({
    state, executeCommand, isCommandBusy: () => false,
  } as unknown as ReturnType<typeof useApp>)

  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const render = (target: { mealId: string; dishId?: string } | null) =>
    act(async () => root.render(<MemoryEditorDrawer target={target} onClose={() => {}} />))
  try {
    // App 常驻挂载抽屉。必须从空 target 更新，同一组件实例才会触发 Hook 顺序回归。
    await render(null)
    expect(host.querySelector('[role=dialog]')).toBeNull()
    await render({ mealId: meal.id })
    expect(host.querySelector('[role=dialog]')?.textContent).toContain('排骨汤')
    await render(null)
    await render({ mealId: meal.id, dishId: 'rice' })
    expect(host.querySelector('input[type=file]')).not.toBeNull()
    const tab = (label: string) => [...host.querySelectorAll('button[aria-pressed]')]
      .find(el => el.textContent?.includes(label)) as HTMLButtonElement
    await act(async () => tab('排骨汤').click())
    // 同步到另一端的更新时，不应把正在写的菜又切回刚进来的那道。
    state.meals = [{ ...meal }]
    await render({ mealId: meal.id, dishId: 'rice' })
    expect(tab('排骨汤').getAttribute('aria-pressed')).toBe('true')
    await act(async () => tab('米饭').click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="4 分"]')!.click())
    const save = [...host.querySelectorAll('button')].find(el => el.textContent?.includes('保存这道'))
    expect(save).toBeDefined()
    await act(async () => save!.click())
    expect(executeCommand).toHaveBeenCalledTimes(1)
    expect(executeCommand.mock.calls[0][0]).toMatchObject({
      type: 'memory', id: meal.id, version: meal.version, dishId: 'rice', rating: 4,
    })
    await render(null)
    expect(document.body.style.overflow).toBe('')
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

const chef: Person = { id: 'chef', role: 'chef', name: '森几', avatar: null }
const taster: Person = { id: 'taster', role: 'taster', name: '晓兰', avatar: null }
const draftKey = 'lanlan:v2:home:chef:draft:memory:dinner'

function memoryEntry(overrides: Partial<Memory> & Pick<Memory, 'by' | 'dishId'>): Memory {
  return {
    note: '',
    rating: null,
    again: false,
    photo: null,
    updatedAt: '2026-12-16T13:00:00Z',
    ...overrides,
  }
}

function completedMeal(overrides: Partial<Meal> = {}): Meal {
  return {
    id: 'dinner',
    date: '2026-12-16',
    slot: 'dinner',
    by: 'taster',
    note: '',
    reply: '',
    status: 'completed',
    version: 5,
    requestedIds: ['soup'],
    dishIds: ['soup', 'rice'],
    snapshots: [
      { id: 'soup', title: '排骨汤', photo: null },
      { id: 'rice', title: '米饭', photo: null },
    ],
    shopping: [],
    memories: [],
    createdAt: '',
    updatedAt: '',
    completedAt: '2026-12-16T12:00:00Z',
    ...overrides,
  }
}

function appState(mealOverrides: Partial<Meal> = {}, overrides: Partial<State> = {}): State {
  return {
    id: 'home',
    me: chef,
    name: '兰兰餐厅',
    hours: '',
    members: [chef, taster],
    pantry: [],
    dishes: [],
    meals: [completedMeal(mealOverrides)],
    wishes: [],
    favorites: {},
    revision: 12,
    invite: null,
    ai: { text: false, vision: false },
    ...overrides,
  }
}

function conflictOutcome(
  code: string,
  latestState?: State,
  message = '数据已更新，请先同步最新内容再试',
): CommandOutcome {
  return {
    ok: false,
    conflict: true,
    error: new ApiError(409, code, message),
    latestState,
  }
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find(el => el.textContent?.includes(text))
  if (!found) throw new Error(`missing button: ${text}`)
  return found as HTMLButtonElement
}

async function openMemoryDrawer(
  state: State,
  executeCommand: unknown,
  target: { mealId: string; dishId?: string } = { mealId: state.meals[0].id },
  helperOptions: { trackBusy?: boolean; onClose?: () => void } = {},
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const original = executeCommand as (
    command: Command,
    options?: unknown,
  ) => Promise<CommandOutcome>
  let currentState = state
  let setBusyKey: ((key: string | null) => void) | null = null
  const syncedExecute = async (command: Command, options?: unknown) => {
    const lockKey =
      (options as { lockKey?: string } | undefined)?.lockKey ?? command.type
    if (helperOptions.trackBusy) setBusyKey?.(lockKey)
    try {
      const outcome = await original(command, options)
      if (outcome.ok) {
        currentState = outcome.state
      } else if (
        outcome.conflict &&
        outcome.latestState &&
        outcome.latestState.id === currentState.id &&
        outcome.latestState.me.id === currentState.me.id
      ) {
        currentState = outcome.latestState
      }
      return outcome
    } finally {
      if (helperOptions.trackBusy) setBusyKey?.(null)
    }
  }
  vi.mocked(useApp).mockImplementation(() => {
    const [busyKey, setBusy] = useState<string | null>(null)
    setBusyKey = setBusy
    return {
      state: currentState,
      executeCommand: syncedExecute,
      isCommandBusy: (key: string) => (helperOptions.trackBusy ? busyKey === key : false),
      openLightbox: vi.fn(),
    } as unknown as ReturnType<typeof useApp>
  })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const render = (nextTarget: { mealId: string; dishId?: string } | null) =>
    act(async () =>
      root.render(
        <MemoryEditorDrawer target={nextTarget} onClose={helperOptions.onClose ?? (() => {})} />,
      ),
    )
  await render(null)
  await render(target)
  return {
    host,
    cleanup: async () => {
      await act(async () => root.unmount())
      host.remove()
    },
  }
}

async function typeMemoryNote(host: HTMLElement, value: string) {
  const textarea = host.querySelector<HTMLTextAreaElement>('#memory-note-input')!
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(textarea, value)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function clickMemoryButton(host: HTMLElement, text: string) {
  const button = buttonByText(host, text)
  await act(async () => {
    button.click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

async function clickMemoryTab(host: HTMLElement, label: string) {
  const tab = [...host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(el =>
    el.textContent?.includes(label),
  )
  if (!tab) throw new Error(`missing tab: ${label}`)
  await act(async () => tab.click())
}

function storedMemoryDrafts(): Record<
  string,
  { note: string; baseVersion: number; baseline?: { kind: string; snapshot?: { note: string } } }
> {
  const raw = localStorage.getItem(draftKey)
  return raw ? JSON.parse(raw) : {}
}


function memoryDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function memoryLockFieldset(host: HTMLElement): HTMLFieldSetElement {
  const fieldset = host.querySelector<HTMLFieldSetElement>('.drawer-body > fieldset')
  if (!fieldset) throw new Error('missing drawer lock fieldset')
  return fieldset
}

async function pressEscapeInMemory() {
  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
  })
}

test('两人同时给同一道菜写记忆：后到端明确版本冲突后按最新版本自动补交一次', async () => {
  const initial = appState()
  const readback = appState({
    version: 6,
    memories: [memoryEntry({ by: 'taster', dishId: 'soup', note: '对方先写了', rating: 4 })],
  })
  const final = appState({
    version: 7,
    memories: [
      ...readback.meals[0].memories,
      memoryEntry({ by: 'chef', dishId: 'soup', note: '我的排骨汤', rating: 5 }),
    ],
  })
  const executeCommand = vi
    .fn()
    .mockResolvedValueOnce(conflictOutcome('REVISION_CONFLICT', readback))
    .mockResolvedValueOnce({ ok: true, state: final })
  const { host, cleanup } = await openMemoryDrawer(initial, executeCommand)
  try {
    await typeMemoryNote(host, '我的排骨汤')
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="5 分"]')!.click())
    await clickMemoryButton(host, '保存这道')

    expect(executeCommand).toHaveBeenCalledTimes(2)
    expect(executeCommand.mock.calls[0][0]).toMatchObject({
      type: 'memory', id: 'dinner', version: 5, dishId: 'soup', note: '我的排骨汤', rating: 5,
    })
    expect(executeCommand.mock.calls[1][0]).toMatchObject({
      type: 'memory', id: 'dinner', version: 6, dishId: 'soup', note: '我的排骨汤', rating: 5,
    })
    expect(host.textContent).not.toContain('餐后记录刚刚在另一端更新过')
    expect(localStorage.getItem(draftKey)).toBeNull()
  } finally {
    await cleanup()
  }
})

test('同一账号同一道菜已被另一端改动：留稿提示且不自动补交', async () => {
  const initial = appState({
    memories: [memoryEntry({ by: 'chef', dishId: 'soup', note: '原来', rating: 3 })],
  })
  const readback = appState({
    version: 6,
    memories: [memoryEntry({ by: 'chef', dishId: 'soup', note: '外端改了', rating: 2 })],
  })
  const executeCommand = vi
    .fn()
    .mockResolvedValueOnce(conflictOutcome('REVISION_CONFLICT', readback))
  const { host, cleanup } = await openMemoryDrawer(initial, executeCommand)
  try {
    await typeMemoryNote(host, '我的新记录')
    await clickMemoryButton(host, '保存这道')

    expect(executeCommand).toHaveBeenCalledTimes(1)
    expect(executeCommand.mock.calls[0][0]).toMatchObject({ version: 5, note: '我的新记录' })
    expect(host.textContent).toContain('餐后记录刚刚在另一端更新过')
    expect(host.querySelector<HTMLTextAreaElement>('#memory-note-input')!.value).toBe('我的新记录')
    const stored = storedMemoryDrafts()
    expect(stored.soup.note).toBe('我的新记录')
    expect(stored.soup.baseVersion).toBe(6)
    expect(stored.soup.baseline).toMatchObject({
      kind: 'record',
      snapshot: { note: '原来', rating: 3 },
    })
  } finally {
    await cleanup()
  }
})

test('旧草稿缺基线必须保守：即使本人该菜未变也不自动补交，保留输入并提示', async () => {
  localStorage.setItem(
    draftKey,
    JSON.stringify({
      soup: { rating: 4, again: false, note: '旧草稿内容', photo: null, baseVersion: 5 },
    }),
  )
  const initial = appState()
  const readback = appState({
    version: 6,
    memories: [memoryEntry({ by: 'taster', dishId: 'soup', note: '对方刚写', rating: 5 })],
  })
  const executeCommand = vi
    .fn()
    .mockResolvedValueOnce(conflictOutcome('VERSION_CONFLICT', readback, '数据已变动，请刷新后重试'))
  const { host, cleanup } = await openMemoryDrawer(initial, executeCommand)
  try {
    expect(host.querySelector<HTMLTextAreaElement>('#memory-note-input')!.value).toBe('旧草稿内容')
    await clickMemoryButton(host, '保存这道')

    expect(executeCommand).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('餐后记录刚刚在另一端更新过')
    expect(host.querySelector<HTMLTextAreaElement>('#memory-note-input')!.value).toBe('旧草稿内容')
    expect(storedMemoryDrafts().soup.note).toBe('旧草稿内容')
  } finally {
    await cleanup()
  }
})

test('自动补交后不推进其他菜已过时草稿的 baseVersion，后续保存走冲突提示', async () => {
  const initial = appState({
    memories: [memoryEntry({ by: 'chef', dishId: 'rice', note: '原米饭', rating: 3 })],
  })
  const readback = appState({
    version: 6,
    memories: [memoryEntry({ by: 'chef', dishId: 'rice', note: '外端改了米饭', rating: 4 })],
  })
  const afterSoup = appState({
    version: 7,
    memories: [
      ...readback.meals[0].memories,
      memoryEntry({ by: 'chef', dishId: 'soup', note: '我的汤' }),
    ],
  })
  const executeCommand = vi
    .fn()
    .mockResolvedValueOnce(conflictOutcome('REVISION_CONFLICT', readback))
    .mockResolvedValueOnce(conflictOutcome('REVISION_CONFLICT', readback))
    .mockResolvedValueOnce({ ok: true, state: afterSoup })
    .mockResolvedValueOnce(conflictOutcome('REVISION_CONFLICT', afterSoup))
  const { host, cleanup } = await openMemoryDrawer(initial, executeCommand, {
    mealId: 'dinner',
    dishId: 'soup',
  })
  try {
    await typeMemoryNote(host, '我的汤')
    await clickMemoryTab(host, '米饭')
    await typeMemoryNote(host, '我的米饭')

    // 先保存米饭：同账号该菜已被外端修改，阻断并保留草稿，草稿基线仍是最初的“原米饭”
    await clickMemoryButton(host, '保存这道')
    expect(executeCommand).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('餐后记录刚刚在另一端更新过')
    expect(storedMemoryDrafts().rice.baseVersion).toBe(6)
    expect(storedMemoryDrafts().rice.baseline).toMatchObject({
      kind: 'record',
      snapshot: { note: '原米饭' },
    })

    // 再保存汤：另一位/另一道菜的变化不挡自动补交，但不得把米饭草稿推进到新版本
    await clickMemoryTab(host, '排骨汤')
    await clickMemoryButton(host, '保存这道')
    expect(executeCommand).toHaveBeenCalledTimes(3)
    expect(executeCommand.mock.calls[2][0]).toMatchObject({
      dishId: 'soup', version: 6, note: '我的汤',
    })
    expect(storedMemoryDrafts().rice.baseVersion).toBe(6)

    await clickMemoryTab(host, '米饭')
    await clickMemoryButton(host, '保存这道')
    expect(executeCommand).toHaveBeenCalledTimes(4)
    expect(executeCommand.mock.calls[3][0]).toMatchObject({
      dishId: 'rice', version: 6, note: '我的米饭',
    })
    expect(host.textContent).toContain('餐后记录刚刚在另一端更新过')
    expect(host.querySelector<HTMLTextAreaElement>('#memory-note-input')!.value).toBe('我的米饭')
    expect(storedMemoryDrafts().rice.note).toBe('我的米饭')
  } finally {
    await cleanup()
  }
})

test('全部保存的 versionRemap 同样防护：另一道菜被外端改动时不套用新版本号', async () => {
  const initial = appState({
    memories: [memoryEntry({ by: 'chef', dishId: 'rice', note: '原米饭', rating: 3 })],
  })
  const readback = appState({
    version: 6,
    memories: [memoryEntry({ by: 'chef', dishId: 'rice', note: '外端改了米饭', rating: 4 })],
  })
  const afterSoup = appState({
    version: 7,
    memories: [
      ...readback.meals[0].memories,
      memoryEntry({ by: 'chef', dishId: 'soup', note: '我的汤' }),
    ],
  })
  const executeCommand = vi
    .fn()
    .mockResolvedValueOnce(conflictOutcome('REVISION_CONFLICT', readback))
    .mockResolvedValueOnce({ ok: true, state: afterSoup })
    .mockResolvedValueOnce(conflictOutcome('REVISION_CONFLICT', afterSoup))
  const { host, cleanup } = await openMemoryDrawer(initial, executeCommand, {
    mealId: 'dinner',
    dishId: 'soup',
  })
  try {
    await typeMemoryNote(host, '我的汤')
    await clickMemoryTab(host, '米饭')
    await typeMemoryNote(host, '我的米饭')
    await clickMemoryButton(host, '全部保存')

    expect(executeCommand).toHaveBeenCalledTimes(3)
    const commands = executeCommand.mock.calls.map(
      call => call[0] as Extract<Command, { type: 'memory' }>,
    )
    expect(commands.map(command => command.version)).toEqual([5, 6, 5])
    expect(commands.map(command => command.dishId)).toEqual(['soup', 'soup', 'rice'])
    expect(host.textContent).toContain('餐后记录刚刚在另一端更新过')
    expect(host.querySelector<HTMLTextAreaElement>('#memory-note-input')!.value).toBe('我的米饭')
    expect(storedMemoryDrafts().rice.note).toBe('我的米饭')
  } finally {
    await cleanup()
  }
})

test('自动补交上限一次：重试再冲突保留输入并走已有提示', async () => {
  const initial = appState()
  const readback = appState({
    version: 6,
    memories: [memoryEntry({ by: 'taster', dishId: 'soup', note: '对方先写了' })],
  })
  const secondReadback = appState({
    version: 7,
    memories: [memoryEntry({ by: 'taster', dishId: 'soup', note: '对方又更新' })],
  })
  const executeCommand = vi
    .fn()
    .mockResolvedValueOnce(conflictOutcome('REVISION_CONFLICT', readback))
    .mockResolvedValueOnce(conflictOutcome('REVISION_CONFLICT', secondReadback))
  const { host, cleanup } = await openMemoryDrawer(initial, executeCommand)
  try {
    await typeMemoryNote(host, '再试一次')
    await clickMemoryButton(host, '保存这道')

    expect(executeCommand).toHaveBeenCalledTimes(2)
    expect(
      executeCommand.mock.calls.map(
        call => (call[0] as Extract<Command, { type: 'memory' }>).version,
      ),
    ).toEqual([5, 6])
    expect(host.textContent).toContain('餐后记录刚刚在另一端更新过')
    expect(host.querySelector<HTMLTextAreaElement>('#memory-note-input')!.value).toBe('再试一次')
    expect(storedMemoryDrafts().soup.note).toBe('再试一次')
  } finally {
    await cleanup()
  }
})

test.each([
  ['超时', new ApiError(0, 'TIMEOUT', '请求超时，请检查网络后重试'), '请求超时'],
  ['断网', new ApiError(0, 'NETWORK_ERROR', '网络连接不畅，请检查网络后重试'), '网络连接不畅'],
  ['5xx', new ApiError(500, 'INTERNAL_ERROR', '服务请求失败（500），请稍后重试'), '服务请求失败'],
])('未知结果不重试：%s', async (_label, error, banner) => {
  const initial = appState()
  const executeCommand = vi.fn().mockResolvedValueOnce({ ok: false, error })
  const { host, cleanup } = await openMemoryDrawer(initial, executeCommand)
  try {
    await typeMemoryNote(host, '不能丢的内容')
    await clickMemoryButton(host, '保存这道')

    expect(executeCommand).toHaveBeenCalledTimes(1)
    expect(executeCommand.mock.calls[0][0]).toMatchObject({ version: 5 })
    expect(host.textContent).toContain(banner)
    expect(host.querySelector<HTMLTextAreaElement>('#memory-note-input')!.value).toBe('不能丢的内容')
    expect(storedMemoryDrafts().soup.note).toBe('不能丢的内容')
  } finally {
    await cleanup()
  }
})

test.each([
  ['回读失败', conflictOutcome('REVISION_CONFLICT')],
  [
    '身份变化',
    conflictOutcome(
      'REVISION_CONFLICT',
      appState({ version: 6 }, { me: taster, members: [chef, taster] }),
    ),
  ],
  [
    '非明确版本冲突',
    conflictOutcome('INVALID_STATE', appState({ version: 6 }), '只有已完成的餐可以记录评价'),
  ],
])('冲突后不满足条件不自动重放：%s', async (_label, outcome) => {
  const initial = appState()
  const executeCommand = vi.fn().mockResolvedValueOnce(outcome)
  const { host, cleanup } = await openMemoryDrawer(initial, executeCommand)
  try {
    await typeMemoryNote(host, '保留我的输入')
    await clickMemoryButton(host, '保存这道')

    expect(executeCommand).toHaveBeenCalledTimes(1)
    expect(executeCommand.mock.calls[0][0]).toMatchObject({ version: 5 })
    expect(host.textContent).toContain('餐后记录刚刚在另一端更新过')
    expect(host.querySelector<HTMLTextAreaElement>('#memory-note-input')!.value).toBe('保留我的输入')
    expect(storedMemoryDrafts().soup.note).toBe('保留我的输入')
  } finally {
    await cleanup()
  }
})

test('餐后记忆保存等待落库期间锁住内容、切换、关闭与重复提交，成功后保留已保存结果', async () => {
  const onClose = vi.fn()
  const pending = memoryDeferred<CommandOutcome>()
  const saved = appState({
    version: 6,
    memories: [memoryEntry({ by: 'chef', dishId: 'soup', note: '今晚很鲜', rating: 5 })],
  })
  const executeCommand = vi
    .fn()
    .mockImplementationOnce(() => pending.promise)
    .mockImplementationOnce(async () => ({ ok: true, state: saved }))
  const { host, cleanup } = await openMemoryDrawer(
    appState(),
    executeCommand,
    { mealId: 'dinner', dishId: 'soup' },
    { trackBusy: true, onClose },
  )
  try {
    await typeMemoryNote(host, '今晚很鲜')
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="5 分"]')!.click())
    await clickMemoryButton(host, '保存这道记忆')

    expect(executeCommand).toHaveBeenCalledTimes(1)
    expect(memoryLockFieldset(host).disabled).toBe(true)
    const note = host.querySelector<HTMLTextAreaElement>('#memory-note-input')!
    expect(note.matches(':disabled')).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="4 分"]')!.matches(':disabled')).toBe(true)
    const riceTab = [...host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(el =>
      el.textContent?.includes('米饭'),
    )!
    expect(riceTab.matches(':disabled')).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.disabled).toBe(true)

    await act(async () => {
      host.querySelector<HTMLElement>('.drawer-backdrop')!.click()
      host.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click()
      const saveAgain = [...host.querySelectorAll<HTMLButtonElement>('button')].find(el =>
        el.textContent?.includes('正在保存…'),
      )!
      saveAgain.click()
      buttonByText(host, '收起').click()
    })
    await pressEscapeInMemory()

    expect(executeCommand).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(executeCommand.mock.calls[0][0]).toMatchObject({
      type: 'memory',
      id: 'dinner',
      version: 5,
      dishId: 'soup',
      note: '今晚很鲜',
      rating: 5,
    })

    await act(async () => {
      pending.resolve({ ok: true, state: saved })
      await new Promise(resolve => setTimeout(resolve, 0))
    })

    expect(onClose).not.toHaveBeenCalled()
    expect(memoryLockFieldset(host).disabled).toBe(false)
    expect(note.matches(':disabled')).toBe(false)
    expect(host.textContent).toContain('已保存「排骨汤」')
    expect(localStorage.getItem(draftKey)).toBeNull()
  } finally {
    await cleanup()
  }
})

test('餐后记忆保存失败后解锁并保留草稿，可继续修改重试', async () => {
  const onClose = vi.fn()
  const pending = memoryDeferred<CommandOutcome>()
  const executeCommand = vi
    .fn()
    .mockImplementationOnce(() => pending.promise)
    .mockImplementationOnce(async () => ({
      ok: true,
      state: appState({
        version: 6,
        memories: [memoryEntry({ by: 'chef', dishId: 'soup', note: '失败后重试', rating: 3 })],
      }),
    }))
  const { host, cleanup } = await openMemoryDrawer(
    appState(),
    executeCommand,
    { mealId: 'dinner', dishId: 'soup' },
    { trackBusy: true, onClose },
  )
  try {
    await typeMemoryNote(host, '失败后重试')
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="3 分"]')!.click())
    await clickMemoryButton(host, '保存这道记忆')
    expect(memoryLockFieldset(host).disabled).toBe(true)
    await pressEscapeInMemory()
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      pending.resolve({
        ok: false,
        error: new ApiError(0, 'TIMEOUT', '请求超时，请检查网络后重试'),
      })
      await new Promise(resolve => setTimeout(resolve, 0))
    })

    expect(onClose).not.toHaveBeenCalled()
    expect(memoryLockFieldset(host).disabled).toBe(false)
    const note = host.querySelector<HTMLTextAreaElement>('#memory-note-input')!
    expect(note.matches(':disabled')).toBe(false)
    expect(note.value).toBe('失败后重试')
    expect(host.textContent).toContain('请求超时')
    expect(storedMemoryDrafts().soup.note).toBe('失败后重试')

    await clickMemoryButton(host, '保存这道记忆')
    expect(executeCommand).toHaveBeenCalledTimes(2)
    expect(executeCommand.mock.calls[1][0]).toMatchObject({
      type: 'memory',
      dishId: 'soup',
      note: '失败后重试',
      rating: 3,
    })
    expect(localStorage.getItem(draftKey)).toBeNull()
  } finally {
    await cleanup()
  }
})

test('餐后记忆保存全部并收起等待期间不可误操作，成功后仍正常收起', async () => {
  const onClose = vi.fn()
  const pending = memoryDeferred<CommandOutcome>()
  const executeCommand = vi.fn().mockImplementationOnce(() => pending.promise)
  const { host, cleanup } = await openMemoryDrawer(
    appState(),
    executeCommand,
    { mealId: 'dinner', dishId: 'soup' },
    { trackBusy: true, onClose },
  )
  try {
    await typeMemoryNote(host, '两道都存')
    await clickMemoryButton(host, '收起')
    expect(host.textContent).toContain('还有未保存的记录')
    await clickMemoryButton(host, '保存全部并收起')

    expect(executeCommand).toHaveBeenCalledTimes(1)
    expect(memoryLockFieldset(host).disabled).toBe(true)
    const guardButton = buttonByText(host, '暂存草稿先收起')
    expect(guardButton.matches(':disabled')).toBe(true)
    expect(buttonByText(host, '不保存，放弃改动').matches(':disabled')).toBe(true)
    await act(async () => {
      host.querySelector<HTMLElement>('.drawer-backdrop')!.click()
      host.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click()
      guardButton.click()
      buttonByText(host, '正在保存…').click()
    })
    await pressEscapeInMemory()
    expect(executeCommand).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      pending.resolve({
        ok: true,
        state: appState({
          version: 6,
          memories: [memoryEntry({ by: 'chef', dishId: 'soup', note: '两道都存' })],
        }),
      })
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(draftKey)).toBeNull()
  } finally {
    await cleanup()
  }
})
