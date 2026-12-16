// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Dish, State } from '../contract'
import { AppShell } from '../src/components/AppShell'
import { OrderSheet } from '../src/components/OrderSheet'
import { MobileOrderTray } from '../src/components/OrderTrayBar'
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
})

test('MenuPage 空菜单明示菜名即可上架且不强迫拍照，未分类菜品在各视图显式展示未分类（LL-25）', async () => {
  const emptyState = makeState({ dishes: [] })
  mockApp(emptyState)
  const { host, render } = setupMount()

  await render(
    <MenuPage
      onOpenDish={vi.fn()}
      onOpenSettings={vi.fn()}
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
      onOpenSettings={vi.fn()}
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
      onOpenSettings={vi.fn()}
      onOpenWishes={vi.fn()}
    />,
  )
  expect(host.querySelector('.dish-card-meta-lines')?.textContent).toContain('未分类')

  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="切换为目录视图"]')!.click()
  })
  expect(host.querySelector('.dish-list-sub')?.textContent).toContain('未分类')
})
