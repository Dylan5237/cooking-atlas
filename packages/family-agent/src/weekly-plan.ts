import {planWeek} from '@cooking-atlas/weekly-planner'
import type {DayRequest, WeeklyPlan, WeeklyPlanInput} from '@cooking-atlas/weekly-planner'
import type {FamilyAgentData} from './index'

export const WEEK_DATE_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$'
const weekDatePattern = new RegExp(WEEK_DATE_PATTERN)

function dayRequest(value: unknown): value is DayRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const {date, enabled, mealType, servings, presentMemberNames, maxMinutes, theme, lockedRecipeIds, requestedRecipeIds, note} =
    value as Record<string, unknown>
  return typeof date === 'string' &&
    (enabled === undefined || typeof enabled === 'boolean') &&
    (mealType === undefined || mealType === 'lunch' || mealType === 'dinner') &&
    (servings === undefined || (typeof servings === 'number' && Number.isSafeInteger(servings) && servings >= 1 && servings <= 20)) &&
    (maxMinutes === undefined || (typeof maxMinutes === 'number' && Number.isSafeInteger(maxMinutes) && maxMinutes >= 1)) &&
    (theme === undefined || typeof theme === 'string') &&
    (note === undefined || typeof note === 'string') &&
    [presentMemberNames, lockedRecipeIds, requestedRecipeIds].every(list => list === undefined || (
      Array.isArray(list) && list.every(item => typeof item === 'string' && item.trim())
    ))
}

export function planWeeklyMenu(data: FamilyAgentData, args: Record<string, unknown>) {
  const {weekStart, theme, days = []} = args
  const invalidStart = 'weekStart 必须是 YYYY-MM-DD 格式的有效周一日期。'
  if (typeof weekStart !== 'string' || !weekDatePattern.test(weekStart)) return {ok: false, error: invalidStart} as const
  const start = new Date(`${weekStart}T00:00:00Z`)
  if (start.getUTCDay() !== 1 || start.toISOString().slice(0, 10) !== weekStart) return {ok: false, error: invalidStart} as const
  if (!data.recipes.length) return {ok: false, error: '图鉴暂无菜谱，无法生成周计划。'} as const
  if (theme !== undefined && typeof theme !== 'string') return {ok: false, error: 'theme 必须是字符串。'} as const
  if (!Array.isArray(days) || days.length > 7 || !days.every(dayRequest)) {
    return {ok: false, error: 'days 最多包含 7 天，每天须提供 date，其他字段须符合工具参数定义。'} as const
  }
  const dates = Array.from({length: 7}, (_, index) => new Date(start.getTime() + index * 86_400_000).toISOString().split('T')[0])
  if (!dates.every(date => weekDatePattern.test(date))) return {ok: false, error: invalidStart} as const
  const overrides = new Map(days.map(day => [day.date, day]))
  if (overrides.size !== days.length || days.some(day => !dates.includes(day.date))) {
    return {ok: false, error: 'days 中的日期必须位于 weekStart 所在周，且不能重复。'} as const
  }

  const {profile, memoryBrief} = data
  const memberNames = new Map(profile.members.map(member => [member.id, member.name]))
  const restrictions = [...profile.restrictions, ...(memoryBrief?.hardConstraints ?? []).map(hard => {
    const member = hard.memberName ?? (hard.subject === 'family' ? '' : hard.subject.slice('member:'.length))
    return {memberName: memberNames.get(member) ?? member, ingredient: hard.ingredient, type: hard.predicate, severity: hard.severity}
  })]
  const likes = new Set(memoryBrief?.softPreferences.filter(fact => fact.predicate === 'likes').map(fact => fact.object))
  const dislikes = new Set(memoryBrief?.softPreferences.filter(fact => fact.predicate === 'dislikes').map(fact => fact.object))
  const input: WeeklyPlanInput = {
    weekStart,
    spaceId: profile.spaceId ?? memoryBrief?.spaceId ?? 'family-demo',
    recipes: data.recipes,
    profile: {defaultServings: profile.defaultServings, restrictions, tastes: profile.tastes},
    favoriteRecipeIds: [...new Set([
      ...(data.favoriteRecipeIds ?? []),
      ...data.recipes.filter(recipe => likes.has(recipe.title) || likes.has(`菜谱:${recipe.id}`)).map(recipe => recipe.id),
    ])],
    dislikedRecipeIds: data.recipes.filter(recipe => dislikes.has(recipe.title) || dislikes.has(`菜谱:${recipe.id}`)).map(recipe => recipe.id),
    recentRecipeIds: [...new Set([
      ...(data.recentRecipeIds ?? []),
      ...(memoryBrief?.recent.cooked.map(hit => hit.recipeId) ?? []),
    ])],
    leftoverRecipeIds: memoryBrief?.recent.leftovers.map(hit => hit.recipeId),
    pantryNames: [...new Set([...profile.pantry, ...(memoryBrief?.pantry.map(item => item.name) ?? [])])],
    days: dates.map(date => ({theme, ...overrides.get(date), date})),
  }
  const plan = planWeek(input)
  const summary = {
    weekStart: plan.weekStart,
    status: plan.status,
    stats: plan.stats,
    days: plan.days.map(({date, status, mealType, servings, maxMinutes, items, warnings}) => ({
      date, status, mealType, servings, maxMinutes,
      items: items.map(({recipeId, title, reason}) => ({recipeId, title, reason})),
      warnings,
    })),
  }
  return {ok: true, plan, summary} as const
}

export function weeklyReply(plan: WeeklyPlan, hasBudget: boolean): string {
  const lines = [`${plan.weekStart} 起的家庭周计划草稿`]
  for (const day of plan.days) {
    const dishes = day.items.map(item => item.title + (item.reason === '响应家人点菜' ? '（点菜）' : '')).join('、')
    const menu = day.status === 'skipped' ? '不安排' : dishes || '暂未排菜'
    const meal = day.enabled ? ` ${day.mealType === 'lunch' ? '午餐' : '晚餐'}（${day.servings} 人）` : ''
    lines.push(`${day.date}${meal}：${menu}${day.status === 'locked' ? '（已锁定）' : ''}`)
    if (day.warnings.length) lines.push(`提醒：${day.warnings.join('；')}`)
  }
  if (hasBudget) lines.push('菜谱没有价格，金额需按实际采购价核对。')
  return lines.join('\n')
}
