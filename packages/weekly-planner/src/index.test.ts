import type {Ingredient, Recipe} from '@cooking-atlas/shared'
import {describe, expect, it} from 'vitest'
import {planWeek, replanWeek, restrictionsForDay} from './index'
import type {DayRequest, WeeklyDay, WeeklyPlanInput} from './index'

const dates = [
  '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31',
  '2027-01-01', '2027-01-02', '2027-01-03',
]
const [monday, tuesday, wednesday, thursday, , saturday, sunday] = dates
const restrictions: WeeklyPlanInput['profile']['restrictions'] = [
  {memberName: '小安', ingredient: '牛奶', type: 'allergy', severity: 'strict'},
  {memberName: '阿林', ingredient: '辣椒', type: 'avoid', severity: 'mild'},
]

function ingredient(name: string, quantity: number | null = 100, unit = 'g', note?: string): Ingredient {
  return {name, quantity, unit, note}
}

function recipe(
  id: string,
  category = '荤菜',
  ingredients = [ingredient(`食材-${id}`)],
  details: Partial<Pick<Recipe, 'title' | 'cookingMinutes' | 'servings'>> = {},
): Recipe {
  return {
    id, title: id, category, ingredients, spaceId: 'family-1', coverUrl: '',
    servings: 2, cookingMinutes: 15, difficulty: '简单', description: '',
    steps: [], createdBy: 'cook', createdAt: monday, updatedAt: monday, source: 'manual', version: 1,
    ...details,
  }
}

const dairy = recipe('dairy', '荤菜', [ingredient('牛肉'), ingredient('酱汁', 10, 'g', '含黄油')], {title: '奶香牛肉'})
const spicy = recipe('spicy', '荤菜', [ingredient('豆瓣酱')], {title: '豆瓣排骨'})
const peanut = recipe('peanut', '荤菜', [ingredient('花生')], {title: '花生鸡丁'})
const peanutAllergy = {memberName: '小安', ingredient: '花生', type: 'allergy'} as const
const library = [
  ...['荤菜', '素菜', '汤羹', '主食'].flatMap((category, role) =>
    Array.from({length: 7}, (_, day) => recipe(`dish-${role}-${day}`, category))),
  dairy, spicy,
]

function input(overrides: Partial<WeeklyPlanInput> = {}): WeeklyPlanInput {
  return {
    spaceId: 'family-1', weekStart: monday, recipes: library, days: [],
    profile: {defaultServings: 2, restrictions}, ...overrides,
  }
}

function onlyDays(...days: DayRequest[]): DayRequest[] {
  const byDate = new Map(days.map(day => [day.date, day]))
  return dates.map(date => byDate.get(date) ?? {date, enabled: false})
}

function ids(day: WeeklyDay): string[] {
  return day.items.map(item => item.recipeId)
}

describe('weekly planner', () => {
  it('scopes restrictions to normalized attendee names and always includes household restrictions', () => {
    const familyRestrictions = [
      ...restrictions, {memberName: '', ingredient: '芝麻'}, {ingredient: '芝麻'}, {memberName: 'Ａ布', ingredient: '花生'},
    ]
    expect(restrictionsForDay(familyRestrictions, {})).toEqual(['牛奶', '辣椒', '芝麻', '花生'])
    expect(restrictionsForDay(familyRestrictions, {presentMemberNames: []})).toEqual(['芝麻'])
    expect(restrictionsForDay(familyRestrictions, {presentMemberNames: [' a 布 ', '小安']})).toEqual(['牛奶', '芝麻', '花生'])
  })

  it('fills missing requests for all seven dates with a balanced menu', () => {
    const plan = planWeek(input())
    expect(plan.days.map(day => day.date)).toEqual(dates)
    expect(plan.days.map(day => day.dayIndex)).toEqual([0, 1, 2, 3, 4, 5, 6])
    for (const day of plan.days) {
      expect(day).toMatchObject({enabled: true, status: 'planned', mealType: 'dinner', servings: 2})
      expect(new Set(day.items.map(item => item.role))).toEqual(new Set(['main', 'veg', 'soup', 'staple']))
      expect(ids(day)).not.toContain(dairy.id)
      expect(ids(day)).not.toContain(spicy.id)
    }
    expect(plan.stats).toEqual({plannedDays: 7, skippedDays: 0, lockedDays: 0, uniqueRecipeCount: 28, estimatedCookMinutes: 420})
  })

  it('uses weekday and weekend caps and gives explicit caps precedence', () => {
    const slow = recipe('slow', '荤菜', [ingredient('牛肉')], {cookingMinutes: 55})
    const plan = planWeek(input({recipes: [slow], days: [{date: saturday, maxMinutes: 20}]}))
    expect(plan.days.map(day => day.maxMinutes)).toEqual([30, 30, 30, 30, 30, 20, 60])
    expect(plan.days.slice(0, 6).every(day => day.status === 'empty')).toBe(true)
    expect(ids(plan.days[6])).toEqual([slow.id])
    expect(plan.days[5].warnings.join(' ')).toContain('20 分钟')
  })

  it('applies per-day servings, lunch, theme and note', () => {
    const plan = planWeek(input({
      recipes: [recipe('fish', '荤菜', [ingredient('鲈鱼')]), recipe('veg', '素菜', [ingredient('芥蓝')])],
      days: onlyDays({date: monday, mealType: 'lunch', servings: 5, theme: '素食', note: '全家午餐'}),
    }))
    expect(plan.days[0]).toMatchObject({mealType: 'lunch', servings: 5, theme: '素食', note: '全家午餐'})
    expect(plan.days[0].items).toMatchObject([{recipeId: 'veg', servings: 5}])
  })

  it('blocks a peanut dish on Monday when the allergic child is present', () => {
    const {days} = planWeek(input({
      profile: {defaultServings: 1, restrictions: [peanutAllergy]},
      recipes: [peanut, recipe('safe')],
      days: onlyDays({date: monday, presentMemberNames: ['小安'], requestedRecipeIds: [peanut.id]}),
    }))
    expect(days[0].presentMemberNames).toEqual(['小安'])
    expect(ids(days[0])).toEqual(['safe'])
    expect(days[0].warnings.join(' ')).toContain('家人点菜未纳入：花生鸡丁')
  })

  it('allows peanuts on Wednesday when the child is away and applies the attending adult’s restriction', () => {
    const {days} = planWeek(input({
      profile: {defaultServings: 1, restrictions: [peanutAllergy, restrictions[1]]},
      recipes: [peanut, spicy],
      days: onlyDays({date: wednesday, presentMemberNames: ['阿林'], requestedRecipeIds: [spicy.id]}),
    }))
    expect(days[2].presentMemberNames).toEqual(['阿林'])
    expect(ids(days[2])).toEqual([peanut.id])
    expect(days[2].warnings.join(' ')).toContain('家人点菜未纳入：豆瓣排骨')
  })

  it('applies all restrictions when attendance is omitted and keeps family-wide restrictions for an empty list', () => {
    const {days} = planWeek(input({
      profile: {
        defaultServings: 1,
        restrictions: [peanutAllergy, {...restrictions[1], memberName: ''}],
      },
      recipes: [peanut, spicy],
      days: onlyDays(
        {date: monday},
        {date: wednesday, presentMemberNames: [], requestedRecipeIds: [spicy.id]},
      ),
    }))
    expect(days[0].presentMemberNames).toBeUndefined()
    expect(days[0].status).toBe('empty')
    expect(days[2].presentMemberNames).toEqual([])
    expect(ids(days[2])).toEqual([peanut.id])
    expect(days[2].warnings.join(' ')).toContain('家人点菜未纳入：豆瓣排骨')
  })

  it('uses a theme to rank compliant candidates of the same role', () => {
    const plan = planWeek(input({
      recipes: [recipe('a', '荤菜', [ingredient('牛肉')]), recipe('b', '荤菜', [ingredient('鲈鱼')])],
      days: onlyDays({date: monday, theme: '有鱼', servings: 1}),
    }))
    expect(ids(plan.days[0])).toEqual(['b'])
  })

  it('keeps each recipe out of the three dates on either side when the pool permits', () => {
    const {days} = planWeek(input())
    for (const day of days) {
      const nextThree = days.slice(day.dayIndex + 1, day.dayIndex + 4).flatMap(ids)
      expect(ids(day).filter(id => nextThree.includes(id))).toEqual([])
    }
  })

  it('saves a tight future day’s only eligible recipe for that day', () => {
    const recipes = [recipe('fast'), recipe('slow', '荤菜', [ingredient('牛肉')], {cookingMinutes: 25})]
    const {days} = planWeek(input({
      recipes, favoriteRecipeIds: ['fast'],
      days: onlyDays({date: monday, servings: 1}, {date: wednesday, maxMinutes: 20, servings: 1}),
    }))
    expect(ids(days[0])).toEqual(['slow'])
    expect(ids(days[2])).toEqual(['fast'])
    expect(days.flatMap(day => day.warnings).join(' ')).not.toContain('3 天内重复')
  })

  it('varies the lead role while leaving the other roles available for sides', () => {
    const {days} = planWeek(input())
    for (const day of days.slice(1)) {
      expect(day.items[0].role).not.toBe(days[day.dayIndex - 1].items[0].role)
      expect(day.items.some(item => item.role === 'soup')).toBe(true)
    }
  })

  it('falls back to repeats in a small pool and retains meal-engine warnings', () => {
    const plan = planWeek(input({recipes: [recipe('only')]}))
    expect(plan.days.every(day => day.status === 'planned' && ids(day)[0] === 'only')).toBe(true)
    expect(plan.days[1].warnings.join(' ')).toContain('3 天内重复')
    expect(plan.days[1].warnings.join(' ')).toContain('未达到建议菜品数量')
    expect(plan.warnings.some(warning => warning.startsWith(tuesday) && warning.includes('3 天内重复'))).toBe(true)
  })

  it('reserves a later compliant request and includes compliant requests beyond the usual dish count', () => {
    const recipes = ['a', 'b', 'c'].map(id => recipe(id))
    const plan = planWeek(input({
      recipes,
      days: onlyDays({date: monday, servings: 1}, {date: wednesday, servings: 1, requestedRecipeIds: ['b', 'a', 'b']}),
    }))
    expect(ids(plan.days[0])).toEqual(['c'])
    expect(ids(plan.days[2])).toEqual(['b', 'a'])
    expect(plan.days[2].items.every(item => item.reason === '响应家人点菜')).toBe(true)
  })

  it('reports invalid family requests for diet, time and missing recipes', () => {
    const slow = recipe('slow', '荤菜', [ingredient('牛肉')], {cookingMinutes: 29, title: '炖牛肉'})
    const plan = planWeek(input({
      recipes: [...library, slow],
      days: onlyDays({date: monday, maxMinutes: 20, requestedRecipeIds: [dairy.id, spicy.id, slow.id, 'missing']}),
    }))
    const day = plan.days[0]
    expect(ids(day)).not.toContain(dairy.id)
    expect(ids(day)).not.toContain(spicy.id)
    expect(ids(day)).not.toContain(slow.id)
    expect(day.warnings.filter(warning => warning.startsWith('家人点菜未纳入'))).toEqual([
      expect.stringContaining('奶香牛肉'),
      expect.stringContaining('豆瓣排骨'),
      expect.stringContaining('20 分钟'),
      expect.stringContaining('missing'),
    ])
  })

  it('includes a compliant repeated request and explains the exception', () => {
    const requestedRecipeIds = ['a']
    const {days} = planWeek(input({
      recipes: [recipe('a'), recipe('b')],
      days: onlyDays({date: monday, requestedRecipeIds}, {date: tuesday, requestedRecipeIds}),
    }))
    expect(ids(days[0])).toContain('a')
    expect(ids(days[1])).toContain('a')
    expect(days[1].warnings.join(' ')).toContain('为保留家人点菜')
  })

  it('uses favorites, household tastes, dislikes and recent history as soft ranking signals', () => {
    const base = input({
      recipes: [recipe('a', '荤菜', [ingredient('鸡肉')]), recipe('b', '荤菜', [ingredient('牛肉')])],
      days: onlyDays({date: monday, servings: 1}),
    })
    expect(ids(planWeek(base).days[0])).toEqual(['a'])
    expect(ids(planWeek({...base, favoriteRecipeIds: ['b']}).days[0])).toEqual(['b'])
    expect(ids(planWeek({...base, profile: {...base.profile, tastes: ['牛肉']}}).days[0])).toEqual(['b'])
    expect(ids(planWeek({...base, dislikedRecipeIds: ['a']}).days[0])).toEqual(['b'])
    expect(ids(planWeek({...base, recentRecipeIds: ['a']}).days[0])).toEqual(['b'])
  })

  it('ranks a recipe made three times below a comparable recipe made once', () => {
    const base = input({
      recipes: [recipe('a'), recipe('b'), recipe('veg', '素菜'), recipe('soup', '汤羹')],
      days: onlyDays({date: monday}),
    })
    const legacy = {...base, recentRecipeIds: ['a', 'b']}
    expect(planWeek(legacy).days[0].items.find(item => item.role === 'main')?.recipeId).toBe('a')
    for (const history of [base, legacy]) {
      const {days} = planWeek({...history, recentRecipeFrequency: {a: 3, b: 1}})
      expect(days[0].items.find(item => item.role === 'main')?.recipeId).toBe('b')
      expect(ids(days[0])).not.toContain('a')
    }
  })

  it('prioritizes a compliant leftover on a leftover day', () => {
    const {days} = planWeek(input({
      recipes: [recipe('a'), recipe('b'), dairy],
      leftoverRecipeIds: ['b', dairy.id],
      days: onlyDays({date: monday, servings: 1, note: '剩菜日'}),
    }))
    expect(days[0].items).toMatchObject([{recipeId: 'b', reason: '优先安排已有剩菜'}])
  })

  it('ranks recipes by ingredient overlap with the pantry and previous day', () => {
    const recipes = [recipe('a'), recipe('b', '荤菜', [ingredient('青菜')]), recipe('c', '荤菜', [ingredient('青菜')])]
    const pantry = planWeek(input({
      recipes, pantryNames: [' 青 菜 '], days: onlyDays({date: monday, servings: 1}),
    }))
    expect(ids(pantry.days[0])).toEqual(['b'])
    const previousDay = planWeek(input({
      recipes,
      days: onlyDays({date: monday, lockedRecipeIds: ['b']}, {date: tuesday, servings: 1}),
    }))
    expect(ids(previousDay.days[1])).toEqual(['c'])
  })

  it('preserves a locked Wednesday during replan, even if a new time limit is sent', () => {
    const original = input({days: [{date: wednesday, lockedRecipeIds: ['dish-0-0'], servings: 4}]})
    const previous = planWeek(original)
    const current = replanWeek({...original, days: [{date: wednesday, maxMinutes: 5}]}, previous, [wednesday])
    expect(previous.days[2].status).toBe('locked')
    expect(current.days).toEqual(previous.days)
    expect(current.shoppingPreview).toEqual(previous.shoppingPreview)
    expect(current.stats.lockedDays).toBe(1)
    expect(current.id).toBe(previous.id)
    expect(current.version).toBe(previous.version + 1)
  })

  it('revalidates locked and unaffected days against saved attendance and uses current attendance on recalculated days', () => {
    const allPresent = ['小安', '阿林']
    const adultOnly = ['阿林']
    const original = input({
      profile: {defaultServings: 1, restrictions: []},
      recipes: [peanut],
      days: onlyDays(
        {date: monday, presentMemberNames: allPresent},
        {date: wednesday, presentMemberNames: adultOnly, lockedRecipeIds: [peanut.id]},
        {date: thursday, presentMemberNames: allPresent},
      ),
    })
    const previous = planWeek(original)
    expect(ids(previous.days[0])).toEqual([peanut.id])
    const current = replanWeek({
      ...original,
      profile: {defaultServings: 1, restrictions: [peanutAllergy]},
      days: onlyDays(
        {date: monday, presentMemberNames: adultOnly},
        {date: wednesday, presentMemberNames: allPresent},
        {date: thursday, presentMemberNames: adultOnly, requestedRecipeIds: [peanut.id]},
      ),
    }, previous, [wednesday, thursday])
    expect(current.days[0]).toMatchObject({status: 'empty', presentMemberNames: allPresent, items: []})
    expect(current.days[0].warnings.join(' ')).toContain('过敏或忌口')
    expect(current.days[2]).toEqual(previous.days[2])
    expect(current.days[3]).toMatchObject({status: 'planned', presentMemberNames: adultOnly})
    expect(ids(current.days[3])).toEqual([peanut.id])
  })

  it('rejects a locked dish failing dietary validation and retains the remaining locked dishes', () => {
    const plan = planWeek(input({
      days: onlyDays({date: wednesday, lockedRecipeIds: [dairy.id, 'dish-0-0']}),
    }))
    expect(plan.days[2].status).toBe('locked')
    expect(ids(plan.days[2])).toEqual(['dish-0-0'])
    expect(plan.days[2].warnings.join(' ')).toContain('锁定菜谱未纳入')
  })

  it('explains when a compliant request would change an explicit lock', () => {
    const plan = planWeek(input({
      days: onlyDays({date: monday, lockedRecipeIds: ['dish-0-0'], requestedRecipeIds: ['dish-0-1']}),
    }))
    expect(ids(plan.days[0])).toEqual(['dish-0-0'])
    expect(plan.days[0].warnings.join(' ')).toContain('本餐已锁定，未安排dish-0-1')
  })

  it('replans only Wednesday for overtime and uses unchanged nearby days on both sides', () => {
    const recipes = [
      recipe('a-beef'), recipe('b-pork'), recipe('c-fish'),
      recipe('d-veg', '素菜', [ingredient('芥蓝')], {cookingMinutes: 25}),
    ]
    const overrides = [
      {date: tuesday, lockedRecipeIds: ['a-beef']}, {date: wednesday, servings: 1},
      {date: thursday, requestedRecipeIds: ['b-pork'], servings: 1},
    ]
    const original = input({recipes, days: onlyDays(...overrides)})
    const previous = planWeek(original)
    expect(ids(previous.days[2])).toEqual(['d-veg'])
    const current = replanWeek({
      ...original,
      days: onlyDays(...overrides, {date: wednesday, maxMinutes: 20, servings: 1, note: '临时加班'}),
      favoriteRecipeIds: ['b-pork'],
    }, {...previous, status: 'confirmed'}, [wednesday])
    expect(current.days[2]).toMatchObject({maxMinutes: 20, note: '临时加班', status: 'planned'})
    expect(ids(current.days[2])).toEqual(['c-fish'])
    expect(current.days.filter(day => day.date !== wednesday)).toEqual(previous.days.filter(day => day.date !== wednesday))
    expect(current.status).toBe('confirmed')
    expect(current.shoppingPreview.flatMap(item => item.sourceRecipeIds)).not.toContain('d-veg')
  })

  it('removes newly unsafe or missing fixed dishes without filling their slots', () => {
    const previous = planWeek(input({
      recipes: [dairy, spicy, recipe('safe')],
      profile: {defaultServings: 1, restrictions: []},
      days: onlyDays(
        {date: monday, lockedRecipeIds: [dairy.id, 'safe']},
        {date: tuesday, requestedRecipeIds: [spicy.id]},
      ),
    }))
    const current = replanWeek(input({recipes: [dairy, recipe('safe')]}), previous, [])
    expect(current.days[0].status).toBe('locked')
    expect(ids(current.days[0])).toEqual(['safe'])
    expect(current.days[0].warnings.join(' ')).toContain('过敏或忌口')
    expect(current.days[1].status).toBe('empty')
    expect(current.days[1].items).toEqual([])
    expect(current.days[1].warnings.join(' ')).toContain('图鉴中找不到')
    expect(current.shoppingPreview.flatMap(item => item.sourceRecipeIds)).toEqual(['safe'])
  })

  it('screens the saved day title and ingredient names even when the catalog recipe was edited', () => {
    const oldRecipe = recipe('r', '荤菜', [ingredient('牛奶')], {title: '炖肉'})
    const days = onlyDays({date: monday, lockedRecipeIds: ['r']})
    const previous = planWeek(input({recipes: [oldRecipe], profile: {defaultServings: 1, restrictions: []}, days}))
    const current = replanWeek(input({recipes: [recipe('r')], days}), previous, [])
    expect(current.days[0].status).toBe('empty')
    expect(current.days[0].warnings.join(' ')).toContain('过敏或忌口')
  })

  it('skips Saturday and omits its dishes from the shopping preview', () => {
    const plan = planWeek(input({days: onlyDays(
      {date: saturday, enabled: false, lockedRecipeIds: ['dish-0-0'], note: '出去吃'},
      {date: sunday, lockedRecipeIds: ['dish-0-1']},
    )}))
    expect(plan.days[5]).toMatchObject({date: saturday, enabled: false, status: 'skipped', items: [], note: '出去吃'})
    expect(plan.stats.skippedDays).toBe(6)
    expect(plan.shoppingPreview.flatMap(item => item.sourceRecipeIds)).toEqual(['dish-0-1'])
  })

  it('returns an empty day with a dietary reason when every candidate is unsafe', () => {
    const plan = planWeek(input({recipes: [dairy, spicy, recipe('unverified', '荤菜', [])]}))
    expect(plan.days.every(day => day.status === 'empty' && day.items.length === 0)).toBe(true)
    expect(plan.days[0].warnings.join(' ')).toContain('过敏、忌口')
    expect(plan.shoppingPreview).toEqual([])
  })

  it('returns an empty day with a catalog reason when the recipe library is empty', () => {
    const plan = planWeek(input({recipes: []}))
    expect(plan.days[0]).toMatchObject({status: 'empty', items: [], warnings: [expect.stringContaining('图鉴暂无菜谱')]})
  })

  it('aggregates scaled ingredients across locked and planned days with stable preview IDs', () => {
    const recipes = [
      recipe('a', '荤菜', [ingredient('番茄'), ingredient('清水'), ingredient('盐', null, '适量')]),
      recipe('b', '素菜', [ingredient('番茄', 200), ingredient('小葱', 25)]),
    ]
    const base = input({recipes, days: onlyDays(
      {date: monday, lockedRecipeIds: ['a'], servings: 4},
      {date: tuesday, requestedRecipeIds: ['b'], servings: 1},
    )})
    expect(planWeek(base).shoppingPreview).toMatchObject([
      {id: 'preview-1', name: '番茄', quantity: 300, status: 'needed', sourceRecipeIds: ['a', 'b']},
      {id: 'preview-2', name: '盐', quantity: null, status: 'needed', sourceRecipeIds: ['a']},
      {id: 'preview-3', name: '小葱', quantity: 12.5, status: 'needed', sourceRecipeIds: ['b']},
    ])
    const plain = planWeek(base).shoppingPreview
    const withPantry = planWeek({...base, pantryNames: ['西红柿', '小葱']}).shoppingPreview
    expect(withPantry).toEqual([
      {...plain[0], note: '家里可能有 · 请核对'},
      plain[1],
      {...plain[2], note: '家里可能有 · 请核对'},
    ])
  })

  it('returns the same ids, plan and preview for identical inputs without mutating them', () => {
    const request = input({pantryNames: ['食材-dish-0-0']})
    const original = structuredClone(request)
    const first = planWeek(request)
    expect(first).toEqual(planWeek(request))
    expect(first).toEqual(planWeek({...request, recipes: [...request.recipes].reverse()}))
    expect(first).toMatchObject({id: `week_family-1_${monday}`, status: 'draft', version: 1})
    expect(replanWeek(request, first, [wednesday])).toEqual(replanWeek(request, first, [wednesday]))
    expect(request).toEqual(original)
  })

  it('uses a fresh draft when the previous plan belongs to a different household', () => {
    const request = input()
    const previous = planWeek({...request, spaceId: 'other-family'})
    expect(replanWeek(request, previous, [wednesday])).toEqual(planWeek(request))
  })
})
