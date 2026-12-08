import type {Recipe, ShoppingItem} from '@cooking-atlas/shared'
import {fail} from './memory-store.js'

// The §2 planner surface needed by the API while its workspace package is integrated.
export type DayRequest = {
  date: string
  enabled?: boolean
  mealType?: 'lunch' | 'dinner'
  servings?: number
  maxMinutes?: number
  theme?: string
  lockedRecipeIds?: string[]
  requestedRecipeIds?: string[]
  note?: string
}

export type WeeklyDay = {
  date: string
  dayIndex: 0 | 1 | 2 | 3 | 4 | 5 | 6
  enabled: boolean
  status: 'planned' | 'locked' | 'skipped' | 'empty'
  mealType: 'lunch' | 'dinner'
  servings: number
  maxMinutes?: number
  theme?: string
  items: Array<{
    recipeId: string
    title: string
    role: 'main' | 'veg' | 'soup' | 'staple'
    reason: string
    servings: number
    cookingMinutes: number
    keyIngredients: string[]
  }>
  warnings: string[]
  note?: string
}

export type WeeklyPlan = {
  id: string
  spaceId: string
  weekStart: string
  status: 'draft' | 'confirmed'
  days: WeeklyDay[]
  shoppingPreview: ShoppingItem[]
  warnings: string[]
  stats: {
    plannedDays: number
    skippedDays: number
    lockedDays: number
    uniqueRecipeCount: number
    estimatedCookMinutes: number
  }
  version: number
}

export type WeeklyPlanInput = {
  spaceId: string
  weekStart: string
  recipes: Recipe[]
  profile: {
    defaultServings: number
    restrictions: {memberName: string; ingredient: string; type: 'allergy' | 'avoid'; severity?: 'mild' | 'strict'}[]
    tastes?: string[]
  }
  favoriteRecipeIds?: string[]
  dislikedRecipeIds?: string[]
  recentRecipeIds?: string[]
  leftoverRecipeIds?: string[]
  pantryNames?: string[]
  days: DayRequest[]
}

export type WeeklyPlanner = {
  planWeek(input: WeeklyPlanInput): WeeklyPlan
  replanWeek(input: WeeklyPlanInput, previous: WeeklyPlan, affectedDates: string[]): WeeklyPlan
}

export async function loadWeeklyPlanner(): Promise<WeeklyPlanner> {
  const packageName = '@cooking-atlas/weekly-planner'
  try {
    const planner: WeeklyPlanner = await import(packageName)
    if (typeof planner.planWeek !== 'function' || typeof planner.replanWeek !== 'function') {
      fail(503, 'WEEKLY_PLANNER_UNAVAILABLE')
    }
    return planner
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ERR_MODULE_NOT_FOUND' &&
      error.message.includes(`Cannot find package '${packageName}'`)) fail(503, 'WEEKLY_PLANNER_UNAVAILABLE')
    throw error
  }
}
