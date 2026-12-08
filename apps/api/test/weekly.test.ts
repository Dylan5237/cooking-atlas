import {afterAll, beforeAll, beforeEach, expect, it, vi} from 'vitest'
import {planWeek as actualPlanWeek, replanWeek as actualReplanWeek} from '@cooking-atlas/weekly-planner'
import type {DayRequest, WeeklyDay, WeeklyPlan, WeeklyPlanner, WeeklyPlanInput} from '../src/weekly-planner.js'
import {memoryFixture} from './memory-fixture.js'

const start = '2026-12-07'
const tuesday = '2026-12-08'
const wednesday = '2026-12-09'

// Scripted planner responses test transport and persisted state independently of recipe ranking.
function fixtureDay(input: WeeklyPlanInput, index: WeeklyDay['dayIndex']): WeeklyDay {
  const request = input.days[index]
  const recipe = input.recipes.find(recipe => recipe.title === '番茄炒菜')
  const servings = request.servings ?? input.profile.defaultServings
  return {
    ...request, dayIndex: index, servings, enabled: request.enabled !== false, mealType: request.mealType ?? 'dinner',
    status: request.enabled === false ? 'skipped' : !recipe ? 'empty' : request.lockedRecipeIds?.length ? 'locked' : 'planned',
    items: request.enabled !== false && recipe ? [{
      recipeId: recipe.id, title: recipe.title, role: 'veg', reason: '已选', servings, cookingMinutes: recipe.cookingMinutes,
      keyIngredients: recipe.ingredients.map(ingredient => ingredient.name),
    }] : [], warnings: [],
  }
}

const planWeek = vi.fn<WeeklyPlanner['planWeek']>(input => ({
  id: 'fixture-week', spaceId: input.spaceId, weekStart: input.weekStart, status: 'draft', version: 1,
  days: input.days.map((_, index) => fixtureDay(input, index as WeeklyDay['dayIndex'])),
  warnings: [], shoppingPreview: [],
  stats: {plannedDays: 7, skippedDays: 0, lockedDays: 0, uniqueRecipeCount: 1, estimatedCookMinutes: 70},
}))
const replanWeek = vi.fn<WeeklyPlanner['replanWeek']>((input, previous, dates): WeeklyPlan => ({
  ...previous,
  days: previous.days.map(day => dates.includes(day.date) ? fixtureDay(input, day.dayIndex) : day),
}))
vi.mock('../src/weekly-planner.js', () => ({loadWeeklyPlanner: async () => ({planWeek, replanWeek})}))

let f: Awaited<ReturnType<typeof memoryFixture>>
let recipeId: string
const recipe = {title: '番茄炒菜', servings: 2, cookingMinutes: 10, category: '素菜',
  ingredients: [{name: '番茄', quantity: 150, unit: 'g'}, {name: '盐', quantity: null, unit: '适量'}], steps: []}

beforeAll(async () => {
  f = await memoryFixture()
  const created = await f.request('POST', '/api/recipes', f.owner, {...recipe, spaceId: f.a})
  expect(created.status, JSON.stringify(created.body)).toBe(200)
  recipeId = created.body.id
}, 30000)
afterAll(async () => { await f?.clean() })
beforeEach(() => { vi.clearAllMocks() })

async function plan(body = {}) {
  const result = await f.request('POST', '/api/weekly/plan', f.member, {spaceId: f.a, weekStart: start, ...body})
  expect(result.status, JSON.stringify(result.body)).toBe(200)
  return result.body
}

function onlyDays(...days: DayRequest[]) {
  return Array.from({length: 7}, (_, index) => {
    const date = new Date(Date.parse(start) + index * 86_400_000).toISOString().slice(0, 10)
    return days.find(day => day.date === date) ?? {date, enabled: false}
  })
}

async function createRecipe(title: string, ingredient: string) {
  const result = await f.request('POST', '/api/recipes', f.owner, {
    ...recipe, spaceId: f.a, title, ingredients: [{name: ingredient, quantity: 100, unit: 'g'}],
  })
  expect(result.status, JSON.stringify(result.body)).toBe(200)
  return result.body.id as string
}

it('accepts member planning and scopes reads, writes, and recipe IDs to the authorized space', async () => {
  const foreign = await f.request('POST', '/api/recipes', f.owner, {...recipe, spaceId: f.b})
  expect(foreign.status).toBe(200)
  const mixed = await f.request('POST', '/api/weekly/plan', f.member, {
    spaceId: f.a, weekStart: start, days: [{date: start, requestedRecipeIds: [foreign.body.id]}],
  })
  expect(mixed.status).toBe(404)
  const row = await plan({theme: '快手', days: [{date: start, servings: 3}]})
  expect(row).toMatchObject({spaceId: f.a, weekStart: start, status: 'draft', version: 1})
  expect(row.days).toHaveLength(7)
  expect(planWeek.mock.lastCall?.[0]).toMatchObject({spaceId: f.a, recipes: [{id: recipeId}], days: [{date: start, servings: 3, theme: '快手'}, ...row.days.slice(1).map((day: WeeklyDay) => ({date: day.date}))]})
  expect((await f.request('GET', `/api/weekly?spaceId=${f.a}&weekStart=${start}`, f.member)).body).toEqual([row])
  expect((await f.request('GET', `/api/weekly?spaceId=${f.b}`, f.owner)).body).toEqual([])
  expect((await f.request('GET', `/api/weekly?spaceId=${f.b}`, f.member)).status).toBe(403)
  expect((await f.request('PATCH', `/api/weekly/${row.id}`, f.owner, {spaceId: f.b, date: start, enabled: false})).status).toBe(404)
  expect((await f.request('PATCH', `/api/weekly/${row.id}`, f.member, {spaceId: f.a, date: start, enabled: false})).status).toBe(403)
  expect((await f.request('POST', `/api/weekly/${row.id}/replan`, f.owner, {spaceId: f.b, affectedDates: [start]})).status).toBe(404)
  expect((await f.request('POST', `/api/weekly/${row.id}/confirm-day`, f.owner, {spaceId: f.b, date: start})).status).toBe(404)
})

it('clears attendance with null and preserves it when the patch omits the field', async () => {
  const row = await plan({days: [{date: start, presentMemberNames: ['阿布']}]})
  expect(row.days[0].presentMemberNames).toEqual(['阿布'])
  const base = `/api/weekly/${row.id}`
  const cleared = await f.request('PATCH', base, f.owner, {spaceId: f.a, date: start, presentMemberNames: null})
  expect(cleared.status, JSON.stringify(cleared.body)).toBe(200)
  expect(cleared.body.days[0].presentMemberNames).toBeUndefined()
  const restored = await f.request('PATCH', base, f.owner, {spaceId: f.a, date: start, presentMemberNames: ['小安']})
  expect(restored.body.days[0].presentMemberNames).toEqual(['小安'])
  const untouched = await f.request('PATCH', base, f.owner, {spaceId: f.a, date: start, servings: 4})
  expect(untouched.body.days[0]).toMatchObject({presentMemberNames: ['小安'], servings: 4})
})

it('patches one day, replans only affected unlocked dates, and preserves a locked day', async () => {
  const row = await plan()
  const base = `/api/weekly/${row.id}`
  const locked = await f.request('PATCH', base, f.owner, {spaceId: f.a, date: start, locked: true})
  expect(locked.status, JSON.stringify(locked.body)).toBe(200)
  expect(locked.body.days[0]).toEqual({...row.days[0], status: 'locked'})
  const edited = await f.request('PATCH', base, f.owner, {spaceId: f.a, date: tuesday, maxMinutes: 20, servings: 4})
  expect(edited.status, JSON.stringify(edited.body)).toBe(200)
  expect(edited.body.days[1]).toMatchObject({maxMinutes: 20, servings: 4})
  expect(edited.body.days.slice(2)).toEqual(row.days.slice(2))
  expect(replanWeek.mock.lastCall?.[2]).toEqual([tuesday])
  const changed = await f.request('POST', `${base}/replan`, f.owner, {spaceId: f.a, affectedDates: [start, wednesday]})
  expect(changed.status, JSON.stringify(changed.body)).toBe(200)
  expect(changed.body.days[0]).toEqual(locked.body.days[0])
  expect(changed.body.days[1]).toEqual(edited.body.days[1])
  expect(replanWeek.mock.lastCall?.[2]).toEqual([wednesday])
  expect(changed.body.version).toBe(4)
  expect((await f.request('PATCH', base, f.owner, {spaceId: f.a, date: start, enabled: false})).status).toBe(409)
  const skipped = await f.request('PATCH', base, f.owner, {spaceId: f.a, date: start, locked: false, enabled: false})
  expect(skipped.body.days[0]).toMatchObject({status: 'skipped', items: []})
})

it('atomically confirms a day from frozen snapshots, creates consistent shopping, and reuses the result on retry', async () => {
  const row = await plan({days: [{date: start, servings: 3}]})
  const base = `/api/weekly/${row.id}`
  const updatedRecipe = await f.request('PUT', `/api/recipes/${recipeId}`, f.owner, {...recipe, spaceId: f.a, title: '修改后的菜',
    ingredients: [{name: '土豆', quantity: 600, unit: 'g'}]})
  expect(updatedRecipe.status).toBe(200)

  const allergen = await f.request('POST', '/api/memory/facts', f.owner, {
    spaceId: f.a, subject: 'family', predicate: 'allergy', object: '番茄', confirmedByUser: true,
  })
  expect(allergen.status).toBe(200)
  const confirm = (token: string) => f.request('POST', `${base}/confirm-day`, token, {spaceId: f.a, date: start, version: row.version})
  expect((await confirm(f.member)).status).toBe(403)
  expect((await confirm(f.owner)).status).toBe(422)
  expect(await f.prisma.mealPlan.count({where: {spaceId: f.a, weeklyTableId: row.id}})).toBe(0)
  expect((await f.request('PATCH', `/api/memory/facts/${allergen.body.id}`, f.owner, {spaceId: f.a, action: 'retract'})).status).toBe(200)

  const confirmed = await confirm(f.owner)
  expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200)
  const {mealPlan, shoppingList, weekly} = confirmed.body
  expect(mealPlan).toMatchObject({spaceId: f.a, weeklyTableId: row.id, dayIndex: 0, mealDate: `${start}T00:00:00.000Z`,
    items: [{recipeId, recipeTitle: row.days[0].items[0].title, recipeVersion: 1, servings: 2, plannedServings: 3, snapshotIngredients: recipe.ingredients}]})
  expect(shoppingList).toMatchObject({spaceId: f.a, mealPlanId: mealPlan.id, items: [
    {name: '番茄', quantity: 225, unit: 'g', sourceRecipeIds: [recipeId]}, {name: '盐', quantity: null},
  ]})
  expect(weekly.days[0]).toMatchObject({status: 'locked', confirmedMealPlanId: mealPlan.id, shoppingListId: shoppingList.id})
  expect((await confirm(f.owner)).body).toEqual(confirmed.body)
  expect(await f.prisma.mealPlan.count({where: {spaceId: f.a, weeklyTableId: row.id, dayIndex: 0}})).toBe(1)
  expect(await f.prisma.shoppingList.count({where: {spaceId: f.a, mealPlanId: mealPlan.id}})).toBe(1)
  expect((await f.request('PATCH', base, f.owner, {spaceId: f.a, date: start, locked: false})).status).toBe(409)
  const audit = await f.request('GET', `/api/memory/audit?spaceId=${f.a}`, f.owner)
  expect(audit.body.filter((entry: {detail: {weeklyTableId?: string}}) => entry.detail.weeklyTableId === row.id))
    .toMatchObject([{action: 'weekly.confirm-day', detail: {date: start, mealPlanId: mealPlan.id}}, {action: 'weekly.plan'}])
})

it('passes counts from recent cooking logs and cook events to the planner', async () => {
  for (let index = 0; index < 3; index++) {
    const result = await f.request('POST', '/api/cooking-logs', f.member, {spaceId: f.a, recipeId})
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    if (index === 2) {
      await f.prisma.cookingLog.update({where: {id: result.body.id}, data: {cookedAt: new Date(Date.now() - 30 * 86_400_000)}})
    }
  }
  const event = async (daysAgo: number, payload: object) => {
    const result = await f.request('POST', '/api/memory/events', f.member, {
      spaceId: f.a, type: 'cook', source: 'app', payload,
      occurredAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
    })
    expect(result.status, JSON.stringify(result.body)).toBe(200)
  }
  await event(1, {recipeId})
  await event(2, {recipe: {id: recipeId}, confirmedByUser: true})
  await event(3, {recipeId, confirmedByUser: false})
  await event(30, {recipeId})
  await event(-1, {recipeId})

  await plan()
  expect(planWeek.mock.lastCall?.[0].recentRecipeIds).toEqual([recipeId])
  expect(planWeek.mock.lastCall?.[0].recentRecipeFrequency).toEqual({[recipeId]: 4})
})

it('checks the saved attendees when locking and confirming, and keeps allowed peanut dishes in shopping', async () => {
  const peanutId = await createRecipe('花生小菜', '花生')
  planWeek.mockImplementationOnce(actualPlanWeek)
  const row = await plan({days: onlyDays(
    {date: start, servings: 1, presentMemberNames: [' 阿布 '], requestedRecipeIds: [peanutId]},
    {date: tuesday, servings: 1, presentMemberNames: ['小安'], requestedRecipeIds: [peanutId]},
  )})
  expect(row.days[0]).toMatchObject({presentMemberNames: ['阿布'], items: [{recipeId: peanutId}]})
  expect(row.days[1]).toMatchObject({presentMemberNames: ['小安'], items: [{recipeId: peanutId}]})
  const allergen = await f.request('POST', '/api/memory/facts', f.owner, {
    spaceId: f.a, subject: 'member:小安', predicate: 'allergy', object: '花生', confirmedByUser: true,
  })
  expect(allergen.status).toBe(200)

  const base = `/api/weekly/${row.id}`
  const lock = (date: string) => f.request('PATCH', base, f.owner, {spaceId: f.a, date, locked: true})
  const confirm = (date: string) => f.request('POST', `${base}/confirm-day`, f.owner, {spaceId: f.a, date})
  expect(await lock(tuesday)).toMatchObject({status: 422, body: {error: 'MEAL_CONSTRAINT_CONFLICT'}})
  expect(await confirm(tuesday)).toMatchObject({status: 422, body: {error: 'MEAL_CONSTRAINT_CONFLICT'}})

  const locked = await lock(start)
  expect(locked.status, JSON.stringify(locked.body)).toBe(200)
  expect(locked.body.days[0]).toMatchObject({status: 'locked', items: [{recipeId: peanutId}]})
  expect(locked.body.days[1]).toMatchObject({status: 'empty', items: []})
  expect(locked.body.days[1].warnings).toContainEqual(expect.stringContaining('过敏'))
  expect(locked.body.shoppingPreview).toMatchObject([{name: '花生', quantity: 50, sourceRecipeIds: [peanutId]}])

  const confirmed = await confirm(start)
  expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200)
  expect(confirmed.body.mealPlan.items).toMatchObject([{recipeId: peanutId, plannedServings: 1}])
  expect(confirmed.body.shoppingList.items).toMatchObject([{name: '花生', quantity: 50, sourceRecipeIds: [peanutId]}])

  replanWeek.mockImplementationOnce(actualReplanWeek)
  const replanned = await f.request('POST', `${base}/replan`, f.owner, {spaceId: f.a, affectedDates: [wednesday]})
  expect(replanned.status, JSON.stringify(replanned.body)).toBe(200)
  expect(replanned.body.days[0]).toEqual(confirmed.body.weekly.days[0])
  expect(replanned.body.shoppingPreview).toMatchObject([{name: '花生', quantity: 50, sourceRecipeIds: [peanutId]}])
})

it('persists the planner’s safety removals on both unaffected and locked days', async () => {
  const sesameId = await createRecipe('芝麻拌菜', '芝麻')
  const safeId = await createRecipe('清炒西兰花', '西兰花')
  const recipeIds = [sesameId, safeId]
  planWeek.mockImplementationOnce(actualPlanWeek)
  const row = await plan({days: onlyDays(
    {date: start, servings: 3, requestedRecipeIds: recipeIds},
    {date: tuesday, servings: 3, presentMemberNames: [], lockedRecipeIds: recipeIds},
  )})
  const expectOriginal = (day: WeeklyDay) => expect(day.items.map(item => item.recipeId)).toEqual(expect.arrayContaining(recipeIds))
  expectOriginal(row.days[0])
  expectOriginal(row.days[1])
  expect(row.days[1].status).toBe('locked')
  const allergen = await f.request('POST', '/api/memory/facts', f.owner, {
    spaceId: f.a, subject: 'family', predicate: 'allergy', object: '芝麻', confirmedByUser: true,
  })
  expect(allergen.status).toBe(200)

  replanWeek.mockImplementationOnce(actualReplanWeek)
  const replanned = await f.request('POST', `/api/weekly/${row.id}/replan`, f.owner, {
    spaceId: f.a, version: row.version, affectedDates: [tuesday, wednesday],
  })
  expect(replanned.status, JSON.stringify(replanned.body)).toBe(200)
  expect(replanWeek.mock.lastCall?.[2]).toEqual([wednesday])
  for (const dayIndex of [0, 1]) {
    const day = replanned.body.days[dayIndex]
    expect(day.status).toBe(row.days[dayIndex].status)
    expect(day.items).toEqual(row.days[dayIndex].items.filter((item: {recipeId: string}) => item.recipeId !== sesameId))
    expect(day.warnings).toContainEqual(expect.stringContaining('原菜谱已移除'))
  }
  expect(replanned.body.shoppingPreview).not.toContainEqual(expect.objectContaining({name: '芝麻'}))
  expect(replanned.body.shoppingPreview).toContainEqual(expect.objectContaining({name: '西兰花'}))
  const saved = await f.request('GET', `/api/weekly?spaceId=${f.a}&weekStart=${start}`, f.member)
  expect(saved.body).toContainEqual(replanned.body)
  const confirmed = await f.request('POST', `/api/weekly/${row.id}/confirm-day`, f.owner, {spaceId: f.a, date: tuesday})
  expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200)
  expect(confirmed.body.mealPlan.items).toMatchObject([{recipeId: safeId, recipeVersion: 1}])
})
