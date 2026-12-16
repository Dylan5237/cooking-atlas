import { describe, expect, it } from 'vitest'
import type { Dish, DishInput, Ingredient, Meal, Person, Restaurant } from '../contract'
import { dishEnergy, ingredientEnergy, mealEnergy, sumEnergy } from '../shared/energy'
import { foodEnergy } from '../shared/foods'
import { applyCommand } from '../server/domain'

const kcalOf = (name: string) => foodEnergy[name].kcal

function dish(id: string, input: DishInput): Dish {
  return {
    id,
    title: input.title,
    category: input.category ?? '',
    photo: input.photo ?? null,
    description: input.description ?? '',
    minutes: input.minutes ?? null,
    servings: input.servings ?? 2,
    manualKcal: input.manualKcal,
    ingredients: input.ingredients ?? [],
    steps: input.steps ?? [],
    signature: input.signature ?? false,
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z',
    version: 1,
    archived: false,
  }
}

function meal(overrides: Partial<Meal> = {}): Meal {
  return {
    id: 'meal-1',
    date: '2026-12-16',
    slot: 'dinner',
    by: 'p-taster',
    note: '',
    requestedIds: [],
    dishIds: [],
    reply: '',
    status: 'requested',
    version: 1,
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z',
    completedAt: null,
    snapshots: [],
    shopping: [],
    memories: [],
    ...overrides,
  }
}

const chef: Person = { id: 'p-chef', role: 'chef', name: '森几', avatar: null }
const taster: Person = { id: 'p-taster', role: 'taster', name: '晓兰', avatar: null }

function makeStore(): Restaurant {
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
  }
}

function run(store: Restaurant, actor: Person, command: unknown): void {
  applyCommand(store, actor, command, () => false)
}

function addDish(store: Restaurant, input: DishInput): Dish {
  run(store, chef, { type: 'addDish', dish: input })
  return store.dishes[store.dishes.length - 1]
}

type DomainError = Error & { statusCode: number; code: string }

function domainError(fn: () => void): DomainError {
  let caught: unknown
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(Error)
  return caught as DomainError
}

function expectDomainFail(fn: () => void, statusCode: number, code: string): void {
  const error = domainError(fn)
  expect(error.statusCode).toBe(statusCode)
  expect(error.code).toBe(code)
}

describe('食材热量：质量单位、零热量与不可推断项', () => {
  it('只按明确的鱼肉净重计入，不将整鱼当成去骨肉', () => {
    expect(foodEnergy['大葱']).toEqual({ fdcId: 170007, kcal: 34 })
    expect(foodEnergy['淡水鲈鱼肉']).toEqual({ fdcId: 174184, kcal: 114 })
    const fish = { name: '鲈鱼', quantity: 360, unit: '克' }
    const onion = { name: '大葱', quantity: 15, unit: '克' }
    const partial = dishEnergy({ title: '清蒸鲈鱼', ingredients: [fish, onion] })
    expect(partial.missing).toEqual(['鲈鱼'])
    expect(partial.kcal).toBeCloseTo(5.1)
    expect(ingredientEnergy({ ...fish, name: '淡水鲈鱼肉', quantity: 200 })).toBe(228)
    expect(ingredientEnergy({ ...fish, name: '海鲈鱼肉', quantity: 200 })).toBe(194)
  })

  it('只按已知质量单位换算，去空格并完全匹配', () => {
    const onion = kcalOf('洋葱')
    const cases: [number, string, number][] = [
      [100, '克', 100],
      [100, 'g', 100],
      [100, ' G ', 100],
      [0.1, '千克', 100],
      [0.1, 'kg', 100],
      [0.1, '公斤', 100],
      [0.1, '千 克', 100],
      [100000, '毫克', 100],
      [100000, 'mg', 100],
      [0.2, '市斤', 100],
      [0.2, '斤', 100],
      [2, '市两', 100],
      [2, '两', 100],
    ]
    for (const [quantity, unit, equivalentGrams] of cases) {
      expect(ingredientEnergy({ name: '洋葱', quantity, unit })).toBeCloseTo(onion * equivalentGrams / 100, 10)
    }
  })

  it('明确拒绝个、瓣、适量、ml、包装重量、空用量和表外食材，不转化为 0', () => {
    const rejected: Ingredient[] = [
      { name: '鸡蛋', quantity: 2, unit: '个' },
      { name: '鸡蛋', quantity: 2, unit: '瓣' },
      { name: '鸡蛋', quantity: 1, unit: '适量' },
      { name: '食用油', quantity: 10, unit: 'ml' },
      { name: '食用油', quantity: 10, unit: '毫升' },
      { name: '食用油', quantity: 1, unit: '瓶' },
      { name: '大米', quantity: 1, unit: '袋' },
      { name: '大米', quantity: null, unit: 'g' },
      { name: '大米', quantity: 0, unit: 'g' },
      { name: '未知食材', quantity: 100, unit: 'g' },
      { name: '鸡蛋', quantity: 100, unit: '克重' },
      { name: '鸡蛋', quantity: 100, unit: 'constructor' },
      { name: '__proto__', quantity: 100, unit: 'g' },
    ]
    for (const ingredient of rejected) {
      expect(ingredientEnergy(ingredient)).toBeNull()
    }
  })

  it('清水、盐等确认 0 千卡可计为 0，即使单位不是质量单位', () => {
    expect(ingredientEnergy({ name: '清水', quantity: 500, unit: 'ml' })).toBe(0)
    expect(ingredientEnergy({ name: ' 水 ', quantity: null, unit: '适量' })).toBe(0)
    expect(ingredientEnergy({ name: '温水', quantity: 1, unit: '碗' })).toBe(0)
    expect(ingredientEnergy({ name: '盐', quantity: null, unit: '适量' })).toBe(0)
    expect(ingredientEnergy({ name: '食盐', quantity: 5, unit: 'g' })).toBe(0)
    expect(ingredientEnergy({ name: '精盐', quantity: 1, unit: '勺' })).toBe(0)
  })

  it('不提前四舍五入，按表中实值保留小数', () => {
    const raw = ingredientEnergy({ name: '食用油', quantity: 7, unit: 'g' })!
    const expected = kcalOf('食用油') * 7 / 100
    expect(raw).toBe(expected)
    const milligram = ingredientEnergy({ name: '食用油', quantity: 1, unit: 'mg' })!
    expect(milligram).toBe(kcalOf('食用油') * 0.001 / 100)
    if (milligram > 0) expect(milligram).not.toBe(Math.round(milligram))
    const fine = ingredientEnergy({ name: '鸡蛋', quantity: 33, unit: 'g' })!
    expect(fine).toBe(kcalOf('鸡蛋') * 33 / 100)
  })
})

describe('单道菜热量 dishEnergy', () => {
  it('只知道水和盐的热量时，不会将未称重的正餐显示为零热量', () => {
    const missing = dishEnergy({ title: '瘦肉汤', ingredients: [
      { name: '水', quantity: 500, unit: 'ml' },
      { name: '瘦肉', quantity: null, unit: '适量' },
    ] })
    expect(missing).toEqual({ kcal: null, missing: ['瘦肉'], source: 'unknown' })
    expect(sumEnergy([{ kcal: 0, missing: [], source: 'ingredients' }, missing]).kcal).toBeNull()
  })

  it('按原库校验生熟和 100 克口径，手动填入与清空后计算一致', () => {
    expect(ingredientEnergy({ name: '大米', quantity: 100, unit: '克' })).toBe(365)
    expect(ingredientEnergy({ name: '米饭', quantity: 100, unit: '克' })).toBe(130)
    const recipe = { title: '洋葱炒鸡蛋', servings: 2, ingredients: [
      { name: '洋葱', quantity: 100, unit: '克' },
      { name: '鸡蛋', quantity: 100, unit: '克' },
      { name: '食用油', quantity: 10, unit: '克' },
    ] }
    expect(dishEnergy(recipe, 1).kcal).toBeCloseTo(135.7)
    expect(dishEnergy({ ...recipe, manualKcal: 300 }, 1).kcal).toBe(150)
    expect(dishEnergy({ ...recipe, manualKcal: null }).kcal).toBeCloseTo(271.4)
  })

  it('默认原菜谱份数，未填份数按 2 人份，并按份数折算', () => {
    const fourServing = dish('d1', {
      title: '洋葱炒空心菜',
      servings: 4,
      ingredients: [
        { name: '洋葱', quantity: 200, unit: 'g' },
        { name: '空心菜', quantity: 300, unit: '克' },
      ],
    })
    const base = kcalOf('洋葱') * 200 / 100 + kcalOf('空心菜') * 300 / 100
    expect(dishEnergy(fourServing)).toEqual({ kcal: base, missing: [], source: 'ingredients' })
    expect(dishEnergy(fourServing, 4)).toEqual({ kcal: base, missing: [], source: 'ingredients' })
    expect(dishEnergy(fourServing, 2)).toEqual({ kcal: base * 2 / 4, missing: [], source: 'ingredients' })
    expect(dishEnergy(fourServing, 1)).toEqual({ kcal: base / 4, missing: [], source: 'ingredients' })

    const noServings = dish('d2', {
      title: '两人份米饭',
      ingredients: [{ name: '大米', quantity: 150, unit: 'g' }],
    })
    const two = kcalOf('大米') * 150 / 100
    expect(dishEnergy(noServings)).toEqual({ kcal: two, missing: [], source: 'ingredients' })
    expect(dishEnergy(noServings, 2)).toEqual({ kcal: two, missing: [], source: 'ingredients' })
    expect(dishEnergy(noServings, 1)).toEqual({ kcal: two / 2, missing: [], source: 'ingredients' })
  })

  it('六类食材表值求和与公式一致', () => {
    const d = dish('d1', {
      title: '杂蔬蛋饭',
      servings: 2,
      ingredients: [
        { name: '洋葱', quantity: 100, unit: 'g' },
        { name: '空心菜', quantity: 200, unit: 'g' },
        { name: '鸡蛋', quantity: 50, unit: 'g' },
        { name: '大米', quantity: 100, unit: 'g' },
        { name: '米饭', quantity: 150, unit: 'g' },
        { name: '食用油', quantity: 10, unit: 'g' },
      ],
    })
    const expected = kcalOf('洋葱') * 1
      + kcalOf('空心菜') * 2
      + kcalOf('鸡蛋') * 0.5
      + kcalOf('大米') * 1
      + kcalOf('米饭') * 1.5
      + kcalOf('食用油') * 0.1
    expect(dishEnergy(d)).toEqual({ kcal: expected, missing: [], source: 'ingredients' })
  })

  it('manualKcal 是原菜谱全部份数的手填总量，优先于食材并随份数折算，0 有效', () => {
    const manual = dish('d1', {
      title: '手填红烧肉',
      servings: 4,
      manualKcal: 800,
      ingredients: [{ name: '洋葱', quantity: 100, unit: '个' }],
    })
    expect(dishEnergy(manual)).toEqual({ kcal: 800, missing: [], source: 'manual' })
    expect(dishEnergy(manual, 4)).toEqual({ kcal: 800, missing: [], source: 'manual' })
    expect(dishEnergy(manual, 2)).toEqual({ kcal: 400, missing: [], source: 'manual' })

    const zero = dish('d2', { title: '零卡手填', servings: 2, manualKcal: 0, ingredients: [] })
    expect(dishEnergy(zero)).toEqual({ kcal: 0, missing: [], source: 'manual' })
    expect(dishEnergy(zero, 4)).toEqual({ kcal: 0, missing: [], source: 'manual' })

    const cleared = dish('d3', {
      title: '恢复估算',
      servings: 2,
      manualKcal: null,
      ingredients: [{ name: '洋葱', quantity: 100, unit: 'g' }],
    })
    expect(dishEnergy(cleared)).toEqual({ kcal: kcalOf('洋葱'), missing: [], source: 'ingredients' })
  })

  it('无食材时 missing 为菜名，全未知为 unknown 且 kcal 为 null', () => {
    expect(dishEnergy({ title: '白开水套餐' })).toEqual({
      kcal: null,
      missing: ['白开水套餐'],
      source: 'unknown',
    })
    expect(dishEnergy({ title: '白开水套餐', ingredients: [] }, 2)).toEqual({
      kcal: null,
      missing: ['白开水套餐'],
      source: 'unknown',
    })
    expect(dishEnergy({
      title: '炒蛋',
      servings: 2,
      ingredients: [
        { name: '鸡蛋', quantity: 2, unit: '个' },
        { name: '鸡蛋', quantity: 1, unit: '个' },
        { name: '食用油', quantity: 1, unit: '适量' },
      ],
    })).toEqual({
      kcal: null,
      missing: ['鸡蛋', '食用油'],
      source: 'unknown',
    })
  })

  it('部分可算只报已知并去重列出遗漏；纯零热量食材为已知 0', () => {
    const partial = dish('d1', {
      title: '洋葱炒蛋',
      servings: 2,
      ingredients: [
        { name: '洋葱', quantity: 150, unit: 'g' },
        { name: '鸡蛋', quantity: 2, unit: '个' },
        { name: '鸡蛋', quantity: 1, unit: '个' },
        { name: '食用油', quantity: 10, unit: 'ml' },
        { name: '清水', quantity: 100, unit: 'ml' },
        { name: '盐', quantity: null, unit: '适量' },
      ],
    })
    expect(dishEnergy(partial)).toEqual({
      kcal: kcalOf('洋葱') * 150 / 100,
      missing: ['鸡蛋', '食用油'],
      source: 'mixed',
    })

    const zeroOnly = dish('d2', {
      title: '淡盐水',
      ingredients: [
        { name: '清水', quantity: 500, unit: 'ml' },
        { name: '盐', quantity: 3, unit: 'g' },
      ],
    })
    expect(dishEnergy(zeroOnly)).toEqual({ kcal: 0, missing: [], source: 'ingredients' })
  })
})

describe('热量汇总 sumEnergy', () => {
  it('空列表不伪造 0；单一来源保留来源，混合来源为 mixed', () => {
    expect(sumEnergy([])).toEqual({ kcal: null, missing: [], source: 'unknown' })
    expect(sumEnergy([
      { kcal: 100, missing: [], source: 'manual' },
      { kcal: 50, missing: [], source: 'manual' },
    ])).toEqual({ kcal: 150, missing: [], source: 'manual' })
    expect(sumEnergy([
      { kcal: 100, missing: [], source: 'ingredients' },
      { kcal: 50, missing: [], source: 'ingredients' },
    ])).toEqual({ kcal: 150, missing: [], source: 'ingredients' })
    expect(sumEnergy([
      { kcal: 100, missing: [], source: 'manual' },
      { kcal: 50, missing: [], source: 'ingredients' },
    ])).toEqual({ kcal: 150, missing: [], source: 'mixed' })
  })

  it('部分已知保留已知合计、去重列出遗漏；全未知保持 null', () => {
    expect(sumEnergy([
      { kcal: 100, missing: [], source: 'ingredients' },
      { kcal: null, missing: ['鸡蛋', '食用油'], source: 'unknown' },
      { kcal: 50, missing: ['鸡蛋'], source: 'mixed' },
    ])).toEqual({ kcal: 150, missing: ['鸡蛋', '食用油'], source: 'mixed' })
    expect(sumEnergy([
      { kcal: null, missing: ['鱼'], source: 'unknown' },
      { kcal: null, missing: ['鱼', '排骨'], source: 'unknown' },
    ])).toEqual({ kcal: null, missing: ['鱼', '排骨'], source: 'unknown' })
    expect(sumEnergy([
      { kcal: 0, missing: [], source: 'ingredients' },
      { kcal: null, missing: ['鱼'], source: 'unknown' },
    ])).toEqual({ kcal: null, missing: ['鱼'], source: 'unknown' })
  })
})

describe('整餐热量 mealEnergy', () => {
  const onionDish = dish('d-onion', {
    title: '洋葱',
    servings: 4,
    ingredients: [{ name: '洋葱', quantity: 200, unit: 'g' }],
  })
  const manualDish = dish('d-manual', {
    title: '手填菜',
    servings: 2,
    manualKcal: 300,
  })
  const twoServingOnion = dishEnergy(onionDish, 2)

  it('点单与接单按实时菜谱每道两人份，改菜后实时变化', () => {
    const ordered = meal({ status: 'requested', dishIds: ['d-onion', 'd-manual'] })
    expect(mealEnergy(ordered, [onionDish, manualDish])).toEqual({
      kcal: twoServingOnion.kcal! + 300,
      missing: [],
      source: 'mixed',
    })

    const accepted = meal({ status: 'accepted', dishIds: ['d-onion', 'd-manual'] })
    const edited: Dish = { ...onionDish, ingredients: [{ name: '洋葱', quantity: 400, unit: 'g' }] }
    expect(mealEnergy(accepted, [edited, manualDish])).toEqual({
      kcal: kcalOf('洋葱') * 400 / 100 * 2 / 4 + 300,
      missing: [],
      source: 'mixed',
    })
  })

  it('确认与完成永远按双人快照，后续改菜不影响历史餐', () => {
    const snapshotEnergy = { kcal: 123.5, missing: [], source: 'manual' as const }
    const confirmed = meal({
      status: 'confirmed',
      dishIds: ['d-onion'],
      snapshots: [{ id: 'd-onion', title: '洋葱', photo: null, energy: snapshotEnergy }],
    })
    const changedDish = { ...onionDish, manualKcal: 999 }
    expect(mealEnergy(confirmed, [changedDish])).toEqual(snapshotEnergy)

    const completed = { ...confirmed, status: 'completed' as const, completedAt: '2026-12-16T12:00:00.000Z' }
    expect(mealEnergy(completed, [changedDish])).toEqual(snapshotEnergy)
  })

  it('历史无快照能量或快照未知时以菜名标出 unknown，不从当前菜谱倒推', () => {
    const legacy = meal({
      status: 'confirmed',
      dishIds: ['d-onion'],
      snapshots: [{ id: 'd-onion', title: '老洋葱菜', photo: null }],
    })
    expect(mealEnergy(legacy, [onionDish])).toEqual({
      kcal: null,
      missing: ['老洋葱菜'],
      source: 'unknown',
    })

    const legacyCompleted = { ...legacy, status: 'completed' as const }
    expect(mealEnergy(legacyCompleted, [onionDish])).toEqual({
      kcal: null,
      missing: ['老洋葱菜'],
      source: 'unknown',
    })

    const unknownSnapshot = meal({
      status: 'completed',
      dishIds: ['d-onion', 'd-manual'],
      snapshots: [
        { id: 'd-onion', title: '洋葱', photo: null, energy: { kcal: null, missing: ['鸡蛋'], source: 'unknown' } },
        { id: 'd-manual', title: '手填菜', photo: null, energy: { kcal: 300, missing: [], source: 'manual' } },
      ],
    })
    expect(mealEnergy(unknownSnapshot, [onionDish, manualDish])).toEqual({
      kcal: 300,
      missing: ['洋葱'],
      source: 'mixed',
    })
  })

  it('快照缺失整项按菜名标 unknown；部分已知快照保留 known 与 missing', () => {
    const partial = meal({
      status: 'confirmed',
      dishIds: ['d-missing', 'd-onion', 'd-manual'],
      snapshots: [
        { id: 'd-onion', title: '洋葱', photo: null, energy: { kcal: 50, missing: ['鸡蛋'], source: 'mixed' } },
        { id: 'd-manual', title: '手填菜', photo: null, energy: { kcal: 300, missing: [], source: 'manual' } },
      ],
    })
    expect(mealEnergy(partial, [onionDish, manualDish])).toEqual({
      kcal: 350,
      missing: ['d-missing', '鸡蛋'],
      source: 'mixed',
    })
  })
})

describe('服务端 domain：manualKcal 校验与双人餐热量快照', () => {
  it('新菜默认空，手填 0 与边界值有效，显式 null 清除，未填编辑保留', () => {
    const store = makeStore()
    const plain = addDish(store, { title: '未填热量' })
    expect(plain.manualKcal).toBeNull()

    const zero = addDish(store, { title: '零卡', manualKcal: 0 })
    expect(zero.manualKcal).toBe(0)
    run(store, chef, { type: 'editDish', id: zero.id, version: 1, dish: { title: '零卡改名' } })
    expect(zero.manualKcal).toBe(0)
    expect(zero.title).toBe('零卡改名')

    const max = addDish(store, { title: '上限', manualKcal: 100000 })
    expect(max.manualKcal).toBe(100000)

    run(store, chef, { type: 'editDish', id: zero.id, version: zero.version, dish: { title: '恢复估算', manualKcal: null } })
    expect(zero.manualKcal).toBeNull()
    run(store, chef, { type: 'editDish', id: zero.id, version: zero.version, dish: { title: '保持清空' } })
    expect(zero.manualKcal).toBeNull()

    run(store, chef, { type: 'editDish', id: zero.id, version: zero.version, dish: { title: '重设手填', manualKcal: 123.45 } })
    expect(zero.manualKcal).toBe(123.45)
    expect(dishEnergy(zero, 2).kcal).toBeCloseTo(123.45, 10)
  })

  it('拒绝非有限或越界的手填热量与伪造能量字段', () => {
    const store = makeStore()
    const base = { title: '测试菜' }
    for (const manualKcal of [-0.01, 100000.01, Number.POSITIVE_INFINITY, Number.NaN, '100', true, {}, []]) {
      expectDomainFail(
        () => run(store, chef, { type: 'addDish', dish: { ...base, manualKcal } }),
        400,
        'INVALID_INPUT',
      )
    }
    expect(store.dishes).toHaveLength(0)
    expectDomainFail(
      () => run(store, chef, { type: 'addDish', dish: { ...base, energy: { kcal: 1, missing: [], source: 'manual' } } }),
      400,
      'UNKNOWN_FIELD',
    )
    expectDomainFail(
      () => run(store, chef, { type: 'addDish', dish: { ...base, snapshots: [] } }),
      400,
      'UNKNOWN_FIELD',
    )
    const valid = addDish(store, { title: '有效菜', manualKcal: 100 })
    expectDomainFail(
      () => run(store, chef, { type: 'editDish', id: valid.id, version: 1, dish: { title: '改', manualKcal: -1 } }),
      400,
      'INVALID_INPUT',
    )
    expect(valid.manualKcal).toBe(100)
  })

  it('真实 domain 确认、确认后调菜、结餐与后续改菜均按双人快照', () => {
    const store = makeStore()
    const onion = addDish(store, {
      title: '洋葱菜',
      servings: 4,
      ingredients: [{ name: '洋葱', quantity: 200, unit: 'g' }],
    })
    const manual = addDish(store, { title: '手填菜', servings: 3, manualKcal: 600 })

    run(store, taster, { type: 'order', date: '2026-12-16', slot: 'dinner', dishIds: [onion.id, manual.id] })
    const ordered = store.meals[0]
    expect(ordered.status).toBe('requested')
    expect(ordered.snapshots).toEqual([])
    const liveTwo = dishEnergy(onion, 2).kcal! + dishEnergy(manual, 2).kcal!
    expect(mealEnergy(ordered, store.dishes)).toEqual({ kcal: liveTwo, missing: [], source: 'mixed' })

    run(store, chef, { type: 'accept', id: ordered.id, version: ordered.version })
    run(store, chef, {
      type: 'editDish',
      id: onion.id,
      version: onion.version,
      dish: { title: '洋葱菜', servings: 4, ingredients: [{ name: '洋葱', quantity: 400, unit: 'g' }] },
    })
    const editedOnionTwo = kcalOf('洋葱') * 400 / 100 * 2 / 4
    expect(mealEnergy(ordered, store.dishes)).toEqual({
      kcal: editedOnionTwo + 400,
      missing: [],
      source: 'mixed',
    })

    expectDomainFail(
      () => run(store, chef, {
        type: 'confirm',
        id: ordered.id,
        version: ordered.version,
        snapshots: [{ id: onion.id, title: '洋葱菜', photo: null, energy: { kcal: 1, missing: [], source: 'manual' } }],
      }),
      400,
      'UNKNOWN_FIELD',
    )
    expect(ordered.status).toBe('accepted')
    expect(ordered.snapshots).toEqual([])

    run(store, chef, { type: 'confirm', id: ordered.id, version: ordered.version })
    expect(ordered.status).toBe('confirmed')
    expect(ordered.snapshots).toEqual([
      {
        id: onion.id,
        title: '洋葱菜',
        photo: null,
        energy: dishEnergy(store.dishes.find(d => d.id === onion.id)!, 2),
      },
      { id: manual.id, title: '手填菜', photo: null, energy: { kcal: 400, missing: [], source: 'manual' } },
    ])
    expect(ordered.snapshots[0].energy).toEqual({
      kcal: editedOnionTwo,
      missing: [],
      source: 'ingredients',
    })

    const snapshotTotal = editedOnionTwo + 400
    expect(mealEnergy(ordered, store.dishes)).toEqual({ kcal: snapshotTotal, missing: [], source: 'mixed' })

    run(store, chef, {
      type: 'editDish',
      id: onion.id,
      version: onion.version,
      dish: { title: '洋葱菜', manualKcal: 9999 },
    })
    expect(mealEnergy(ordered, store.dishes)).toEqual({ kcal: snapshotTotal, missing: [], source: 'mixed' })

    run(store, chef, { type: 'complete', id: ordered.id, version: ordered.version })
    expect(ordered.status).toBe('completed')
    expect(mealEnergy(ordered, store.dishes)).toEqual({ kcal: snapshotTotal, missing: [], source: 'mixed' })

    // 模拟历史餐没有快照能量：只标菜名，不倒推后来改成 9999 手填的当前菜谱
    delete ordered.snapshots[0].energy
    expect(mealEnergy(ordered, store.dishes)).toEqual({
      kcal: 400,
      missing: ['洋葱菜'],
      source: 'mixed',
    })
  })

  it('确认后调菜重写双人快照，旧菜移除、新菜按实时两人份，客户端不能注入', () => {
    const store = makeStore()
    const a = addDish(store, {
      title: '洋葱菜',
      servings: 2,
      ingredients: [{ name: '洋葱', quantity: 100, unit: 'g' }],
    })
    const b = addDish(store, {
      title: '空心菜',
      servings: 4,
      ingredients: [{ name: '空心菜', quantity: 400, unit: 'g' }],
    })
    const c = addDish(store, { title: '手填菜', servings: 2, manualKcal: 260 })

    run(store, taster, { type: 'order', date: '2026-12-17', slot: 'lunch', dishIds: [a.id] })
    const m = store.meals[0]
    run(store, chef, { type: 'accept', id: m.id, version: m.version })
    run(store, chef, { type: 'confirm', id: m.id, version: m.version })
    expect(m.snapshots).toEqual([
      { id: a.id, title: '洋葱菜', photo: null, energy: { kcal: kcalOf('洋葱'), missing: [], source: 'ingredients' } },
    ])

    expectDomainFail(
      () => run(store, chef, {
        type: 'adjust',
        id: m.id,
        version: m.version,
        dishIds: [b.id],
        energy: { kcal: 0, missing: [], source: 'manual' },
      }),
      400,
      'UNKNOWN_FIELD',
    )
    expect(m.snapshots.map(item => item.id)).toEqual([a.id])

    run(store, chef, { type: 'adjust', id: m.id, version: m.version, dishIds: [b.id, c.id] })
    expect(m.snapshots).toEqual([
      {
        id: b.id,
        title: '空心菜',
        photo: null,
        energy: { kcal: kcalOf('空心菜') * 400 / 100 * 2 / 4, missing: [], source: 'ingredients' },
      },
      { id: c.id, title: '手填菜', photo: null, energy: { kcal: 260, missing: [], source: 'manual' } },
    ])
    const adjustedTotal = kcalOf('空心菜') * 2 + 260
    expect(mealEnergy(m, store.dishes)).toEqual({ kcal: adjustedTotal, missing: [], source: 'mixed' })

    run(store, chef, {
      type: 'editDish',
      id: b.id,
      version: b.version,
      dish: { title: '空心菜', ingredients: [{ name: '空心菜', quantity: 800, unit: 'g' }] },
    })
    run(store, chef, { type: 'complete', id: m.id, version: m.version })
    expect(mealEnergy(m, store.dishes)).toEqual({ kcal: adjustedTotal, missing: [], source: 'mixed' })
  })
})
