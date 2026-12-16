import type { Dish, Meal, State } from '../../contract'
import type { DishStats } from './domainView'

export const DETAIL_HISTORY_INITIAL = 5
export const DETAIL_HISTORY_STEP = 10

export type LatestChefNoteInfo = {
  note: string
  mealDate: string
  mealSlot: Meal['slot']
  orderIndex: number
  updatedAt: string
  isFromLatestCook: boolean
  latestCookDate: string | null
}

/** 获取最近一条非空主厨手记及其实际下厨日期/次序，区分“最近有笔记”与“最近一次下厨”。 */
export function findLatestChefNote(
  state: Pick<State, 'members'>,
  stats: DishStats | undefined,
): LatestChefNoteInfo | null {
  if (!stats || stats.history.length === 0) return null
  const chefIds = new Set(state.members.filter(m => m.role === 'chef').map(m => m.id))
  if (chefIds.size === 0) return null

  let best: LatestChefNoteInfo | null = null
  const latestCookId = stats.lastCookedMeal?.id ?? null
  const latestCookDate = stats.lastCookedMeal?.date ?? null

  for (const rec of stats.history) {
    for (const mem of rec.memories) {
      const trimmed = mem.note.trim()
      if (!chefIds.has(mem.by) || !trimmed) continue
      if (!best || mem.updatedAt >= best.updatedAt) {
        best = {
          note: trimmed,
          mealDate: rec.meal.date,
          mealSlot: rec.meal.slot,
          orderIndex: rec.orderIndex,
          updatedAt: mem.updatedAt,
          isFromLatestCook: rec.meal.id === latestCookId,
          latestCookDate,
        }
      }
    }
  }

  return best
}

export function isLightRecordedDish(
  dish: Pick<Dish, 'ingredients' | 'steps' | 'manualKcal'>,
): boolean {
  const hasManualKcal = typeof dish.manualKcal === 'number' && Number.isFinite(dish.manualKcal)
  return dish.ingredients.length === 0 && dish.steps.length === 0 && !hasManualKcal
}

export function buildDishDetailMeta(
  dish: Pick<Dish, 'category' | 'minutes' | 'archived'>,
  stats: DishStats | undefined,
): string[] {
  const items: string[] = []
  if (dish.category) items.push(dish.category)
  if (dish.minutes) items.push(`约 ${dish.minutes} 分钟`)

  if (stats && stats.cookedCount > 0) {
    items.push(`做过 ${stats.cookedCount} 次`)
    if (stats.firstCookedMeal) items.push(`首做 ${stats.firstCookedMeal.date}`)
    if (stats.avgRating !== null && stats.avgRating !== undefined) {
      items.push(`评分 ${stats.avgRating}`)
    }
  } else if (dish.archived) {
    items.push('已归档')
  } else if (items.length === 0) {
    items.push('已上架 · 还没做过')
  } else {
    items.push('还没做过')
  }

  return items
}

export function sliceDishHistory<T>(
  history: readonly T[],
  visibleCount: number,
): {
  items: T[]
  total: number
  remaining: number
  canCollapse: boolean
} {
  const total = history.length
  const safeVisible = Number.isFinite(visibleCount)
    ? Math.max(1, Math.round(visibleCount))
    : DETAIL_HISTORY_INITIAL
  const items = [...history].reverse().slice(0, safeVisible)
  const remaining = Math.max(0, total - items.length)
  const canCollapse = total > DETAIL_HISTORY_INITIAL && items.length > DETAIL_HISTORY_INITIAL
  return { items, total, remaining, canCollapse }
}
