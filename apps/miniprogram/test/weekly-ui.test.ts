import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import Taro from '@tarojs/taro'
import {FRIDGE_POSSIBLE_NOTE} from '@cooking-atlas/shopping-engine'
import {compileDemoMemory, demoMemoryFixture} from '../src/state/demoMemory'
import {repository} from '../src/services/repository'
import {
  appendCookingMemory, changeWeekDay, confirmWeekDay, cookingMemoryEvents, createWeek, loadFamilyMemory,
  loadWeek, resolveSuggestion,
} from '../src/services/weekly'
import {
  currentWeekStart, dayConfirmation, displayShoppingHint, filterPending, parsePresentMembers, suggestionFact, weekCells,
} from '../src/services/weeklyUi'
import type {HardConstraint} from '@cooking-atlas/family-memory'
import type {TableDay} from '../src/services/weeklyUi'

const storage = vi.hoisted(() => new Map<string, unknown>())
vi.mock('@tarojs/taro', () => ({
  default: {
    getStorageSync: (key: string) => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key: string, value: unknown) => { storage.set(key, structuredClone(value)) },
    request: vi.fn(),
  },
}))

const spaceId = 'family-demo'
const start = '2026-12-07'
const now = new Date('2026-12-08T12:00:00Z')

beforeEach(async () => {
  vi.stubEnv('TARO_APP_DEMO_MODE', 'true')
  storage.clear()
  vi.mocked(Taro.request).mockReset()
  await repository.refresh()
})
afterEach(() => vi.unstubAllEnvs())

describe('weekly menu and family memory', () => {
  it('starts on local Monday and labels every day and status', () => {
    expect(currentWeekStart(new Date(2027, 0, 3, 23, 50))).toBe('2026-12-28')
    const days = [
      {date: start, status: 'planned', items: [{}]},
      {date: '2026-12-08', status: 'locked'},
      {date: '2026-12-09', status: 'skipped'},
    ] as TableDay[]
    const cells = weekCells(start, days)
    expect(cells.map(day => day.label)).toEqual(['周一', '周二', '周三', '周四', '周五', '周六', '周日'])
    expect(cells.map(day => day.statusLabel)).toEqual(['已排', '锁定', '出去吃', '待排', '待排', '待排', '待排'])
    expect(weekCells('2026-12-28').at(-1)?.dateLabel).toBe('1/3')
  })

  it('sends the day recipe quantities, meal type and only relevant confirmed restrictions', async () => {
    const plan = await createWeek(spaceId, start)
    const day = {...plan.days[0], mealType: 'lunch' as const, presentMemberNames: ['小满']}
    const {brief} = compileDemoMemory(demoMemoryFixture(now), now)
    const household: HardConstraint = {subject: 'family', predicate: 'avoid', ingredient: '芝麻', source: 'confirmed_fact'}
    const restrictions = [...brief.hardConstraints, household]
    const input = dayConfirmation(day, restrictions)
    expect(input).toMatchObject({title: `${start} 午餐`, mealType: 'lunch', servings: 4,
      recipeIds: day.items.map(item => item.recipeId), constraints: {restrictions: ['花生', '芝麻']}})
    expect(dayConfirmation({...day, presentMemberNames: undefined}, restrictions).constraints.restrictions).toEqual(
      expect.arrayContaining(['花生', '辣椒', '芝麻']))
    expect(dayConfirmation({...day, presentMemberNames: []}, restrictions).constraints.restrictions).toEqual(['芝麻'])
    expect(Object.values(input.portions)).toEqual(day.items.map(item => item.servings))
    expect(() => dayConfirmation({...day, enabled: false}, [])).toThrow()
  })

  it('parses attendance separated by commas, 顿号 or whitespace and treats blank input as the whole family', () => {
    expect(parsePresentMembers('')).toBeUndefined()
    expect(parsePresentMembers(' 、,， \t ')).toBeUndefined()
    expect(parsePresentMembers(' 小满,妈妈、奶奶 爸爸，外公\t外婆、妈妈 ')).toEqual(
      ['小满', '妈妈', '奶奶', '爸爸', '外公', '外婆'])
    expect(parsePresentMembers('Ａｎｎ ann')).toEqual(['Ａｎｎ'])
  })

  it('persists attendance and restores all family restrictions when the field is cleared offline', async () => {
    const draft = await createWeek(spaceId, start)
    const scoped = await changeWeekDay(draft, start, {
      maxMinutes: 60, presentMemberNames: parsePresentMembers('妈妈'), requestedRecipeIds: ['r14'],
    })
    expect(scoped.days[0].items.map(item => item.recipeId)).toContain('r14')
    expect((await loadWeek(spaceId, start))?.days[0].presentMemberNames).toEqual(['妈妈'])
    const allFamily = await changeWeekDay(scoped, start, {presentMemberNames: parsePresentMembers(' ')})
    expect(allFamily.days[0].presentMemberNames).toBeUndefined()
    expect(allFamily.days[0].items.map(item => item.recipeId)).not.toContain('r14')
    expect((await loadWeek(spaceId, start))?.days[0].presentMemberNames).toBeUndefined()
  })

  it('includes names, an explicit clear, or no attendance key in the API patch as appropriate', async () => {
    const draft = await createWeek(spaceId, start)
    const scoped = await changeWeekDay(draft, start, {presentMemberNames: ['妈妈']})
    vi.stubEnv('TARO_APP_DEMO_MODE', 'false')
    storage.set('cooking-atlas-active-space', spaceId)
    vi.mocked(Taro.request)
      .mockResolvedValueOnce({statusCode: 200, data: scoped} as any)
      .mockResolvedValueOnce({statusCode: 200, data: draft} as any)
      .mockResolvedValueOnce({statusCode: 200, data: scoped} as any)
    await changeWeekDay(draft, start, {presentMemberNames: parsePresentMembers('妈妈')})
    await changeWeekDay(scoped, start, {presentMemberNames: parsePresentMembers('')})
    await changeWeekDay(scoped, start, {servings: 3})
    expect(vi.mocked(Taro.request).mock.calls.map(([request]) => request.data)).toEqual([
      {spaceId, version: draft.version, date: start, presentMemberNames: ['妈妈']},
      {spaceId, version: scoped.version, date: start, presentMemberNames: null},
      {spaceId, version: scoped.version, date: start, servings: 3},
    ])
  })

  it('filters only confirmed or dismissed suggestions without treating pending milk as a restriction', () => {
    const fixture = demoMemoryFixture(now)
    const {brief} = compileDemoMemory(fixture, now)
    expect(brief.hardConstraints.map(item => item.ingredient)).toEqual(expect.arrayContaining(['花生', '辣椒']))
    expect(brief.hardConstraints.map(item => item.ingredient)).not.toContain('牛奶')
    const [pending] = filterPending(brief, fixture.facts)
    expect(pending).toMatchObject({memberName: '小满', ingredient: '牛奶'})
    expect(filterPending(brief, fixture.facts, pending.evidenceEventIds)).toEqual([])
    expect(filterPending(brief, [...fixture.facts, {...suggestionFact(spaceId, pending), confirmedByUser: false}])).toHaveLength(1)
    expect(filterPending(brief, [...fixture.facts, {...suggestionFact(spaceId, pending), confirmedByUser: true}])).toEqual([])
  })

  it('matches the confirmed shopping to the weekly preview and keeps possible stock in the quantities', async () => {
    const plan = await createWeek(spaceId, start)
    let oneDay = await changeWeekDay(plan, start, {servings: 3, requestedRecipeIds: ['r01']})
    for (const day of oneDay.days.slice(1)) oneDay = await changeWeekDay(oneDay, day.date, {enabled: false})
    const preview = oneDay.shoppingPreview
    const {shopping, weekly} = await confirmWeekDay(oneDay, start)
    const relevant = ({name, quantity, unit, status}: typeof preview[number]) => ({name, quantity, unit, status})
    expect(shopping.items.map(relevant)).toEqual(preview.map(relevant))
    expect(shopping.items.find(item => item.name === '番茄')).toMatchObject({quantity: 3, status: 'needed', note: FRIDGE_POSSIBLE_NOTE})
    expect(displayShoppingHint(FRIDGE_POSSIBLE_NOTE)).toBe('家里可能有 · 请核对')
    expect(weekly.days[0]).toMatchObject({status: 'locked', confirmedMealPlanId: shopping.mealPlanId})
    expect((await loadWeek(spaceId, start))?.days[0].confirmedMealPlanId).toBe(shopping.mealPlanId)
    expect((await confirmWeekDay(weekly, start)).shopping.id).toBe(shopping.id)
  })

  it('locks a day, changes just one other day and keeps feedback and memory updates offline', async () => {
    const first = await createWeek(spaceId, start)
    const locked = await changeWeekDay(first, start, {locked: true})
    expect(locked.days[0].items).toEqual(first.days[0].items)
    const changed = await changeWeekDay(locked, '2026-12-09', {maxMinutes: 1})
    expect(changed.days[2]).toMatchObject({status: 'empty', items: [], warnings: expect.any(Array)})
    expect(changed.days[2].warnings.length).toBeGreaterThan(0)
    expect(changed.days.filter(day => day.dayIndex !== 2)).toEqual(locked.days.filter(day => day.dayIndex !== 2))

    const {shopping} = await confirmWeekDay(changed, start)
    const recipeId = changed.days[0].items[0].recipeId
    const log = await repository.addCookingLog({recipeId, mealPlanId: shopping.mealPlanId, rating: 5})
    const recipeTitle = changed.days[0].items[0].title
    const events = cookingMemoryEvents(log, recipeTitle, true)
    await appendCookingMemory(events)
    await appendCookingMemory(events, true)
    const memory = await loadFamilyMemory(spaceId, 'demo')
    expect(memory.brief.recent.cooked[0]).toMatchObject({recipeId, title: recipeTitle, at: log.cookedAt})
    expect(memory.brief.recent.leftovers[0]).toMatchObject({recipeId})
    expect(memory.brief.softPreferences).toEqual(expect.arrayContaining([expect.objectContaining({object: recipeTitle, predicate: 'likes'})]))
    await resolveSuggestion(memory, 'demo', memory.pending[0], true)
    const updated = await loadFamilyMemory(spaceId, 'demo')
    expect(updated.pending).toHaveLength(0)
    expect(updated.brief.hardConstraints.map(item => item.ingredient)).toContain('牛奶')
    expect(Taro.request).not.toHaveBeenCalled()
  })

  it('reports an unavailable real weekly route and keeps demo storage empty', async () => {
    vi.stubEnv('TARO_APP_DEMO_MODE', 'false')
    storage.set('cooking-atlas-active-space', spaceId)
    vi.mocked(Taro.request).mockResolvedValue({statusCode: 404, data: {error: 'Not Found'}} as any)
    await expect(createWeek(spaceId, start)).rejects.toThrow('服务暂不可用')
    expect(Taro.request).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST', url: expect.stringContaining('/api/weekly/plan'),
      data: expect.objectContaining({spaceId, weekStart: start, days: expect.any(Array)}),
    }))
    expect(storage.has(`cooking-atlas-demo-week-${start}`)).toBe(false)
  })

  it('uses the confirmed API day snapshot and list in the existing shopping repository', async () => {
    const draft = await createWeek(spaceId, start)
    const {weekly, shopping} = await confirmWeekDay(draft, start)
    const mealPlan = repository.getStore().plan
    vi.stubEnv('TARO_APP_DEMO_MODE', 'false')
    storage.set('cooking-atlas-active-space', spaceId)
    const serverList = {...shopping, id: 'server-list'}
    vi.mocked(Taro.request).mockResolvedValue({
      statusCode: 200, data: {mealPlan, shoppingList: serverList, weekly},
    } as any)
    await expect(confirmWeekDay(draft, start)).resolves.toMatchObject({shopping: {id: 'server-list'}})
    expect(repository.getStore()).toMatchObject({plan: {id: mealPlan?.id}, shopping: serverList})
    expect(Taro.request).toHaveBeenCalledTimes(1)
    expect(Taro.request).toHaveBeenCalledWith(expect.objectContaining({
      url: expect.stringContaining('/confirm-day'), method: 'POST',
      data: {spaceId, date: start, version: draft.version},
    }))
  })
})
