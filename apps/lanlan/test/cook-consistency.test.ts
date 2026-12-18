// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import type { Dish, Meal, State } from '../contract'
import { CookModePage, formatCookPrepDisplay } from '../src/pages/CookModePage'
import { useApp } from '../src/state/AppContext'

vi.mock('../src/state/AppContext', () => ({ useApp: vi.fn() }))

const me = { id: 'p-chef', role: 'chef' as const, name: '森几', avatar: null }

const liveDish: Dish = {
  id: 'dish-1',
  title: '新版番茄炒蛋',
  category: '素菜',
  photo: null,
  description: '',
  minutes: 40,
  servings: 2,
  manualKcal: null,
  ingredients: [{ name: '新食材', quantity: 2, unit: '个' }],
  steps: ['新步骤一'],
  signature: false,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
  version: 2,
  archived: false,
}

function makeMeal(cook: Meal['snapshots'][number]['cook']): Meal {
  return {
    id: 'meal-1',
    date: '2026-12-16',
    slot: 'dinner',
    by: 'p-taster',
    note: '',
    requestedIds: ['dish-1'],
    dishIds: ['dish-1'],
    reply: '',
    status: 'confirmed',
    version: 3,
    createdAt: '2026-12-15T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    completedAt: null,
    snapshots: [{
      id: 'dish-1',
      title: '确认时菜名',
      photo: null,
      cook,
    }],
    shopping: [],
    memories: [],
  }
}

function makeState(meal: Meal): State {
  return {
    id: 'rest-1',
    me,
    name: '兰兰餐厅',
    hours: '',
    members: [me],
    pantry: [],
    dishes: [liveDish],
    meals: [meal],
    wishes: [],
    favorites: {},
    revision: 5,
    invite: null,
    ai: { text: true, vision: true },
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
})

test('做饭模式优先使用确认时的做饭副本，缺副本的旧数据回退实时菜谱', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted = { root, host }

  const renderMeal = async (meal: Meal) => {
    vi.mocked(useApp).mockReturnValue({
      state: makeState(meal),
      dishStats: new Map(),
      executeCommand: vi.fn(),
      isCommandBusy: () => false,
      pushToast: vi.fn(),
    } as unknown as ReturnType<typeof useApp>)
    await act(async () => {
      root.render(createElement(CookModePage, { mealId: meal.id, onBack: vi.fn(), onCompleted: vi.fn() }))
    })
  }

  await renderMeal(makeMeal({
    servings: 4,
    minutes: 15,
    ingredients: [{ name: '旧食材', quantity: 4, unit: '个' }],
    steps: ['旧步骤一'],
  }))
  expect(host.textContent).toContain('确认时菜名')
  expect(host.textContent).toContain('旧食材')
  expect(host.textContent).toContain('2个')
  expect(host.textContent).toContain('旧步骤一')
  expect(host.textContent).toContain('约 15 分钟')
  expect(host.textContent).not.toContain('新食材')
  expect(host.textContent).not.toContain('新步骤一')
  expect(host.textContent).not.toContain('约 40 分钟')

  await renderMeal(makeMeal(undefined))
  expect(host.textContent).toContain('确认时菜名')
  expect(host.textContent).toContain('新食材')
  expect(host.textContent).toContain('新步骤一')
  expect(host.textContent).toContain('约 40 分钟')
  expect(host.textContent).not.toContain('旧食材')
})

test('备料展示真实 ingredient.note，不把只有少许的盐写成待补充或虚构数量', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  expect(formatCookPrepDisplay({ name: '盐', quantity: null, unit: '待补充', note: '少许' }, 2)).toEqual({
    amountText: '少许',
    noteText: null,
  })
  expect(formatCookPrepDisplay({ name: '洋葱', quantity: 300, unit: '克', note: '切细丝' }, 4)).toEqual({
    amountText: '150克',
    noteText: '切细丝',
  })
  expect(formatCookPrepDisplay({ name: '白胡椒', quantity: null, unit: '适量', note: '起锅前撒' }, 2)).toEqual({
    amountText: '适量',
    noteText: '起锅前撒',
  })
  expect(formatCookPrepDisplay({ name: '花椒', quantity: null, unit: '少许', note: '少许' }, 2)).toEqual({
    amountText: '少许',
    noteText: null,
  })

  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted = { root, host }

  const dishWithNotes: Dish = {
    ...liveDish,
    servings: 4,
    ingredients: [
      { name: '盐', quantity: null, unit: '待补充', note: '少许' },
      { name: '洋葱', quantity: 300, unit: '克', note: '切细丝' },
      { name: '白胡椒', quantity: null, unit: '适量', note: '起锅前撒' },
      { name: '花椒', quantity: null, unit: '少许', note: '少许' },
    ],
  }

  const renderWithState = async (meal: Meal, dishes: Dish[]) => {
    vi.mocked(useApp).mockReturnValue({
      state: { ...makeState(meal), dishes },
      dishStats: new Map(),
      executeCommand: vi.fn(),
      isCommandBusy: () => false,
      pushToast: vi.fn(),
    } as unknown as ReturnType<typeof useApp>)
    await act(async () => {
      root.render(createElement(CookModePage, { mealId: meal.id, onBack: vi.fn(), onCompleted: vi.fn() }))
    })
  }

  // 1. 确认快照路径
  await renderWithState(
    makeMeal({
      servings: 4,
      minutes: 15,
      ingredients: [
        { name: '盐', quantity: null, unit: '待补充', note: '少许' },
        { name: '洋葱', quantity: 300, unit: '克', note: '切细丝' },
        { name: '白胡椒', quantity: null, unit: '适量', note: '起锅前撒' },
        { name: '花椒', quantity: null, unit: '少许', note: '少许' },
      ],
      steps: ['翻炒出锅'],
    }),
    [liveDish],
  )
  let prepButtons = [...host.querySelectorAll<HTMLButtonElement>('.df-cook-prep-item')]
  expect(prepButtons).toHaveLength(4)
  expect(prepButtons[0].textContent).toContain('盐')
  expect(prepButtons[0].textContent).toContain('少许')
  expect(prepButtons[0].textContent).not.toContain('待补充')
  expect(prepButtons[0].textContent).not.toMatch(/\d/)
  expect(prepButtons[1].textContent).toContain('洋葱')
  expect(prepButtons[1].textContent).toContain('切细丝')
  expect(prepButtons[1].textContent).toContain('150克')
  expect(prepButtons[2].textContent).toContain('白胡椒')
  expect(prepButtons[2].textContent).toContain('起锅前撒')
  expect(prepButtons[2].textContent).toContain('适量')
  expect(prepButtons[3].textContent?.match(/少许/g)).toHaveLength(1)

  // 2. 无快照回退实时菜谱路径
  await renderWithState(makeMeal(undefined), [dishWithNotes])
  prepButtons = [...host.querySelectorAll<HTMLButtonElement>('.df-cook-prep-item')]
  expect(prepButtons[0].textContent).toContain('盐')
  expect(prepButtons[0].textContent).toContain('少许')
  expect(prepButtons[0].textContent).not.toContain('待补充')
  expect(prepButtons[1].textContent).toContain('切细丝')
  expect(prepButtons[1].textContent).toContain('150克')
})
