import type {FamilyFactInput, MemoryBrief, PendingConfirmation} from '@cooking-atlas/family-memory'
import {memoryFactKey} from '@cooking-atlas/family-memory'
import {FRIDGE_POSSIBLE_NOTE, PANTRY_POSSIBLE_NOTE} from '@cooking-atlas/shopping-engine'
import type {WeeklyDay, WeeklyPlan} from '@cooking-atlas/weekly-planner'

export type TableDay = WeeklyDay & {confirmedMealPlanId?: string; recipeVersions?: Record<string, number>}
export type TableWeek = Omit<WeeklyPlan, 'days'> & {days: TableDay[]}

const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const statuses = {planned: '已排', locked: '锁定', skipped: '出去吃', empty: '待排'}
export const pantryHint = '家里可能有 · 请核对'

export function currentWeekStart(now = new Date()) {
  const date = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7)
  return date.toISOString().slice(0, 10)
}

export function weekCells(weekStart: string, days: TableDay[] = []) {
  const start = new Date(weekStart + 'T00:00:00Z').getTime()
  return weekdays.map((label, index) => {
    const date = new Date(start + index * 86_400_000).toISOString().slice(0, 10)
    const day = days.find(item => item.date === date)
    const status = day?.status === 'planned' && !day.items.length ? 'empty' : day?.status ?? 'empty'
    const [month, number] = date.slice(5).split('-').map(Number)
    return {date, label, dateLabel: `${month}/${number}`, status, statusLabel: statuses[status], day}
  })
}

const memberKey = (name: string) => name.normalize('NFKC').toLowerCase().replace(/\s+/g, '')

export function parsePresentMembers(text: string): string[] | undefined {
  const members = new Map<string, string>()
  for (const name of text.split(/[,，、\s]+/).filter(Boolean)) {
    const key = memberKey(name)
    if (!members.has(key)) members.set(key, name)
  }
  return members.size ? [...members.values()] : undefined
}

export function dayConfirmation(day: TableDay, restrictions: MemoryBrief['hardConstraints']) {
  if (!day.enabled || !day.items.length) throw new Error('请先给这一天安排菜谱。')
  const present = day.presentMemberNames && new Set(day.presentMemberNames.map(memberKey))
  return {
    title: `${day.date} ${day.mealType === 'lunch' ? '午餐' : '晚餐'}`,
    mealType: day.mealType,
    servings: day.servings,
    recipeIds: day.items.map(item => item.recipeId),
    portions: Object.fromEntries(day.items.map(item => [item.recipeId, item.servings])),
    constraints: {
      maxMinutes: day.maxMinutes,
      restrictions: restrictions.filter(item => {
        const member = memberKey(item.memberName ?? '')
        return !present || !member || present.has(member)
      }).map(item => item.ingredient),
    },
  }
}

export function displayShoppingHint(note?: string) {
  return note === FRIDGE_POSSIBLE_NOTE || note === PANTRY_POSSIBLE_NOTE ? pantryHint : note
}

export function suggestionFact(spaceId: string, pending: PendingConfirmation) {
  return {
    spaceId, subject: pending.subject, predicate: pending.restrictionType, object: pending.ingredient,
    severity: pending.severity, evidenceEventIds: pending.evidenceEventIds,
  }
}

export function filterPending(brief: MemoryBrief, facts: FamilyFactInput[], hiddenEvidence: string[] = []) {
  const settled = new Set(brief.hardConstraints.map(item => memoryFactKey({
    spaceId: brief.spaceId, subject: item.subject, predicate: item.predicate, object: item.ingredient,
  })))
  const hidden = new Set(hiddenEvidence)
  return brief.pendingConfirmations.filter(pending => {
    const key = memoryFactKey(suggestionFact(brief.spaceId, pending))
    return !settled.has(key) && !pending.evidenceEventIds.some(id => hidden.has(id)) &&
      !facts.some(fact => memoryFactKey(fact) === key && fact.confirmedByUser &&
        (fact.status !== 'retracted' || pending.evidenceEventIds.some(id => fact.evidenceEventIds?.includes(id))))
  })
}

export function weekdayMinutes(brief?: MemoryBrief | null) {
  const minutes = brief?.rhythm.notes.map(note => note.match(/工作日\s*(\d+)\s*分钟/)?.[1]).find(Boolean)
  return Number(minutes) || 30
}

export function softLabel(object: string, recipeTitle: (id: string) => string | undefined) {
  return object.startsWith('菜谱:') ? recipeTitle(object.slice(3)) ?? '曾做过的菜' : object
}
