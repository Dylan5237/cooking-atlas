// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Dish, State } from '../contract'
import { AppShell } from '../src/components/AppShell'
import { OrderSheet } from '../src/components/OrderSheet'
import { MobileOrderTray } from '../src/components/OrderTrayBar'
import { ToastHost } from '../src/components/ToastHost'
import { computeAllDishStats } from '../src/lib/domainView'
import { DishDetailPage } from '../src/pages/DishDetailPage'
import { MenuPage } from '../src/pages/MenuPage'
import { useApp } from '../src/state/AppContext'

vi.mock('../src/state/AppContext', () => ({ useApp: vi.fn() }))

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
    createdAt: '2026-12-15T18:30:00Z',
    updatedAt: '2026-12-15T18:30:00Z',
    version: 1,
    archived: false,
    ...overrides,
  }
}

function makeState(overrides: Partial<State> = {}): State {
  const me = { id: 'chef', role: 'chef' as const, name: '森几', avatar: null }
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
    revision: 1,
    invite: null,
    ai: { text: false, vision: false },
    ...overrides,
  }
}

function mockApp(state: State, trayDishIds: string[] = []) {
  const dishStats = computeAllDishStats(state)
  const toggleTrayDish = vi.fn()
  const value = {
    state,
    dishStats,
    syncIssue: 'none' as const,
    syncNow: vi.fn(),
    tray: { date: '2026-12-16', slot: 'dinner' as const, dishIds: trayDishIds, note: '' },
    toggleTrayDish,
    setTrayDishes: vi.fn(),
    updateTrayMeta: vi.fn(),
    clearTray: vi.fn(),
    setDishEditor: vi.fn(),
    setAiRecommendOpen: vi.fn(),
    executeCommand: vi.fn(),
    isCommandBusy: () => false,
    pushToast: vi.fn(),
    openLightbox: vi.fn(),
  }
  vi.mocked(useApp).mockReturnValue(value as unknown as ReturnType<typeof useApp>)
  return value
}

const mounted: { root: Root; host: HTMLElement }[] = []

function setupMount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  return {
    host,
    render: (el: ReactElement) =>
      act(async () => {
        root.render(el)
      }),
  }
}

function buttonWithText(host: HTMLElement, text: string): HTMLButtonElement {
  const btn = Array.from(host.querySelectorAll('button')).find(b =>
    (b.textContent ?? '').includes(text),
  )
  if (!btn) throw new Error(`未找到按钮：${text}`)
  return btn
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  localStorage.clear()
  window.scrollTo = vi.fn()
})

afterEach(async () => {
  for (const item of mounted.splice(0)) {
    await act(async () => item.root.unmount())
    item.host.remove()
  }
  localStorage.clear()
  vi.unstubAllGlobals()
})

test('DishDetailPage 统一单一点单入口、按有意义字段折行元信息并保留份数预览提示（LL-16 / LL-20 / LL-24）', async () => {
  const dish = makeDish({
    id: 'dish-egg',
    title: '洋葱炒鸡蛋',
    category: '快手菜',
    minutes: 10,
    ingredients: [
      { name: '鸡蛋', quantity: 100, unit: '克' },
      { name: '洋葱', quantity: 150, unit: '克' },
    ],
    steps: ['滑蛋炒匀'],
  })
  const fishDish = makeDish({
    id: 'dish-fish',
    title: '清蒸鲈鱼',
    category: '水产',
    minutes: 18,
    createdAt: '2026-10-30T08:00:00Z',
  })
  const archivedDish = makeDish({
    id: 'dish-old',
    title: '老卤牛腩',
    category: '荤菜',
    archived: true,
  })
  const state = makeState({
    dishes: [dish, fishDish, archivedDish],
    meals: [
      {
        id: 'meal-1',
        date: '2026-12-06',
        slot: 'dinner',
        by: 'chef',
        note: '',
        requestedIds: [fishDish.id],
        dishIds: [fishDish.id],
        reply: '',
        status: 'completed',
        version: 1,
        createdAt: '2026-12-06T10:00:00Z',
        updatedAt: '2026-12-06T12:00:00Z',
        completedAt: '2026-12-06T12:00:00Z',
        snapshots: [],
        shopping: [],
        memories: [
          {
            dishId: fishDish.id,
            by: 'chef',
            rating: 5,
            again: true,
            note: '鱼很嫩',
            photo: null,
            updatedAt: '2026-12-06T13:00:00Z',
          },
        ],
      },
      {
        id: 'meal-2',
        date: '2026-12-14',
        slot: 'dinner',
        by: 'chef',
        note: '',
        requestedIds: [fishDish.id],
        dishIds: [fishDish.id],
        reply: '',
        status: 'completed',
        version: 1,
        createdAt: '2026-12-14T10:00:00Z',
        updatedAt: '2026-12-14T12:00:00Z',
        completedAt: '2026-12-14T12:00:00Z',
        snapshots: [],
        shopping: [],
        memories: [],
      },
    ],
  })
  mockApp(state, [dish.id])
  const { host, render } = setupMount()

  await render(
    <AppShell
      detailDishId={dish.id}
      activeTab="menu"
      onNavigate={vi.fn()}
      floatingTray={<MobileOrderTray onOpenOrderSheet={vi.fn()} />}
    >
      <DishDetailPage
        dishId={dish.id}
        onBack={vi.fn()}
        onOpenJournalForDish={vi.fn()}
        onOpenTonight={vi.fn()}
      />
    </AppShell>,
  )

  const backBtn = host.querySelector('.page-topbar button')!
  expect(backBtn.textContent?.trim()).toBe('返回菜单')

  expect(host.querySelector('.floating-tray')).toBeNull()
  const checkoutButtons = Array.from(host.querySelectorAll('button')).filter(b =>
    (b.textContent ?? '').includes('去点单'),
  )
  expect(checkoutButtons).toHaveLength(1)
  expect(checkoutButtons[0].textContent).toContain('去点单 · 1 道')

  const primaryBtn = host.querySelector<HTMLButtonElement>('.dish-detail-order-primary')
  expect(primaryBtn).not.toBeNull()
  expect(primaryBtn!.getAttribute('aria-pressed')).toBe('true')
  expect(primaryBtn!.textContent).toContain('已选 · 移出')

  expect(host.textContent).toContain('仅预览换算，点单与采购固定按 2 人份')

  const incBtn = host.querySelector<HTMLButtonElement>('button[aria-label="增加份数"]')!
  await act(async () => {
    incBtn.click()
  })
  expect(host.textContent).toContain('3 人份')
  const previewStatus = host.querySelector<HTMLElement>('.dish-servings-note.is-preview[role="status"]')
  expect(previewStatus).not.toBeNull()
  expect(previewStatus!.textContent).toContain('当前按 3 人份预览')
  expect(previewStatus!.textContent).toContain('点单与采购仍固定按 2 人份')

  await act(async () => {
    buttonWithText(host, '切回 2 人份').click()
  })
  expect(host.querySelector('.dish-servings-note.is-preview')).toBeNull()
  expect(host.textContent).toContain('2 人份')

  // 切换到未选中菜品时：保留加入待点与单一「去点单 · 1 道」，且「首做 2026-12-06」独立成字段不被拆断
  await render(
    <AppShell
      detailDishId={fishDish.id}
      activeTab="menu"
      onNavigate={vi.fn()}
      floatingTray={<MobileOrderTray onOpenOrderSheet={vi.fn()} />}
    >
      <DishDetailPage
        dishId={fishDish.id}
        onBack={vi.fn()}
        onOpenJournalForDish={vi.fn()}
        onOpenTonight={vi.fn()}
      />
    </AppShell>,
  )

  const fishMetaItems = Array.from(host.querySelectorAll('.dish-meta-item')).map(el => el.textContent?.trim())
  expect(fishMetaItems).toEqual([
    '水产',
    '约 18 分钟',
    '做过 2 次',
    '首做 2026-12-06',
    '评分 5',
    '上架 2026-10-30',
  ])
  expect(host.querySelector('.floating-tray')).toBeNull()
  expect(host.querySelector('.dish-detail-order-primary')?.textContent).toContain('加入待点')
  expect(host.querySelector('.dish-detail-order-checkout')?.textContent).toContain('去点单 · 1 道')

  // 查看已归档菜品或回到菜单时，全局悬浮托盘立刻恢复
  await render(
    <AppShell
      detailDishId={archivedDish.id}
      activeTab="menu"
      onNavigate={vi.fn()}
      floatingTray={<MobileOrderTray onOpenOrderSheet={vi.fn()} />}
    >
      <DishDetailPage
        dishId={archivedDish.id}
        onBack={vi.fn()}
        onOpenJournalForDish={vi.fn()}
        onOpenTonight={vi.fn()}
      />
    </AppShell>,
  )
  expect(host.querySelector('.dish-detail-dock')).toBeNull()
  expect(host.querySelector('.floating-tray')).not.toBeNull()
})

test('DishDetailPage 对未分类轻录菜按中国日期显示上架时间、不伪造录入人且无图时不误称凭照片上架（LL-25）', async () => {
  const noPhotoDish = makeDish({
    id: 'dish-text-only',
    title: '清炒菜心',
    category: '',
    photo: null,
    createdAt: '2026-12-15T18:30:00Z',
  })
  const state = makeState({ dishes: [noPhotoDish] })
  mockApp(state)
  const { host, render } = setupMount()

  await render(
    <DishDetailPage
      dishId={noPhotoDish.id}
      onBack={vi.fn()}
      onOpenJournalForDish={vi.fn()}
      onOpenTonight={vi.fn()}
    />,
  )

  const metaItems = Array.from(host.querySelectorAll('.dish-meta-item')).map(el => el.textContent?.trim())
  expect(metaItems).toEqual(['未分类', '上架 2026-12-16', '还没做过'])
  const text = host.textContent ?? ''
  expect(text).not.toContain('录入人')
  expect(text).toContain('先凭菜名上架了，照片、用料、步骤和热量都可以做饭时再补齐')
  expect(text).not.toContain('先凭照片和菜名上架了')
})

test('OrderSheet 明示固定 2 人份点单规则，且未分类菜品不伪装为家常菜（LL-20 / LL-25）', async () => {
  const uncategorized = makeDish({ id: 'd-plain', title: '盐水菜心', category: '' })
  const state = makeState({
    me: { id: 'taster', role: 'taster', name: '晓兰', avatar: null },
    members: [
      { id: 'chef', role: 'chef', name: '森几', avatar: null },
      { id: 'taster', role: 'taster', name: '晓兰', avatar: null },
    ],
    dishes: [uncategorized],
  })
  mockApp(state, [uncategorized.id])
  const { host, render } = setupMount()

  await render(<OrderSheet open onClose={vi.fn()} onOrdered={vi.fn()} />)

  const text = host.textContent ?? ''
  expect(text).toContain('固定 2 人份')
  expect(text).toContain('详情页份数仅作预览')
  const metaItems = Array.from(host.querySelectorAll('.order-sheet-meta-item')).map(el => el.textContent?.trim())
  expect(metaItems).toContain('1 道菜')
  expect(text).toContain('未分类')
  expect(text).not.toContain('家常菜')
  expect(text.indexOf('已选菜品')).toBeLessThan(text.indexOf('用餐日期'))
})

test('ToastHost 支持点击关闭按钮和轻点提示条关闭', async () => {
  const onDismiss = vi.fn()
  const { host, render } = setupMount()

  await render(
    <ToastHost
      toasts={[{ id: 't-1', kind: 'success', text: '已保存' }]}
      onDismiss={onDismiss}
    />,
  )

  const closeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="关闭提示"]')!
  expect(closeBtn).not.toBeNull()
  await act(async () => closeBtn.click())
  expect(onDismiss).toHaveBeenCalledWith('t-1')

  const item = host.querySelector<HTMLElement>('.toast-item')!
  await act(async () => item.click())
  expect(onDismiss).toHaveBeenCalledTimes(2)
})

test('MenuPage 空菜单明示菜名即可上架且不强迫拍照，未分类菜品在各视图显式展示未分类（LL-25）', async () => {
  const emptyState = makeState({ dishes: [] })
  mockApp(emptyState)
  const { host, render } = setupMount()

  await render(
    <MenuPage
      onOpenDish={vi.fn()}
      onOpenWishes={vi.fn()}
    />,
  )

  expect(host.textContent).toContain('只写菜名就能先上架，照片、用料和做法以后做饭时随时补')
  expect(host.textContent).toContain('录下第一道菜')
  expect(host.textContent).not.toContain('拍下第一道菜')

  const uncatDish = makeDish({ id: 'd-u1', title: '手撕包菜', category: '' })
  const oneDishState = makeState({ dishes: [uncatDish] })
  mockApp(oneDishState)
  await render(
    <MenuPage
      onOpenDish={vi.fn()}
      onOpenWishes={vi.fn()}
    />,
  )
  expect(host.querySelector('.dish-feature-meta')?.textContent).toContain('未分类')
  expect(host.textContent).not.toContain('家常菜牌')

  const twoDishesState = makeState({
    dishes: [uncatDish, makeDish({ id: 'd-u2', title: '白灼生菜', category: '' })],
  })
  mockApp(twoDishesState)
  await render(
    <MenuPage
      onOpenDish={vi.fn()}
      onOpenWishes={vi.fn()}
    />,
  )
  expect(host.querySelector('.dish-card-meta-lines')?.textContent).toContain('未分类')

  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="切换为目录视图"]')!.click()
  })
  expect(host.querySelector('.dish-list-sub')?.textContent).toContain('未分类')
})

function createViewportScrollHarness(spec: {
  width: number
  height: number
  topbarBottom?: number
  dockTop?: number
  bottomNavTop?: number
  scrollHeight?: number
  initialScrollY?: number
  docLayout: {
    stepperTop: number
    stepperHeight: number
    captionHeight: number
    previewHeight: number
    energyNormalHeight: number
    energyPartialHeight: number
    energyDetailsExtraHeight: number
  }
}) {
  const scrollState = { y: spec.initialScrollY ?? 0 }
  const scrollCalls: { top: number; behavior: ScrollBehavior | undefined }[] = []

  const origInnerWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth')
  const origInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight')
  const origScrollY = Object.getOwnPropertyDescriptor(window, 'scrollY')
  const origScrollHeight = Object.getOwnPropertyDescriptor(document.documentElement, 'scrollHeight')

  Object.defineProperty(window, 'innerWidth', { configurable: true, value: spec.width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: spec.height })
  Object.defineProperty(window, 'scrollY', {
    configurable: true,
    get: () => scrollState.y,
  })
  Object.defineProperty(document.documentElement, 'scrollHeight', {
    configurable: true,
    get: () => spec.scrollHeight ?? 1600,
  })

  window.scrollTo = vi.fn((arg: ScrollToOptions | number, yArg?: number) => {
    const nextTop = typeof arg === 'number' ? (yArg ?? 0) : (arg.top ?? scrollState.y)
    const behavior = typeof arg === 'number' ? undefined : arg.behavior
    scrollCalls.push({ top: nextTop, behavior })
    scrollState.y = nextTop
  }) as unknown as typeof window.scrollTo

  const makeRect = (top: number, bottom: number, width = spec.width): DOMRect => {
    const h = Math.max(0, bottom - top)
    return {
      top,
      bottom,
      left: 0,
      right: width,
      width,
      height: h,
      x: 0,
      y: top,
      toJSON: () => ({}),
    } as DOMRect
  }

  const getLayoutCoords = (el: Element) => {
    const page = el.closest('.dish-detail-page') ?? document
    const isPreview = Boolean(page.querySelector('.dish-servings-note.is-preview'))
    const noteHeight = isPreview ? spec.docLayout.previewHeight : spec.docLayout.captionHeight
    const stepperTop = spec.docLayout.stepperTop - scrollState.y
    const stepperBottom = stepperTop + spec.docLayout.stepperHeight
    const noteTop = stepperBottom + 8
    const noteBottom = noteTop + noteHeight
    const energyTop = noteBottom + 12
    return { stepperTop, stepperBottom, noteTop, noteBottom, energyTop }
  }

  const rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const isMobile = spec.width < 960
    if (this.classList.contains('page-topbar')) {
      return isMobile
        ? makeRect(0, spec.topbarBottom ?? 65)
        : makeRect(0 - scrollState.y, 56 - scrollState.y)
    }
    if (this.classList.contains('dish-detail-dock')) {
      return isMobile
        ? makeRect(spec.dockTop ?? spec.height - 118, spec.bottomNavTop ?? spec.height - 57)
        : makeRect(320 - scrollState.y, 364 - scrollState.y)
    }
    if (this.classList.contains('bottom-nav')) {
      return isMobile ? makeRect(spec.bottomNavTop ?? spec.height - 57, spec.height) : makeRect(0, 0, 0)
    }
    if (this.classList.contains('dish-ingredients-head')) {
      const { stepperTop, stepperBottom } = getLayoutCoords(this)
      return makeRect(stepperTop, stepperBottom)
    }
    if (this.classList.contains('dish-servings-note') || this.classList.contains('dish-servings-caption')) {
      const { noteTop, noteBottom } = getLayoutCoords(this)
      return makeRect(noteTop, noteBottom)
    }
    if (this.classList.contains('dish-servings-reset')) {
      const { noteTop, noteBottom } = getLayoutCoords(this)
      return makeRect(noteTop + 10, Math.min(noteBottom - 10, noteTop + 54), 104)
    }
    if (this.classList.contains('energy-card')) {
      const { energyTop } = getLayoutCoords(this)
      const baseHeight = this.classList.contains('is-partial')
        ? spec.docLayout.energyPartialHeight
        : spec.docLayout.energyNormalHeight
      const hasDetails = Boolean(this.querySelector('.energy-details'))
      const totalHeight = baseHeight + (hasDetails ? spec.docLayout.energyDetailsExtraHeight : 0)
      return makeRect(energyTop, energyTop + totalHeight)
    }
    if (this.nextElementSibling?.classList.contains('energy-details')) {
      const card = this.closest('.energy-card')
      const { energyTop } = getLayoutCoords(this)
      const baseHeight = card?.classList.contains('is-partial')
        ? spec.docLayout.energyPartialHeight
        : spec.docLayout.energyNormalHeight
      return makeRect(energyTop + 36, energyTop + baseHeight - 12)
    }
    return makeRect(0, 0, 0)
  })

  return {
    scrollState,
    scrollCalls,
    cleanup: () => {
      rectSpy.mockRestore()
      if (origInnerWidth) Object.defineProperty(window, 'innerWidth', origInnerWidth)
      if (origInnerHeight) Object.defineProperty(window, 'innerHeight', origInnerHeight)
      if (origScrollY) Object.defineProperty(window, 'scrollY', origScrollY)
      if (origScrollHeight) Object.defineProperty(document.documentElement, 'scrollHeight', origScrollHeight)
    },
  }
}

test('DishDetailPage 320x690 步进器刚露出调至 3 人份后按需最小滚动，连点不抖动且保留头图底栏（E1）', async () => {
  const dish = makeDish({
    id: 'dish-fish-e1',
    title: '清蒸鲈鱼',
    category: '水产',
    photo: 'photo-fish',
    minutes: 18,
    ingredients: [
      { name: '鸡蛋', quantity: 100, unit: '克' },
      { name: '姜片', quantity: null, unit: '适量' },
    ],
    steps: ['大火蒸 8 分钟'],
  })
  const state = makeState({ dishes: [dish] })
  mockApp(state, [dish.id])
  const harness = createViewportScrollHarness({
    width: 320,
    height: 690,
    topbarBottom: 65,
    dockTop: 572,
    bottomNavTop: 633,
    initialScrollY: 100,
    docLayout: {
      stepperTop: 620,
      stepperHeight: 44,
      captionHeight: 24,
      previewHeight: 68,
      energyNormalHeight: 120,
      energyPartialHeight: 176,
      energyDetailsExtraHeight: 160,
    },
  })

  try {
    const { host, render } = setupMount()
    await render(
      <AppShell
        detailDishId={dish.id}
        activeTab="menu"
        onNavigate={vi.fn()}
        floatingTray={<MobileOrderTray onOpenOrderSheet={vi.fn()} />}
      >
        <DishDetailPage
          dishId={dish.id}
          onBack={vi.fn()}
          onOpenJournalForDish={vi.fn()}
          onOpenTonight={vi.fn()}
        />
      </AppShell>,
    )

    // 初次挂载不劫持正常浏览
    expect(harness.scrollCalls).toHaveLength(0)

    const incBtn = host.querySelector<HTMLButtonElement>('button[aria-label="增加份数"]')!
    await act(async () => {
      incBtn.click()
    })

    expect(harness.scrollCalls).toHaveLength(1)
    expect(harness.scrollCalls[0]).toEqual({ top: 372, behavior: 'auto' })
    expect(harness.scrollState.y).toBe(372)

    // 步进器、预览提示、切回按钮和热量未算全卡均在 [65, 572] 可用视野内
    const stepperRect = host.querySelector('.dish-ingredients-head')!.getBoundingClientRect()
    const previewRect = host.querySelector('.dish-servings-note.is-preview')!.getBoundingClientRect()
    const resetRect = buttonWithText(host, '切回 2 人份').getBoundingClientRect()
    const energyCard = host.querySelector('.energy-card.is-partial')!
    const energyRect = energyCard.getBoundingClientRect()

    for (const r of [stepperRect, previewRect, resetRect, energyRect]) {
      expect(r.top).toBeGreaterThanOrEqual(65)
      expect(r.bottom).toBeLessThanOrEqual(572)
    }
    expect(energyCard.textContent).toContain('热量未算全，请勿当作整份')
    expect(energyCard.textContent).toContain('已知小计')

    // 头图、底部操作条和单一去点单入口保持完整
    expect(host.querySelector('.dish-hero-photo')).not.toBeNull()
    expect(host.querySelector('.dish-detail-dock')).not.toBeNull()
    expect(host.querySelectorAll('.dish-detail-order-checkout')).toHaveLength(1)

    // 连续点按 + / - 与切回 2 人份时均在安全区内，不再重复触发滚动
    await act(async () => {
      incBtn.click()
    })
    await act(async () => {
      incBtn.click()
    })
    const decBtn = host.querySelector<HTMLButtonElement>('button[aria-label="减少份数"]')!
    await act(async () => {
      decBtn.click()
    })
    await act(async () => {
      buttonWithText(host, '切回 2 人份').click()
    })
    expect(harness.scrollCalls).toHaveLength(1)
  } finally {
    harness.cleanup()
  }
})

test('DishDetailPage 430x900 热量遮挡时最小滚动、非份数操作与切菜不触发、桌面端不误滚动（E3）', async () => {
  const partialDish = makeDish({
    id: 'dish-e3',
    title: '葱油鸡',
    category: '荤菜',
    photo: 'photo-chicken',
    ingredients: [
      { name: '鸡蛋', quantity: 100, unit: '克' },
      { name: '葱丝', quantity: null, unit: '少许' },
    ],
    steps: ['淋热油'],
  })
  const otherDish = makeDish({
    id: 'dish-e3-2',
    title: '蒜蓉青菜',
    category: '素菜',
    ingredients: [{ name: '洋葱', quantity: 150, unit: '克' }],
    steps: ['清炒'],
  })
  const state = makeState({ dishes: [partialDish, otherDish] })
  mockApp(state, [partialDish.id])

  const mobileHarness = createViewportScrollHarness({
    width: 430,
    height: 900,
    topbarBottom: 65,
    dockTop: 782,
    bottomNavTop: 843,
    initialScrollY: 0,
    docLayout: {
      stepperTop: 558,
      stepperHeight: 44,
      captionHeight: 24,
      previewHeight: 68,
      energyNormalHeight: 120,
      energyPartialHeight: 196,
      energyDetailsExtraHeight: 160,
    },
  })

  try {
    const { host, render } = setupMount()
    await render(
      <AppShell
        detailDishId={partialDish.id}
        activeTab="menu"
        onNavigate={vi.fn()}
        floatingTray={<MobileOrderTray onOpenOrderSheet={vi.fn()} />}
      >
        <DishDetailPage
          dishId={partialDish.id}
          onBack={vi.fn()}
          onOpenJournalForDish={vi.fn()}
          onOpenTonight={vi.fn()}
        />
      </AppShell>,
    )

    expect(mobileHarness.scrollCalls).toHaveLength(0)

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="增加份数"]')!.click()
    })

    expect(mobileHarness.scrollCalls).toHaveLength(1)
    expect(mobileHarness.scrollCalls[0]).toEqual({ top: 120, behavior: 'auto' })
    const stepperRect = host.querySelector('.dish-ingredients-head')!.getBoundingClientRect()
    const energyRect = host.querySelector('.energy-card.is-partial')!.getBoundingClientRect()
    expect(stepperRect.top).toBeGreaterThanOrEqual(65)
    expect(energyRect.bottom).toBeLessThanOrEqual(782)

    // 展开「怎么算的」说明不劫持滚动
    await act(async () => {
      host.querySelector<HTMLButtonElement>('.energy-toggle')!.click()
    })
    expect(mobileHarness.scrollCalls).toHaveLength(1)

    // 切换菜品不触发滚动
    await render(
      <AppShell
        detailDishId={otherDish.id}
        activeTab="menu"
        onNavigate={vi.fn()}
        floatingTray={<MobileOrderTray onOpenOrderSheet={vi.fn()} />}
      >
        <DishDetailPage
          dishId={otherDish.id}
          onBack={vi.fn()}
          onOpenJournalForDish={vi.fn()}
          onOpenTonight={vi.fn()}
        />
      </AppShell>,
    )
    expect(mobileHarness.scrollCalls).toHaveLength(1)
  } finally {
    mobileHarness.cleanup()
  }

  // 桌面端（>= 960）无吸顶/吸底遮挡且区域已在视口内时保持静止
  const desktopHarness = createViewportScrollHarness({
    width: 1280,
    height: 900,
    initialScrollY: 0,
    docLayout: {
      stepperTop: 480,
      stepperHeight: 44,
      captionHeight: 24,
      previewHeight: 68,
      energyNormalHeight: 120,
      energyPartialHeight: 196,
      energyDetailsExtraHeight: 160,
    },
  })

  try {
    const { host, render } = setupMount()
    await render(
      <AppShell
        detailDishId={partialDish.id}
        activeTab="menu"
        onNavigate={vi.fn()}
        floatingTray={<MobileOrderTray onOpenOrderSheet={vi.fn()} />}
      >
        <DishDetailPage
          dishId={partialDish.id}
          onBack={vi.fn()}
          onOpenJournalForDish={vi.fn()}
          onOpenTonight={vi.fn()}
        />
      </AppShell>,
    )
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="增加份数"]')!.click()
    })
    expect(desktopHarness.scrollCalls).toHaveLength(0)
  } finally {
    desktopHarness.cleanup()
  }
})
