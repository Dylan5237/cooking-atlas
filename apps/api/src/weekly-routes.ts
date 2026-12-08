import type {Prisma, Recipe as RecipeRow, WeeklyTable} from '@prisma/client'
import type {FastifyInstance} from 'fastify'
import type {Recipe} from '@cooking-atlas/shared'
import {restrictionsForDay} from '@cooking-atlas/meal-engine'
import {buildShoppingList} from '@cooking-atlas/shopping-engine'
import {z} from 'zod'
import type {FamilyRouteAccess} from './memory-store.js'
import {fail, id, isPrismaError, readMemoryBrief, space} from './memory-store.js'
import {loadWeeklyPlanner} from './weekly-planner.js'
import type {DayRequest} from './weekly-planner.js'
import {auditWeek, checkSnapshots, planningContext, readWeek, saveWeek, snapshotConflict, snapshotDay, snapshotPreview, validateRecipeIds,
  weekJson, weekResponse} from './weekly-store.js'

const date = z.iso.date()
const monday = date.refine(value => new Date(value).getUTCDay() === 1, 'weekStart must be a Monday')
const theme = z.string().trim().min(1).max(120)
const dayRequest = z.object({
  date,
  enabled: z.boolean().optional(),
  mealType: z.enum(['lunch', 'dinner']).optional(),
  servings: z.number().int().min(1).max(50).optional(),
  presentMemberNames: z.array(id).max(20).nullable().optional(),
  maxMinutes: z.number().int().min(1).max(2880).optional(),
  theme: theme.nullable().optional(),
  lockedRecipeIds: z.array(id).max(20).optional(),
  requestedRecipeIds: z.array(id).max(20).optional(),
  note: z.string().max(500).nullable().optional(),
})
const version = z.number().int().positive().optional()
const planBody = space.extend({weekStart: monday, theme: theme.optional(), days: z.array(dayRequest).max(7).default([])})
const patchBody = space.extend({...dayRequest.shape, version, locked: z.boolean().optional()})
const confirmBody = space.extend({date, version})
const replanBody = space.extend({version, affectedDates: z.array(date).min(1).max(7)})
const pathId = z.object({id})

function weekDates(weekStart: string) {
  return Array.from({length: 7}, (_, index) => new Date(Date.parse(weekStart) + index * 86400000).toISOString().slice(0, 10))
}

function normalizeDay(day: z.infer<typeof dayRequest>): DayRequest {
  const {presentMemberNames, theme, note, ...rest} = day
  return {
    ...rest, theme: theme ?? undefined, note: note ?? undefined,
    ...(presentMemberNames ? {presentMemberNames} : {}),
  }
}

async function getWeek(db: Prisma.TransactionClient, spaceId: string, id: string, version?: number) {
  const row = await db.weeklyTable.findUniqueOrThrow({where: {id, spaceId}})
  if (version !== undefined && version !== row.version) fail(409, 'WEEKLY_VERSION_CONFLICT')
  return row
}

export function registerWeeklyRoutes(api: FastifyInstance, {prisma, user, member, owner, mealRecipe}:
  FamilyRouteAccess & {mealRecipe: (row: RecipeRow) => Recipe}) {
  async function loadContext(tx: Prisma.TransactionClient, spaceId: string, actorId: string) {
    const rows = await tx.recipe.findMany({where: {spaceId, status: 'active'}, orderBy: {id: 'asc'}})
    const recipes = rows.map(mealRecipe)
    return {recipes: new Map(recipes.map(recipe => [recipe.id, recipe])), input: await planningContext(tx, spaceId, actorId, recipes)}
  }

  async function replan(tx: Prisma.TransactionClient, row: WeeklyTable, actorId: string, state: ReturnType<typeof readWeek>,
    affectedDates: string[], validateRequests: DayRequest[] = []) {
    const planner = await loadWeeklyPlanner()
    const {recipes, input} = await loadContext(tx, row.spaceId, actorId)
    validateRecipeIds(validateRequests, recipes)
    const previous = weekResponse(row, state)
    const planned = planner.replanWeek({...input, weekStart: previous.weekStart, days: state.requests}, previous, affectedDates)
    const plannedByDate = new Map(planned.days.map(day => [day.date, day]))
    const affected = new Set(affectedDates)
    const snapshots = {...state.snapshots}
    const days = state.days.map(day => {
      if (day.confirmedMealPlanId) return day
      const changed = plannedByDate.get(day.date)
      if (!changed) fail(502, 'PLANNER_RETURNED_INCOMPLETE_WEEK')
      const fixed = day.status === 'locked' || !affected.has(day.date)
      const retainedIds = new Set(changed.items.map(item => item.recipeId))
      const savedSnapshots = state.snapshots[day.date]
      if (fixed && changed.items.some(item => !savedSnapshots.some(saved => saved.recipeId === item.recipeId))) {
        fail(502, 'PLANNER_CHANGED_UNAFFECTED_DAY')
      }
      // The planner may drop dishes from a fixed day. Keep surviving items and snapshots in their saved order.
      const candidate = fixed ? {...day, items: day.items.filter(item => retainedIds.has(item.recipeId)), warnings: changed.warnings} : changed
      const plannedSnapshots = fixed ? savedSnapshots.filter(item => retainedIds.has(item.recipeId)) : snapshotDay(candidate, recipes)
      const restrictions = restrictionsForDay(input.profile.restrictions, candidate)
      const safe = plannedSnapshots.filter(item => !snapshotConflict(row.spaceId, item, restrictions))
      snapshots[day.date] = safe
      const safeIds = new Set(safe.map(item => item.recipeId))
      const items = candidate.items.filter(item => safeIds.has(item.recipeId))
      const warnings = safe.length < plannedSnapshots.length
        ? [...candidate.warnings, '原菜单含已确认过敏或忌口食材，请重新安排这一天。']
        : candidate.warnings
      const hadMenu = (fixed ? day.items : changed.items).length > 0
      const status = hadMenu && !items.length ? 'empty' as const : candidate.status
      return {...candidate, items, status, warnings}
    })
    const shoppingItems = days.flatMap(day => {
      const restrictions = restrictionsForDay(input.profile.restrictions, day)
      return snapshots[day.date].filter(item => !snapshotConflict(row.spaceId, item, restrictions))
    })
    const items = days.flatMap(day => day.items)
    return {
      ...state, days, snapshots, shoppingPreview: snapshotPreview(row, input, shoppingItems),
      requests: state.requests.map(request => {
        const before = state.days.find(day => day.date === request.date)
        const after = before && days[before.dayIndex]
        return before?.status === 'locked' && after && after.items.length < before.items.length
          ? {...request, lockedRecipeIds: after.items.map(item => item.recipeId)}
          : request
      }),
      warnings: days.flatMap(day => day.warnings.map(warning => `${day.date} ${warning}`)),
      stats: {
        plannedDays: days.filter(day => day.items.length).length,
        skippedDays: days.filter(day => day.status === 'skipped').length,
        lockedDays: days.filter(day => day.status === 'locked').length,
        uniqueRecipeCount: new Set(items.map(item => item.recipeId)).size,
        estimatedCookMinutes: items.reduce((minutes, item) => minutes + item.cookingMinutes, 0),
      },
    }
  }

  api.post('/api/weekly/plan', async request => {
    const {id: actorId} = user(request)
    const body = planBody.parse(request.body)
    await member(body.spaceId, actorId)
    const dates = weekDates(body.weekStart)
    const inputDays = new Map(body.days.map(day => [day.date, day]))
    if (inputDays.size !== body.days.length || body.days.some(day => !dates.includes(day.date))) fail(400, 'INVALID_WEEK_DATES')
    const requests = dates.map(date => normalizeDay({theme: body.theme, ...inputDays.get(date), date}))
    const planner = await loadWeeklyPlanner()
    return prisma.$transaction(async tx => {
      const {recipes, input} = await loadContext(tx, body.spaceId, actorId)
      validateRecipeIds(requests, recipes)
      const {days, stats, warnings, shoppingPreview} = planner.planWeek({...input, weekStart: body.weekStart, days: requests})
      if (days.length !== dates.length || dates.some((date, index) => days[index].date !== date || days[index].dayIndex !== index)) {
        fail(502, 'PLANNER_RETURNED_INCOMPLETE_WEEK')
      }
      const state = {requests, days, snapshots: Object.fromEntries(days.map(day => [day.date, snapshotDay(day, recipes)])),
        stats, warnings, shoppingPreview}
      const row = await tx.weeklyTable.create({data: {
        spaceId: body.spaceId, weekStart: new Date(body.weekStart), theme: body.theme, days: weekJson(state), createdById: actorId,
      }})
      await auditWeek(tx, row, actorId, 'plan')
      return weekResponse(row, state)
    })
  })

  api.get('/api/weekly', async request => {
    const {spaceId, weekStart} = space.extend({weekStart: monday.optional()}).parse(request.query)
    await member(spaceId, user(request).id)
    const rows = await prisma.weeklyTable.findMany({
      where: {spaceId, weekStart: weekStart ? new Date(weekStart) : undefined},
      orderBy: [{weekStart: 'desc'}, {createdAt: 'desc'}, {id: 'desc'}], take: 30,
    })
    return rows.map(row => weekResponse(row))
  })

  api.patch('/api/weekly/:id', async request => {
    const {id: actorId} = user(request)
    const {id} = pathId.parse(request.params)
    const {spaceId, version, locked, ...change} = patchBody.parse(request.body)
    await owner(spaceId, actorId)
    return prisma.$transaction(async tx => {
      const row = await getWeek(tx, spaceId, id, version)
      const state = readWeek(row)
      const day = state.days.find(day => day.date === change.date)
      if (!day) fail(400, 'INVALID_WEEK_DATES')
      if (day.confirmedMealPlanId) fail(409, 'WEEKLY_DAY_CONFIRMED')
      if (locked === true) {
        if (Object.keys(change).length !== 1 || !day.enabled || !day.items.length) fail(400, 'INVALID_WEEKLY_LOCK')
        const brief = await readMemoryBrief(tx, spaceId, true)
        checkSnapshots(spaceId, state.snapshots[day.date], restrictionsForDay(brief.hardConstraints, day))
        if (day.status === 'locked') return weekResponse(row, state)
        day.status = 'locked'
      } else if (day.status === 'locked' && locked !== false) {
        fail(409, 'WEEKLY_DAY_LOCKED')
      }
      state.requests = state.requests.map(request => request.date === change.date
        ? normalizeDay({...request, ...(locked !== undefined && {lockedRecipeIds: locked ? day.items.map(item => item.recipeId) : []}), ...change})
        : request)
      if (locked === false && day.status === 'locked') day.status = 'planned'
      const affectedDates = locked === true ? [] : [change.date]
      const updated = await replan(tx, row, actorId, state, affectedDates, [normalizeDay(change)])
      const saved = await saveWeek(tx, row, updated)
      await auditWeek(tx, saved, actorId, 'patch', {date: change.date, status: updated.days[day.dayIndex].status})
      return weekResponse(saved, updated)
    })
  })

  api.post('/api/weekly/:id/replan', async request => {
    const {id: actorId} = user(request)
    const {id} = pathId.parse(request.params)
    const {spaceId, version, affectedDates} = replanBody.parse(request.body)
    await owner(spaceId, actorId)
    return prisma.$transaction(async tx => {
      const row = await getWeek(tx, spaceId, id, version)
      const state = readWeek(row)
      if (affectedDates.some(date => !state.days.some(day => day.date === date))) fail(400, 'INVALID_WEEK_DATES')
      const dates = state.days.filter(day => affectedDates.includes(day.date) && day.status !== 'locked' && !day.confirmedMealPlanId)
        .map(day => day.date)
      const updated = await replan(tx, row, actorId, state, dates)
      const saved = await saveWeek(tx, row, updated)
      await auditWeek(tx, saved, actorId, 'replan', {affectedDates: dates})
      return weekResponse(saved, updated)
    })
  })

  api.post('/api/weekly/:id/confirm-day', async request => {
    const {id: actorId} = user(request)
    const {id} = pathId.parse(request.params)
    const {spaceId, date, version} = confirmBody.parse(request.body)
    await owner(spaceId, actorId)
    return prisma.$transaction(async tx => {
      const row = await getWeek(tx, spaceId, id)
      const state = readWeek(row)
      const day = state.days.find(day => day.date === date)
      if (!day) fail(400, 'INVALID_WEEK_DATES')
      if (day.confirmedMealPlanId && day.shoppingListId) {
        const mealPlan = await tx.mealPlan.findUniqueOrThrow({where: {id: day.confirmedMealPlanId, spaceId, weeklyTableId: id}})
        const shoppingList = await tx.shoppingList.findUniqueOrThrow({where: {id: day.shoppingListId, spaceId, mealPlanId: mealPlan.id}})
        return {mealPlan, shoppingList, weekly: weekResponse(row, state)}
      }
      if (version !== undefined && version !== row.version) fail(409, 'WEEKLY_VERSION_CONFLICT')
      if (!day.enabled || !day.items.length) fail(409, 'WEEKLY_DAY_HAS_NO_MENU')
      const items = state.snapshots[date]
      const brief = await readMemoryBrief(tx, spaceId, true)
      checkSnapshots(spaceId, items, restrictionsForDay(brief.hardConstraints, day))
      const now = new Date()
      const title = `${date} ${day.mealType === 'lunch' ? '午餐' : '晚餐'}`
      const mealPlan = await tx.mealPlan.create({data: {
        spaceId, title, mealType: day.mealType, servings: day.servings, status: 'confirmed', items,
        createdById: actorId, confirmedById: actorId, confirmedAt: now, weeklyTableId: id, dayIndex: day.dayIndex, mealDate: new Date(date),
      }})
      const list = buildShoppingList({id: mealPlan.id, spaceId, title, mealType: day.mealType, servings: day.servings,
        status: 'confirmed', createdAt: now.toISOString(), confirmedAt: now.toISOString(), items},
      {pantryItems: brief.pantry.map(item => item.name)})
      const shoppingList = await tx.shoppingList.create({data: {spaceId, mealPlanId: mealPlan.id, title: list.title, items: list.items}})
      day.confirmedMealPlanId = mealPlan.id
      day.shoppingListId = shoppingList.id
      if (day.status !== 'locked') state.stats.lockedDays += 1
      day.status = 'locked'
      state.requests = state.requests.map(request => request.date === date
        ? {...request, lockedRecipeIds: day.items.map(item => item.recipeId)} : request)
      const saved = await saveWeek(tx, row, state, shoppingList.id)
      await auditWeek(tx, saved, actorId, 'confirm-day', {date, mealPlanId: mealPlan.id, shoppingListId: shoppingList.id})
      return {mealPlan, shoppingList, weekly: weekResponse(saved, state)}
    }).catch(error => {
      if (isPrismaError(error, 'P2002')) fail(409, 'WEEKLY_VERSION_CONFLICT')
      throw error
    })
  })
}
