import {fail} from './memory-store.js'

export type {DayRequest, WeeklyDay, WeeklyPlan, WeeklyPlanInput} from '@cooking-atlas/weekly-planner'
export type WeeklyPlanner = Pick<typeof import('@cooking-atlas/weekly-planner'), 'planWeek' | 'replanWeek'>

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
