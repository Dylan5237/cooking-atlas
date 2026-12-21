// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Dish, Meal, Person, State } from '../contract'
import { CompleteMealDialog } from '../src/components/CompleteMealDialog'
import { computeAllDishStats } from '../src/lib/domainView'
import { MenuPage } from '../src/pages/MenuPage'
import { FeedbackButton } from '../src/components/FeedbackButton'
import { ShoppingPage } from '../src/pages/ShoppingPage'
import { useApp } from '../src/state/AppContext'

vi.mock('../src/state/AppContext', () => ({ useApp: vi.fn() }))

const NOW = '2026-12-16T12:00:00Z'
const CHEF: Person = { id: 'p-chef', role: 'chef', name: '森几', avatar: null }
const TASTER: Person = { id: 'p-taster', role: 'taster', name: '晓兰', avatar: null }

function makeDish(id: string, title: string, category: string, signature = false): Dish {
  return {
    id,
    title,
    category,
    photo: null,
    description: '',
    minutes: 15,
    servings: 2,
    manualKcal: null,
    ingredients: [{ name: '番茄', quantity: 2, unit: '个' }],
    steps: ['下锅炒匀'],
    signature,
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
    archived: false,
  }
}

function makeBaseState(overrides: Partial<State> = {}): State {
  return {
    id: 'rest-picnic',
    me: TASTER,
    name: '兰兰餐厅',
    hours: '主厨下班后',
    members: [CHEF, TASTER],
    pantry: ['盐'],
    dishes: [
      makeDish('d-noodle', '番茄牛肉面', '主食', true),
      makeDish('d-fish', '清蒸鲈鱼', '热菜', false),
    ],
    meals: [],
    wishes: [],
    favorites: {},
    revision: 5,
    invite: null,
    ai: { text: false, vision: false },
    ...overrides,
  }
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

function mockAppContext(
  state: State,
  overrides: Partial<ReturnType<typeof useApp>> = {},
) {
  const executeCommand = vi.fn().mockResolvedValue({ ok: true, state })
  const syncNow = vi.fn().mockResolvedValue(undefined)
  const setPantryOpen = vi.fn()
  const setAiRecommendOpen = vi.fn()
  const toggleTrayDish = vi.fn()
  const setDishEditor = vi.fn()
  const pushToast = vi.fn()

  vi.mocked(useApp).mockReturnValue({
    state,
    dishStats: computeAllDishStats(state),
    tray: { dishIds: [], date: '2026-12-16', slot: 'dinner', note: '' },
    toggleTrayDish,
    setDishEditor,
    setAiRecommendOpen,
    setPantryOpen,
    executeCommand,
    isCommandBusy: () => false,
    syncNow,
    pushToast,
    isOnline: true,
    syncIssue: 'none',
    bootStatus: 'ready',
    bootError: null,
    setupRequired: false,
    registrationClosed: true,
    tonightTargetMealId: null,
    clearTonightTargetMealId: vi.fn(),
    authNotice: null,
    toasts: [],
    dismissToast: vi.fn(),
    reloadAll: vi.fn(),
    loginOrJoin: vi.fn(),
    signOut: vi.fn(),
    setTrayDishes: vi.fn(),
    updateTrayMeta: vi.fn(),
    clearTray: vi.fn(),
    lightbox: null,
    openLightbox: vi.fn(),
    closeLightbox: vi.fn(),
    orderSheetOpen: false,
    setOrderSheetOpen: vi.fn(),
    aiRecommendOpen: false,
    pantryOpen: false,
    dishEditor: null,
    memoryDrawer: null,
    setMemoryDrawer: vi.fn(),
    setNavigator: vi.fn(),
    ...overrides,
  } as unknown as ReturnType<typeof useApp>)

  return { executeCommand, syncNow, setAiRecommendOpen, toggleTrayDish }
}

async function mountNode(node: ReturnType<typeof createElement>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('scrollTo', vi.fn())
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted = { root, host }
  await act(async () => {
    root.render(node)
  })
  return host
}

test('反馈收起时不显示表单，展开时定位菜品和当前弹窗，提交失败保留输入', async () => {
  await import('../src/components/FeedbackPanel')
  const { executeCommand } = mockAppContext(makeBaseState())
  executeCommand.mockResolvedValueOnce({ ok: false, error: { message: '网络异常' } })
  const host = await mountNode(createElement(FeedbackButton, { route: { name: 'dish', id: 'd-fish' } }))
  expect(host.querySelector('textarea')).toBeNull()
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-label', '编辑菜品')
  host.appendChild(dialog)
  await act(async () => host.querySelector('button')!.click())
  const field = host.querySelector('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '按钮太大了')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const submit = host.querySelector<HTMLButtonElement>('.drawer-foot button')!
  await act(async () => submit.click())
  expect(field.value).toBe('按钮太大了')
  expect(host.textContent).toContain('网络异常')
  expect(executeCommand.mock.calls[0][0]).toEqual({
    type: 'feedback', page: '菜品详情 · 清蒸鲈鱼 / 编辑菜品',
    text: '按钮太大了', viewport: window.innerWidth + '×' + window.innerHeight,
  })
  await act(async () => submit.click())
  expect(host.querySelector('textarea')).toBeNull()
})

describe('Plan C 野餐俱乐部关键交互与边界流', () => {
  test('ShoppingPage 空篮态提示确认菜单或去点一桌', async () => {
    const emptyState = makeBaseState({ meals: [] })
    mockAppContext(emptyState)
    const onGoMenu = vi.fn()
    const host = await mountNode(
      createElement(ShoppingPage, {
        onGoMenu,
        onOpenTonight: vi.fn(),
      }),
    )

    expect(host.textContent).toContain('菜篮子还是空的')
    const goMenuBtn = [...host.querySelectorAll('button')].find(b =>
      b.textContent?.includes('去菜单点一桌'),
    )!
    expect(goMenuBtn).toBeDefined()
    await act(async () => goMenuBtn.click())
    expect(onGoMenu).toHaveBeenCalledTimes(1)
  })

  test('ShoppingPage 展示已备 X/Y、加项命令以及 409 并发冲突不覆盖护栏', async () => {
    const confirmedMeal: Meal = {
      id: 'meal-shop-1',
      date: '2026-12-16',
      slot: 'dinner',
      by: TASTER.id,
      note: '',
      requestedIds: ['d-noodle'],
      dishIds: ['d-noodle'],
      reply: '',
      status: 'confirmed',
      version: 3,
      createdAt: NOW,
      updatedAt: NOW,
      completedAt: null,
      snapshots: [{ id: 'd-noodle', title: '番茄牛肉面', photo: null }],
      shopping: [
        {
          id: 'item-1',
          name: '牛腩',
          displayQuantity: '500克',
          status: 'needed',
          dishIds: ['d-noodle'],
        },
        {
          id: 'item-2',
          name: '番茄',
          displayQuantity: '2个',
          status: 'purchased',
          dishIds: ['d-noodle'],
        },
      ],
      memories: [],
    }
    const baseState = makeBaseState({ meals: [confirmedMeal] })
    const conflictRemoteState = makeBaseState({
      revision: 6,
      meals: [
        {
          ...confirmedMeal,
          version: 4,
          shopping: [
            { ...confirmedMeal.shopping[0], status: 'have' },
            confirmedMeal.shopping[1],
          ],
        },
      ],
    })

    const executeCommand = vi.fn().mockImplementation(async cmd => {
      if (cmd.type === 'shop') {
        return {
          ok: false,
          conflict: true,
          error: { status: 409, code: 'VERSION_CONFLICT', message: '版本已变化' },
          latestState: conflictRemoteState,
        }
      }
      return { ok: true, state: baseState }
    })
    const { syncNow } = mockAppContext(baseState, { executeCommand })

    const host = await mountNode(
      createElement(ShoppingPage, {
        onGoMenu: vi.fn(),
        onOpenTonight: vi.fn(),
      }),
    )

    expect(host.textContent).toContain('已备 1/2')
    expect(host.querySelector('.ll-shopping-basket-img')).not.toBeNull()

    // 手动加买一项
    const extraInput = host.querySelector<HTMLInputElement>('input[aria-label="临时加买一项"]')!
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      valueSetter.call(extraInput, '小葱')
      extraInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const addExtraBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('加项'))!
    await act(async () => {
      addExtraBtn.click()
    })
    expect(executeCommand).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'extra', id: 'meal-shop-1', name: '小葱' }),
      expect.any(Object),
    )

    // 触发远端已变为 'have' 的并发冲突：不得静默覆盖，显示虚线冲突提示并支持同步最新清单
    const buyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="标记已买到 牛腩"]')!
    await act(async () => {
      buyBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    const conflictAlert = host.querySelector('.ll-dashed-alert[role="alert"]')
    expect(conflictAlert).not.toBeNull()
    expect(conflictAlert?.textContent).toContain('清单已在另一端更新')
    expect(conflictAlert?.textContent).toContain('本顿家有')

    const syncBtn = [...(conflictAlert?.querySelectorAll('button') ?? [])].find(b =>
      b.textContent?.includes('同步最新清单'),
    )!
    await act(async () => syncBtn.click())
    expect(syncNow).toHaveBeenCalledTimes(1)
  })

  test('CompleteMealDialog 展示庆祝插图、实菜名称及提前完成警告', async () => {
    const onConfirm = vi.fn()
    const onClose = vi.fn()
    const host = await mountNode(
      createElement(CompleteMealDialog, {
        open: true,
        dishNames: ['番茄牛肉面', '清蒸鲈鱼'],
        isEarlyCompletion: true,
        onClose,
        onConfirm,
      }),
    )

    expect(document.body.querySelector('.ll-celebration-img')).not.toBeNull()
    expect(document.body.textContent).toContain('番茄牛肉面、清蒸鲈鱼')
    expect(document.body.textContent).toContain('采购清单还有未勾选食材')

    const confirmBtn = [...document.body.querySelectorAll('button')].find(b =>
      b.textContent?.includes('上菜开饭，归档日记'),
    )!
    await act(async () => confirmBtn.click())
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(host).toBeDefined()
  })

  test('MenuPage 展示真实今日推荐舞台、支持按主食筛选及快速入口（不含假菜图）', async () => {
    const state = makeBaseState({
      dishes: [
        makeDish('d-noodle', '番茄牛肉面', '主食', true),
        makeDish('d-fish', '清蒸鲈鱼', '热菜', false),
        makeDish('d-soup', '玉米排骨汤', '汤羹', false),
        makeDish('d-greens', '白灼菜心', '素菜', false),
      ],
    })
    const { setAiRecommendOpen } = mockAppContext(state)
    const onOpenWishes = vi.fn()
    const host = await mountNode(
      createElement(MenuPage, {
        onOpenDish: vi.fn(),
        onOpenWishes,
      }),
    )

    const heroStage = host.querySelector('.ll-hero-stage')
    expect(heroStage).not.toBeNull()
    expect(heroStage?.textContent).toContain('番茄牛肉面')
    // 绝不用静态截图或假图冒充菜品照：无照片菜品应使用 FallbackCard
    expect(heroStage?.querySelectorAll('.ll-hero-dish-plate img').length).toBe(0)

    const aiPill = [...(heroStage?.querySelectorAll('button') ?? [])].find(b =>
      b.textContent?.includes('配一桌'),
    )!
    await act(async () => aiPill.click())
    expect(setAiRecommendOpen).toHaveBeenCalledWith(true)

    const wishPill = [...(heroStage?.querySelectorAll('button') ?? [])].find(b =>
      b.textContent?.includes('许愿'),
    )!
    await act(async () => wishPill.click())
    expect(onOpenWishes).toHaveBeenCalledTimes(1)

    const mainFoodBtn = [...host.querySelectorAll('.mm-cat-btn')].find(
      b => b.textContent?.trim() === '主食',
    ) as HTMLButtonElement
    expect(mainFoodBtn).toBeDefined()
    await act(async () => mainFoodBtn.click())
    expect(host.querySelectorAll('.staple-index .dish-list-row').length).toBe(1)
    expect(host.querySelector('.staple-title')?.textContent).toBe('主食分类图鉴')
    expect(host.textContent).toContain('番茄牛肉面')

    // 离开「主食」后恢复画册视图，不篡改持久化 viewMode
    const allBtn = [...host.querySelectorAll('.mm-cat-btn')].find(
      b => b.textContent?.trim() === '全部',
    ) as HTMLButtonElement
    await act(async () => allBtn.click())
    expect(host.querySelector('.staple-index')).toBeNull()
    expect(host.querySelector('.dish-grid')).not.toBeNull()
  })

  test('MenuPage 点击左侧店招触发 onOpenSettings', async () => {
    const state = makeBaseState()
    mockAppContext(state)
    const onOpenSettings = vi.fn()
    const host = await mountNode(
      createElement(MenuPage, {
        onOpenDish: vi.fn(),
        onOpenSettings,
        onOpenWishes: vi.fn(),
      }),
    )

    const brandBtn = host.querySelector<HTMLButtonElement>('.mm-brand-trigger')!
    expect(brandBtn).not.toBeNull()
    await act(async () => brandBtn.click())
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })
})
