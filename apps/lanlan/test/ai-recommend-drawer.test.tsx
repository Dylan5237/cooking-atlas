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

function makeState(aiText = true): State {
  return {
    id: 'rest-1',
    me,
    name: '兰兰餐厅',
    hours: '主厨下班后',
    pantry: ['鸡蛋', '大米'],
    members: [me],
    dishes: sampleDishes,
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
  onClose?: () => void
  onOrderReady?: () => void
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const state = makeState(options.aiText ?? true)
  const setTrayDishes = vi.fn()
  const executeCommand = vi.fn().mockResolvedValue({ ok: true, state })

  vi.mocked(useApp).mockReturnValue({
    state,
    isOnline: true,
    tray: { dishIds: options.trayIds ?? [], date: '2026-12-16', slot: 'dinner', note: '' },
    setTrayDishes,
    executeCommand,
    isCommandBusy: () => false,
  } as unknown as ReturnType<typeof useApp>)

  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted = { root, host }

  const onClose = options.onClose ?? vi.fn()
  const onOrderReady = options.onOrderReady ?? vi.fn()

  const render = async (open: boolean) => {
    await act(async () => {
      root.render(createElement(AiRecommendDrawer, { open, onClose, onOrderReady }))
    })
  }

  await render(true)
  return { host, render, setTrayDishes, onClose, onOrderReady }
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
