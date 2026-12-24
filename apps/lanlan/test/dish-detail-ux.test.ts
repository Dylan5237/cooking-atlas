import { describe, expect, test } from 'vitest'
import type { Dish, Meal, State } from '../contract'
import type { DishStats } from '../src/lib/domainView'
import {
  DETAIL_HISTORY_INITIAL,
  DETAIL_HISTORY_STEP,
  buildDishDetailMeta,
  findLatestChefNote,
  isLightRecordedDish,
  sliceDishHistory,
} from '../src/lib/dishDetailHelpers'

function mealFixture(id: string, date: string, slot: Meal['slot'] = 'dinner'): Meal {
  return {
    id,
    date,
    slot,
    by: 'm-taster',
    note: '',
    requestedIds: ['d1'],
    dishIds: ['d1'],
    reply: '',
    status: 'completed',
    version: 1,
    createdAt: `${date}T10:00:00Z`,
    updatedAt: `${date}T12:00:00Z`,
    completedAt: `${date}T12:00:00Z`,
    snapshots: [],
    shopping: [],
    memories: [],
  }
}

function dishFixture(overrides: Partial<Dish> = {}): Dish {
  return {
    id: 'd1',
    title: '洋葱炒鸡蛋',
    category: '家常菜',
    photo: 'ph-1',
    description: '',
    minutes: null,
    servings: 2,
    manualKcal: null,
    ingredients: [],
    steps: [],
    signature: false,
    archived: false,
    version: 1,
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    ...overrides,
  }
}

const membersFixture: Pick<State, 'members'> = {
  members: [
    { id: 'm-chef', role: 'chef', name: '森几', avatar: null },
    { id: 'm-taster', role: 'taster', name: '晓兰', avatar: null },
  ],
}

describe('菜品详情手记、轻录空态与历史分批助手', () => {
  test('findLatestChefNote 区分最近一次下厨无笔记与最近一条有文字手记的实际日期', () => {
    const meal53 = mealFixture('meal-53', '2026-12-08')
    const meal54 = mealFixture('meal-54', '2026-12-14')

    const stats: DishStats = {
      cookedCount: 54,
      orderedCount: 54,
      firstCookedMeal: mealFixture('meal-1', '2026-05-14'),
      lastCookedMeal: meal54,
      latestChefNote: '葱丝最后放，鱼汁更清。',
      wantAgainActive: true,
      avgRating: 5,
      history: [
        {
          meal: meal53,
          orderIndex: 53,
          memories: [
            {
              dishId: 'd1',
              by: 'm-taster',
              rating: 5,
              again: true,
              note: '鱼肉刚好，想下次再吃。',
              photo: null,
              updatedAt: '2026-12-08T13:00:00Z',
            },
            {
              dishId: 'd1',
              by: 'm-chef',
              rating: null,
              again: false,
              note: '  葱丝最后放，鱼汁更清。  ',
              photo: null,
              updatedAt: '2026-12-08T13:05:00Z',
            },
          ],
        },
        {
          meal: meal54,
          orderIndex: 54,
          memories: [
            {
              dishId: 'd1',
              by: 'm-chef',
              rating: null,
              again: false,
              note: '   ',
              photo: null,
              updatedAt: '2026-12-14T13:00:00Z',
            },
          ],
        },
      ],
    }

    expect(findLatestChefNote(membersFixture, stats)).toEqual({
      note: '葱丝最后放，鱼汁更清。',
      mealDate: '2026-12-08',
      mealSlot: 'dinner',
      orderIndex: 53,
      updatedAt: '2026-12-08T13:05:00Z',
      isFromLatestCook: false,
      latestCookDate: '2026-12-14',
    })

    // 若最近一次确实写了手记，则标记 isFromLatestCook: true
    const latestStats: DishStats = {
      ...stats,
      history: [
        ...stats.history.slice(0, 1),
        {
          meal: meal54,
          orderIndex: 54,
          memories: [
            {
              dishId: 'd1',
              by: 'm-chef',
              rating: null,
              again: false,
              note: '改少放一半盐刚刚好',
              photo: null,
              updatedAt: '2026-12-14T13:10:00Z',
            },
          ],
        },
      ],
    }

    expect(findLatestChefNote(membersFixture, latestStats)).toMatchObject({
      note: '改少放一半盐刚刚好',
      mealDate: '2026-12-14',
      orderIndex: 54,
      isFromLatestCook: true,
      latestCookDate: '2026-12-14',
    })

    // 只有品鉴官笔记而无主厨手记时返回 null
    expect(
      findLatestChefNote(membersFixture, {
        ...stats,
        history: [
          {
            meal: meal53,
            orderIndex: 53,
            memories: [stats.history[0].memories[0]],
          },
        ],
      }),
    ).toBeNull()
  })

  test('isLightRecordedDish 准确识别照片轻录菜品与已补充热量/食材/步骤的菜品', () => {
    expect(isLightRecordedDish(dishFixture())).toBe(true)
    expect(
      isLightRecordedDish(
        dishFixture({
          ingredients: [{ name: '鸡蛋', quantity: 2, unit: '个' }],
        }),
      ),
    ).toBe(false)
    expect(isLightRecordedDish(dishFixture({ steps: ['热锅凉油'] }))).toBe(false)
    expect(isLightRecordedDish(dishFixture({ manualKcal: 0 }))).toBe(false)
    expect(isLightRecordedDish(dishFixture({ manualKcal: 260 }))).toBe(false)
  })

  test('buildDishDetailMeta 去掉“尚未开火记录”，保留已做次数与首做评分', () => {
    const emptyMeta = buildDishDetailMeta(dishFixture({ category: '', minutes: null }), undefined)
    expect(emptyMeta).toEqual(['已上架 · 还没做过'])
    expect(emptyMeta.join(' · ')).not.toContain('尚未开火')

    const partialMeta = buildDishDetailMeta(dishFixture({ category: '荤菜', minutes: 13 }), undefined)
    expect(partialMeta).toEqual(['荤菜', '约 13 分钟', '还没做过'])

    const cookedMeta = buildDishDetailMeta(dishFixture({ category: '水产', minutes: 18 }), {
      cookedCount: 54,
      orderedCount: 54,
      firstCookedMeal: mealFixture('m1', '2026-05-14'),
      lastCookedMeal: mealFixture('m54', '2026-12-14'),
      latestChefNote: null,
      wantAgainActive: true,
      avgRating: 5,
      history: [],
    })
    expect(cookedMeta).toEqual(['水产', '约 18 分钟', '做过 54 次', '首做 2026-05-14', '评分 5'])
  })

  test('sliceDishHistory 支持 54 条记录默认展示最近 5 条并分批展开与收起', () => {
    const records = Array.from({ length: 54 }, (_, idx) => idx + 1)

    const initial = sliceDishHistory(records, DETAIL_HISTORY_INITIAL)
    expect(initial.total).toBe(54)
    expect(initial.items).toEqual([54, 53, 52, 51, 50])
    expect(initial.remaining).toBe(49)
    expect(initial.canCollapse).toBe(false)

    const expanded = sliceDishHistory(records, DETAIL_HISTORY_INITIAL + DETAIL_HISTORY_STEP)
    expect(expanded.items).toHaveLength(15)
    expect(expanded.items[0]).toBe(54)
    expect(expanded.items[14]).toBe(40)
    expect(expanded.remaining).toBe(39)
    expect(expanded.canCollapse).toBe(true)

    const all = sliceDishHistory(records, 100)
    expect(all.items).toHaveLength(54)
    expect(all.remaining).toBe(0)
    expect(all.canCollapse).toBe(true)
  })
})
