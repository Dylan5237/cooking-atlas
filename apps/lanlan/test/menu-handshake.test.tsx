// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Dish, Meal, Person, State } from '../contract'
import { chinaDateOffset, chinaToday } from '../src/lib/date'
import { computeAllDishStats } from '../src/lib/domainView'
import { MenuPage } from '../src/pages/MenuPage'
import { WelcomePage } from '../src/pages/WelcomePage'
import { useApp } from '../src/state/AppContext'
import * as api from '../src/lib/api'
import { applyCommand } from '../server/domain'

vi.mock('../src/state/AppContext', () => ({ useApp: vi.fn() }))

const CHEF: Person = { id: 'chef', role: 'chef', name: '森几', avatar: null }
const TASTER: Person = { id: 'taster', role: 'taster', name: '晓兰', avatar: null }

function makeDish(overrides: Partial<Dish> & Pick<Dish, 'id' | 'title'>): Dish {
  return {
    category: '素菜',
    photo: null,
    description: '',
    minutes: 15,
    servings: 2,
    manualKcal: null,
    ingredients: [],
    steps: [],
    signature: false,
    createdAt: '2026-12-10T10:00:00Z',
    updatedAt: '2026-12-10T10:00:00Z',
    version: 1,
    archived: false,
    ...overrides,
  }
}

function makeMeal(overrides: Partial<Meal> & Pick<Meal, 'id' | 'date' | 'slot' | 'by' | 'status'>): Meal {
  const dishIds = overrides.dishIds ?? ['d1', 'd2']
  return {
    note: '',
    requestedIds: dishIds,
    dishIds,
    reply: '',
    version: 1,
    createdAt: '2026-12-16T09:00:00Z',
    updatedAt: '2026-12-16T09:00:00Z',
    completedAt: null,
    snapshots: [],
    shopping: [],
    memories: [],
    ...overrides,
  }
}

function makeState(overrides: Partial<State> = {}): State {
  return {
    id: 'home',
    me: CHEF,
    name: '兰兰餐厅',
    hours: '主厨下班后',
    members: [CHEF, TASTER],
    pantry: [],
    dishes: [
      makeDish({ id: 'd1', title: '蒜蓉芦笋', category: '素菜' }),
      makeDish({ id: 'd2', title: '清蒸鲈鱼', category: '荤菜' }),
      makeDish({ id: 'd3', title: '番茄鸡蛋汤', category: '汤羹' }),
    ],
    meals: [],
    wishes: [],
    favorites: {},
    revision: 1,
    invite: null,
    ai: { text: false, vision: false },
    ...overrides,
  }
}

function mockMenuApp(state: State) {
  const executeCommand = vi.fn().mockResolvedValue({ ok: true, state })
  const dishStats = computeAllDishStats(state)
  const value = {
    state,
    dishStats,
    syncIssue: 'none' as const,
    syncNow: vi.fn(),
    tray: { date: chinaToday(), slot: 'dinner' as const, dishIds: [], note: '' },
    toggleTrayDish: vi.fn(),
    setTrayDishes: vi.fn(),
    updateTrayMeta: vi.fn(),
    clearTray: vi.fn(),
    setDishEditor: vi.fn(),
    setAiRecommendOpen: vi.fn(),
    executeCommand,
    isCommandBusy: () => false,
    pushToast: vi.fn(),
    openLightbox: vi.fn(),
  }
  vi.mocked(useApp).mockReturnValue(value as unknown as ReturnType<typeof useApp>)
  return value
}

function mockWelcomeApp(options: {
  setupRequired: boolean
  registrationClosed?: boolean
  authNotice?: string | null
  loginResult?: State
}) {
  const loginOrJoin = vi.fn().mockResolvedValue(options.loginResult ?? makeState())
  const pushToast = vi.fn()
  vi.mocked(useApp).mockReturnValue({
    setupRequired: options.setupRequired,
    registrationClosed: options.registrationClosed ?? false,
    authNotice: options.authNotice ?? null,
    loginOrJoin,
    pushToast,
  } as unknown as ReturnType<typeof useApp>)
  return { loginOrJoin, pushToast }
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

function setInputValue(input: HTMLInputElement, nextValue: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, nextValue)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function findButton(host: HTMLElement, text: string): HTMLButtonElement {
  const btn = Array.from(host.querySelectorAll('button')).find(b =>
    (b.textContent ?? '').includes(text),
  )
  if (!btn) throw new Error(`未找到按钮：${text}`)
  return btn
}

function findTab(host: HTMLElement, label: string): HTMLButtonElement {
  const tab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(b =>
    (b.textContent ?? '').includes(label),
  )
  if (!tab) throw new Error(`未找到分组标签：${label}`)
  return tab
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  window.scrollTo = vi.fn()
})

afterEach(async () => {
  for (const item of mounted.splice(0)) {
    await act(async () => item.root.unmount())
    item.host.remove()
  }
  localStorage.clear()
  sessionStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('健康减脂专栏可带图上架六道双人菜，品尝官可查看但不能重复上架', async () => {
  const state = makeState({ me: CHEF, dishes: [] })
  const { executeCommand } = mockMenuApp(state)
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob([], { type: 'image/webp' }) })))
  vi.spyOn(api, 'uploadPhoto').mockResolvedValue({ id: 'photo-a' })
  const { host, render } = setupMount()
  const open = vi.fn()
  const page = () => <MenuPage onOpenDish={open} onOpenWishes={vi.fn()} />
  await render(page())
  const buttons = host.querySelectorAll<HTMLButtonElement>('.healthy-recipe button')
  expect(buttons).toHaveLength(6)
  for (const button of buttons) {
    await act(async () => button.click())
    const command = executeCommand.mock.calls.at(-1)![0]
    expect(command.dish).toMatchObject({ servings: 2, category: '健康减脂', photo: 'photo-a' })
    applyCommand(state, CHEF, command, id => id === 'photo-a')
  }
  expect(new Set(state.dishes.map(d => d.title)).size).toBe(6)
  mockMenuApp({ ...state, dishes: [...state.dishes] })
  await render(page())
  expect(host.querySelector('.healthy-column')?.textContent).not.toContain('加入菜单')
  await act(async () => findButton(host, '查看菜单菜品').click())
  expect(open).toHaveBeenCalledWith(state.dishes[0].id)
  mockMenuApp(makeState({ me: TASTER, dishes: [] }))
  await render(page())
  expect(host.querySelectorAll('.healthy-recipe')).toHaveLength(6)
  expect(host.querySelector('.healthy-recipe button')).toBeNull()
})

test('主厨打开菜单看到对方提交的 requested 餐单并直达 /tonight?meal=...，绝不自动接单', async () => {
  const today = chinaToday()
  const state = makeState({
    meals: [
      makeMeal({
        id: 'meal-req-tonight',
        date: today,
        slot: 'dinner',
        by: TASTER.id,
        status: 'requested',
        dishIds: ['d1', 'd2'],
      }),
    ],
  })
  const { executeCommand } = mockMenuApp(state)
  const onOpenTonight = vi.fn()
  const { host, render } = setupMount()

  await render(
    <MenuPage
      onOpenDish={vi.fn()}
      onOpenWishes={vi.fn()}
      onOpenTonight={onOpenTonight}
    />,
  )

  const banner = host.querySelector('.mh-incoming-wrap')
  expect(banner).not.toBeNull()
  expect(banner!.textContent).toContain('晓兰点了今天晚餐 · 2 道')
  expect(host.querySelector('.mh-incoming-sub')).toBeNull()

  const cta = findButton(host, '去接单')
  await act(async () => {
    cta.click()
  })

  expect(onOpenTonight).toHaveBeenCalledTimes(1)
  expect(onOpenTonight).toHaveBeenCalledWith('/tonight?meal=meal-req-tonight')
  expect(executeCommand).not.toHaveBeenCalled()
})

test('多餐单给出准确数量与优先目标，不误报已接/已完成/自己点单，常态与品鉴官不挤菜单', async () => {
  const today = chinaToday()
  const tomorrow = chinaDateOffset(1)
  const dayAfter = chinaDateOffset(2)
  const yesterday = chinaDateOffset(-1)

  const multiState = makeState({
    meals: [
      makeMeal({ id: 'req-day2', date: dayAfter, slot: 'dinner', by: TASTER.id, status: 'requested', dishIds: ['d1'] }),
      makeMeal({ id: 'req-tomorrow', date: tomorrow, slot: 'lunch', by: TASTER.id, status: 'requested', dishIds: ['d1', 'd2'] }),
      makeMeal({ id: 'req-today', date: today, slot: 'dinner', by: TASTER.id, status: 'requested', dishIds: ['d1', 'd2', 'd3'] }),
      makeMeal({ id: 'meal-accepted', date: today, slot: 'lunch', by: TASTER.id, status: 'accepted', dishIds: ['d1'] }),
      makeMeal({ id: 'meal-confirmed', date: tomorrow, slot: 'dinner', by: TASTER.id, status: 'confirmed', dishIds: ['d2'] }),
      makeMeal({ id: 'meal-done', date: yesterday, slot: 'dinner', by: TASTER.id, status: 'completed', dishIds: ['d1'] }),
      makeMeal({ id: 'meal-cancel', date: today, slot: 'dinner', by: TASTER.id, status: 'cancelled', dishIds: ['d3'] }),
      makeMeal({ id: 'meal-chef-self', date: today, slot: 'lunch', by: CHEF.id, status: 'requested', dishIds: ['d1'] }),
    ],
  })
  mockMenuApp(multiState)
  const onOpenTonight = vi.fn()
  const { host, render } = setupMount()

  await render(
    <MenuPage
      onOpenDish={vi.fn()}
      onOpenWishes={vi.fn()}
      onOpenTonight={onOpenTonight}
    />,
  )

  expect(host.querySelector('.mh-incoming-title')?.textContent).toContain('晓兰点了今天晚餐 · 3 道')
  expect(host.querySelector('.mh-incoming-sub')?.textContent).toBe('共 3 笔待接单 · 优先查看今天晚餐')
  await act(async () => {
    findButton(host, '去接单').click()
  })
  expect(onOpenTonight).toHaveBeenLastCalledWith('/tonight?meal=req-today')

  // 无今天餐单时，明天未来餐期优先于昨天遗留未接餐单
  const nonTodayState = makeState({
    meals: [
      makeMeal({ id: 'req-yest', date: yesterday, slot: 'dinner', by: TASTER.id, status: 'requested', dishIds: ['d1'] }),
      makeMeal({ id: 'req-day2', date: dayAfter, slot: 'dinner', by: TASTER.id, status: 'requested', dishIds: ['d2'] }),
      makeMeal({ id: 'req-tom', date: tomorrow, slot: 'lunch', by: TASTER.id, status: 'requested', dishIds: ['d1', 'd2'] }),
    ],
  })
  mockMenuApp(nonTodayState)
  await render(
    <MenuPage
      onOpenDish={vi.fn()}
      onOpenWishes={vi.fn()}
      onOpenTonight={onOpenTonight}
    />,
  )
  expect(host.querySelector('.mh-incoming-sub')?.textContent).toBe('共 3 笔待接单 · 优先查看明天午餐')
  await act(async () => {
    findButton(host, '去接单').click()
  })
  expect(onOpenTonight).toHaveBeenLastCalledWith('/tonight?meal=req-tom')

  // 常态（仅已接/已完成/自己点单）不挤菜单
  const quietChefState = makeState({
    meals: [
      makeMeal({ id: 'm1', date: today, slot: 'dinner', by: TASTER.id, status: 'accepted' }),
      makeMeal({ id: 'm2', date: yesterday, slot: 'dinner', by: TASTER.id, status: 'completed' }),
      makeMeal({ id: 'm3', date: today, slot: 'lunch', by: CHEF.id, status: 'requested' }),
    ],
  })
  mockMenuApp(quietChefState)
  await render(
    <MenuPage
      onOpenDish={vi.fn()}
      onOpenWishes={vi.fn()}
      onOpenTonight={onOpenTonight}
    />,
  )
  expect(host.querySelector('.mh-incoming-wrap')).toBeNull()
  expect(host.textContent).not.toContain('去接单')

  // 品鉴官角色不显示主厨待接提示
  const tasterViewState = makeState({
    me: TASTER,
    meals: [
      makeMeal({ id: 'req-from-chef', date: today, slot: 'dinner', by: CHEF.id, status: 'requested' }),
    ],
  })
  mockMenuApp(tasterViewState)
  await render(
    <MenuPage
      onOpenDish={vi.fn()}
      onOpenWishes={vi.fn()}
      onOpenTonight={onOpenTonight}
    />,
  )
  expect(host.querySelector('.mh-incoming-wrap')).toBeNull()
})

test('121 道菜单搜「芦笋」切「收藏」无交集时清晰解释、切换分组口径并支持清词看收藏与保留词搜全部', async () => {
  const asparagusDishes = [
    makeDish({ id: 'asp-1', title: '清炒芦笋', category: '素菜' }),
    makeDish({ id: 'asp-2', title: '白灼虾仁', category: '荤菜', ingredients: [{ name: '芦笋', quantity: 100, unit: '克' }] }),
  ]
  const favoriteDishes = Array.from({ length: 5 }, (_, idx) =>
    makeDish({ id: `fav-${idx + 1}`, title: `家常拿手菜${idx + 1}`, category: idx % 2 === 0 ? '荤菜' : '汤羹' }),
  )
  const fillerDishes = Array.from({ length: 114 }, (_, idx) =>
    makeDish({ id: `dish-${idx + 1}`, title: `日常小炒${idx + 1}`, category: '素菜' }),
  )

  const state = makeState({
    dishes: [...asparagusDishes, ...favoriteDishes, ...fillerDishes],
    favorites: { [CHEF.id]: favoriteDishes.map(d => d.id) },
  })
  mockMenuApp(state)
  const { host, render } = setupMount()

  await render(
    <MenuPage
      onOpenDish={vi.fn()}
      onOpenWishes={vi.fn()}
      onOpenTonight={vi.fn()}
    />,
  )

  expect(host.querySelector('.mh-search-status')).toBeNull()
  expect(findTab(host, '全部').querySelector('.tab-count')?.textContent).toBe('121')
  expect(findTab(host, '收藏').querySelector('.tab-count')?.textContent).toBe('5')

  const searchInput = host.querySelector<HTMLInputElement>('input[type="search"]')!
  await act(async () => {
    setInputValue(searchInput, '芦笋')
  })

  expect(host.querySelector('.mh-search-status')?.textContent).toContain('搜「芦笋」命中 2 道（全店 121 道）')
  expect(host.querySelector('.mh-search-status')?.textContent).toContain('分组数字为当前命中数')
  expect(findTab(host, '全部').querySelector('.tab-count')?.textContent).toBe('2')
  expect(findTab(host, '收藏').querySelector('.tab-count')?.textContent).toBe('0')

  await act(async () => {
    findTab(host, '收藏').click()
  })

  expect(host.querySelector('.mh-search-status')?.textContent).toContain('「收藏」内搜「芦笋」命中 0 道')
  expect(host.querySelector('.mh-search-status')?.textContent).toContain('全部菜单有 2 道匹配')

  const emptyBox = host.querySelector('.mh-empty-state')
  expect(emptyBox).not.toBeNull()
  expect(emptyBox!.textContent).toContain('「收藏」里没有包含「芦笋」的菜')
  expect(emptyBox!.textContent).toContain('全部菜单里有 2 道匹配「芦笋」；「收藏」里目前有 5 道菜')
  expect(emptyBox!.textContent).not.toContain('记进许愿池')

  // 解法一：清词看收藏
  await act(async () => {
    findButton(host, '清空搜索看收藏（5 道）').click()
  })
  expect(host.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe('')
  expect(findTab(host, '收藏').getAttribute('aria-selected')).toBe('true')
  expect(findTab(host, '全部').querySelector('.tab-count')?.textContent).toBe('121')
  expect(findTab(host, '收藏').querySelector('.tab-count')?.textContent).toBe('5')
  expect(host.textContent).toContain('家常拿手菜1')
  expect(host.textContent).toContain('家常拿手菜5')

  // 解法二：保留词搜全部
  await act(async () => {
    setInputValue(host.querySelector<HTMLInputElement>('input[type="search"]')!, '芦笋')
  })
  expect(host.querySelector('.mh-empty-state')).not.toBeNull()
  await act(async () => {
    findButton(host, '保留「芦笋」搜全部（2 道）').click()
  })
  expect(findTab(host, '全部').getAttribute('aria-selected')).toBe('true')
  expect(host.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe('芦笋')
  expect(host.textContent).toContain('清炒芦笋')
  expect(host.textContent).toContain('白灼虾仁')

  // 全店确实无命中时提示全店数量并提供许愿入口
  await act(async () => {
    setInputValue(host.querySelector<HTMLInputElement>('input[type="search"]')!, '松露鹅肝')
  })
  const realMissingBox = host.querySelector('.mh-empty-state')!
  expect(realMissingBox.textContent).toContain('全店 121 道在架菜里没有搜到「松露鹅肝」')
  expect(realMissingBox.textContent).toContain('把「松露鹅肝」记进许愿池')
})

test('开店页保留 open.cmd 与关店/登录逻辑且去掉换手机暗示，菜单邀请条在两人入座后不再显示', async () => {
  const { loginOrJoin } = mockWelcomeApp({ setupRequired: true, registrationClosed: false })
  const onSuccess = vi.fn()
  const { host, render } = setupMount()

  await render(<WelcomePage onSuccess={onSuccess} />)

  const landingText = host.textContent ?? ''
  expect(landingText).toContain('open.cmd')
  expect(landingText).toContain('lanlan-v1')
  expect(landingText).toContain('菜单邀请条或小馆设置私发')
  expect(landingText).toContain('24 小时内有效、仅用一次，两人入座后不再显示')
  expect(landingText).not.toContain('换手机')

  await act(async () => {
    findButton(host, '开一家餐厅').click()
  })

  const createText = host.textContent ?? ''
  expect(createText).toContain('open.cmd')
  expect(createText).toContain('lanlan-v1')
  expect(createText).toContain('开店后可直接从菜单邀请条或小馆设置私发邀请码（24 小时内仅用一次，两人入座后不再显示）')
  expect(createText).not.toContain('换手机')
  expect(createText).not.toContain('手机选「已有账号登录」')

  // 开店码校验与提交流程完整保留
  await act(async () => {
    setInputValue(host.querySelector<HTMLInputElement>('#wl-user')!, 'chef_01')
    setInputValue(host.querySelector<HTMLInputElement>('#wl-pass')!, 'pass12345')
  })
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
  })
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('open.cmd')
  expect(loginOrJoin).not.toHaveBeenCalled()

  // 切换到已有账号登录可正常提交登录
  await act(async () => {
    findTab(host, '已有账号登录').click()
  })
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
  })
  expect(loginOrJoin).toHaveBeenCalledWith({
    action: 'login',
    username: 'chef_01',
    password: 'pass12345',
  })
  expect(onSuccess).toHaveBeenCalledTimes(1)

  // 关店状态下隐藏开店入口与 open.cmd 指引
  mockWelcomeApp({ setupRequired: true, registrationClosed: true })
  await render(<WelcomePage key="closed" onSuccess={vi.fn()} />)
  expect(host.textContent).not.toContain('开一家餐厅')
  expect(host.textContent).not.toContain('开店（主厨）')
  expect(host.textContent).not.toContain('open.cmd')

  // 菜单邀请条：单人显示 24 小时一次且两人入座后不再显示
  const singleChefState = makeState({
    members: [CHEF],
    invite: { code: 'LAN8899', expiresAt: new Date(Date.now() + 3600_000).toISOString() },
  })
  mockMenuApp(singleChefState)
  await render(
    <MenuPage
      onOpenDish={vi.fn()}
      onOpenWishes={vi.fn()}
      onOpenTonight={vi.fn()}
    />,
  )
  const inviteStrip = host.querySelector('.menu-invite-strip')
  expect(inviteStrip).not.toBeNull()
  expect(inviteStrip!.textContent).toContain('LAN8899')
  expect(inviteStrip!.textContent).toContain('24 小时内仅用一次 · 两人入座后不再显示')

  const seatedPairState = makeState({
    members: [CHEF, TASTER],
    invite: { code: 'LAN8899', expiresAt: new Date(Date.now() + 3600_000).toISOString() },
  })
  mockMenuApp(seatedPairState)
  await render(
    <MenuPage
      onOpenDish={vi.fn()}
      onOpenWishes={vi.fn()}
      onOpenTonight={vi.fn()}
    />,
  )
  expect(host.querySelector('.menu-invite-strip')).toBeNull()
})
