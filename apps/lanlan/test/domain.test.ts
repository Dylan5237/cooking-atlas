import { describe, expect, it, vi } from 'vitest'
import { PANTRY_POSSIBLE_NOTE } from '@cooking-atlas/shopping-engine'
import type { Dish, DishInput, Meal, Person, Restaurant } from '../contract'
import { dishEnergy } from '../shared/energy'
import { applyCommand } from '../server/domain'

const chef: Person = { id: 'p-chef', role: 'chef', name: '森几', avatar: null }
const taster: Person = { id: 'p-taster', role: 'taster', name: '晓兰', avatar: null }
const ownedPhotos = new Set(['photo-a', 'photo-b', 'avatar-chef'])
const ownsPhoto = (id: string) => ownedPhotos.has(id)

function run(store: Restaurant, actor: Person, command: unknown): void {
  applyCommand(store, actor, command, ownsPhoto)
}

function makeStore(overrides: Partial<Restaurant> = {}): Restaurant {
  return {
    id: 'rest-1',
    name: '兰兰餐厅',
    hours: '主厨下班后',
    pantry: [],
    members: [{ ...chef }, { ...taster }],
    dishes: [],
    meals: [],
    wishes: [],
    favorites: {},
    ...overrides,
  }
}

function addDish(store: Restaurant, dish: DishInput, actor: Person = chef): Dish {
  run(store, actor, { type: 'addDish', dish })
  return store.dishes[store.dishes.length - 1]
}

function orderMeal(
  store: Restaurant,
  dishIds: string[],
  options: { date?: string; slot?: 'lunch' | 'dinner'; actor?: Person; note?: string } = {},
): Meal {
  run(store, options.actor ?? taster, {
    type: 'order',
    date: options.date ?? '2026-12-20',
    slot: options.slot ?? 'dinner',
    dishIds,
    ...(options.note ? { note: options.note } : {}),
  })
  return store.meals[store.meals.length - 1]
}

function confirmMeal(store: Restaurant, dishIds: string[], options: { date?: string; slot?: 'lunch' | 'dinner' } = {}): Meal {
  const meal = orderMeal(store, dishIds, options)
  run(store, chef, { type: 'accept', id: meal.id, version: meal.version })
  run(store, chef, { type: 'confirm', id: meal.id, version: meal.version })
  return meal
}

type DomainError = Error & { statusCode: number; code: string }
type RecordedShoppingItem = Meal['shopping'][number] & {
  unit?: string
  quantity?: number | null
  uncertain?: boolean
}

function catchError(fn: () => void): DomainError {
  let caught: unknown
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(Error)
  const error = caught as DomainError
  expect([400, 403, 404, 409]).toContain(error.statusCode)
  expect(typeof error.code).toBe('string')
  return error
}

function expectFail(fn: () => void, statusCode: number, code?: string): DomainError {
  const error = catchError(fn)
  expect(error.statusCode).toBe(statusCode)
  if (code) expect(error.code).toBe(code)
  expect(error.message).toMatch(/[一-鿿]/)
  return error
}

describe('成员、餐厅与家中食材', () => {
  it('双方可改自己的昵称与头像，头像必须是当前餐厅图片', () => {
    const store = makeStore()
    run(store, taster, { type: 'profile', name: ' 晓兰 ', avatar: 'photo-a' })
    expect(store.members[1]).toMatchObject({ id: 'p-taster', name: '晓兰', avatar: 'photo-a' })
    run(store, taster, { type: 'profile', name: '兰兰', avatar: null })
    expect(store.members[1]).toMatchObject({ name: '兰兰', avatar: null })

    expectFail(() => run(store, taster, { type: 'profile', name: '兰兰', avatar: 'photo-other' }), 400, 'INVALID_PHOTO')
    expect(store.members[1].avatar).toBeNull()
    expectFail(() => run(store, taster, { type: 'profile', name: '兰兰', avatar: null, id: 'p-chef' }), 400, 'UNKNOWN_FIELD')
    expectFail(() => run(store, taster, { type: 'profile', name: '   ', avatar: null }), 400, 'INVALID_INPUT')
    expectFail(() => run(store, taster, { type: 'profile', name: '兰兰' }), 400, 'INVALID_INPUT')
  })

  it('仅主厨可改餐厅名称与营业时间，且以 store.members 的角色为准', () => {
    const store = makeStore()
    expectFail(() => run(store, taster, { type: 'restaurant', name: '新店', hours: '每天' }), 403, 'FORBIDDEN')
    expectFail(
      () => run(store, { ...taster, role: 'chef' }, { type: 'restaurant', name: '新店', hours: '每天' }),
      403,
      'FORBIDDEN',
    )
    run(store, chef, { type: 'restaurant', name: ' 兰兰小馆 ', hours: ' 晚餐 ' })
    expect(store.name).toBe('兰兰小馆')
    expect(store.hours).toBe('晚餐')
    expectFail(() => run(store, chef, { type: 'restaurant', name: '', hours: '晚餐', extra: 1 }), 400, 'UNKNOWN_FIELD')
  })

  it('双方可更新家中食材，去空白并去重', () => {
    const store = makeStore()
    run(store, taster, { type: 'pantry', items: [' 盐 ', '生抽', '盐'] })
    expect(store.pantry).toEqual(['盐', '生抽'])
    run(store, chef, { type: 'pantry', items: [] })
    expect(store.pantry).toEqual([])
    expectFail(() => run(store, chef, { type: 'pantry', items: ['盐', 1] }), 400, 'INVALID_INPUT')
    expectFail(() => run(store, chef, { type: 'pantry', items: [''] }), 400, 'INVALID_INPUT')
  })
})

describe('菜品、愿望与收藏', () => {
  it('仅主厨维护菜；仅菜名即可存并补齐默认字段，拒绝伪造字段与越界输入', () => {
    const store = makeStore()
    expectFail(() => run(store, taster, { type: 'addDish', dish: { title: '番茄炒蛋' } }), 403, 'FORBIDDEN')
    const dish = addDish(store, { title: ' 番茄炒蛋 ' })
    expect(dish).toMatchObject({
      title: '番茄炒蛋',
      category: '',
      photo: null,
      description: '',
      minutes: null,
      servings: 2,
      ingredients: [],
      steps: [],
      signature: false,
      version: 1,
      archived: false,
    })
    expect(dish.createdAt).toBeTruthy()
    expect(dish.updatedAt).toBeTruthy()

    expectFail(() => run(store, chef, { type: 'addDish', dish: { title: '菜', id: 'forged' } }), 400, 'UNKNOWN_FIELD')
    expectFail(() => run(store, chef, { type: 'addDish', dish: { title: '菜', archived: true } }), 400, 'UNKNOWN_FIELD')
    expectFail(
      () => run(store, chef, { type: 'addDish', dish: { title: '菜', ingredients: [{ name: '盐', quantity: null, unit: '适量', forged: 1 }] } }),
      400,
      'UNKNOWN_FIELD',
    )
    expectFail(
      () => run(store, chef, { type: 'addDish', dish: { title: '菜', ingredients: [{ name: '盐', quantity: -1, unit: 'g' }] } }),
      400,
      'INVALID_INPUT',
    )
    expectFail(
      () => run(store, chef, { type: 'addDish', dish: { title: '菜', servings: 2.5 } }),
      400,
      'INVALID_INPUT',
    )
    expectFail(
      () => run(store, chef, { type: 'addDish', dish: { title: '菜', photo: 'photo-from-other-home' } }),
      400,
      'INVALID_PHOTO',
    )
    expect(store.dishes).toHaveLength(1)
  })

  it('添加菜关联 wishId 原子解锁；失败时愿望与菜品都不变', () => {
    const store = makeStore()
    run(store, taster, { type: 'wish', title: '想吃红烧肉', note: '周末' })
    const wish = store.wishes[0]
    expect(wish).toMatchObject({ title: '想吃红烧肉', note: '周末', by: 'p-taster', dishId: null, unlockedAt: null })

    expectFail(
      () => run(store, chef, {
        type: 'addDish',
        wishId: wish.id,
        dish: { title: '红烧肉', photo: 'photo-other' },
      }),
      400,
      'INVALID_PHOTO',
    )
    expect(store.dishes).toHaveLength(0)
    expect(wish).toMatchObject({ dishId: null, unlockedAt: null })

    const dish = addDish(store, { title: '红烧肉' })
    // addDish helper 不带 wishId，这里改用命令显式关联另一条愿望
    run(store, taster, { type: 'wish', title: '想吃清蒸鱼' })
    const secondWish = store.wishes[1]
    let unlockedDish: Dish
    run(store, chef, { type: 'addDish', dish: { title: '清蒸鱼' }, wishId: secondWish.id })
    unlockedDish = store.dishes[store.dishes.length - 1]
    expect(secondWish.dishId).toBe(unlockedDish.id)
    expect(secondWish.unlockedAt).toBeTruthy()
    expect(store.dishes).toContainEqual(dish)

    const countBefore = store.dishes.length
    expectFail(
      () => run(store, chef, { type: 'addDish', dish: { title: '重复解锁' }, wishId: secondWish.id }),
      409,
      'WISH_ALREADY_UNLOCKED',
    )
    expect(store.dishes).toHaveLength(countBefore)
    expect(secondWish.dishId).toBe(unlockedDish.id)
    expectFail(
      () => run(store, chef, { type: 'addDish', dish: { title: '不存在愿望' }, wishId: 'wish-missing' }),
      404,
      'NOT_FOUND',
    )
  })

  it('编辑菜品校验主厨权限与版本并递增版本', () => {
    const store = makeStore()
    const dish = addDish(store, { title: '番茄炒蛋' })
    expectFail(
      () => run(store, taster, { type: 'editDish', id: dish.id, version: 1, dish: { title: '改' } }),
      403,
      'FORBIDDEN',
    )
    expectFail(
      () => run(store, chef, { type: 'editDish', id: dish.id, version: 2, dish: { title: '改' } }),
      409,
      'VERSION_CONFLICT',
    )
    run(store, chef, {
      type: 'editDish',
      id: dish.id,
      version: 1,
      dish: {
        title: '番茄炒蛋',
        photo: 'photo-a',
        minutes: 15,
        servings: 2,
        signature: true,
        ingredients: [{ name: '番茄', quantity: 2, unit: '个' }, { name: '盐', quantity: null, unit: '适量', note: '少许' }],
        steps: ['炒蛋', '合炒'],
      },
    })
    expect(dish.version).toBe(2)
    expect(dish.photo).toBe('photo-a')
    expect(dish.signature).toBe(true)
    expect(dish.ingredients).toEqual([
      { name: '番茄', quantity: 2, unit: '个' },
      { name: '盐', quantity: null, unit: '适量', note: '少许' },
    ])
    expect(dish.createdAt).toBeTruthy()
    expect(dish.updatedAt).toBeTruthy()
    expectFail(
      () => run(store, chef, { type: 'editDish', id: dish.id, version: 2, dish: { title: '菜', archived: true } }),
      400,
      'UNKNOWN_FIELD',
    )
    expect(dish.version).toBe(2)
  })

  it('编辑菜品省略可选字段时保留旧值，显式空值才清空', () => {
    const store = makeStore()
    const dish = addDish(store, {
      title: '番茄炒蛋',
      category: '热菜',
      photo: 'photo-a',
      description: '先炒蛋再合炒',
      minutes: 15,
      servings: 3,
      ingredients: [{ name: '番茄', quantity: 2, unit: '个' }],
      steps: ['炒蛋', '合炒'],
      signature: true,
    })
    run(store, chef, { type: 'editDish', id: dish.id, version: 1, dish: { title: '家常番茄炒蛋' } })
    expect(dish).toMatchObject({
      title: '家常番茄炒蛋',
      category: '热菜',
      photo: 'photo-a',
      description: '先炒蛋再合炒',
      minutes: 15,
      servings: 3,
      ingredients: [{ name: '番茄', quantity: 2, unit: '个' }],
      steps: ['炒蛋', '合炒'],
      signature: true,
      version: 2,
    })
    run(store, chef, {
      type: 'editDish',
      id: dish.id,
      version: 2,
      dish: {
        title: '清炒时蔬',
        category: '',
        photo: null,
        description: '',
        minutes: null,
        ingredients: [],
        steps: [],
        signature: false,
      },
    })
    expect(dish).toMatchObject({
      title: '清炒时蔬',
      category: '',
      photo: null,
      description: '',
      minutes: null,
      ingredients: [],
      steps: [],
      signature: false,
      version: 3,
    })
  })

  it('活跃餐关联的菜禁止归档；取消后可归档；归档菜不能点或收藏', () => {
    const store = makeStore()
    const dish = addDish(store, { title: '番茄炒蛋' })
    const meal = orderMeal(store, [dish.id])
    expectFail(
      () => run(store, chef, { type: 'archiveDish', id: dish.id, version: 1, archived: true }),
      409,
      'DISH_IN_USE',
    )
    run(store, taster, { type: 'cancel', id: meal.id, version: meal.version })
    run(store, chef, { type: 'archiveDish', id: dish.id, version: 1, archived: true })
    expect(dish.archived).toBe(true)
    expect(dish.version).toBe(2)

    expectFail(() => run(store, taster, { type: 'favorite', dishId: dish.id, on: true }), 409, 'DISH_ARCHIVED')
    expectFail(
      () => orderMeal(store, [dish.id], { date: '2026-12-21', slot: 'lunch' }),
      409,
      'DISH_ARCHIVED',
    )
    run(store, chef, { type: 'archiveDish', id: dish.id, version: 2, archived: false })
    expect(dish.archived).toBe(false)
    expect(dish.version).toBe(3)
    expectFail(
      () => run(store, taster, { type: 'archiveDish', id: dish.id, version: 3, archived: true }),
      403,
      'FORBIDDEN',
    )
  })

  it('活跃餐换菜移除的菜不再占用菜单，可归档；仍在当前菜单的菜仍禁止归档', () => {
    const store = makeStore()
    const a = addDish(store, { title: '番茄炒蛋' })
    const b = addDish(store, { title: '清蒸鱼' })
    const meal = confirmMeal(store, [a.id, b.id], { date: '2026-12-30', slot: 'dinner' })
    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [b.id] })
    run(store, chef, { type: 'archiveDish', id: a.id, version: a.version, archived: true })
    expect(a.archived).toBe(true)
    expectFail(() => run(store, chef, { type: 'archiveDish', id: b.id, version: b.version, archived: true }), 409, 'DISH_IN_USE')
  })

  it('收藏按成员隔离，许愿双方可用且输入严格', () => {
    const store = makeStore()
    const a = addDish(store, { title: '清炒时蔬' })
    const b = addDish(store, { title: '蒸蛋' })
    run(store, taster, { type: 'favorite', dishId: a.id, on: true })
    run(store, taster, { type: 'favorite', dishId: a.id, on: true })
    run(store, taster, { type: 'favorite', dishId: b.id, on: true })
    run(store, chef, { type: 'favorite', dishId: b.id, on: true })
    expect(store.favorites['p-taster']).toEqual([a.id, b.id])
    expect(store.favorites['p-chef']).toEqual([b.id])
    run(store, taster, { type: 'favorite', dishId: a.id, on: false })
    expect(store.favorites['p-taster']).toEqual([b.id])
    expectFail(() => run(store, taster, { type: 'favorite', dishId: 'missing', on: true }), 404, 'NOT_FOUND')
    expectFail(() => run(store, taster, { type: 'favorite', dishId: a.id, on: 'yes' }), 400, 'INVALID_INPUT')

    run(store, chef, { type: 'wish', title: ' 想吃饺子 ' })
    expect(store.wishes[0]).toMatchObject({ title: '想吃饺子', note: '', by: 'p-chef', dishId: null, unlockedAt: null })
    run(store, taster, { type: 'wish', title: '想吃面', note: ' 细面 ' })
    expect(store.wishes[1]).toMatchObject({ title: '想吃面', note: '细面', by: 'p-taster' })
    expectFail(() => run(store, taster, { type: 'wish', title: '  ' }), 400, 'INVALID_INPUT')
    expectFail(() => run(store, taster, { type: 'wish', title: '面', by: 'p-chef' }), 400, 'UNKNOWN_FIELD')
  })
})

describe('点餐、日期与状态机', () => {
  it('校验真实中国日期、餐期、重复点菜与餐厅内有效菜品', () => {
    const store = makeStore()
    const dish = addDish(store, { title: '番茄炒蛋' })
    for (const date of ['2026-02-29', '2026-13-01', '2026-04-31', '2026-2-3', '2026-00-10', 'abcd-01-01', '']) {
      expectFail(() => orderMeal(store, [dish.id], { date }), 400, 'INVALID_INPUT')
    }
    expectFail(() => orderMeal(store, [dish.id], { date: '2026-12-20', slot: 'tea' as 'lunch' }), 400, 'INVALID_INPUT')
    expectFail(() => orderMeal(store, []), 400, 'INVALID_INPUT')
    expectFail(() => orderMeal(store, [dish.id, dish.id]), 400, 'DUPLICATE_DISH')
    expectFail(() => orderMeal(store, ['dish-other']), 404, 'NOT_FOUND')

    const leapMeal = orderMeal(store, [dish.id], { date: '2028-02-29', slot: 'lunch' })
    expect(leapMeal.date).toBe('2028-02-29')
    expect(store.meals).toHaveLength(1)

    expectFail(
      () => run(store, taster, { type: 'order', date: '2026-12-20', slot: 'dinner', dishIds: [dish.id], forged: true }),
      400,
      'UNKNOWN_FIELD',
    )
  })

  it('双方可点餐；同一天同餐期仅允许一份未结束安排，取消后可重新点', () => {
    const store = makeStore()
    const a = addDish(store, { title: '番茄炒蛋' })
    const b = addDish(store, { title: '清炒时蔬' })
    const meal = orderMeal(store, [a.id], { date: '2026-12-20', slot: 'dinner' })
    expect(meal).toMatchObject({
      by: 'p-taster',
      status: 'requested',
      version: 1,
      requestedIds: [a.id],
      dishIds: [a.id],
      note: '',
      reply: '',
      completedAt: null,
      snapshots: [],
      shopping: [],
      memories: [],
    })
    expectFail(() => orderMeal(store, [b.id], { date: '2026-12-20', slot: 'dinner', actor: chef }), 409, 'MEAL_CONFLICT')
    const lunch = orderMeal(store, [b.id], { date: '2026-12-20', slot: 'lunch', actor: chef })
    expect(lunch.by).toBe('p-chef')

    run(store, taster, { type: 'cancel', id: meal.id, version: meal.version })
    const reordered = orderMeal(store, [b.id], { date: '2026-12-20', slot: 'dinner', note: '换菜' })
    expect(reordered.note).toBe('换菜')
    expect(reordered.requestedIds).toEqual([b.id])
  })

  it('点菜者仅能撤回本人未接单点餐，主厨可取消未完成餐', () => {
    const store = makeStore()
    const a = addDish(store, { title: '番茄炒蛋' })
    const b = addDish(store, { title: '蒸蛋' })

    const chefOrder = orderMeal(store, [a.id], { date: '2026-12-21', slot: 'lunch', actor: chef })
    expectFail(
      () => run(store, taster, { type: 'cancel', id: chefOrder.id, version: chefOrder.version }),
      403,
      'FORBIDDEN',
    )

    const meal = orderMeal(store, [b.id], { date: '2026-12-22', slot: 'dinner' })
    run(store, chef, { type: 'accept', id: meal.id, version: meal.version })
    expect(meal.status).toBe('accepted')
    expectFail(() => run(store, taster, { type: 'cancel', id: meal.id, version: meal.version }), 409, 'INVALID_STATE')
    expectFail(() => run(store, chef, { type: 'accept', id: meal.id, version: meal.version - 1 }), 409, 'VERSION_CONFLICT')
    run(store, chef, { type: 'cancel', id: meal.id, version: meal.version })
    expect(meal.status).toBe('cancelled')
    expectFail(() => run(store, chef, { type: 'cancel', id: meal.id, version: meal.version }), 409, 'INVALID_STATE')
  })

  it('主厨接单、调整、确认、完成严格按状态流转；越权与旧版本被拒绝', () => {
    const store = makeStore()
    const a = addDish(store, { title: '番茄炒蛋' })
    const b = addDish(store, { title: '清蒸鱼' })
    const meal = orderMeal(store, [a.id], { date: '2026-12-23', slot: 'dinner' })

    expectFail(() => run(store, taster, { type: 'accept', id: meal.id, version: meal.version }), 403, 'FORBIDDEN')
    expectFail(() => run(store, taster, { type: 'confirm', id: meal.id, version: meal.version }), 403, 'FORBIDDEN')
    expectFail(() => run(store, taster, { type: 'complete', id: meal.id, version: meal.version }), 403, 'FORBIDDEN')
    expectFail(
      () => run(store, taster, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [b.id] }),
      403,
      'FORBIDDEN',
    )
    expectFail(() => run(store, chef, { type: 'confirm', id: meal.id, version: 1 }), 409, 'INVALID_STATE')
    expectFail(() => run(store, chef, { type: 'complete', id: meal.id, version: 1 }), 409, 'INVALID_STATE')
    expectFail(() => run(store, chef, { type: 'accept', id: 'meal-missing', version: 1 }), 404, 'NOT_FOUND')

    run(store, chef, { type: 'accept', id: meal.id, version: meal.version })
    expect(meal).toMatchObject({ status: 'accepted', version: 2 })
    expectFail(() => run(store, chef, { type: 'accept', id: meal.id, version: meal.version }), 409, 'INVALID_STATE')

    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [a.id, b.id], reply: '加一道鱼' })
    expect(meal).toMatchObject({ status: 'accepted', version: 3, dishIds: [a.id, b.id], requestedIds: [a.id], reply: '加一道鱼' })
    expect(meal.shopping).toEqual([])
    expect(meal.snapshots).toEqual([])
    expectFail(() => run(store, chef, { type: 'complete', id: meal.id, version: meal.version }), 409, 'INVALID_STATE')

    run(store, chef, { type: 'confirm', id: meal.id, version: meal.version })
    expect(meal).toMatchObject({ status: 'confirmed', version: 4 })
    expect(meal.snapshots.map(item => item.id)).toEqual([a.id, b.id])

    run(store, chef, { type: 'complete', id: meal.id, version: meal.version })
    expect(meal).toMatchObject({ status: 'completed', version: 5 })
    expect(meal.completedAt).toBeTruthy()
    expectFail(() => run(store, chef, { type: 'complete', id: meal.id, version: meal.version }), 409, 'INVALID_STATE')
    expectFail(() => run(store, chef, { type: 'cancel', id: meal.id, version: meal.version }), 409, 'INVALID_STATE')
    expectFail(
      () => run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [a.id] }),
      409,
      'INVALID_STATE',
    )
  })
})

describe('按中国日历记录用餐日期', () => {
  it('提前开饭记到今天并保留原计划，午夜过后也可以补记昨天', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-16T16:01:00Z'))
      const store = makeStore()
      const dish = addDish(store, { title: '热汤' })
      for (const date of ['2026-12-16', '2026-12-17', '2026-12-18']) {
        const meal = confirmMeal(store, [dish.id], { date })
        run(store, chef, { type: 'complete', id: meal.id, version: meal.version })
        expect(meal.date).toBe(date === '2026-12-18' ? '2026-12-17' : date)
        expect(meal.scheduledDate).toBe(date === '2026-12-18' ? date : undefined)
      }
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('采购清单：两人分量、未知量、清水过滤与差量', () => {
  it('确认时按 2 人份缩放合并快照，未知量不假精确，普通清水不列入', () => {
    const store = makeStore({ pantry: ['盐'] })
    const a = addDish(store, {
      title: '番茄炒蛋',
      photo: 'photo-a',
      servings: 2,
      ingredients: [
        { name: '番茄', quantity: 2, unit: '个' },
        { name: '盐', quantity: null, unit: '适量' },
        { name: '清水', quantity: 500, unit: 'ml' },
      ],
    })
    const b = addDish(store, {
      title: '炖排骨',
      servings: 4,
      ingredients: [
        { name: '番茄', quantity: 4, unit: '个' },
        { name: '排骨', quantity: 500, unit: 'g' },
        { name: '矿泉水', quantity: 2, unit: '瓶' },
      ],
    })
    const meal = confirmMeal(store, [a.id, b.id], { date: '2026-12-24', slot: 'dinner' })

    expect(meal.snapshots).toEqual([
      { id: a.id, title: '番茄炒蛋', photo: 'photo-a', energy: dishEnergy(a, 2) },
      { id: b.id, title: '炖排骨', photo: null, energy: dishEnergy(b, 2) },
    ])
    expect(meal.shopping).toHaveLength(4)
    const byName = (name: string) => meal.shopping.find(item => item.name === name)
    expect(byName('番茄')).toMatchObject({ displayQuantity: '4个', status: 'needed', dishIds: [a.id, b.id] })
    expect(byName('盐')).toMatchObject({ displayQuantity: '适量', status: 'needed', dishIds: [a.id] })
    expect(byName('排骨')).toMatchObject({ displayQuantity: '250g', status: 'needed', dishIds: [b.id] })
    expect(byName('矿泉水')).toMatchObject({ displayQuantity: '1瓶', status: 'needed', dishIds: [b.id] })
    expect(byName('清水')).toBeUndefined()
    expect(new Set(meal.shopping.map(item => item.id)).size).toBe(meal.shopping.length)
  })

  it('同名同单位一方未知一方有量时标出下限并提示另有用量待核对，不视作全部足够', () => {
    const store = makeStore()
    const a = addDish(store, {
      title: '清汤',
      servings: 2,
      ingredients: [
        { name: '盐', quantity: null, unit: 'g' },
        { name: '糖', quantity: null, unit: '适量' },
      ],
    })
    const b = addDish(store, {
      title: '小炒',
      servings: 2,
      ingredients: [{ name: '盐', quantity: 2, unit: 'g' }],
    })
    const meal = confirmMeal(store, [a.id, b.id], { date: '2026-12-31', slot: 'dinner' })
    expect(meal.shopping.find(item => item.name === '盐')).toMatchObject({
      displayQuantity: '至少 2g · 另有用量待核对',
      dishIds: [a.id, b.id],
    })
    expect(meal.shopping.find(item => item.name === '糖')).toMatchObject({ displayQuantity: '适量', dishIds: [a.id] })
  })

  it('全未知用量不单独显示 g 或 克 等单位，必须带待核对，适量仍显示适量', () => {
    const store = makeStore()
    const dish = addDish(store, {
      title: '腌料',
      servings: 2,
      ingredients: [
        { name: '盐', quantity: null, unit: 'g' },
        { name: '胡椒', quantity: null, unit: '克' },
        { name: '糖', quantity: null, unit: '适量' },
      ],
    })
    const meal = confirmMeal(store, [dish.id], { date: '2027-01-03', slot: 'lunch' })
    const byName = (name: string) => meal.shopping.find(item => item.name === name)!
    expect(byName('盐').displayQuantity).toBe('用量待核对')
    expect(byName('胡椒').displayQuantity).toBe('用量待核对')
    expect(byName('糖').displayQuantity).toBe('适量')
    expect(meal.shopping.every(item => !['g', '克'].includes(item.displayQuantity))).toBe(true)
  })

  it('双方可勾选采购状态与手添项，仅主厨能完成，完成后采购锁定', () => {
    const store = makeStore()
    const dish = addDish(store, {
      title: '番茄炒蛋',
      ingredients: [{ name: '番茄', quantity: 2, unit: '个' }],
    })
    const pending = orderMeal(store, [dish.id], { date: '2026-12-25', slot: 'lunch' })
    expectFail(
      () => run(store, taster, { type: 'shop', id: pending.id, version: 1, itemId: 'x', status: 'have' }),
      409,
      'INVALID_STATE',
    )
    expectFail(() => run(store, taster, { type: 'extra', id: pending.id, version: 1, name: '葱' }), 409, 'INVALID_STATE')
    run(store, chef, { type: 'accept', id: pending.id, version: pending.version })
    run(store, chef, { type: 'confirm', id: pending.id, version: pending.version })
    run(store, chef, { type: 'complete', id: pending.id, version: pending.version })

    const meal = confirmMeal(store, [dish.id], { date: '2026-12-26', slot: 'dinner' })
    const item = meal.shopping[0]

    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: item.id, status: 'have' })
    expect(item.status).toBe('have')
    expect(meal.version).toBe(4)
    run(store, chef, {
      type: 'shop',
      id: meal.id,
      version: meal.version,
      itemId: item.id,
      status: 'purchased',
    })
    expect(item.status).toBe('purchased')
    expectFail(
      () => run(store, taster, {
        type: 'shop',
        id: meal.id,
        version: meal.version,
        itemId: item.id,
        status: 'done' as 'have',
      }),
      400,
      'INVALID_INPUT',
    )
    expectFail(
      () => run(store, taster, { type: 'shop', id: meal.id, version: meal.version - 1, itemId: item.id, status: 'needed' }),
      409,
      'VERSION_CONFLICT',
    )
    expectFail(
      () => run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: 'missing', status: 'needed' }),
      404,
      'NOT_FOUND',
    )

    run(store, taster, { type: 'extra', id: meal.id, version: meal.version, name: ' 小葱 ' })
    const extra = meal.shopping.find(entry => entry.name === '小葱')
    expect(extra).toMatchObject({ displayQuantity: '待核对', status: 'needed', dishIds: [] })
    expectFail(
      () => run(store, chef, { type: 'extra', id: meal.id, version: meal.version, name: '小葱' }),
      409,
      'DUPLICATE_ITEM',
    )
    expectFail(
      () => run(store, chef, { type: 'extra', id: meal.id, version: meal.version, name: '清水' }),
      400,
      'INVALID_INPUT',
    )
    expectFail(() => run(store, taster, { type: 'complete', id: meal.id, version: meal.version }), 403, 'FORBIDDEN')

    run(store, chef, { type: 'complete', id: meal.id, version: meal.version })
    expectFail(
      () => run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: item.id, status: 'have' }),
      409,
      'INVALID_STATE',
    )
    expectFail(() => run(store, taster, { type: 'extra', id: meal.id, version: meal.version, name: '姜' }), 409, 'INVALID_STATE')
  })

  it('已确认后换菜按名称与单位元数据匹配，不同单位同名食材各自保留采购状态', () => {
    const store = makeStore()
    const a = addDish(store, {
      title: '凉拌番茄',
      servings: 2,
      ingredients: [{ name: '番茄', quantity: 2, unit: '个' }],
    })
    const b = addDish(store, {
      title: '番茄汤',
      servings: 2,
      ingredients: [{ name: '番茄', quantity: 200, unit: 'g' }],
    })
    const c = addDish(store, {
      title: '番茄炒蛋',
      servings: 2,
      ingredients: [{ name: '番茄', quantity: 3, unit: '个' }],
    })
    const meal = confirmMeal(store, [a.id, b.id], { date: '2027-01-02', slot: 'dinner' })
    const piece = meal.shopping.find(item => item.displayQuantity === '2个')!
    const gram = meal.shopping.find(item => item.displayQuantity === '200g')!
    expect(piece).toMatchObject({ unit: '个', quantity: 2, uncertain: false })
    expect(gram).toMatchObject({ unit: 'g', quantity: 200, uncertain: false })
    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: piece.id, status: 'have' })
    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: gram.id, status: 'purchased' })

    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [b.id, c.id] })
    expect(meal.shopping.find(item => item.id === piece.id)).toMatchObject({
      id: piece.id,
      name: '番茄',
      displayQuantity: '3个 · 用量增加，待核对',
      status: 'needed',
      dishIds: [c.id],
      unit: '个',
      quantity: 3,
    })
    expect(meal.shopping.find(item => item.id === gram.id)).toMatchObject({
      id: gram.id,
      name: '番茄',
      displayQuantity: '200g',
      status: 'purchased',
      dishIds: [b.id],
      unit: 'g',
      quantity: 200,
    })
    expect(meal.shopping.filter(item => item.name === '番茄')).toHaveLength(2)
  })

  it('已确认后换菜差量更新：保留可复用采购状态与手添项，补新增去移除', () => {
    const store = makeStore()
    const a = addDish(store, {
      title: '番茄炒蛋',
      servings: 2,
      ingredients: [
        { name: '番茄', quantity: 2, unit: '个' },
        { name: '盐', quantity: null, unit: '适量' },
      ],
    })
    const b = addDish(store, {
      title: '炖排骨',
      servings: 4,
      ingredients: [
        { name: '番茄', quantity: 4, unit: '个' },
        { name: '排骨', quantity: 500, unit: 'g' },
      ],
    })
    const c = addDish(store, {
      title: '排骨煎蛋',
      servings: 2,
      ingredients: [
        { name: '排骨', quantity: 300, unit: 'g' },
        { name: '鸡蛋', quantity: 2, unit: '个' },
      ],
    })
    const meal = confirmMeal(store, [a.id, b.id], { date: '2026-12-27', slot: 'dinner' })
    const find = (name: string) => meal.shopping.find(item => item.name === name)!

    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: find('番茄').id, status: 'have' })
    run(store, chef, { type: 'shop', id: meal.id, version: meal.version, itemId: find('排骨').id, status: 'purchased' })
    run(store, taster, { type: 'extra', id: meal.id, version: meal.version, name: '姜' })

    const tomatoId = find('番茄').id
    const ribId = find('排骨').id
    const saltId = find('盐').id
    const gingerId = find('姜').id
    const versionBefore = meal.version

    run(store, chef, {
      type: 'adjust',
      id: meal.id,
      version: meal.version,
      dishIds: [b.id, c.id],
      reply: '去掉番茄炒蛋，加煎蛋',
    })
    expect(meal.version).toBe(versionBefore + 1)
    expect(meal.dishIds).toEqual([b.id, c.id])
    expect(meal.requestedIds).toEqual([a.id, b.id])
    expect(meal.reply).toBe('去掉番茄炒蛋，加煎蛋')
    expect(meal.snapshots.map(item => item.id)).toEqual([b.id, c.id])

    const names = meal.shopping.map(item => item.name).sort()
    expect(names).toEqual(['姜', '排骨', '番茄', '鸡蛋'].sort())
    expect(find('番茄')).toMatchObject({
      id: tomatoId,
      displayQuantity: '2个',
      status: 'have',
      dishIds: [b.id],
    })
    expect(find('排骨')).toMatchObject({
      id: ribId,
      displayQuantity: '550g · 用量增加，待核对',
      status: 'needed',
      dishIds: [b.id, c.id],
    })
    expect(find('姜')).toMatchObject({ id: gingerId, displayQuantity: '待核对', status: 'needed', dishIds: [] })
    expect(find('鸡蛋')).toMatchObject({ displayQuantity: '2个', status: 'needed', dishIds: [c.id] })
    expect(meal.shopping.find(item => item.id === saltId)).toBeUndefined()
    expect(new Set(meal.shopping.map(item => item.id)).size).toBe(meal.shopping.length)

    expectFail(
      () => run(store, taster, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [a.id] }),
      403,
      'FORBIDDEN',
    )
    expectFail(
      () => run(store, chef, { type: 'adjust', id: meal.id, version: meal.version - 1, dishIds: [a.id] }),
      409,
      'VERSION_CONFLICT',
    )
    expectFail(
      () => run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [c.id, c.id] }),
      400,
      'DUPLICATE_DISH',
    )
    expect(meal.dishIds).toEqual([b.id, c.id])
  })

  it('已确认后换菜：已知变不确定或实际增量回待核对，未变或已知减少保留状态与 id，新增项仅带 pantry 提示', () => {
    const store = makeStore({ pantry: ['大米'] })
    const a = addDish(store, {
      title: '原味套餐',
      servings: 2,
      ingredients: [
        { name: '番茄', quantity: 4, unit: '个' },
        { name: '土豆', quantity: 2, unit: '个' },
        { name: '盐', quantity: 2, unit: 'g' },
      ],
    })
    const b = addDish(store, {
      title: '清淡套餐',
      servings: 2,
      ingredients: [
        { name: '番茄', quantity: 2, unit: '个' },
        { name: '土豆', quantity: 2, unit: '个' },
        { name: '盐', quantity: null, unit: 'g' },
      ],
    })
    const c = addDish(store, {
      title: '土豆饭',
      servings: 2,
      ingredients: [
        { name: '土豆', quantity: 4, unit: '个' },
        { name: '大米', quantity: 100, unit: 'g' },
      ],
    })
    const meal = confirmMeal(store, [a.id], { date: '2027-01-04', slot: 'dinner' })
    const find = (name: string) => meal.shopping.find(item => item.name === name)!
    const tomatoId = find('番茄').id
    const potatoId = find('土豆').id
    const saltId = find('盐').id
    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: tomatoId, status: 'purchased' })
    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: potatoId, status: 'have' })
    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: saltId, status: 'purchased' })

    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [b.id] })
    expect(find('番茄')).toMatchObject({ id: tomatoId, displayQuantity: '2个', status: 'purchased' })
    expect(find('土豆')).toMatchObject({ id: potatoId, displayQuantity: '2个', status: 'have' })
    expect(find('盐')).toMatchObject({ id: saltId, displayQuantity: '用量待核对', status: 'needed' })

    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [c.id] })
    expect(find('土豆')).toMatchObject({
      id: potatoId,
      displayQuantity: '4个 · 用量增加，待核对',
      status: 'needed',
      dishIds: [c.id],
    })
    expect(find('大米')).toMatchObject({
      displayQuantity: '100g',
      status: 'needed',
      dishIds: [c.id],
      note: PANTRY_POSSIBLE_NOTE,
    })
    expect(meal.shopping.find(item => item.name === '番茄')).toBeUndefined()
    expect(meal.shopping.find(item => item.name === '盐')).toBeUndefined()
  })

  it('实际增量按数值元数据判断，不因格式化取整后展示相同而漏判', () => {
    const store = makeStore()
    const a = addDish(store, {
      title: '小炒',
      servings: 2,
      ingredients: [{ name: '番茄', quantity: 6.25, unit: 'g' }],
    })
    const b = addDish(store, {
      title: '加料',
      servings: 2,
      ingredients: [{ name: '番茄', quantity: 0.25, unit: 'g' }],
    })
    const meal = confirmMeal(store, [a.id], { date: '2027-01-06', slot: 'dinner' })
    const tomato = meal.shopping[0]
    expect(tomato).toMatchObject({ displayQuantity: '约7g', quantity: 6.25, unit: 'g', status: 'needed' })
    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: tomato.id, status: 'purchased' })
    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [a.id, b.id] })
    expect(meal.shopping[0]).toMatchObject({
      id: tomato.id,
      displayQuantity: '约7g · 用量增加，待核对',
      status: 'needed',
      quantity: 6.5,
    })
  })

  it('手添项与新食材重名时合并为一项且不自动视为足够，旧条目缺 unit 元数据仍可兼容匹配', () => {
    const store = makeStore()
    const a = addDish(store, {
      title: '清汤',
      servings: 2,
      ingredients: [{ name: '番茄', quantity: 2, unit: '个' }],
    })
    const c = addDish(store, {
      title: '番茄蛋汤',
      servings: 2,
      ingredients: [
        { name: '番茄', quantity: 3, unit: '个' },
        { name: '小葱', quantity: 10, unit: 'g' },
      ],
    })
    const meal = confirmMeal(store, [a.id], { date: '2027-01-05', slot: 'dinner' })
    const tomatoId = meal.shopping[0].id
    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: tomatoId, status: 'have' })
    run(store, taster, { type: 'extra', id: meal.id, version: meal.version, name: '小葱' })
    const extra = meal.shopping.find(item => item.name === '小葱')!
    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: extra.id, status: 'purchased' })

    const legacy = meal.shopping[0] as unknown as Record<string, unknown>
    delete legacy.unit
    delete legacy.quantity
    delete legacy.uncertain

    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [c.id] })
    expect(meal.shopping.find(item => item.name === '番茄')).toMatchObject({
      id: tomatoId,
      displayQuantity: '3个 · 用量有变，待核对',
      status: 'needed',
      dishIds: [c.id],
      unit: '个',
      quantity: 3,
      uncertain: false,
    })
    const onions = meal.shopping.filter(item => item.name === '小葱')
    expect(onions).toHaveLength(1)
    expect(onions[0]).toMatchObject({
      id: extra.id,
      displayQuantity: '10g · 用量有变，待核对',
      status: 'needed',
      dishIds: [c.id],
      unit: 'g',
      quantity: 10,
    })
  })

  it('同名未知占位单位并入唯一明确单位组：两菜合一行盐且调换顺序稳定，不改写原菜谱', () => {
    const store = makeStore()
    const onion = addDish(store, {
      title: '洋葱炒鸡蛋',
      servings: 2,
      ingredients: [
        { name: '鸡蛋', quantity: 3, unit: '个' },
        { name: '盐', quantity: null, unit: '待补充', note: '少许' },
      ],
    })
    const greens = addDish(store, {
      title: '蒜蓉空心菜',
      servings: 2,
      ingredients: [{ name: '盐', quantity: 2, unit: '克' }],
    })
    const meal = confirmMeal(store, [onion.id, greens.id], { date: '2027-02-10', slot: 'dinner' })
    const salts = meal.shopping.filter(item => item.name === '盐')
    expect(salts).toHaveLength(1)
    expect(salts[0]).toMatchObject({
      displayQuantity: '至少 2克 · 另有用量待核对',
      status: 'needed',
      unit: '克',
      quantity: 2,
      uncertain: true,
      note: '少许',
    })
    expect(salts[0].dishIds).toEqual([onion.id, greens.id])
    expect(meal.shopping.find(item => item.name === '鸡蛋')).toMatchObject({ displayQuantity: '3个' })
    expect(onion.ingredients).toEqual([
      { name: '鸡蛋', quantity: 3, unit: '个' },
      { name: '盐', quantity: null, unit: '待补充', note: '少许' },
    ])
    expect(greens.ingredients).toEqual([{ name: '盐', quantity: 2, unit: '克' }])

    const swapped = confirmMeal(store, [greens.id, onion.id], { date: '2027-02-11', slot: 'dinner' })
    const swappedSalts = swapped.shopping.filter(item => item.name === '盐')
    expect(swappedSalts).toHaveLength(1)
    expect(swappedSalts[0]).toMatchObject({
      displayQuantity: '至少 2克 · 另有用量待核对',
      unit: '克',
      quantity: 2,
      uncertain: true,
      note: '少许',
    })
    expect(swappedSalts[0].dishIds).toEqual([greens.id, onion.id])

    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [greens.id] })
    const salt = meal.shopping.find(item => item.name === '盐')
    expect(salt).toMatchObject({ quantity: 2, uncertain: false, dishIds: [greens.id] })
    expect(salt).not.toHaveProperty('note')
    expect(salt).not.toHaveProperty('unknownCount')
  })

  it('只有多个不同占位单位时也合并为一项并保留不确定，适量单独仍显示适量', () => {
    const store = makeStore()
    const a = addDish(store, {
      title: '菜A',
      ingredients: [
        { name: '盐', quantity: null, unit: '待补充' },
        { name: '糖', quantity: null, unit: '适量' },
      ],
    })
    const b = addDish(store, {
      title: '菜B',
      ingredients: [
        { name: '盐', quantity: null, unit: '少许' },
        { name: '糖', quantity: null, unit: '少许' },
      ],
    })
    const meal = confirmMeal(store, [a.id, b.id], { date: '2027-02-12', slot: 'dinner' })
    const salts = meal.shopping.filter(item => item.name === '盐')
    expect(salts).toHaveLength(1)
    expect(salts[0]).toMatchObject({
      displayQuantity: '用量待核对',
      status: 'needed',
      unit: '待补充',
      quantity: null,
      uncertain: true,
      dishIds: [a.id, b.id],
    })
    const sugars = meal.shopping.filter(item => item.name === '糖')
    expect(sugars).toHaveLength(1)
    expect(sugars[0]).toMatchObject({ displayQuantity: '用量待核对', uncertain: true, quantity: null })
    expect(sugars[0].dishIds).toEqual([a.id, b.id])

    const swapped = confirmMeal(store, [b.id, a.id], { date: '2027-02-13', slot: 'dinner' })
    expect(swapped.shopping.find(item => item.name === '盐')).toMatchObject({
      unit: (salts[0] as RecordedShoppingItem).unit,
      displayQuantity: '用量待核对',
      quantity: null,
      uncertain: true,
    })
    expect(swapped.shopping.find(item => item.name === '糖')).toMatchObject({
      unit: (sugars[0] as RecordedShoppingItem).unit,
      displayQuantity: '用量待核对',
      quantity: null,
      uncertain: true,
    })

    const c = addDish(store, { title: '菜C', ingredients: [{ name: '胡椒', quantity: null, unit: '适量' }] })
    const d = addDish(store, { title: '菜D', ingredients: [{ name: '胡椒', quantity: null, unit: '适量' }] })
    const sameUnit = confirmMeal(store, [c.id, d.id], { date: '2027-02-14', slot: 'lunch' })
    const peppers = sameUnit.shopping.filter(item => item.name === '胡椒')
    expect(peppers).toHaveLength(1)
    expect(peppers[0]).toMatchObject({
      displayQuantity: '适量',
      status: 'needed',
      unit: '适量',
      quantity: null,
      uncertain: true,
      dishIds: [c.id, d.id],
    })
  })

  it('仅 g/克 与 公斤/kg/千克 同尺度别名保守合并，纯 g 菜保持原显示与元数据', () => {
    const store = makeStore()
    const a = addDish(store, { title: '菜A', ingredients: [{ name: '盐', quantity: 2, unit: 'g' }] })
    const b = addDish(store, {
      title: '菜B',
      ingredients: [
        { name: '盐', quantity: 3, unit: 'g' },
        { name: '米', quantity: 1, unit: '公斤' },
      ],
    })
    const c = addDish(store, {
      title: '菜C',
      ingredients: [
        { name: '盐', quantity: 4, unit: '克' },
        { name: '米', quantity: 2, unit: 'kg' },
      ],
    })

    const gOnly = confirmMeal(store, [a.id, b.id], { date: '2027-02-15', slot: 'dinner' })
    const gSalt = gOnly.shopping.find(item => item.name === '盐')!
    expect(gSalt).toMatchObject({
      displayQuantity: '5g',
      status: 'needed',
      unit: 'g',
      quantity: 5,
      uncertain: false,
      dishIds: [a.id, b.id],
    })
    expect('unknownCount' in gSalt).toBe(false)
    expect(gOnly.shopping.find(item => item.name === '米')).toMatchObject({
      displayQuantity: '1公斤',
      unit: '公斤',
      quantity: 1,
      uncertain: false,
      dishIds: [b.id],
    })

    const mixed = confirmMeal(store, [a.id, c.id], { date: '2027-02-16', slot: 'dinner' })
    expect(mixed.shopping.find(item => item.name === '盐')).toMatchObject({
      displayQuantity: '6g',
      unit: 'g',
      quantity: 6,
      uncertain: false,
      dishIds: [a.id, c.id],
    })
    const mixedSwapped = confirmMeal(store, [c.id, a.id], { date: '2027-02-17', slot: 'dinner' })
    expect(mixedSwapped.shopping.find(item => item.name === '盐')).toMatchObject({
      displayQuantity: '6g',
      unit: 'g',
      quantity: 6,
      uncertain: false,
      dishIds: [c.id, a.id],
    })

    const kgMeal = confirmMeal(store, [b.id, c.id], { date: '2027-02-18', slot: 'dinner' })
    expect(kgMeal.shopping.find(item => item.name === '米')).toMatchObject({
      displayQuantity: '3公斤',
      unit: '公斤',
      quantity: 3,
      uncertain: false,
      dishIds: [b.id, c.id],
    })
    const kgSwapped = confirmMeal(store, [c.id, b.id], { date: '2027-02-19', slot: 'dinner' })
    expect(kgSwapped.shopping.find(item => item.name === '米')).toMatchObject({
      displayQuantity: '3公斤',
      unit: '公斤',
      quantity: 3,
      uncertain: false,
      dishIds: [c.id, b.id],
    })
  })

  it('单位歧义时不强行相加：个与克、重量与体积、不同尺度及无法分配的不明项保守保留', () => {
    const store = makeStore()
    const a = addDish(store, {
      title: '菜A',
      ingredients: [
        { name: '番茄', quantity: 2, unit: '个' },
        { name: '牛奶', quantity: 100, unit: 'g' },
        { name: '盐', quantity: 2, unit: '克' },
      ],
    })
    const b = addDish(store, {
      title: '菜B',
      ingredients: [
        { name: '番茄', quantity: 200, unit: '克' },
        { name: '牛奶', quantity: 100, unit: 'ml' },
        { name: '盐', quantity: 2, unit: '个' },
      ],
    })
    const c = addDish(store, {
      title: '菜C',
      ingredients: [
        { name: '盐', quantity: null, unit: '待补充' },
        { name: '大米', quantity: 100, unit: 'g' },
      ],
    })
    const d = addDish(store, { title: '菜D', ingredients: [{ name: '大米', quantity: 1, unit: 'kg' }] })
    const meal = confirmMeal(store, [a.id, b.id, c.id, d.id], { date: '2027-02-20', slot: 'dinner' })

    const tomatoes = meal.shopping.filter(item => item.name === '番茄')
    expect(tomatoes).toHaveLength(2)
    expect(tomatoes.map(item => item.displayQuantity).sort()).toEqual(['200克', '2个'].sort())
    expect(tomatoes.map(item => (item as RecordedShoppingItem).unit).sort()).toEqual(['个', '克'].sort())

    const milks = meal.shopping.filter(item => item.name === '牛奶')
    expect(milks).toHaveLength(2)
    expect(milks.map(item => item.displayQuantity).sort()).toEqual(['100g', '100ml'].sort())
    expect(milks.every(item => (item as RecordedShoppingItem).uncertain === false)).toBe(true)

    const salts = meal.shopping.filter(item => item.name === '盐')
    expect(salts).toHaveLength(3)
    expect(salts.find(item => (item as RecordedShoppingItem).unit === '克')).toMatchObject({
      displayQuantity: '2克',
      quantity: 2,
      uncertain: false,
      dishIds: [a.id],
    })
    expect(salts.find(item => (item as RecordedShoppingItem).unit === '个')).toMatchObject({
      displayQuantity: '2个',
      quantity: 2,
      uncertain: false,
      dishIds: [b.id],
    })
    expect(salts.find(item => (item as RecordedShoppingItem).unit === '待补充')).toMatchObject({
      displayQuantity: '用量待核对',
      quantity: null,
      uncertain: true,
      dishIds: [c.id],
    })

    const rices = meal.shopping.filter(item => item.name === '大米')
    expect(rices).toHaveLength(2)
    expect(rices.map(item => item.displayQuantity).sort()).toEqual(['100g', '1kg'].sort())

    const e = addDish(store, { title: '菜E', ingredients: [{ name: '青椒', quantity: null, unit: '待补充' }] })
    const f = addDish(store, { title: '菜F', ingredients: [{ name: '青椒', quantity: 2, unit: '个' }] })
    const uniquePiece = confirmMeal(store, [e.id, f.id], { date: '2027-02-21', slot: 'lunch' })
    expect(uniquePiece.shopping.filter(item => item.name === '青椒')).toEqual([
      expect.objectContaining({
        displayQuantity: '至少 2个 · 另有用量待核对',
        unit: '个',
        quantity: 2,
        uncertain: true,
        dishIds: [e.id, f.id],
      }),
    ])
  })

  it('合并后勾选与调菜一致：不变或改少复用，增加已知量或未知项回待核对，手添项保留', () => {
    const store = makeStore()
    const a = addDish(store, { title: '菜A', ingredients: [{ name: '盐', quantity: 2, unit: '克' }] })
    const b = addDish(store, { title: '菜B', ingredients: [{ name: '盐', quantity: null, unit: '待补充' }] })
    const c = addDish(store, { title: '菜C', ingredients: [{ name: '盐', quantity: 2, unit: '克' }] })
    const d = addDish(store, { title: '菜D', ingredients: [{ name: '盐', quantity: null, unit: '少许' }] })
    const e = addDish(store, { title: '菜E', ingredients: [{ name: '盐', quantity: 1, unit: '克' }] })
    const meal = confirmMeal(store, [a.id, b.id], { date: '2027-02-22', slot: 'dinner' })
    const salt = meal.shopping.find(item => item.name === '盐')!
    expect(meal.shopping.filter(item => item.name === '盐')).toHaveLength(1)
    expect(salt).toMatchObject({
      displayQuantity: '至少 2克 · 另有用量待核对',
      unit: '克',
      quantity: 2,
      uncertain: true,
      dishIds: [a.id, b.id],
    })
    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: salt.id, status: 'purchased' })
    run(store, taster, { type: 'extra', id: meal.id, version: meal.version, name: '姜' })
    const extraId = meal.shopping.find(item => item.name === '姜')!.id

    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [b.id, a.id] })
    expect(meal.shopping.find(item => item.name === '盐')).toMatchObject({
      id: salt.id,
      displayQuantity: '至少 2克 · 另有用量待核对',
      status: 'purchased',
      unit: '克',
      quantity: 2,
      uncertain: true,
      dishIds: [b.id, a.id],
    })
    expect(meal.shopping.find(item => item.name === '姜')).toMatchObject({ id: extraId, status: 'needed', dishIds: [] })

    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [a.id, b.id, c.id] })
    expect(meal.shopping.filter(item => item.name === '盐')).toHaveLength(1)
    expect(meal.shopping.find(item => item.name === '盐')).toMatchObject({
      id: salt.id,
      displayQuantity: '至少 4克 · 另有用量待核对',
      status: 'needed',
      quantity: 4,
      uncertain: true,
      dishIds: [a.id, b.id, c.id],
    })

    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: salt.id, status: 'purchased' })
    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [a.id, b.id, e.id] })
    expect(meal.shopping.find(item => item.name === '盐')).toMatchObject({
      id: salt.id,
      displayQuantity: '至少 3克 · 另有用量待核对',
      status: 'purchased',
      quantity: 3,
      uncertain: true,
      dishIds: [a.id, b.id, e.id],
    })

    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [a.id, b.id, e.id, d.id] })
    expect(meal.shopping.find(item => item.name === '盐')).toMatchObject({
      id: salt.id,
      displayQuantity: '至少 3克 · 另有用量待核对',
      status: 'needed',
      quantity: 3,
      uncertain: true,
      dishIds: [a.id, b.id, e.id, d.id],
    })

    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: salt.id, status: 'purchased' })
    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [a.id, e.id] })
    expect(meal.shopping.filter(item => item.name === '盐')).toHaveLength(1)
    expect(meal.shopping.find(item => item.name === '盐')).toMatchObject({
      id: salt.id,
      displayQuantity: '3克',
      status: 'purchased',
      quantity: 3,
      uncertain: false,
      dishIds: [a.id, e.id],
    })
    expect(meal.shopping.find(item => item.name === '姜')).toMatchObject({ id: extraId, status: 'needed', dishIds: [] })

    const known = addDish(store, { title: '已知量菜', ingredients: [{ name: '糖', quantity: 2, unit: '克' }] })
    const unknown = addDish(store, { title: '未知量菜', ingredients: [{ name: '糖', quantity: null, unit: '待补充' }] })
    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [known.id] })
    const sugar = meal.shopping.find(item => item.name === '糖')!
    expect(sugar).toMatchObject({ displayQuantity: '2克', status: 'needed', uncertain: false })
    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: sugar.id, status: 'purchased' })
    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [known.id, unknown.id] })
    expect(meal.shopping.find(item => item.name === '糖')).toMatchObject({
      id: sugar.id,
      displayQuantity: '至少 2克 · 另有用量待核对',
      status: 'needed',
      quantity: 2,
      uncertain: true,
      dishIds: [known.id, unknown.id],
    })
    run(store, taster, { type: 'shop', id: meal.id, version: meal.version, itemId: sugar.id, status: 'purchased' })
    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [known.id] })
    expect(meal.shopping.find(item => item.name === '糖')).toMatchObject({
      id: sugar.id,
      displayQuantity: '2克',
      status: 'purchased',
      quantity: 2,
      uncertain: false,
      dishIds: [known.id],
    })
  })

  it('旧数据不回写：旧双行盐在其他餐生成时保持原样，调整时才按兼容匹配合并', () => {
    const store = makeStore()
    const a = addDish(store, { title: '菜A', ingredients: [{ name: '盐', quantity: 2, unit: '克' }] })
    const b = addDish(store, { title: '菜B', ingredients: [{ name: '盐', quantity: null, unit: '待补充' }] })
    const oldMeal = confirmMeal(store, [a.id, b.id], { date: '2027-02-23', slot: 'dinner' })
    const oldRows = [
      {
        id: 'old-pending', name: '盐', displayQuantity: '用量待核对', status: 'purchased' as const,
        dishIds: [b.id], unit: '待补充', quantity: null, uncertain: true,
      },
      {
        id: 'old-gram', name: '盐', displayQuantity: '2克', status: 'have' as const,
        dishIds: [a.id], unit: '克', quantity: 2, uncertain: false,
      },
    ]
    oldMeal.shopping = oldRows.map(row => ({ ...row }))

    const other = confirmMeal(store, [a.id], { date: '2027-02-24', slot: 'dinner' })
    expect(other.shopping.find(item => item.name === '盐')).toMatchObject({ displayQuantity: '2克', unit: '克' })
    expect(oldMeal.shopping).toEqual(oldRows)

    run(store, chef, { type: 'adjust', id: oldMeal.id, version: oldMeal.version, dishIds: [a.id, b.id] })
    expect(oldMeal.shopping.filter(item => item.name === '盐')).toEqual([
      expect.objectContaining({
        id: 'old-gram',
        displayQuantity: '至少 2克 · 另有用量待核对',
        status: 'needed',
        unit: '克',
        quantity: 2,
        uncertain: true,
        dishIds: [a.id, b.id],
      }),
    ])
  })
})

describe('完成后双方评价与心得', () => {
  it('仅已完成餐可写，每人每道菜一条可更新记忆并保留未修改字段', () => {
    const store = makeStore()
    const a = addDish(store, { title: '番茄炒蛋' })
    const b = addDish(store, { title: '清蒸鱼' })
    const meal = confirmMeal(store, [a.id], { date: '2026-12-28', slot: 'dinner' })
    expectFail(
      () => run(store, taster, { type: 'memory', id: meal.id, version: meal.version, dishId: a.id, note: '好吃' }),
      409,
      'INVALID_STATE',
    )

    run(store, chef, { type: 'complete', id: meal.id, version: meal.version })
    run(store, taster, {
      type: 'memory',
      id: meal.id,
      version: meal.version,
      dishId: a.id,
      note: ' 酸甜刚好 ',
      rating: 5,
      again: true,
      photo: 'photo-b',
    })
    expect(meal.memories).toHaveLength(1)
    expect(meal.memories[0]).toMatchObject({
      dishId: a.id,
      by: 'p-taster',
      note: '酸甜刚好',
      rating: 5,
      again: true,
      photo: 'photo-b',
    })

    run(store, chef, {
      type: 'memory',
      id: meal.id,
      version: meal.version,
      dishId: a.id,
      note: '下次少放糖',
      rating: 4,
      again: false,
    })
    expect(meal.memories).toHaveLength(2)
    expect(meal.memories[1]).toMatchObject({ by: 'p-chef', note: '下次少放糖', rating: 4, again: false, photo: null })

    run(store, taster, {
      type: 'memory',
      id: meal.id,
      version: meal.version,
      dishId: a.id,
      note: '改天再做',
      photo: null,
    })
    expect(meal.memories).toHaveLength(2)
    expect(meal.memories[0]).toMatchObject({
      by: 'p-taster',
      note: '改天再做',
      rating: 5,
      again: true,
      photo: null,
    })
    expect(meal.memories[0].updatedAt).toBeTruthy()

    expectFail(
      () => run(store, taster, { type: 'memory', id: meal.id, version: meal.version, dishId: b.id, note: '不是本餐' }),
      400,
      'INVALID_REFERENCE',
    )
    expectFail(
      () => run(store, taster, { type: 'memory', id: meal.id, version: meal.version, dishId: a.id, rating: 6 }),
      400,
      'INVALID_INPUT',
    )
    expectFail(
      () => run(store, taster, { type: 'memory', id: meal.id, version: meal.version, dishId: a.id, rating: 2.5 }),
      400,
      'INVALID_INPUT',
    )
    expectFail(
      () => run(store, taster, { type: 'memory', id: meal.id, version: meal.version, dishId: a.id, photo: 'photo-other' }),
      400,
      'INVALID_PHOTO',
    )
    expectFail(
      () => run(store, taster, {
        type: 'memory',
        id: meal.id,
        version: meal.version - 1,
        dishId: a.id,
        note: '旧版本',
      }),
      409,
      'VERSION_CONFLICT',
    )
    expectFail(
      () => run(store, taster, {
        type: 'memory',
        id: meal.id,
        version: meal.version,
        dishId: a.id,
        note: '伪造',
        by: 'p-chef',
      }),
      400,
      'UNKNOWN_FIELD',
    )
  })

  it('已取消餐不可写评价', () => {
    const store = makeStore()
    const a = addDish(store, { title: '番茄炒蛋' })
    const meal = orderMeal(store, [a.id], { date: '2026-12-29', slot: 'dinner' })
    run(store, taster, { type: 'cancel', id: meal.id, version: meal.version })
    expectFail(
      () => run(store, taster, { type: 'memory', id: meal.id, version: meal.version, dishId: a.id, note: '好吃' }),
      409,
      'INVALID_STATE',
    )
  })
})

describe('隔离、身份与输入边界', () => {
  it('非本餐厅成员与伪造身份被拒绝，未知命令与 invite 不走领域命令', () => {
    const store = makeStore()
    const outsider: Person = { id: 'p-other', role: 'chef', name: '外人', avatar: null }
    expectFail(() => run(store, outsider, { type: 'wish', title: '越权' }), 403, 'FORBIDDEN')
    expectFail(() => run(store, outsider, { type: 'profile', name: '改名', avatar: null }), 403, 'FORBIDDEN')
    expectFail(() => run(store, chef, { type: 'invite' }), 400, 'UNSUPPORTED_COMMAND')
    expectFail(() => run(store, chef, { type: 'deleteEverything' }), 400, 'UNKNOWN_COMMAND')
    expectFail(() => run(store, chef, { title: '缺少类型' }), 400, 'INVALID_INPUT')
    expectFail(() => applyCommand(store, chef, null, ownsPhoto), 400, 'INVALID_INPUT')
    expectFail(() => applyCommand(store, chef, [], ownsPhoto), 400, 'INVALID_INPUT')
  })

  it('严格拒绝混入客户端伪造字段与原型污染键', () => {
    const store = makeStore()
    const polluted = JSON.parse('{"type":"wish","title":"想吃鱼","__proto__":{"admin":true}}')
    expectFail(() => run(store, taster, polluted), 400, 'UNKNOWN_FIELD')
    expect(store.wishes).toHaveLength(0)
    expect(({} as Record<string, unknown>).admin).toBeUndefined()
    expectFail(() => run(store, taster, { type: 'wish', title: '想吃鱼', createdAt: '2020-01-01' }), 400, 'UNKNOWN_FIELD')
  })

  it('跨餐厅引用与图片被拒绝，失败不产生半写入', () => {
    const store = makeStore()
    const localDish = addDish(store, { title: '番茄炒蛋' })
    const count = store.dishes.length
    expectFail(
      () => run(store, chef, { type: 'addDish', wishId: 'wish-other', dish: { title: '外来愿望菜' } }),
      404,
      'NOT_FOUND',
    )
    expect(store.dishes).toHaveLength(count)

    expectFail(() => run(store, taster, { type: 'favorite', dishId: 'dish-other', on: true }), 404, 'NOT_FOUND')
    expect(store.favorites['p-taster']).toBeUndefined()
    expectFail(
      () => run(store, chef, { type: 'editDish', id: 'dish-other', version: 1, dish: { title: '改' } }),
      404,
      'NOT_FOUND',
    )
    expectFail(
      () => run(store, chef, { type: 'editDish', id: localDish.id, version: 1, dish: { title: '改', photo: 'photo-other' } }),
      400,
      'INVALID_PHOTO',
    )
    expect(localDish.title).toBe('番茄炒蛋')
    expect(localDish.version).toBe(1)
    expect(localDish.updatedAt).toBe(localDish.createdAt)
  })
})

describe('确认餐单的做饭副本', () => {
  const recipeInput: DishInput = {
    title: '番茄炒蛋',
    photo: 'photo-a',
    servings: 2,
    minutes: 15,
    ingredients: [
      { name: '番茄', quantity: 2, unit: '个', note: '切块' },
      { name: '盐', quantity: null, unit: '适量' },
    ],
    steps: ['切番茄', '下锅翻炒'],
  }

  function editDish(store: Restaurant, dish: Dish, input: DishInput): void {
    run(store, chef, { type: 'editDish', id: dish.id, version: dish.version, dish: input })
  }

  it('首次改菜谱前固定旧做饭副本，两次编辑不漂移且不影响其他餐', () => {
    const store = makeStore()
    const a = addDish(store, recipeInput)
    const b = addDish(store, { title: '蒸蛋', servings: 2, minutes: 10, ingredients: [{ name: '鸡蛋', quantity: 2, unit: '个' }], steps: ['打蛋'] })
    const mealA = confirmMeal(store, [a.id], { date: '2027-02-01', slot: 'dinner' })
    const mealB = confirmMeal(store, [b.id], { date: '2027-02-02', slot: 'dinner' })
    const pending = orderMeal(store, [a.id], { date: '2027-02-03', slot: 'dinner' })
    expect(mealA.snapshots[0].cook).toBeUndefined()
    const frozen = JSON.parse(JSON.stringify(mealA.snapshots[0]))

    editDish(store, a, {
      title: '番茄炒蛋',
      servings: 4,
      minutes: 25,
      ingredients: [
        { name: '番茄', quantity: 3, unit: '个', note: '切块' },
        { name: '鸡蛋', quantity: 2, unit: '个' },
      ],
      steps: ['新步骤一', '新步骤二'],
    })
    expect(mealA.snapshots[0].cook).toEqual({
      servings: 2,
      minutes: 15,
      ingredients: [
        { name: '番茄', quantity: 2, unit: '个', note: '切块' },
        { name: '盐', quantity: null, unit: '适量' },
      ],
      steps: ['切番茄', '下锅翻炒'],
    })
    expect(mealA.snapshots[0]).toMatchObject({
      title: frozen.title,
      photo: frozen.photo,
      energy: frozen.energy,
    })
    expect(mealA.snapshots[0].cook!.ingredients).not.toBe(a.ingredients)
    expect(mealA.snapshots[0].cook!.ingredients[0]).not.toBe(a.ingredients[0])
    expect(mealA.snapshots[0].cook!.steps).not.toBe(a.steps)
    expect(mealB.snapshots[0].cook).toBeUndefined()
    expect(pending.snapshots).toEqual([])

    editDish(store, a, {
      title: '番茄炒蛋',
      servings: 6,
      minutes: 40,
      ingredients: [{ name: '番茄', quantity: 8, unit: '个' }],
      steps: ['第三次做法'],
    })
    expect(mealA.snapshots[0].cook).toEqual({
      servings: 2,
      minutes: 15,
      ingredients: [
        { name: '番茄', quantity: 2, unit: '个', note: '切块' },
        { name: '盐', quantity: null, unit: '适量' },
      ],
      steps: ['切番茄', '下锅翻炒'],
    })
  })

  it('仅换封面、菜名或分类不生成副本，后续改做法才固定编辑前版本', () => {
    const store = makeStore()
    const a = addDish(store, recipeInput)
    const meal = confirmMeal(store, [a.id], { date: '2027-02-04', slot: 'dinner' })
    const frozen = JSON.parse(JSON.stringify(meal.snapshots[0]))

    editDish(store, a, {
      title: '新菜名',
      photo: 'photo-b',
      category: '素菜',
      description: '换了介绍',
    })
    expect(a).toMatchObject({ title: '新菜名', photo: 'photo-b', category: '素菜', description: '换了介绍' })
    expect(meal.snapshots[0].cook).toBeUndefined()
    expect(meal.snapshots[0]).toMatchObject({
      title: frozen.title,
      photo: frozen.photo,
      energy: frozen.energy,
    })

    editDish(store, a, { title: '新菜名', steps: ['先炒蛋', '再炒番茄'] })
    expect(meal.snapshots[0].cook).toEqual({
      servings: 2,
      minutes: 15,
      ingredients: [
        { name: '番茄', quantity: 2, unit: '个', note: '切块' },
        { name: '盐', quantity: null, unit: '适量' },
      ],
      steps: ['切番茄', '下锅翻炒'],
    })
    expect(meal.snapshots[0]).toMatchObject({ title: frozen.title, photo: frozen.photo, energy: frozen.energy })
  })

  it('已确认餐调菜按新菜谱重算采购和热量并清理旧副本', () => {
    const store = makeStore()
    const a = addDish(store, recipeInput)
    const b = addDish(store, { title: '蒸蛋', servings: 2, minutes: 10, ingredients: [{ name: '鸡蛋', quantity: 2, unit: '个' }], steps: ['打蛋'] })
    const meal = confirmMeal(store, [a.id], { date: '2027-02-05', slot: 'dinner' })

    editDish(store, a, {
      title: '番茄炒蛋',
      servings: 4,
      minutes: 25,
      ingredients: [{ name: '番茄', quantity: 8, unit: '个' }],
      steps: ['新做法'],
    })
    expect(meal.snapshots[0].cook?.servings).toBe(2)

    run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [a.id, b.id] })
    expect(meal.snapshots.map(item => item.id)).toEqual([a.id, b.id])
    expect(meal.snapshots.every(item => item.cook === undefined)).toBe(true)
    expect(meal.snapshots[0].energy).toEqual(dishEnergy(a, 2))
    expect(meal.shopping.find(item => item.name === '番茄')?.displayQuantity).toBe('4个 · 用量增加，待核对')
  })

  it('完成与取消清理做饭副本并保留历史热量、标题和照片', () => {
    const store = makeStore()
    const a = addDish(store, recipeInput)
    const completed = confirmMeal(store, [a.id], { date: '2027-02-06', slot: 'dinner' })
    const cancelled = confirmMeal(store, [a.id], { date: '2027-02-07', slot: 'dinner' })
    editDish(store, a, { title: '番茄炒蛋', steps: ['新做法'] })
    expect(completed.snapshots[0].cook).toBeDefined()
    expect(cancelled.snapshots[0].cook).toBeDefined()
    const frozen = JSON.parse(JSON.stringify(completed.snapshots[0]))

    run(store, chef, { type: 'complete', id: completed.id, version: completed.version })
    expect(completed.snapshots[0]).toMatchObject({
      title: frozen.title,
      photo: frozen.photo,
      energy: frozen.energy,
    })
    expect(completed.snapshots[0].cook).toBeUndefined()

    editDish(store, a, { title: '番茄炒蛋', steps: ['完成后又改做法'] })
    expect(completed.snapshots[0].cook).toBeUndefined()

    run(store, chef, { type: 'cancel', id: cancelled.id, version: cancelled.version })
    expect(cancelled.snapshots[0]).toMatchObject({
      title: frozen.title,
      photo: frozen.photo,
      energy: frozen.energy,
    })
    expect(cancelled.snapshots[0].cook).toBeUndefined()
  })

  it('旧数据无副本仍可读，首次改菜谱才补齐且不能由客户端注入', () => {
    const store = makeStore()
    const a = addDish(store, recipeInput)
    const meal = confirmMeal(store, [a.id], { date: '2027-02-08', slot: 'dinner' })
    const snapshot = meal.snapshots[0]
    expect(Object.prototype.hasOwnProperty.call(snapshot, 'cook')).toBe(false)

    expectFail(
      () => run(store, chef, {
        type: 'editDish',
        id: a.id,
        version: a.version,
        dish: { title: '番茄炒蛋', cook: { servings: 1, minutes: 1, ingredients: [], steps: [] } },
      }),
      400,
      'UNKNOWN_FIELD',
    )
    expectFail(
      () => run(store, chef, {
        type: 'editDish',
        id: a.id,
        version: a.version,
        dish: { title: '番茄炒蛋', snapshots: [] },
      }),
      400,
      'UNKNOWN_FIELD',
    )
    expectFail(
      () => run(store, chef, { type: 'adjust', id: meal.id, version: meal.version, dishIds: [a.id], snapshots: [] }),
      400,
      'UNKNOWN_FIELD',
    )
    expect(snapshot.cook).toBeUndefined()

    editDish(store, a, { title: '番茄炒蛋', ingredients: [{ name: '番茄', quantity: 5, unit: '个' }] })
    expect(snapshot.cook).toEqual({
      servings: 2,
      minutes: 15,
      ingredients: [
        { name: '番茄', quantity: 2, unit: '个', note: '切块' },
        { name: '盐', quantity: null, unit: '适量' },
      ],
      steps: ['切番茄', '下锅翻炒'],
    })
  })
})
