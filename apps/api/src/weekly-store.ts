import type {Prisma, WeeklyTable} from '@prisma/client'
import type {MealPlanItem, Recipe} from '@cooking-atlas/shared'
import {MEMORY_BRIEF_RECENT_DAYS} from '@cooking-atlas/family-memory'
import {mealConstraintViolation} from '@cooking-atlas/meal-engine'
import {buildShoppingList, FRIDGE_POSSIBLE_NOTE} from '@cooking-atlas/shopping-engine'
import {audit, fail, isPrismaError, readFamilyMemory} from './memory-store.js'
import type {DayRequest, WeeklyDay, WeeklyPlan, WeeklyPlanInput} from './weekly-planner.js'

export type WeeklySnapshot = MealPlanItem & {recipeId: string; recipeVersion: number}
export type StoredDay = WeeklyDay & {confirmedMealPlanId?: string; shoppingListId?: string}
export type WeekState = {
  requests: DayRequest[]
  days: StoredDay[]
  snapshots: Record<string, WeeklySnapshot[]>
  shoppingPreview: WeeklyPlan['shoppingPreview']
  warnings: WeeklyPlan['warnings']
  stats: WeeklyPlan['stats']
}

export function readWeek(row: WeeklyTable): WeekState {
  return row.days as unknown as WeekState
}

export function weekJson(state: WeekState): Prisma.InputJsonValue {
  return state as unknown as Prisma.InputJsonValue
}

export function weekResponse(row: WeeklyTable, state = readWeek(row)) {
  return {
    ...row,
    status: row.status as WeeklyPlan['status'],
    weekStart: row.weekStart.toISOString().slice(0, 10),
    days: state.days,
    shoppingPreview: state.shoppingPreview,
    warnings: state.warnings,
    stats: state.stats,
  }
}

export function snapshotDay(day: WeeklyDay, recipes: Map<string, Recipe>): WeeklySnapshot[] {
  return day.items.map(item => {
    const recipe = recipes.get(item.recipeId)
    if (!recipe) fail(502, 'PLANNER_RETURNED_UNKNOWN_RECIPE')
    return {
      recipeId: recipe.id, recipeTitle: item.title,
      servings: recipe.servings, plannedServings: item.servings,
      source: 'library', recipeVersion: recipe.version, snapshotIngredients: recipe.ingredients,
    }
  })
}

export function weekStatus(days: StoredDay[]): WeeklyPlan['status'] {
  return days.some(day => day.confirmedMealPlanId) && days.every(day => !day.enabled || !day.items.length || day.confirmedMealPlanId)
    ? 'confirmed' : 'draft'
}

export function validateRecipeIds(requests: DayRequest[], recipes: Map<string, Recipe>) {
  if (requests.some(day => [...day.requestedRecipeIds ?? [], ...day.lockedRecipeIds ?? []].some(id => !recipes.has(id)))) {
    fail(404, 'RECIPE_NOT_FOUND')
  }
}

export async function planningContext(db: Prisma.TransactionClient, spaceId: string, actorId: string, recipes: Recipe[]) {
  const now = new Date()
  const cutoff = new Date(now.valueOf() - MEMORY_BRIEF_RECENT_DAYS * 86_400_000)
  const [{brief, recentRecipeFrequency: memoryFrequency}, favorites, logs] = await Promise.all([
    readFamilyMemory(db, spaceId, true, now),
    db.recipeFavorite.findMany({where: {spaceId, userId: actorId}, select: {recipeId: true}}),
    db.cookingLog.groupBy({by: ['recipeId'], where: {spaceId, cookedAt: {gte: cutoff, lte: now}}, _count: true}),
  ])
  const favoriteIds = new Set(favorites.map(row => row.recipeId))
  const likes = new Set(brief.softPreferences.filter(fact => fact.predicate === 'likes').map(fact => fact.object))
  const dislikes = new Set(brief.softPreferences.filter(fact => fact.predicate === 'dislikes').map(fact => fact.object))
  for (const recipe of recipes) if (likes.has(recipe.title) || likes.has(`菜谱:${recipe.id}`)) favoriteIds.add(recipe.id)
  const recentRecipeFrequency = new Map(Object.entries(memoryFrequency))
  for (const log of logs) {
    // A single cooking can arrive as both a CookingLog and a FoodEvent. Max avoids
    // counting the same occurrence twice while still honoring either source alone.
    recentRecipeFrequency.set(log.recipeId, Math.max(recentRecipeFrequency.get(log.recipeId) ?? 0, log._count))
  }
  const input: Omit<WeeklyPlanInput, 'weekStart' | 'days'> = {
    spaceId, recipes,
    profile: {
      defaultServings: brief.rhythm.defaultServings ?? 2,
      restrictions: brief.hardConstraints.map(hard => ({
        memberName: hard.memberName ?? '', ingredient: hard.ingredient, type: hard.predicate, severity: hard.severity,
      })),
      tastes: [...likes],
    },
    favoriteRecipeIds: [...favoriteIds],
    dislikedRecipeIds: recipes.filter(recipe => dislikes.has(recipe.title) || dislikes.has(`菜谱:${recipe.id}`)).map(recipe => recipe.id),
    recentRecipeIds: [...new Set([...brief.recent.cooked.map(hit => hit.recipeId), ...recentRecipeFrequency.keys()])],
    recentRecipeFrequency: Object.fromEntries(recentRecipeFrequency),
    leftoverRecipeIds: brief.recent.leftovers.map(hit => hit.recipeId),
    pantryNames: brief.pantry.map(item => item.name),
  }
  return input
}

export function snapshotConflict(spaceId: string, snapshot: WeeklySnapshot, restrictions: string[]) {
  return mealConstraintViolation({
    id: snapshot.recipeId, spaceId, title: snapshot.recipeTitle, ingredients: snapshot.snapshotIngredients,
    cookingMinutes: 0, category: '', coverUrl: '', servings: snapshot.servings,
    difficulty: '', description: '', steps: [], createdBy: '', createdAt: '', updatedAt: '',
    source: 'manual', version: snapshot.recipeVersion,
  }, {restrictions})
}

export function checkSnapshots(spaceId: string, snapshots: WeeklySnapshot[], restrictions: string[]) {
  if (snapshots.some(snapshot => snapshotConflict(spaceId, snapshot, restrictions))) fail(422, 'MEAL_CONSTRAINT_CONFLICT')
}

export function snapshotPreview(row: WeeklyTable, input: Pick<WeeklyPlanInput, 'pantryNames' | 'profile'>, items: WeeklySnapshot[]) {
  const list = buildShoppingList({
    id: row.id, spaceId: row.spaceId, title: '本周安排', mealType: 'dinner', servings: input.profile.defaultServings,
    status: 'draft', items, createdAt: row.createdAt.toISOString(),
  }, {fridgeItems: input.pantryNames})
  return list.items.map((item, index) => ({
    ...item, id: `preview-${index + 1}`, note: item.note === FRIDGE_POSSIBLE_NOTE ? '家里可能有 · 请核对' : item.note,
  }))
}

export async function saveWeek(db: Prisma.TransactionClient, previous: WeeklyTable, state: WeekState, shoppingListId?: string) {
  try {
    return await db.weeklyTable.update({
      where: {id: previous.id, spaceId: previous.spaceId, version: previous.version},
      data: {days: weekJson(state), status: weekStatus(state.days), shoppingListId, version: {increment: 1}},
    })
  } catch (error) {
    if (isPrismaError(error, 'P2025')) fail(409, 'WEEKLY_VERSION_CONFLICT')
    throw error
  }
}

export async function auditWeek(db: Prisma.TransactionClient, row: WeeklyTable, actorId: string,
  action: string, detail: Prisma.InputJsonObject = {}) {
  await audit(db, row.spaceId, actorId, `weekly.${action}`, {weeklyTableId: row.id, version: row.version, ...detail})
}
