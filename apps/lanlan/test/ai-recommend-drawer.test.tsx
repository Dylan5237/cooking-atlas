// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { AiResult, Dish, Person, State } from '../contract'
import { AiRecommendDrawer } from '../src/components/AiRecommendDrawer'
import { ApiError, callAi } from '../src/lib/api'
import { useApp } from '../src/state/AppContext'

vi.mock('../src/state/AppContext', () => ({ useApp: vi.fn() }))
vi.mock('../src/lib/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/lib/api')>()
  return {
    ...actual,
    callAi: vi.fn(),
  }
})

const NOW = '2026-12-16T00:00:00Z'
const me: Person = { id: 'm-taster', role: 'taster', name: '晓兰', avatar: null }

function makeDish(id: string, title: string, minutes: number, ingredients: string[]): Dish {
  return {
    id,
    title,
    category: '家常菜',
    photo: null,
    description: '',
    minutes,
    servings: 2,
    manualKcal: null,
    ingredients: ingredients.map(name => ({ name, quantity: 100, unit: '克' })),
    steps: ['下锅炒熟'],
    signature: false,
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
    archived: false,
  }
}

const sampleDishes: Dish[] = [
  makeDish('d-onion-pork', '洋葱炒瘦肉', 12, ['洋葱', '瘦肉']),
  makeDish('d-tofu', '麻婆豆腐', 15, ['豆腐', '辣椒']),
  makeDish('d-soup', '番茄蛋汤', 10, ['番茄', '鸡蛋']),
  makeDish('d-greens', '清炒时蔬', 8, ['青菜']),
]

function makeState(aiText = true, dishes: Dish[] = sampleDishes): State {
  return {
    id: 'rest-1',
    me,
    name: '兰兰餐厅',
    hours: '主厨下班后',
    pantry: ['鸡蛋', '大米'],
    members: [me],
    dishes,
    meals: [],
    wishes: [],
    favorites: {},
    revision: 3,
    invite: null,
    ai: { text: aiText, vision: false },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

let mounted: { root: Root; host: HTMLElement } | null = null

afterEach(async () => {
  if (mounted) {
    await act(async () => mounted?.root.unmount())
    mounted.host.remove()
    mounted = null
  }
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

async function setupDrawer(options: {
  trayIds?: string[]
  aiText?: boolean
  state?: State
  onClose?: () => void
  onOrderReady?: () => void
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let state = options.state ?? makeState(options.aiText ?? true)
  const tray = { dishIds: options.trayIds ?? [], date: '2026-12-16', slot: 'dinner', note: '' }
  const setTrayDishes = vi.fn()
  const executeCommand = vi.fn().mockResolvedValue({ ok: true, state })
  const applyAppMock = () => {
    vi.mocked(useApp).mockReturnValue({
      state,
      isOnline: true,
      tray,
      setTrayDishes,
      executeCommand,
      isCommandBusy: () => false,
    } as unknown as ReturnType<typeof useApp>)
  }
  applyAppMock()

  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted = { root, host }

  const onClose = options.onClose ?? vi.fn()
  const onOrderReady = options.onOrderReady ?? vi.fn()

  const render = async (open: boolean) => {
    applyAppMock()
    await act(async () => {
      root.render(createElement(AiRecommendDrawer, { open, onClose, onOrderReady }))
    })
  }

  const updateState = async (nextState: State) => {
    state = nextState
    applyAppMock()
    await act(async () => {
      root.render(createElement(AiRecommendDrawer, { open: true, onClose, onOrderReady }))
    })
  }

  await render(true)
  return { host, render, updateState, setTrayDishes, onClose, onOrderReady }
}

function findSwitchCheckbox(host: HTMLElement, labelText: string): HTMLInputElement {
  const label = [...host.querySelectorAll('label')].find(el => el.textContent?.includes(labelText))
  if (!label) throw new Error(`missing switch: ${labelText}`)
  return label.querySelector<HTMLInputElement>('input[type="checkbox"]')!
}

async function setCheckbox(input: HTMLInputElement, checked: boolean) {
  await act(async () => {
    if (input.checked !== checked) input.click()
  })
}

async function setTextarea(host: HTMLElement, value: string) {
  const textarea = host.querySelector<HTMLTextAreaElement>('#ai-rec-text')!
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(textarea, value)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function findButton(host: HTMLElement, text: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes(text))
  if (!found) throw new Error(`missing button: ${text}`)
  return found
}

async function clickButton(host: HTMLElement, text: string) {
  const btn = findButton(host, text)
  await act(async () => {
    btn.click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

describe('AiRecommendDrawer LL-17 预设与冲突展示', () => {
  test('授权前后说明偏好与常备的发送范围，手动合并待点菜后重算未匹配食材', async () => {
    vi.mocked(callAi).mockResolvedValue({ source: 'local', message: '按本店规则推荐', dishIds: ['d-soup'] })
    const { host } = await setupDrawer({ trayIds: ['d-onion-pork'] })
    await setCheckbox(findSwitchCheckbox(host, '带上待点单'), false)
    await setTextarea(host, '家里有洋葱和瘦肉')
    const preview = host.querySelector('.df-rec-preview')!
    expect(preview.textContent).toContain('店内参考我的偏好，不外发')
    const consent = host.querySelector<HTMLInputElement>('.df-consent-check input')!
    await act(async () => consent.click())
    expect(preview.textContent).toContain('有偏好时附分类汇总 · 附常备食材')
    await act(async () => host.querySelector<HTMLInputElement>('[aria-label="参考我的收藏与偏好"]')!.click())
    expect(preview.textContent).toContain('不附偏好 · 附常备食材')
    await act(async () => consent.click())
    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')
    expect(host.textContent).toContain('这桌菜谱没列出洋葱、瘦肉')
    expect(host.querySelector('details')?.textContent).not.toContain('这桌菜谱没列出')
    await clickButton(host, '和这桌一起保留')
    expect(host.textContent).not.toContain('这桌菜谱没列出')
    expect(host.textContent).toContain('瘦肉 · 菜谱里有')
  })

  test('手写食材与忌口后点击预设清淡：保留原文与忌口，预览可见且可切换/取消不叠加', async () => {
    vi.mocked(callAi).mockResolvedValue({
      source: 'local',
      message: '已用内置规则配餐。',
      dishIds: ['d-onion-pork', 'd-soup'],
    } satisfies AiResult)

    const { host } = await setupDrawer()
    const inputText = '家里有洋葱和瘦肉，不吃辣'
    await setTextarea(host, inputText)

    // 1. 点选「清淡好消化」
    await clickButton(host, '清淡好消化')
    const textarea = host.querySelector<HTMLTextAreaElement>('#ai-rec-text')!
    expect(textarea.value).toBe(inputText)
    expect(findButton(host, '清淡好消化').getAttribute('aria-pressed')).toBe('true')
    expect(findButton(host, '30分钟内').getAttribute('aria-pressed')).toBe('true')

    const preview = host.querySelector('.df-rec-preview')!
    expect(preview.textContent).toContain('家里有洋葱和瘦肉，不吃辣；清淡好消化')
    expect(preview.textContent).toContain('忌口：不吃辣')
    expect(preview.textContent).toContain('这次提到：洋葱、瘦肉')
    expect(preview.textContent).toContain('整桌 30 分钟内')

    // 2. 切换为「周末慢慢炖一道硬菜」：单选替换不叠加，且清掉预设附带的 30 分钟限制
    await clickButton(host, '周末慢慢炖一道硬菜')
    expect(textarea.value).toBe(inputText)
    expect(findButton(host, '清淡好消化').getAttribute('aria-pressed')).toBe('false')
    expect(findButton(host, '周末慢慢炖一道硬菜').getAttribute('aria-pressed')).toBe('true')
    expect(findButton(host, '不限时长').getAttribute('aria-pressed')).toBe('true')
    expect(preview.textContent).toContain('家里有洋葱和瘦肉，不吃辣；周末慢慢炖一道硬菜')
    expect(preview.textContent).not.toContain('清淡好消化')

    // 3. 切回「清淡好消化」，提交并核对实际请求内容
    await clickButton(host, '清淡好消化')
    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')

    expect(callAi).toHaveBeenCalledTimes(1)
    expect(vi.mocked(callAi).mock.calls[0][0]).toMatchObject({
      task: 'recommend',
      text: '家里有洋葱和瘦肉，不吃辣；清淡好消化',
      maxMinutes: 30,
      consent: false,
    })

    // 4. 返回「改条件」，再点一次「清淡好消化」取消预设，仅剩用户手写原文
    await clickButton(host, '改条件')
    await clickButton(host, '清淡好消化')
    expect(findButton(host, '清淡好消化').getAttribute('aria-pressed')).toBe('false')
    expect(findButton(host, '不限时长').getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('.df-rec-preview')!.textContent).toContain('家里有洋葱和瘦肉，不吃辣')
    expect(host.querySelector('.df-rec-preview')!.textContent).not.toContain('清淡好消化')

    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')
    expect(callAi).toHaveBeenCalledTimes(2)
    expect(vi.mocked(callAi).mock.calls[1][0]).toMatchObject({
      task: 'recommend',
      text: '家里有洋葱和瘦肉，不吃辣',
      consent: false,
    })
    expect(vi.mocked(callAi).mock.calls[1][0]).not.toHaveProperty('maxMinutes')
  })

  test('用户自选或手写时长不被切换/取消风格清除，也不抹掉忌口', async () => {
    vi.mocked(callAi).mockResolvedValue({
      source: 'local',
      message: '已用内置规则配餐。',
      dishIds: ['d-onion-pork'],
    })

    const { host } = await setupDrawer()
    await setTextarea(host, '家里有洋葱，不吃辣')
    await clickButton(host, '45分钟内')
    await clickButton(host, '清淡好消化')

    expect(findButton(host, '45分钟内').getAttribute('aria-pressed')).toBe('true')
    expect(findButton(host, '30分钟内').getAttribute('aria-pressed')).toBe('false')

    await clickButton(host, '清淡好消化')
    expect(findButton(host, '45分钟内').getAttribute('aria-pressed')).toBe('true')

    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')
    expect(vi.mocked(callAi).mock.calls[0][0]).toMatchObject({
      text: '家里有洋葱，不吃辣',
      maxMinutes: 45,
    })
  })

  test('配餐结果和条件从各自页首开始，来回切换仍保留手写条件与同一弹层', async () => {
    vi.mocked(callAi).mockResolvedValueOnce({
      source: 'local',
      message: '已用内置规则配餐。',
      dishIds: ['d-onion-pork'],
    })
    const { host } = await setupDrawer({ trayIds: ['d-greens'] })
    const dialog = host.querySelector('[role=dialog]')
    const body = () => host.querySelector<HTMLElement>('.drawer-body')!
    await setTextarea(host, '不吃辣，少油')
    body().scrollTop = 590
    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')
    expect(body().scrollTop).toBe(0)
    body().scrollTop = 230
    await clickButton(host, '改条件')
    expect(body().scrollTop).toBe(0)
    expect(host.querySelector('[role=dialog]')).toBe(dialog)
    expect(host.querySelector('textarea')?.value).toBe('不吃辣，少油')
    expect(host.querySelector('input[aria-label^="带上待点单"]')).not.toBeNull()
  })

  test('保留取消请求、关闭撤销同意、模型失败降级和只换一道行为', async () => {
    const pending = deferred<AiResult>()
    vi.mocked(callAi).mockImplementationOnce((_input, signal) => {
      signal?.addEventListener('abort', () => {
        pending.reject(new ApiError(0, 'ABORTED', '已取消'))
      })
      return pending.promise
    })

    const { host, render } = await setupDrawer()
    const consentBox = host.querySelector<HTMLInputElement>('.df-consent-check input[type="checkbox"]')!
    await act(async () => {
      consentBox.click()
    })
    expect(consentBox.checked).toBe(true)

    await clickButton(host, '同意并请 AI 搭一桌')
    await clickButton(host, '取消')
    expect(host.textContent).toContain('已取消本次配餐请求')

    // 关闭后重新打开，授权勾选必须已撤销
    await render(false)
    await render(true)
    const reopenedConsent = host.querySelector<HTMLInputElement>('.df-consent-check input[type="checkbox"]')!
    expect(reopenedConsent.checked).toBe(false)
    expect(findButton(host, '同意并请 AI 搭一桌').disabled).toBe(true)

    // 外部模型降级 + 单换一道
    vi.mocked(callAi)
      .mockResolvedValueOnce({
        source: 'local',
        message: '外部模型请求超时，已改用内置规则配餐。整桌合计约 22 分钟。',
        dishIds: ['d-onion-pork', 'd-soup'],
      })
      .mockResolvedValueOnce({
        source: 'local',
        message: '已换一道。',
        dishIds: ['d-onion-pork', 'd-greens'],
      })

    await act(async () => {
      reopenedConsent.click()
    })
    await clickButton(host, '同意并请 AI 搭一桌')
    expect(host.textContent).toContain('已回退本店规则')
    expect(host.textContent).toContain('洋葱炒瘦肉')
    expect(host.textContent).toContain('番茄蛋汤')

    const swapButtons = [...host.querySelectorAll('button')].filter(b => b.textContent?.includes('换一道'))
    expect(swapButtons).toHaveLength(2)
    await act(async () => {
      swapButtons[1].click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })

    expect(host.textContent).toContain('洋葱炒瘦肉')
    expect(host.textContent).toContain('清炒时蔬')
    expect(host.textContent).not.toContain('番茄蛋汤')
  })

  test('已有保留菜与输入冲突的回执直接置顶显示，不藏在明细里', async () => {
    vi.mocked(callAi).mockResolvedValue({
      source: 'local',
      message:
        '未获得外发授权，已用内置规则配餐。约束：2人、少油清淡、不吃辣。保留的「麻婆豆腐」不完全符合本次约束，仍保留。整桌合计约 25 分钟。',
      dishIds: ['d-tofu', 'd-soup'],
    })

    const { host } = await setupDrawer({ trayIds: ['d-tofu'] })
    await setTextarea(host, '不吃辣')
    await clickButton(host, '清淡好消化')
    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')

    const details = host.querySelector('details.df-disclosure')!
    expect(details.hasAttribute('open')).toBe(false)

    const conflictBox = host.querySelector('.df-rec-conflict-box')!
    expect(conflictBox).not.toBeNull()
    expect(conflictBox.textContent).toContain('保留的已选菜与本次条件有冲突')
    expect(conflictBox.textContent).toContain('保留的「麻婆豆腐」不完全符合本次约束，仍保留。')
    expect(host.textContent).toContain('与本次条件冲突')
  })
})

describe('AiRecommendDrawer 采纳与忌口闭环', () => {
  test('待点单含忌口菜时服务端 400 直接显示冲突与操作，取消带上后采纳不合回冲突菜', async () => {
    const dishes = [
      makeDish('d-onion-egg', '洋葱炒鸡蛋', 12, ['洋葱', '鸡蛋']),
      makeDish('d-greens', '空心菜', 8, ['空心菜']),
      makeDish('d-onion-pork', '洋葱炒瘦肉', 15, ['洋葱', '瘦肉']),
    ]
    const conflictMessage =
      '待点单里的「洋葱炒鸡蛋」与本次忌口冲突；如需重新配餐，请取消“带上待点单”后再试，待点单保持不变。'
    vi.mocked(callAi).mockRejectedValueOnce(new ApiError(400, 'KEPT_AVOID_CONFLICT', conflictMessage))

    const { host, setTrayDishes, onClose, onOrderReady } = await setupDrawer({
      state: makeState(true, dishes),
      trayIds: ['d-onion-egg', 'd-greens'],
    })
    expect(findButton(host, '自己去挑菜')).toBeTruthy()
    await setTextarea(host, '今天不吃鸡蛋')
    const keepToggle = findSwitchCheckbox(host, '带上待点单')
    expect(keepToggle.checked).toBe(true)

    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')
    expect(vi.mocked(callAi).mock.calls[0][0]).toMatchObject({
      keepIds: ['d-onion-egg', 'd-greens'],
    })
    const formError = host.querySelector('[role="alert"]')!
    expect(formError.textContent).toContain('洋葱炒鸡蛋')
    expect(formError.textContent).toContain('取消“带上待点单”')
    expect(formError.textContent).toContain('待点单保持不变')
    expect(host.textContent).not.toContain('可以直接用本店规则配一桌')
    expect(setTrayDishes).not.toHaveBeenCalled()

    await setCheckbox(keepToggle, false)
    vi.mocked(callAi).mockResolvedValueOnce({
      source: 'local',
      message: '已用内置规则配餐。',
      dishIds: ['d-onion-pork', 'd-greens'],
    })
    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')
    expect(vi.mocked(callAi).mock.calls[1][0]).not.toHaveProperty('keepIds')
    expect(host.textContent).toContain('洋葱炒瘦肉')
    expect(host.textContent).toContain('空心菜')

    const conflictBanner = [...host.querySelectorAll('.df-inline-banner')].find(el =>
      el.textContent?.includes('不能和这桌合并'),
    )
    expect(conflictBanner?.textContent).toContain('洋葱炒鸡蛋')
    expect(conflictBanner?.textContent).toContain('与本次忌口冲突')
    expect(conflictBanner?.textContent).toContain('只用这桌')
    expect(conflictBanner?.textContent).toContain('采纳前不会更改待点单')
    expect([...host.querySelectorAll('button')].some(b => b.textContent?.includes('和这桌一起保留'))).toBe(false)
    expect(setTrayDishes).not.toHaveBeenCalled()

    await clickButton(host, '替换后核对')
    expect(setTrayDishes).toHaveBeenCalledTimes(1)
    expect(setTrayDishes).toHaveBeenCalledWith(['d-onion-pork', 'd-greens'])
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onOrderReady).toHaveBeenCalledTimes(1)
  })

  test('无冲突待点单仍可选只用这桌或一起保留，采纳前不改待点单', async () => {
    vi.mocked(callAi).mockResolvedValue({
      source: 'local',
      message: '已用内置规则配餐。',
      dishIds: ['d-onion-pork', 'd-soup'],
    })
    const { host, setTrayDishes, onClose } = await setupDrawer({ trayIds: ['d-greens'] })
    await setTextarea(host, '不吃辣')
    await setCheckbox(findSwitchCheckbox(host, '带上待点单'), false)
    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')
    expect(host.textContent).toContain('待点单里已有「清炒时蔬」，点单时怎么处理？')
    expect(findButton(host, '和这桌一起保留')).toBeTruthy()
    expect(findButton(host, '只用这桌替换')).toBeTruthy()
    expect(setTrayDishes).not.toHaveBeenCalled()

    expect(findButton(host, '只用这桌替换').getAttribute('aria-pressed')).toBe('true')
    expect(setTrayDishes).not.toHaveBeenCalled()
    await clickButton(host, '替换后核对')
    expect(setTrayDishes).toHaveBeenLastCalledWith(['d-onion-pork', 'd-soup'])

    await clickButton(host, '和这桌一起保留')
    await clickButton(host, '合并后核对')
    expect(setTrayDishes).toHaveBeenLastCalledWith(['d-greens', 'd-onion-pork', 'd-soup'])
    expect(setTrayDishes).toHaveBeenCalledTimes(2)
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  test.each([15, null])('把待点菜合回时按整桌提示热量和时限，替换后恢复推荐值（旧菜耗时 %s）', async minutes => {
    vi.mocked(callAi).mockResolvedValueOnce({
      source: 'local', message: '已用本店规则配餐。', dishIds: ['d-onion-pork'],
    })
    const dishes = sampleDishes.map(dish => dish.id === 'd-greens'
      ? { ...dish, manualKcal: 200, minutes }
      : { ...dish, manualKcal: 350 })
    const { host, setTrayDishes } = await setupDrawer({ state: makeState(true, dishes), trayIds: ['d-greens'] })
    await setCheckbox(findSwitchCheckbox(host, '带上待点单'), false)
    await clickButton(host, '20分钟内')
    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')
    expect(host.textContent).toContain('推荐 1 道 · 整桌合计约 12 分钟')
    await clickButton(host, '和这桌一起保留')
    const summary = host.querySelector('.rec-tray-banner [role=status]')!
    expect(summary.textContent).toContain(minutes ? '合并后共 2 道，整桌合计约 27 分钟' : '另有 1 道未填耗时')
    expect(summary.textContent).toContain(minutes ? '超过 20 分钟' : '无法核对时限')
    expect(host.textContent).toContain('550')
    await clickButton(host, '只用这桌替换')
    expect(host.querySelector('.rec-tray-banner [role=status]')).toBeNull()
    expect(host.textContent).not.toContain('550')
    expect(host.textContent).toContain('350')
    expect(setTrayDishes).not.toHaveBeenCalled()
  })

  test('结果内菜同步下架时阻止采纳并明确重新配餐', async () => {
    vi.mocked(callAi).mockResolvedValue({
      source: 'local',
      message: '已用内置规则配餐。',
      dishIds: ['d-onion-pork', 'd-soup'],
    })
    const { host, updateState, setTrayDishes, onClose } = await setupDrawer()
    await setTextarea(host, '今天想吃点家常菜')
    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')
    expect(findButton(host, '就按这桌点单').disabled).toBe(false)

    await updateState(
      makeState(true, sampleDishes.map(d => (d.id === 'd-soup' ? { ...d, archived: true } : d))),
    )
    expect(findButton(host, '就按这桌点单').disabled).toBe(true)
    const notice = host.querySelector('.notice-amber[role="alert"]')!
    expect(notice.textContent).toContain('「番茄蛋汤」已下架')
    expect(notice.textContent).toContain('重新配餐')
    await act(async () => {
      findButton(host, '就按这桌点单').click()
    })
    expect(setTrayDishes).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  test('结果内菜同步后变成忌口时阻止采纳并明确重新配餐', async () => {
    vi.mocked(callAi).mockResolvedValue({
      source: 'local',
      message: '已用内置规则配餐。',
      dishIds: ['d-onion-pork', 'd-greens'],
    })
    const { host, updateState, setTrayDishes, onClose } = await setupDrawer()
    await setTextarea(host, '今天不吃鸡蛋')
    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')
    expect(findButton(host, '就按这桌点单').disabled).toBe(false)

    await updateState(
      makeState(
        true,
        sampleDishes.map(d =>
          d.id === 'd-onion-pork'
            ? {
                ...d,
                ingredients: ['洋葱', '瘦肉', '鸡蛋'].map(name => ({ name, quantity: 100, unit: '克' })),
              }
            : d,
        ),
      ),
    )
    expect(findButton(host, '就按这桌点单').disabled).toBe(true)
    const notice = host.querySelector('.notice-amber[role="alert"]')!
    expect(notice.textContent).toContain('「洋葱炒瘦肉」现在与本次忌口冲突')
    expect(notice.textContent).toContain('重新配餐')
    expect(host.textContent).toContain('与本次忌口冲突')
    await act(async () => {
      findButton(host, '就按这桌点单').click()
    })
    expect(setTrayDishes).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  test('结果页换菜遇服务端明确冲突时直接显示且不提供本店规则重试', async () => {
    vi.mocked(callAi)
      .mockResolvedValueOnce({
        source: 'local',
        message: '已用内置规则配餐。',
        dishIds: ['d-onion-pork', 'd-greens'],
      })
      .mockRejectedValueOnce(
        new ApiError(
          400,
          'KEPT_AVOID_CONFLICT',
          '待点单里的「洋葱炒鸡蛋」与本次忌口冲突；如需重新配餐，请取消“带上待点单”后再试，待点单保持不变。',
        ),
      )
    const { host, setTrayDishes } = await setupDrawer()
    await setTextarea(host, '今天不吃鸡蛋')
    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')
    await clickButton(host, '换一道')

    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('洋葱炒鸡蛋')
    expect(alert.textContent).toContain('取消“带上待点单”')
    expect(alert.textContent).toContain('待点单保持不变')
    expect([...host.querySelectorAll('button')].some(b => b.textContent?.includes('改用本店规则重试'))).toBe(false)
    expect(host.textContent).not.toContain('可以直接用本店规则配一桌')
    expect(host.textContent).toContain('洋葱炒瘦肉')
    expect(host.textContent).toContain('清炒时蔬')
    expect(setTrayDishes).not.toHaveBeenCalled()
  })
})

describe('AiRecommendDrawer 移动首屏层级与信息曝光', () => {
  const follows = (before: Element, after: Element) =>
    Boolean(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING)

  test('结果页首屏按页眉、菜品实拍图、热量到折叠明细排序，关键明细不漏也不压首屏', async () => {
    const dishes: Dish[] = [
      {
        ...makeDish('d-onion-pork', '洋葱炒瘦肉', 12, ['洋葱', '瘦肉']),
        photo: 'p-onion-pork',
        manualKcal: 260,
      },
      {
        ...makeDish('d-soup', '番茄蛋汤', 10, []),
        ingredients: [
          { name: '番茄', quantity: 100, unit: '克' },
          { name: '鸡蛋', quantity: 1, unit: '个' },
        ],
      },
    ]
    vi.mocked(callAi).mockResolvedValueOnce({
      source: 'local',
      message: '已用内置规则配餐。已避开辣味菜品。',
      dishIds: ['d-onion-pork', 'd-soup'],
    })

    const { host } = await setupDrawer({ state: makeState(true, dishes) })
    await setTextarea(host, '家里有洋葱，不吃辣')
    await clickButton(host, '30分钟内')
    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')

    const head = host.querySelector('.rec-result-head')!
    const dishList = host.querySelector('.rec-dish-list')!
    const energyBox = host.querySelector('.energy-compact')!
    const details = host.querySelector('details.df-disclosure')!

    expect(head.textContent).toContain('本店规则搭配')
    expect(head.textContent).toContain('目标 30 分钟内')
    expect(head.textContent).toContain('不吃辣')

    const img = dishList.querySelector<HTMLImageElement>('img[alt="洋葱炒瘦肉"]')!
    expect(img).not.toBeNull()
    expect(img.getAttribute('loading')).toBe('eager')
    expect(dishList.querySelectorAll('.rec-dish-swap-btn')).toHaveLength(2)

    expect(energyBox.textContent).toContain('热量未算全')
    expect(energyBox.textContent).toContain('仅已知部分')
    expect(energyBox.textContent).toContain('未计入')
    expect(energyBox.textContent).toContain('鸡蛋')

    expect(details.hasAttribute('open')).toBe(false)
    expect(details.contains(dishList)).toBe(false)
    expect(details.contains(energyBox)).toBe(false)
    expect(details.querySelector('.ux-rec-audit')?.textContent).toContain('常备食材')
    expect(details.textContent).toContain('已用内置规则配餐')

    expect(follows(head, dishList)).toBe(true)
    expect(follows(dishList, energyBox)).toBe(true)
    expect(follows(energyBox, details)).toBe(true)

    const footer = host.querySelector('.rec-footer-stack')!
    expect(footer.textContent).toContain('改条件')
    expect(footer.textContent).toContain('换一桌')
    expect(footer.textContent).toContain('就按这桌点单')
  })

  test('外发回退与保留菜冲突置顶于菜品之前且不藏在折叠区内', async () => {
    const dishes: Dish[] = [
      { ...makeDish('d-tofu', '麻婆豆腐', 15, ['豆腐', '辣椒']), photo: 'p-tofu' },
      { ...makeDish('d-greens', '清炒时蔬', 8, ['青菜']), photo: 'p-greens' },
    ]
    vi.mocked(callAi).mockResolvedValueOnce({
      source: 'local',
      message: '外部模型请求超时，已改用内置规则配餐。保留的「麻婆豆腐」不完全符合本次约束，仍保留。',
      dishIds: ['d-tofu', 'd-greens'],
    })

    const { host } = await setupDrawer({
      state: makeState(true, dishes),
      trayIds: ['d-tofu'],
    })
    await setTextarea(host, '不吃辣')
    await setCheckbox(findSwitchCheckbox(host, '本次同意发送上述配餐信息'), true)
    await clickButton(host, '同意并请 AI 搭一桌')

    const fallbackStrip = host.querySelector('.rec-fallback-strip[role="status"]')!
    const head = host.querySelector('.rec-result-head')!
    const conflictBox = host.querySelector('.df-rec-conflict-box[role="alert"]')!
    const dishList = host.querySelector('.rec-dish-list')!
    const details = host.querySelector('details.df-disclosure')!

    expect(details.hasAttribute('open')).toBe(false)
    expect(fallbackStrip.textContent).toContain('已回退本店规则')
    expect(conflictBox.textContent).toContain('保留的已选菜与本次条件有冲突')
    expect(details.contains(fallbackStrip)).toBe(false)
    expect(details.contains(conflictBox)).toBe(false)

    expect(follows(fallbackStrip, head)).toBe(true)
    expect(follows(head, conflictBox)).toBe(true)
    expect(follows(conflictBox, dishList)).toBe(true)
  })

  test('待点单额外忌口冲突提示外显于菜品之后、折叠区之前', async () => {
    const dishes: Dish[] = [
      { ...makeDish('d-onion-egg', '洋葱炒鸡蛋', 12, ['洋葱', '鸡蛋']), photo: 'p-egg' },
      { ...makeDish('d-onion-pork', '洋葱炒瘦肉', 12, ['洋葱', '瘦肉']), photo: 'p-pork' },
      makeDish('d-greens', '清炒时蔬', 8, ['青菜']),
    ]
    vi.mocked(callAi).mockResolvedValueOnce({
      source: 'local',
      message: '已用内置规则配餐。',
      dishIds: ['d-onion-pork', 'd-greens'],
    })

    const { host } = await setupDrawer({
      state: makeState(true, dishes),
      trayIds: ['d-onion-egg'],
    })
    await setTextarea(host, '今天不吃鸡蛋')
    await setCheckbox(findSwitchCheckbox(host, '带上待点单'), false)
    await clickButton(host, '不用外部 AI，直接按本店规则配一桌')

    const dishList = host.querySelector('.rec-dish-list')!
    const trayConflict = host.querySelector('.rec-tray-banner[role="alert"]')!
    const details = host.querySelector('details.df-disclosure')!

    expect(details.hasAttribute('open')).toBe(false)
    expect(details.contains(trayConflict)).toBe(false)
    expect(trayConflict.textContent).toContain('洋葱炒鸡蛋')
    expect(trayConflict.textContent).toContain('不能和这桌合并')
    expect(follows(dishList, trayConflict)).toBe(true)
    expect(follows(trayConflict, details)).toBe(true)
  })

  test('表单开关无障碍名称、六档时长选项与外发隐私声明完整保留', async () => {
    const { host } = await setupDrawer({ trayIds: ['d-greens'] })

    expect(host.querySelector('input[type="checkbox"][aria-label="带上待点单里已选的 1 道菜"]')).not.toBeNull()
    expect(host.querySelector('input[type="checkbox"][aria-label="参考我的收藏与偏好"]')).not.toBeNull()
    expect(host.querySelector('input[type="checkbox"][aria-label="本次同意发送上述配餐信息"]')).not.toBeNull()

    const timeButtons = [...host.querySelectorAll<HTMLButtonElement>('.rec-time-grid button[aria-pressed]')]
    expect(timeButtons.map(btn => btn.textContent?.trim())).toEqual([
      '不限时长',
      '20分钟内',
      '30分钟内',
      '45分钟内',
      '60分钟内',
      '90分钟内',
    ])

    const consentPanel = host.querySelector('.df-consent-panel')!
    expect(consentPanel.textContent).toContain('不含账号、照片')
    expect(consentPanel.textContent).toContain('关闭失效')
  })
})
