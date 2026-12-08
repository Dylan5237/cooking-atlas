import {afterAll, beforeAll, beforeEach, expect, it, vi} from 'vitest'
import type {WeeklyDay, WeeklyPlan, WeeklyPlanner, WeeklyPlanInput} from '../src/weekly-planner.js'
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
