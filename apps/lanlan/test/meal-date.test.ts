import { expect, test } from 'vitest'
import type { Meal } from '../contract'
import { readMealDate } from '../server/meal-date'

const meal: Meal = {
  id: 'meal', date: '2026-12-17', slot: 'lunch', by: 'chef', note: '', reply: '',
  status: 'completed', version: 3, requestedIds: [], dishIds: [], snapshots: [],
  shopping: [], memories: [], createdAt: '', updatedAt: '', completedAt: '2026-12-16T15:59:59Z',
}

test('旧餐单提前开饭按北京时间回显，保留原计划且不改写原记录', () => {
  const result = readMealDate(Object.freeze(meal))
  expect(result).toEqual({ ...meal, date: '2026-12-16', scheduledDate: '2026-12-17' })
  expect(readMealDate(result)).toBe(result)
})

test('已过北京时间零点、隔天补记、未完成和时间不明时保留原日期', () => {
  for (const original of [
    { ...meal, completedAt: '2026-12-16T16:00:00Z' },
    { ...meal, completedAt: '2026-12-19T04:10:00Z' },
    { ...meal, status: 'confirmed' as const },
    { ...meal, completedAt: null },
    { ...meal, completedAt: 'invalid' },
  ]) expect(readMealDate(original)).toBe(original)
})
