// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi, type Mock } from 'vitest'
import type { Command, Dish, State } from '../contract'
import { DishEditorDrawer } from '../src/components/DishEditorDrawer'
import { ApiError, callAi } from '../src/lib/api'
import { useApp, type CommandOutcome, type DishEditorTarget } from '../src/state/AppContext'

vi.mock('../src/state/AppContext', () => ({ useApp: vi.fn() }))
vi.mock('../src/lib/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/lib/api')>()
  return { ...actual, callAi: vi.fn() }
})

type ExecuteCommandFn = (command: Command, options?: unknown) => Promise<CommandOutcome>
type ExecuteCommandMock = Mock<ExecuteCommandFn>

const me = { id: 'chef', role: 'chef' as const, name: '兰兰', avatar: null }

function makeDish(overrides: Partial<Dish> & Pick<Dish, 'id' | 'title'>): Dish {
  return {
    category: '',
    photo: null,
    description: '',
    minutes: null,
    servings: 2,
    manualKcal: null,
    ingredients: [],
    steps: [],
    signature: false,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    version: 1,
    archived: false,
    ...overrides,
  }
}

function makeState(overrides: Partial<State> = {}): State {
  return {
    id: 'home',
    me,
    name: '兰兰餐厅',
    hours: '',
    members: [me],
    pantry: [],
    dishes: [],
    meals: [],
    wishes: [],
    favorites: {},
    revision: 12,
    invite: null,
    ai: { text: true, vision: true },
    ...overrides,
  }
}

function setApp(options: {
  state: State
  executeCommand?: ExecuteCommandMock
  isOnline?: boolean
  pushToast?: Mock
}) {
  const executeCommand = options.executeCommand ?? vi.fn<ExecuteCommandFn>()
  const pushToast = options.pushToast ?? vi.fn()
  vi.mocked(useApp).mockReturnValue({
    state: options.state,
    isOnline: options.isOnline ?? true,
    executeCommand,
    isCommandBusy: () => false,
    pushToast,
  } as unknown as ReturnType<typeof useApp>)
  return { executeCommand, pushToast }
}

const mounted: { root: Root; host: HTMLElement }[] = []

function setupRender() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const onClose = vi.fn()
  const onSaved = vi.fn()
  const render = (target: DishEditorTarget) =>
    act(async () => {
      root.render(<DishEditorDrawer target={target} onClose={onClose} onSaved={onSaved} />)
    })
  mounted.push({ root, host })
  return { host, root, render, onClose, onSaved }
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

async function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    setNativeValue(el, value)
  })
}

async function clickEl(el: HTMLElement) {
  await act(async () => {
    el.click()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function blurField(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  })
}

function buttonWithText(host: HTMLElement, text: string): HTMLButtonElement {
  const btn = Array.from(host.querySelectorAll('button')).find(b =>
    (b.textContent ?? '').includes(text),
  )
  if (!btn) throw new Error(`未找到按钮：${text}`)
  return btn
}

function dialog(host: HTMLElement): HTMLElement {
  const el = host.querySelector<HTMLElement>('[role=dialog]')
  if (!el) throw new Error('抽屉未打开')
  return el
}

function ingredientRows(host: HTMLElement): Element[] {
  return Array.from(host.querySelectorAll('fieldset'))
}

function rowInput(row: Element, kind: 'name' | 'qty' | 'unit' | 'note'): HTMLInputElement {
  const prefix = {
    name: 'ing-name-',
    qty: 'ing-qty-',
    unit: 'ing-unit-',
    note: 'ing-note-',
  }[kind]
  const input = row.querySelector<HTMLInputElement>(`input[id^="${prefix}"]`)
  if (!input) throw new Error(`未找到食材输入框：${kind}`)
  return input
}

async function ensureDetailsOpen(host: HTMLElement) {
  if (!host.querySelector('#dish-manual-kcal')) {
    await clickEl(buttonWithText(host, '补充食材'))
  }
  expect(host.querySelector('#dish-manual-kcal')).not.toBeNull()
}

async function addIngredientRow(host: HTMLElement, name: string, quantity: string) {
  await clickEl(buttonWithText(host, '加食材'))
  const row = ingredientRows(host).at(-1)
  if (!row) throw new Error('未新增食材行')
  await typeInto(rowInput(row, 'name'), name)
  await typeInto(rowInput(row, 'qty'), quantity)
  return row
}

function lastAddDishCommand(executeCommand: ExecuteCommandMock): Extract<Command, { type: 'addDish' }> {
  const calls = executeCommand.mock.calls
  const command = calls.at(-1)?.[0]
  if (!command || command.type !== 'addDish') throw new Error('未提交 addDish 命令')
  return command
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  localStorage.clear()
})

afterEach(async () => {
  for (const item of mounted.splice(0)) {
    await act(async () => item.root.unmount())
    item.host.remove()
  }
  localStorage.clear()
  vi.unstubAllGlobals()
})

test('同一页面按正确顺序开关与重开抽屉，并恢复未提交草稿', async () => {
  setApp({ state: makeState() })
  const { host, render } = setupRender()

  await render(null)
  expect(host.querySelector('[role=dialog]')).toBeNull()
  expect(document.body.style.overflow).toBe('')

  await render({ mode: 'create' })
  expect(host.querySelector('[role=dialog]')).not.toBeNull()
  expect(document.body.style.overflow).toBe('hidden')

  await typeInto(host.querySelector<HTMLInputElement>('#dish-title-input')!, '番茄炒蛋')

  await render(null)
  expect(host.querySelector('[role=dialog]')).toBeNull()
  expect(document.body.style.overflow).toBe('')

  await render({ mode: 'create' })
  expect(host.querySelector('[role=dialog]')).not.toBeNull()
  expect(host.querySelector<HTMLInputElement>('#dish-title-input')!.value).toBe('番茄炒蛋')

  await render(null)
  expect(document.body.style.overflow).toBe('')
})

test('仅填写菜名即可上架，只提交菜名等默认字段并在成功后清除本地草稿', async () => {
  const executeCommand = vi.fn<ExecuteCommandFn>().mockImplementation(async command => {
    if (command.type !== 'addDish') throw new Error('unexpected command')
    const created = makeDish({ id: 'new-dish', title: command.dish.title })
    return { ok: true, state: makeState({ dishes: [created], revision: 13 }) }
  })
  setApp({ state: makeState(), executeCommand })
  const { host, render, onClose, onSaved } = setupRender()

  await render({ mode: 'create' })
  await typeInto(host.querySelector<HTMLInputElement>('#dish-title-input')!, '番茄炒蛋')
  await clickEl(buttonWithText(host, '直接上架'))

  expect(executeCommand).toHaveBeenCalledTimes(1)
  const command = lastAddDishCommand(executeCommand)
  expect(command).not.toHaveProperty('wishId')
  expect(command.dish).toEqual({
    title: '番茄炒蛋',
    category: '',
    photo: null,
    description: '',
    minutes: null,
    servings: 2,
    manualKcal: null,
    ingredients: [],
    steps: [],
    signature: false,
  })
  expect(onSaved).toHaveBeenCalledWith('new-dish', true)
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem('lanlan:v2:home:chef:draft:dish:create')).toBeNull()
})

test('数量栏直接输入带单位用量时识别单位并真实提交 quantity 与 unit', async () => {
  const executeCommand = vi.fn<ExecuteCommandFn>().mockImplementation(async command => {
    if (command.type !== 'addDish') throw new Error('unexpected command')
    const created = makeDish({ id: 'created-1', title: command.dish.title })
    return { ok: true, state: makeState({ dishes: [created], revision: 13 }) }
  })
  setApp({ state: makeState(), executeCommand })
  const { host, render } = setupRender()

  await render({ mode: 'create' })
  await typeInto(host.querySelector<HTMLInputElement>('#dish-title-input')!, '清炒虾仁')
  await ensureDetailsOpen(host)

  // 第一行失焦后应把「150克」拆成数量 150 与单位 克
  const shrimpRow = await addIngredientRow(host, '虾仁', '150克')
  await blurField(rowInput(shrimpRow, 'qty'))
  expect(rowInput(shrimpRow, 'qty').value).toBe('150')
  expect(rowInput(shrimpRow, 'unit').value).toBe('克')

  // 第二行不失焦直接保存，提交时同样应解析出 0.5 根
  await addIngredientRow(host, '青瓜', '半根')

  await clickEl(buttonWithText(host, '直接上架'))

  const command = lastAddDishCommand(executeCommand)
  expect(command.dish.ingredients).toEqual([
    { name: '虾仁', quantity: 150, unit: '克' },
    { name: '青瓜', quantity: 0.5, unit: '根' },
  ])
})

test.each([
  { label: '0', text: '0', expected: 0 },
  { label: '小数', text: '12.5', expected: 12.5 },
])('手填整份热量 $label 真实提交 manualKcal=$expected', async ({ text, expected }) => {
  const executeCommand = vi.fn<ExecuteCommandFn>().mockImplementation(async command => {
    if (command.type !== 'addDish') throw new Error('unexpected command')
    const created = makeDish({ id: 'created-kcal', title: command.dish.title })
    return { ok: true, state: makeState({ dishes: [created], revision: 13 }) }
  })
  setApp({ state: makeState(), executeCommand })
  const { host, render } = setupRender()

  await render({ mode: 'create' })
  await typeInto(host.querySelector<HTMLInputElement>('#dish-title-input')!, '手填热量菜')
  await ensureDetailsOpen(host)
  await typeInto(host.querySelector<HTMLInputElement>('#dish-manual-kcal')!, text)
  await clickEl(buttonWithText(host, '直接上架'))

  const command = lastAddDishCommand(executeCommand)
  expect(command.dish.manualKcal).toBe(expected)
})

test('清空手填整份热量后恢复按食材估算，提交 manualKcal 为 null', async () => {
  const executeCommand = vi.fn<ExecuteCommandFn>().mockImplementation(async command => {
    if (command.type !== 'addDish') throw new Error('unexpected command')
    const created = makeDish({ id: 'created-clear', title: command.dish.title })
    return { ok: true, state: makeState({ dishes: [created], revision: 13 }) }
  })
  setApp({ state: makeState(), executeCommand })
  const { host, render } = setupRender()

  await render({ mode: 'create' })
  await typeInto(host.querySelector<HTMLInputElement>('#dish-title-input')!, '虾仁炒蛋')
  await ensureDetailsOpen(host)
  await addIngredientRow(host, '虾仁', '150克')
  const manualInput = host.querySelector<HTMLInputElement>('#dish-manual-kcal')!
  await typeInto(manualInput, '500')

  await clickEl(buttonWithText(host, '清空，恢复食材估算'))
  expect(host.querySelector<HTMLInputElement>('#dish-manual-kcal')!.value).toBe('')

  await clickEl(buttonWithText(host, '直接上架'))

  const command = lastAddDishCommand(executeCommand)
  expect(command.dish.manualKcal).toBeNull()
  expect(command.dish.ingredients).toEqual([{ name: '虾仁', quantity: 150, unit: '克' }])
})

test('食材缺名时明确拦截并保留输入，补名后可正常提交', async () => {
  const executeCommand = vi.fn<ExecuteCommandFn>().mockImplementation(async command => {
    if (command.type !== 'addDish') throw new Error('unexpected command')
    const created = makeDish({ id: 'created-fix', title: command.dish.title })
    return { ok: true, state: makeState({ dishes: [created], revision: 13 }) }
  })
  setApp({ state: makeState(), executeCommand })
  const { host, render } = setupRender()

  await render({ mode: 'create' })
  await typeInto(host.querySelector<HTMLInputElement>('#dish-title-input')!, '炒青菜')
  await ensureDetailsOpen(host)
  const row = await addIngredientRow(host, '', '100克')
  await clickEl(buttonWithText(host, '直接上架'))

  expect(executeCommand).not.toHaveBeenCalled()
  expect(row.querySelector('[role=alert]')?.textContent).toContain('食材名')
  expect(host.textContent).toContain('第 1 项食材')
  expect(host.textContent).toContain('尚未填写名称')
  expect(rowInput(ingredientRows(host)[0], 'name').value).toBe('')
  expect(rowInput(ingredientRows(host)[0], 'qty').value).toBe('100克')
  expect(host.querySelector<HTMLInputElement>('#dish-title-input')!.value).toBe('炒青菜')

  await typeInto(rowInput(ingredientRows(host)[0], 'name'), '青菜')
  await clickEl(buttonWithText(host, '直接上架'))

  expect(executeCommand).toHaveBeenCalledTimes(1)
  expect(lastAddDishCommand(executeCommand).dish.ingredients).toEqual([
    { name: '青菜', quantity: 100, unit: '克' },
  ])
})

test.each(['0', 'abc'])('食材错误用量「%s」明确拦截并保留输入，改正后可提交', async badQuantity => {
  const executeCommand = vi.fn<ExecuteCommandFn>().mockImplementation(async command => {
    if (command.type !== 'addDish') throw new Error('unexpected command')
    const created = makeDish({ id: 'created-qty', title: command.dish.title })
    return { ok: true, state: makeState({ dishes: [created], revision: 13 }) }
  })
  setApp({ state: makeState(), executeCommand })
  const { host, render } = setupRender()

  await render({ mode: 'create' })
  await typeInto(host.querySelector<HTMLInputElement>('#dish-title-input')!, '白灼虾')
  await ensureDetailsOpen(host)
  const row = await addIngredientRow(host, '虾仁', badQuantity)
  await clickEl(buttonWithText(host, '直接上架'))

  expect(executeCommand).not.toHaveBeenCalled()
  expect(row.querySelector('[role=alert]')?.textContent).toContain('用量')
  expect(rowInput(ingredientRows(host)[0], 'qty').value).toBe(badQuantity)
  expect(rowInput(ingredientRows(host)[0], 'name').value).toBe('虾仁')

  await typeInto(rowInput(ingredientRows(host)[0], 'qty'), '150克')
  await clickEl(buttonWithText(host, '直接上架'))

  expect(executeCommand).toHaveBeenCalledTimes(1)
  expect(lastAddDishCommand(executeCommand).dish.ingredients).toEqual([
    { name: '虾仁', quantity: 150, unit: '克' },
  ])
})

test('编辑中切到另一个菜品目标再切回，不丢手填热量并按原菜品版本提交', async () => {
  const dishA = makeDish({
    id: 'dish-a',
    title: '番茄滑蛋',
    version: 2,
    ingredients: [{ name: '番茄', quantity: 2, unit: '个' }],
    steps: ['炒蛋'],
  })
  const dishB = makeDish({
    id: 'dish-b',
    title: '青椒肉丝',
    version: 4,
    ingredients: [{ name: '青椒', quantity: 1, unit: '个' }],
    steps: ['切丝'],
  })
  const state = makeState({ dishes: [dishA, dishB] })
  const executeCommand = vi.fn<ExecuteCommandFn>().mockImplementation(async command => {
    if (command.type !== 'editDish') throw new Error('unexpected command')
    const edited = makeDish({
      id: command.id,
      title: command.dish.title,
      version: command.version + 1,
      manualKcal: command.dish.manualKcal ?? null,
    })
    return {
      ok: true,
      state: makeState({
        dishes: command.id === dishA.id ? [edited, dishB] : [dishA, edited],
        revision: 14,
      }),
    }
  })
  setApp({ state, executeCommand })
  const { host, render, onSaved, onClose } = setupRender()

  await render({ mode: 'edit', dishId: dishA.id })
  await typeInto(host.querySelector<HTMLInputElement>('#dish-manual-kcal')!, '321')

  await render({ mode: 'edit', dishId: dishB.id })
  expect(host.querySelector<HTMLInputElement>('#dish-title-input')!.value).toBe('青椒肉丝')
  expect(host.querySelector<HTMLInputElement>('#dish-manual-kcal')!.value).toBe('')

  await render({ mode: 'edit', dishId: dishA.id })
  expect(host.querySelector<HTMLInputElement>('#dish-title-input')!.value).toBe('番茄滑蛋')
  expect(host.querySelector<HTMLInputElement>('#dish-manual-kcal')!.value).toBe('321')

  await clickEl(buttonWithText(host, '保存修改'))

  expect(executeCommand).toHaveBeenCalledTimes(1)
  const [command] = executeCommand.mock.calls[0]
  expect(command).toMatchObject({
    type: 'editDish',
    id: 'dish-a',
    version: 2,
    dish: { title: '番茄滑蛋', manualKcal: 321 },
  })
  expect(onSaved).toHaveBeenCalledWith('dish-a', false)
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('AI 整理回填草稿后不丢已填写的整份手填热量', async () => {
  const executeCommand = vi.fn<ExecuteCommandFn>().mockImplementation(async command => {
    if (command.type !== 'addDish') throw new Error('unexpected command')
    const created = makeDish({ id: 'created-ai', title: command.dish.title })
    return { ok: true, state: makeState({ dishes: [created], revision: 13 }) }
  })
  setApp({ state: makeState(), executeCommand })
  vi.mocked(callAi).mockResolvedValue({
    source: 'local',
    message: '已用本地规则整理',
    draft: {
      title: '整理后的虾仁',
      ingredients: [{ name: '虾仁', quantity: 150, unit: '克' }],
      steps: ['翻炒出锅'],
    },
  })
  const { host, render } = setupRender()

  await render({ mode: 'create' })
  await typeInto(host.querySelector<HTMLInputElement>('#dish-title-input')!, '旧草稿')
  await ensureDetailsOpen(host)
  await typeInto(host.querySelector<HTMLInputElement>('#dish-manual-kcal')!, '456')

  await clickEl(buttonWithText(host, 'AI 拍照 / 文字整理'))
  await typeInto(host.querySelector<HTMLTextAreaElement>('#dish-ai-text')!, '虾仁 150克 翻炒出锅')
  await act(async () => {
    buttonWithText(host, '不发外部，用本地规则整理草稿').click()
    await Promise.resolve()
    await Promise.resolve()
  })

  expect(callAi).toHaveBeenCalledWith(
    expect.objectContaining({ task: 'draft', text: '虾仁 150克 翻炒出锅', consent: false }),
    expect.any(AbortSignal),
  )
  expect(host.querySelector<HTMLInputElement>('#dish-title-input')!.value).toBe('整理后的虾仁')
  expect(host.querySelector<HTMLInputElement>('#dish-manual-kcal')!.value).toBe('456')

  await clickEl(buttonWithText(host, '直接上架'))
  const command = lastAddDishCommand(executeCommand)
  expect(command.dish).toMatchObject({
    title: '整理后的虾仁',
    manualKcal: 456,
    ingredients: [{ name: '虾仁', quantity: 150, unit: '克' }],
    steps: ['翻炒出锅'],
  })
})

test('只整理文字不会附带原封面，撤销回填能找回原始做法与份量', async () => {
  const dish = makeDish({
    id: 'fish', title: '清蒸鱼', photo: 'ph_original', servings: 3, minutes: 12,
    steps: ['先放姜片'], ingredients: [{ name: '鲈鱼', quantity: 500, unit: '克' }],
  })
  const state = makeState({ dishes: [dish] })
  const { executeCommand } = setApp({ state })
  executeCommand.mockResolvedValue({ ok: true, state })
  vi.mocked(callAi)
    .mockResolvedValueOnce({ source: 'ai', message: '文字草稿', draft: { title: '清蒸鲈鱼' } })
    .mockResolvedValueOnce({ source: 'local', message: '内置规则', draft: { title: '清蒸鲈鱼' } })
  const { host, render } = setupRender()
  await render({ mode: 'edit', dishId: dish.id, initialTab: 'ai' })
  await typeInto(host.querySelector<HTMLTextAreaElement>('#dish-ai-text')!, '清蒸鲈鱼')
  const authorize = host.querySelector<HTMLInputElement>('input[type=checkbox]')!
  await act(async () => authorize.click())
  await clickEl(buttonWithText(host, '授权在线 AI 整理草稿'))
  expect(vi.mocked(callAi).mock.calls[0][0]).toEqual({ task: 'draft', text: '清蒸鲈鱼', consent: true })
  expect(host.querySelector<HTMLInputElement>('#dish-title-input')!.value).toBe('清蒸鲈鱼')
  expect([...host.querySelectorAll('input')].some(input => input.value === '鲈鱼')).toBe(true)
  await clickEl(buttonWithText(host, '撤销这次整理'))
  expect(host.querySelector<HTMLInputElement>('#dish-title-input')!.value).toBe('清蒸鱼')
  await clickEl(buttonWithText(host, 'AI 拍照 / 文字整理'))
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false)
  await clickEl(buttonWithText(host, '不发外部，用本地规则整理草稿'))
  await clickEl(buttonWithText(host, '保存修改'))
  expect(executeCommand.mock.calls[0][0]).toMatchObject({
    type: 'editDish', dish: {
      title: '清蒸鲈鱼', photo: dish.photo, servings: 3, minutes: 12,
      ingredients: dish.ingredients, steps: dish.steps,
    },
  })
})

test('编辑保存遇 409 冲突时保留输入与草稿，可按最新版本覆盖并清除草稿', async () => {
  const dishV2 = makeDish({
    id: 'dish-edit',
    title: '番茄滑蛋',
    version: 2,
    ingredients: [{ name: '番茄', quantity: 2, unit: '个' }],
    steps: ['炒蛋'],
  })
  const dishV3 = makeDish({
    id: 'dish-edit',
    title: '另一端的新做法',
    version: 3,
    manualKcal: 280,
    ingredients: [{ name: '番茄', quantity: 3, unit: '个' }],
    steps: ['炒蛋', '加糖'],
  })
  const stateV2 = makeState({ dishes: [dishV2] })
  const stateV3 = makeState({ dishes: [dishV3], revision: 15 })
  const executeCommand = vi
    .fn<ExecuteCommandFn>()
    .mockResolvedValueOnce({
      ok: false,
      conflict: true,
      error: new ApiError(409, 'CONFLICT', '数据刚刚发生了更新'),
      latestState: stateV3,
    })
    .mockResolvedValueOnce({
      ok: true,
      state: makeState({ dishes: [dishV2], revision: 16 }),
    })
  setApp({ state: stateV2, executeCommand })
  const { host, render, onSaved, onClose } = setupRender()

  await render({ mode: 'edit', dishId: dishV2.id })
  await typeInto(host.querySelector<HTMLInputElement>('#dish-title-input')!, '我的修改版')
  await clickEl(buttonWithText(host, '保存修改'))

  expect(executeCommand).toHaveBeenCalledTimes(1)
  expect(executeCommand.mock.calls[0][0]).toMatchObject({
    type: 'editDish',
    id: 'dish-edit',
    version: 2,
    dish: { title: '我的修改版' },
  })
  expect(onSaved).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  expect(host.querySelector<HTMLInputElement>('#dish-title-input')!.value).toBe('我的修改版')
  const stored = JSON.parse(localStorage.getItem('lanlan:v2:home:chef:draft:dish:edit:dish-edit')!)
  expect(stored.form.title).toBe('我的修改版')
  expect(stored.baseVersion).toBe(2)
  expect(dialog(host).textContent).toContain('v3')

  await clickEl(buttonWithText(host, '覆盖保存'))

  expect(executeCommand).toHaveBeenCalledTimes(2)
  expect(executeCommand.mock.calls[1][0]).toMatchObject({
    type: 'editDish',
    id: 'dish-edit',
    version: 3,
    dish: { title: '我的修改版' },
  })
  expect(onSaved).toHaveBeenCalledWith('dish-edit', false)
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem('lanlan:v2:home:chef:draft:dish:edit:dish-edit')).toBeNull()
})

test('编辑草稿跨关闭重开保留原基线版本，服务端已更新时仍按旧版本提交触发冲突', async () => {
  const dishV2 = makeDish({
    id: 'dish-edit',
    title: '番茄滑蛋',
    version: 2,
    ingredients: [{ name: '番茄', quantity: 2, unit: '个' }],
  })
  const dishV3 = makeDish({
    id: 'dish-edit',
    title: '另一端改过',
    version: 3,
    ingredients: [{ name: '番茄', quantity: 2, unit: '个' }],
  })
  const stateV2 = makeState({ dishes: [dishV2] })
  const stateV3 = makeState({ dishes: [dishV3], revision: 15 })
  const executeCommand = vi.fn<ExecuteCommandFn>().mockResolvedValue({
    ok: false,
    conflict: true,
    error: new ApiError(409, 'CONFLICT', '数据刚刚发生了更新'),
    latestState: stateV3,
  })
  setApp({ state: stateV2, executeCommand })
  const { host, render } = setupRender()

  await render({ mode: 'edit', dishId: dishV2.id })
  await typeInto(host.querySelector<HTMLInputElement>('#dish-title-input')!, '本地修改')
  const stored = JSON.parse(localStorage.getItem('lanlan:v2:home:chef:draft:dish:edit:dish-edit')!)
  expect(stored.baseVersion).toBe(2)

  await render(null)
  setApp({ state: stateV3, executeCommand })
  await render({ mode: 'edit', dishId: dishV2.id })
  expect(host.querySelector<HTMLInputElement>('#dish-title-input')!.value).toBe('本地修改')

  await clickEl(buttonWithText(host, '保存修改'))

  expect(executeCommand).toHaveBeenCalledTimes(1)
  expect(executeCommand.mock.calls[0][0]).toMatchObject({
    type: 'editDish',
    id: 'dish-edit',
    version: 2,
    dish: { title: '本地修改' },
  })
  expect(dialog(host).textContent).toContain('v3')
})
