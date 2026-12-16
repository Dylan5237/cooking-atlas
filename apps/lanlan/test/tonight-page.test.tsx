// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Dish, Meal, Memory, Person, State } from '../contract'
import { TonightPage } from '../src/pages/TonightPage'
import { useApp } from '../src/state/AppContext'

vi.mock('../src/state/AppContext', () => ({ useApp: vi.fn() }))

const NOW = '2026-12-16T12:00:00Z'
const CHEF: Person = { id: 'p-chef', role: 'chef', name: '森几', avatar: null }
const TASTER: Person = { id: 'p-taster', role: 'taster', name: '晓兰', avatar: null }

function makeDish(id: string, title: string): Dish {
  return {
    id,
    title,
    category: '荤菜',
    photo: null,
    description: '',
    minutes: 15,
    servings: 2,
    manualKcal: null,
    ingredients: [{ name: '鲈鱼', quantity: 500, unit: '克' }],
    steps: ['蒸熟'],
    signature: false,
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
    archived: false,
  }
}

function makeCompletedMeal(memories: Memory[], overrides: Partial<Meal> = {}): Meal {
  return {
    id: 'meal-done-1',
    date: '2026-12-16',
    scheduledDate: '2026-12-17',
    slot: 'dinner',
    by: TASTER.id,
    note: '',
    requestedIds: ['d-fish', 'd-greens'],
    dishIds: ['d-fish', 'd-greens'],
    reply: '',
    status: 'completed',
    version: 4,
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: NOW,
    snapshots: [
      { id: 'd-fish', title: '清蒸鲈鱼（当时快照）', photo: null },
      { id: 'd-greens', title: '蒜蓉空心菜', photo: null },
    ],
    shopping: [],
    memories,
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

async function renderTonight(me: Person, meal: Meal) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const state: State = {
    id: 'rest-1',
    me,
    name: '兰兰餐厅',
    hours: '',
    members: [CHEF, TASTER],
    pantry: [],
    dishes: [makeDish('d-fish', '清蒸鲈鱼'), makeDish('d-greens', '蒜蓉空心菜')],
    meals: [meal],
    wishes: [],
    favorites: {},
    revision: 8,
    invite: null,
    ai: { text: false, vision: false },
  }

  const setMemoryDrawer = vi.fn()
  const openLightbox = vi.fn()

  vi.mocked(useApp).mockReturnValue({
    state,
    tray: { dishIds: [], date: '2026-12-16', slot: 'dinner', note: '' },
    executeCommand: vi.fn(),
    isCommandBusy: () => false,
    orderSheetOpen: false,
    setOrderSheetOpen: vi.fn(),
    aiRecommendOpen: false,
    setAiRecommendOpen: vi.fn(),
    pantryOpen: false,
    setPantryOpen: vi.fn(),
    dishEditor: null,
    memoryDrawer: null,
    setMemoryDrawer,
    tonightTargetMealId: meal.id,
    clearTonightTargetMealId: vi.fn(),
    pushToast: vi.fn(),
    openLightbox,
  } as unknown as ReturnType<typeof useApp>)

  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted = { root, host }

  await act(async () => {
    root.render(
      createElement(TonightPage, {
        onGoMenu: vi.fn(),
        onOpenDish: vi.fn(),
        onOpenCook: vi.fn(),
      }),
    )
  })

  return { host, setMemoryDrawer }
}

function buttonContaining(host: HTMLElement, text: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes(text))
  if (!found) throw new Error(`missing button containing: ${text}`)
  return found
}

describe('TonightPage LL-22 完成餐单记录状态与修改入口', () => {
  test('部分已写时：严格按本人区分我已写/待写，支持inline回读并从对应入口修改或续写', async () => {
    const meal = makeCompletedMeal([
      {
        dishId: 'd-fish',
        by: TASTER.id,
        note: '火候刚刚好，鱼肉很嫩',
        rating: 5,
        again: true,
        photo: 'my-fish-photo',
        updatedAt: NOW,
      },
      // 另一道菜仅对方写了，不能误算成本人已写
      {
        dishId: 'd-greens',
        by: CHEF.id,
        note: '对方写的备注',
        rating: 4,
        again: false,
        photo: null,
        updatedAt: NOW,
      },
    ])

    const { host, setMemoryDrawer } = await renderTonight(TASTER, meal)

    // 保留原定日期与快照标题
    expect(host.textContent).toContain('原定 2026-12-17')
    expect(host.textContent).toContain('清蒸鲈鱼（当时快照）')

    // 进度条明确显示 1/2
    expect(host.querySelector('.df-completed-progress')?.textContent).toContain('你已写 1 / 2 道 · 还有 1 道待写')

    // 回读本人记录（不含对方仅写的备注）
    expect(host.textContent).toContain('我已写')
    expect(host.textContent).toContain('待写')
    expect(host.textContent).toContain('我的记录')
    expect(host.textContent).toContain('5 分')
    expect(host.textContent).toContain('下次还想吃')
    expect(host.textContent).toContain('已传实拍')
    expect(host.textContent).toContain('火候刚刚好，鱼肉很嫩')
    expect(host.textContent).not.toContain('对方写的备注')

    // 实拍图片渲染对应 photoId
    const img = host.querySelector<HTMLImageElement>('img[alt*="清蒸鲈鱼（当时快照） 我的实拍"]')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toContain('my-fish-photo')

    // 点已写菜的「修改」直达该菜记忆编辑
    const editBtn = host.querySelector<HTMLButtonElement>('button[aria-label*="修改「清蒸鲈鱼（当时快照）」"]')!
    await act(async () => editBtn.click())
    expect(setMemoryDrawer).toHaveBeenCalledWith({ mealId: 'meal-done-1', dishId: 'd-fish' })

    // 点底部主按钮「继续写剩余 1 道」自动定位到未写菜 d-greens
    const continueBtn = buttonContaining(host, '继续写剩余 1 道')
    await act(async () => continueBtn.click())
    expect(setMemoryDrawer).toHaveBeenLastCalledWith({ mealId: 'meal-done-1', dishId: 'd-greens' })
  })

  test('全部写完后：显示已写完提示，主按钮转为查看/修改我的记录', async () => {
    const meal = makeCompletedMeal([
      { dishId: 'd-fish', by: TASTER.id, note: '鱼很鲜', rating: 5, again: true, photo: null, updatedAt: NOW },
      { dishId: 'd-greens', by: TASTER.id, note: '蒜香足', rating: 4, again: false, photo: null, updatedAt: NOW },
    ])

    const { host, setMemoryDrawer } = await renderTonight(TASTER, meal)

    expect(host.querySelector('.df-completed-progress')?.textContent).toContain('你已写完这顿全部 2 道记忆')
    expect(host.textContent).not.toContain('>待写<')
    const mainBtn = buttonContaining(host, '查看 / 修改')
    expect(mainBtn.textContent).toContain('我的记录')

    await act(async () => mainBtn.click())
    expect(setMemoryDrawer).toHaveBeenCalledWith({ mealId: 'meal-done-1' })
  })

  test('全部未写时：显示未写提示、每道待写与写下评价入口', async () => {
    const meal = makeCompletedMeal([])
    const { host, setMemoryDrawer } = await renderTonight(TASTER, meal)

    expect(host.querySelector('.df-completed-progress')?.textContent).toContain('你还没写这顿记忆（共 2 道菜）')
    const mainBtn = buttonContaining(host, '评价与随记')
    await act(async () => mainBtn.click())
    expect(setMemoryDrawer).toHaveBeenCalledWith({ mealId: 'meal-done-1' })

    const writeDishBtn = host.querySelector<HTMLButtonElement>('button[aria-label*="写「蒜蓉空心菜」"]')!
    await act(async () => writeDishBtn.click())
    expect(setMemoryDrawer).toHaveBeenLastCalledWith({ mealId: 'meal-done-1', dishId: 'd-greens' })
  })
})
