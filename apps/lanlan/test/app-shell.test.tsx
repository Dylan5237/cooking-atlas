// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Dish, State } from '../contract'
import { AppShell, type ActiveTab } from '../src/components/AppShell'
import { useApp } from '../src/state/AppContext'

vi.mock('../src/state/AppContext', () => ({ useApp: vi.fn() }))

function makeDish(id: string, title: string, archived = false): Dish {
  return {
    id,
    title,
    category: '',
    photo: null,
    description: '',
    minutes: null,
    servings: 2,
    manualKcal: null,
    ingredients: [],
    steps: [],
    signature: false,
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    version: 1,
    archived,
  }
}

function makeState(dishes: Dish[] = [makeDish('d1', '清蒸鲈鱼'), makeDish('d2', '蒜蓉空心菜')]): State {
  const me = { id: 'chef', role: 'chef' as const, name: '小禾', avatar: null }
  return {
    id: 'home',
    me,
    name: '兰兰餐厅',
    hours: '',
    members: [me],
    pantry: [],
    dishes,
    meals: [],
    wishes: [],
    favorites: {},
    revision: 1,
    invite: null,
    ai: { text: false, vision: false },
  }
}

const mounted: { root: Root; host: HTMLElement }[] = []

function setupShell() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  const onNavigate = vi.fn()
  const render = (state: State, dishIds: string[], activeTab: ActiveTab = 'menu') => {
    vi.mocked(useApp).mockReturnValue({
      state,
      syncIssue: 'none',
      syncNow: vi.fn(),
      tray: { date: '2026-12-16', slot: 'dinner', dishIds, note: '' },
    } as unknown as ReturnType<typeof useApp>)
    return act(async () => {
      root.render(
        <AppShell activeTab={activeTab} onNavigate={onNavigate}>
          <div>页面内容</div>
        </AppShell>,
      )
    })
  }
  return { host, render, onNavigate }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
})

afterEach(async () => {
  for (const item of mounted.splice(0)) {
    await act(async () => item.root.unmount())
    item.host.remove()
  }
  vi.unstubAllGlobals()
})

test('AppShell 空托盘初次挂载不播报清空，仅在增减变化时播报并在切页时清除残留', async () => {
  const state = makeState()
  const { host, render } = setupShell()

  await render(state, [], 'menu')
  const statusEl = () => host.querySelector('[role="status"]')
  expect(statusEl()?.textContent).toBe('')
  expect(host.textContent).not.toContain('待点单已清空')

  await render(state, ['d1'], 'menu')
  expect(statusEl()?.textContent).toBe('待点单已选 1 道菜')

  await render(state, [], 'menu')
  expect(statusEl()?.textContent).toBe('待点单已清空')

  // 切换到其他标签页时不再在辅助树残留上一次的清空状态
  await render(state, [], 'tonight')
  expect(statusEl()?.textContent).toBe('')
  expect(host.textContent).not.toContain('待点单已清空')

  // 区分侧栏与底栏导航名称
  expect(host.querySelector('nav[aria-label="主导航菜单"]')).not.toBeNull()
  expect(host.querySelector('nav[aria-label="底部导航"]')).not.toBeNull()
})

test('AppShell 初次载入已有选菜时不无谓播报，数量减少时才播报新数量', async () => {
  const state = makeState()
  const { host, render } = setupShell()

  await render(state, ['d1', 'd2'], 'menu')
  expect(host.querySelector('[role="status"]')?.textContent).toBe('')

  await render(state, ['d1'], 'menu')
  expect(host.querySelector('[role="status"]')?.textContent).toBe('待点单已选 1 道菜')
})

test('AppShell 在详情页声明独占底部操作条时隐藏全局托盘，退出或关闭时恢复', async () => {
  const state = makeState()
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })

  const renderDock = (detailDishId?: string) => {
    vi.mocked(useApp).mockReturnValue({
      state,
      syncIssue: 'none',
      syncNow: vi.fn(),
      tray: { date: '2026-12-16', slot: 'dinner', dishIds: ['d1'], note: '' },
    } as unknown as ReturnType<typeof useApp>)
    return act(async () => {
      root.render(
        <AppShell
          activeTab="menu"
          detailDishId={detailDishId}
          onNavigate={vi.fn()}
          floatingTray={<div className="floating-tray">去点单</div>}
        >
          <div>{detailDishId ? '详情内容' : '菜单内容'}</div>
        </AppShell>,
      )
    })
  }

  await renderDock('d1')
  expect(host.querySelector('.floating-tray')).toBeNull()
  expect(host.querySelector('.app-shell.has-detail-dock')).not.toBeNull()
  expect(host.querySelector('.main-canvas.with-detail-dock')).not.toBeNull()

  await renderDock('missing')
  expect(host.querySelector('.floating-tray')).not.toBeNull()
  expect(host.querySelector('.app-shell.has-detail-dock')).toBeNull()
  expect(host.querySelector('.main-canvas.with-tray')).not.toBeNull()

  await renderDock('d1')
  expect(host.querySelector('.floating-tray')).toBeNull()

  await renderDock()
  expect(host.querySelector('.floating-tray')).not.toBeNull()
  expect(host.querySelector('.app-shell.has-detail-dock')).toBeNull()
})

test('手机底栏标明四栏当前页和待点数，点击一次只跳转一次', async () => {
  const { host, render, onNavigate } = setupShell()
  const state = makeState()
  await render(state, ['d1', 'd2'])
  const nav = host.querySelector('.bottom-nav')!
  expect(nav.querySelectorAll('button').length).toBe(4)
  expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe('菜单')
  const tonight = nav.querySelector<HTMLButtonElement>('[aria-label="餐单，待点 2 道"]')!
  await act(async () => tonight.click())
  expect(onNavigate).toHaveBeenCalledTimes(1)
  expect(onNavigate).toHaveBeenCalledWith('/tonight')
  const shopping = nav.querySelector<HTMLButtonElement>('[aria-label="采购"]')!
  await act(async () => shopping.click())
  expect(onNavigate).toHaveBeenCalledWith('/shopping')
  const journal = nav.querySelector<HTMLButtonElement>('[aria-label="日记"]')!
  await act(async () => journal.click())
  expect(onNavigate).toHaveBeenCalledWith('/journal')
  await render(state, [], 'tonight')
  expect(nav.querySelector('[aria-current="page"]')?.getAttribute('aria-label')).toBe('餐单')
  expect(nav.querySelector('[aria-label*="待点"]')).toBeNull()
})
