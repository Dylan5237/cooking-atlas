import type { Meal } from '../contract'

/** 提前开饭按北京时间记入日记。次日补记昨晚的饭仍归昨晚。 */
export function completionDate(meal: Pick<Meal, 'date'>, completedAt: string) {
  const time = Date.parse(completedAt)
  if (!Number.isFinite(time)) return null
  const today = new Date(time + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
  return meal.date > today ? { date: today, scheduledDate: meal.date } : null
}

/** 首次体验版只写了完成时间。读时补全，保留数据库中的原文和版本。 */
export function readMealDate(meal: Meal): Meal {
  if (meal.status !== 'completed' || meal.scheduledDate || !meal.completedAt) return meal
  const dates = completionDate(meal, meal.completedAt)
  return dates ? { ...meal, ...dates } : meal
}
