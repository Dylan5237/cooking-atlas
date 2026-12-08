import Taro from '@tarojs/taro'
import {memoryFactKey, stableFactId} from '@cooking-atlas/family-memory'
import type {FamilyFactInput, FoodEvent, MemoryBrief, PendingConfirmation} from '@cooking-atlas/family-memory'
import {planWeek, replanWeek} from '@cooking-atlas/weekly-planner'
import type {DayRequest, WeeklyPlanInput} from '@cooking-atlas/weekly-planner'
import type {MealPlan, ShoppingList} from '@cooking-atlas/shared'
import {demoFamilyProfile, demoRecipes} from '../state/demo'
import {compileDemoMemory, demoMemoryFixture} from '../state/demoMemory'
import {apiRequest, getActiveSpaceId} from './api'
import type {ApiMethod} from './api'
import {isDemoMode, repository} from './repository'
import type {CookingLog} from './repository'
import {dayConfirmation, filterPending, suggestionFact, weekdayMinutes, weekCells} from './weeklyUi'
import type {TableDay, TableWeek} from './weeklyUi'

export type MemoryView = {brief: MemoryBrief; facts: FamilyFactInput[]; pending: PendingConfirmation[]}
export type MemorySetup = {servings: number; maxMinutes: number; memberName: string; ingredient: string}
export type DayChange = Pick<DayRequest, 'servings' | 'maxMinutes' | 'enabled' | 'mealType' | 'requestedRecipeIds' | 'presentMemberNames'> & {
  locked?: boolean
}
type NewFoodEvent = Omit<FoodEvent, 'id' | 'actorId'>
type DemoWeek = {plan: TableWeek; requests: DayRequest[]}
const demoMemoryKey = 'cooking-atlas-demo-memory'
const weekKey = (start: string) => `cooking-atlas-demo-week-${start}`
const dayKey = (plan: TableWeek, date: string) => `${plan.id}/${date}`

function checkSpace(spaceId: string) {
  if (spaceId !== (isDemoMode() ? demoFamilyProfile.spaceId : getActiveSpaceId())) {
    throw new Error('当前家庭已切换，请重新打开。')
  }
}

async function weeklyRequest<T>(path: string, method: ApiMethod = 'GET', data?: unknown) {
  try {
    return await apiRequest<T>(path, method, data)
  } catch (error) {
    const {statusCode, message} = error as Error & {statusCode?: number}
    if (message === 'WEEKLY_VERSION_CONFLICT') throw new Error('这周安排已更新，请刷新后再试。')
    if (message === 'WEEKLY_DAY_HAS_NO_MENU') throw new Error('请先给这一天安排菜谱。')
    if (statusCode === 401) throw new Error('登录已过期，请重新进入家庭图鉴。')
    if (statusCode === 403) throw new Error('当前身份没有权限操作这项安排或记忆。')
    if (statusCode === 404) throw new Error('服务暂不可用，或这条记录已不存在。')
    if (!statusCode) throw new Error('暂时连不上家庭服务，请稍后再试。')
    if (/[\u3400-\u9fff]/.test(message)) throw error
    throw new Error(`家庭服务暂时无法完成这项操作（${statusCode}）。`)
  }
}

function readDemoMemory() {
  const saved = Taro.getStorageSync(demoMemoryKey) as ReturnType<typeof demoMemoryFixture> | ''
  if (saved) return saved
  const fixture = demoMemoryFixture()
  Taro.setStorageSync(demoMemoryKey, fixture)
  return fixture
}

function hiddenKey(spaceId: string, actorId: string) {
  return `cooking-atlas-hidden-suggestions-${spaceId}-${actorId}`
}

function hiddenSuggestions(spaceId: string, actorId: string): string[] {
  return Taro.getStorageSync(hiddenKey(spaceId, actorId)) || []
}

const querySpace = (spaceId: string) => 'spaceId=' + encodeURIComponent(spaceId)

export async function loadFamilyMemory(spaceId: string, actorId: string): Promise<MemoryView> {
  checkSpace(spaceId)
  let brief: MemoryBrief
  let facts: FamilyFactInput[]
  if (isDemoMode()) {
    ({brief, facts} = compileDemoMemory(readDemoMemory()))
  } else {
    [brief, facts] = await Promise.all([
      weeklyRequest<MemoryBrief>('/api/memory/brief?' + querySpace(spaceId)),
      weeklyRequest<FamilyFactInput[]>('/api/memory/facts?' + querySpace(spaceId)),
    ])
    if (!Array.isArray(brief?.hardConstraints) || !Array.isArray(facts)) throw new Error('家庭记忆服务返回了无法读取的数据。')
  }
  return {brief, facts, pending: filterPending(brief, facts, hiddenSuggestions(spaceId, actorId))}
}

async function saveFact(input: FamilyFactInput, facts: FamilyFactInput[]) {
  const existing = facts.find(fact => memoryFactKey(fact) === memoryFactKey(input))
  if (existing?.confirmedByUser && existing.status !== 'retracted') return
  if (isDemoMode()) {
    const data = readDemoMemory()
    const now = new Date().toISOString()
    const id = stableFactId(input.spaceId, input.subject, input.predicate, input.object)
    const fact: FamilyFactInput = {...input, id, source: 'user', status: 'active',
      confirmedByUser: true, lastSeenAt: now, lastConfirmedAt: now}
    Taro.setStorageSync(demoMemoryKey, {...data, facts: [...data.facts.filter(item => item.id !== id), fact]})
  } else if (existing?.id) {
    await weeklyRequest('/api/memory/facts/' + encodeURIComponent(existing.id), 'PATCH',
      {spaceId: input.spaceId, action: 'confirm', confirmedByUser: true})
  } else {
    await weeklyRequest('/api/memory/facts', 'POST', {...input, confirmedByUser: true, source: 'user'})
  }
}

export async function resolveSuggestion(memory: MemoryView, actorId: string, pending: PendingConfirmation, confirm: boolean) {
  const {spaceId} = memory.brief
  checkSpace(spaceId)
  if (confirm) {
    await saveFact(suggestionFact(spaceId, pending), memory.facts)
  } else {
    const hidden = hiddenSuggestions(spaceId, actorId)
    Taro.setStorageSync(hiddenKey(spaceId, actorId), [...new Set([...hidden, ...pending.evidenceEventIds])])
  }
}

export async function removeMemoryFact(fact: FamilyFactInput) {
  checkSpace(fact.spaceId)
  if (!fact.id) throw new Error('找不到这条已保存的记忆。')
  if (!isDemoMode()) {
    await weeklyRequest('/api/memory/facts/' + encodeURIComponent(fact.id), 'PATCH', {spaceId: fact.spaceId, action: 'retract'})
    return
  }
  const data = readDemoMemory()
  const facts = data.facts.map(item => item.id === fact.id ? {...item, status: 'retracted' as const} : item)
  Taro.setStorageSync(demoMemoryKey, {...data, facts})
}

export async function saveMemorySetup(memory: MemoryView, setup: MemorySetup) {
  const {spaceId} = memory.brief
  checkSpace(spaceId)
  const {memberName, ingredient, servings, maxMinutes} = setup
  if (ingredient.trim()) {
    await saveFact({spaceId, subject: memberName.trim() ? `member:${memberName.trim()}` : 'family',
      predicate: 'avoid', object: ingredient.trim(), severity: 'strict'}, memory.facts)
  }
  await saveFact({spaceId, subject: 'family', predicate: 'time_budget', object: `工作日 ${maxMinutes} 分钟`}, memory.facts)
  await saveFact({spaceId, subject: 'family', predicate: 'portion', object: String(servings)}, memory.facts)
}

export function cookingMemoryEvents(log: CookingLog, recipeTitle?: string, hasLeftovers = false): NewFoodEvent[] {
  const base = {spaceId: log.spaceId, source: 'app' as const, occurredAt: log.cookedAt}
  const payload = {recipeId: log.recipeId, ...(recipeTitle && {recipeTitle}), cookingLogId: log.id}
  return [
    {...base, type: 'cook', payload},
    ...(log.rating ? [{...base, type: 'rating' as const, payload: {...payload, score: log.rating}}] : []),
    ...(hasLeftovers ? [{...base, type: 'leftover' as const, payload}] : []),
  ]
}

export async function appendCookingMemory(events: NewFoodEvent[], retry = false) {
  if (!events.length) return
  const {spaceId} = events[0]
  checkSpace(spaceId)
  const eventKey = (event: NewFoodEvent) => `${event.payload.cookingLogId}/${event.payload.recipeId}/${event.type}`
  if (isDemoMode()) {
    const data = readDemoMemory()
    const existing = new Set(data.events.map(event => event.id))
    const additions = events.map(event => ({...event, id: eventKey(event)})).filter(event => !existing.has(event.id))
    Taro.setStorageSync(demoMemoryKey, {...data, events: [...data.events, ...additions]})
  } else {
    const prior = retry ? await weeklyRequest<FoodEvent[]>('/api/memory/events?' + querySpace(spaceId) + '&limit=200') : []
    const existing = new Set(prior.map(eventKey))
    for (const event of events) {
      if (!existing.has(eventKey(event))) await weeklyRequest('/api/memory/events', 'POST', event)
    }
  }
}

function demoInput(weekStart: string, days: DayRequest[]): WeeklyPlanInput {
  const memory = readDemoMemory()
  const {brief} = compileDemoMemory(memory)
  const store = repository.getStore()
  const recipes = store.recipes ?? demoRecipes
  const confirmed = memory.facts.filter(fact => fact.confirmedByUser && fact.status !== 'retracted')
  const matches = (predicate: 'likes' | 'dislikes') => recipes.filter(recipe =>
    confirmed.some(fact => fact.predicate === predicate && [recipe.title, `菜谱:${recipe.id}`].includes(fact.object))).map(recipe => recipe.id)
  const cutoff = Date.parse(brief.generatedAt) - brief.recent.windowDays * 86_400_000
  const recentRecipeFrequency: Record<string, number> = {}
  for (const event of memory.events) {
    const id = event.payload.recipeId
    if (event.type === 'cook' && typeof id === 'string' && Date.parse(event.occurredAt) >= cutoff) {
      recentRecipeFrequency[id] = (recentRecipeFrequency[id] ?? 0) + 1
    }
  }
  return {
    spaceId: brief.spaceId, weekStart, days, recipes,
    profile: {
      defaultServings: brief.rhythm.defaultServings ?? demoFamilyProfile.defaultServings,
      restrictions: brief.hardConstraints.map(item => ({
        memberName: item.memberName ?? '', ingredient: item.ingredient, type: item.predicate, severity: item.severity,
      })),
      tastes: [...demoFamilyProfile.tastes, ...confirmed.filter(fact => fact.predicate === 'likes').map(fact => fact.object)],
    },
    favoriteRecipeIds: [...store.favoriteIds, ...matches('likes')], dislikedRecipeIds: matches('dislikes'),
    recentRecipeFrequency, leftoverRecipeIds: brief.recent.leftovers.map(item => item.recipeId),
    pantryNames: brief.pantry.map(item => item.name),
  }
}

function readDemoWeek(weekStart: string): DemoWeek | null {
  const saved = Taro.getStorageSync(weekKey(weekStart)) as DemoWeek | ''
  return saved || null
}

function withDemoConfirmations(plan: TableWeek): TableWeek {
  const saved = repository.getStore().weeklyMeals
  const days = plan.days.map((day): TableDay => {
    const meal = saved?.[dayKey(plan, day.date)]
    return meal ? {...day, status: 'locked', confirmedMealPlanId: meal.mealPlan.id} : day
  })
  const confirmed = days.some(day => day.confirmedMealPlanId) &&
    days.every(day => !day.enabled || !day.items.length || day.confirmedMealPlanId)
  return {...plan, days, status: confirmed ? 'confirmed' : 'draft',
    stats: {...plan.stats, lockedDays: days.filter(day => day.status === 'locked').length}}
}

function saveDemoWeek(plan: TableWeek, requests: DayRequest[], input: WeeklyPlanInput) {
  const versions = new Map(input.recipes.map(recipe => [recipe.id, recipe.version]))
  const days = plan.days.map(day => ({...day, recipeVersions: day.recipeVersions ??
    Object.fromEntries(day.items.map(item => [item.recipeId, versions.get(item.recipeId)]))}))
  const result = {...plan, days}
  Taro.setStorageSync(weekKey(plan.weekStart), {plan: result, requests})
  return withDemoConfirmations(result)
}

function readWeeklyResponse(plan: TableWeek, spaceId: string): TableWeek {
  if (plan?.spaceId !== spaceId || !Array.isArray(plan.days) || plan.days.length !== 7 || !Array.isArray(plan.shoppingPreview)) {
    throw new Error('周计划服务返回了无法读取的安排。')
  }
  return plan
}

export async function loadWeek(spaceId: string, weekStart: string): Promise<TableWeek | null> {
  checkSpace(spaceId)
  if (!isDemoMode()) {
    const plans = await weeklyRequest<TableWeek[]>(`/api/weekly?${querySpace(spaceId)}&weekStart=${weekStart}`)
    if (!Array.isArray(plans)) throw new Error('周计划服务返回了无法读取的安排。')
    return plans.length ? readWeeklyResponse(plans[0], spaceId) : null
  }
  const saved = readDemoWeek(weekStart)
  return saved ? withDemoConfirmations(saved.plan) : null
}

export async function createWeek(spaceId: string, weekStart: string, brief?: MemoryBrief | null): Promise<TableWeek> {
  checkSpace(spaceId)
  const days = weekCells(weekStart).map(({date}, index) => ({
    date, servings: brief?.rhythm.defaultServings,
    ...(index < 5 && {maxMinutes: weekdayMinutes(brief)}),
  }))
  if (!isDemoMode()) return readWeeklyResponse(await weeklyRequest('/api/weekly/plan', 'POST', {spaceId, weekStart, days}), spaceId)
  const existing = readDemoWeek(weekStart)
  if (existing) return withDemoConfirmations(existing.plan)
  const input = demoInput(weekStart, days)
  return saveDemoWeek(planWeek(input), days, input)
}

export async function changeWeekDay(plan: TableWeek, date: string, change?: DayChange): Promise<TableWeek> {
  checkSpace(plan.spaceId)
  const versioned = {spaceId: plan.spaceId, version: plan.version}
  const path = '/api/weekly/' + encodeURIComponent(plan.id)
  if (!isDemoMode()) {
    // A missing JSON field leaves the saved attendance intact. Null clears a previous selection.
    const clearsAttendance = change && 'presentMemberNames' in change && change.presentMemberNames === undefined &&
      plan.days.find(day => day.date === date)?.presentMemberNames !== undefined
    const result = change ? await weeklyRequest<TableWeek>(path, 'PATCH', {
      ...versioned, date, ...change, ...(clearsAttendance && {presentMemberNames: null}),
    })
      : await weeklyRequest<TableWeek>(path + '/replan', 'POST', {...versioned, affectedDates: [date]})
    return readWeeklyResponse(result, plan.spaceId)
  }
  const saved = readDemoWeek(plan.weekStart)
  if (!saved || saved.plan.version !== plan.version) throw new Error('这周安排已更新，请刷新后再试。')
  const previous = withDemoConfirmations(saved.plan)
  const day = previous.days.find(item => item.date === date)
  if (!day || day.confirmedMealPlanId) throw new Error('已确认的菜单保留原样。')
  const {locked, ...edit} = change ?? {}
  if (day.status === 'locked' && locked !== false) throw new Error('请先解锁这一天。')
  if (locked && !day.items.length) throw new Error('请先给这一天安排菜谱。')
  const requests = saved.requests.map(request => request.date === date ? {...request, ...edit} : request)
  const days = previous.days.map(item => item.date === date && locked !== undefined
    ? {...item, status: locked ? 'locked' as const : 'planned' as const} : item)
  const input = demoInput(plan.weekStart, requests)
  const next = replanWeek(input, {...previous, days}, locked ? [] : [date])
  const confirmed = new Map(previous.days.filter(item => item.confirmedMealPlanId).map(item => [item.date, item]))
  return saveDemoWeek({...next, days: next.days.map(item => confirmed.get(item.date) ?? item)}, requests, input)
}

export async function confirmWeekDay(plan: TableWeek, date: string) {
  checkSpace(plan.spaceId)
  if (!isDemoMode()) {
    const result = await weeklyRequest<{mealPlan: MealPlan; shoppingList: ShoppingList; weekly: TableWeek}>(
      `/api/weekly/${encodeURIComponent(plan.id)}/confirm-day`, 'POST', {spaceId: plan.spaceId, version: plan.version, date})
    const weekly = readWeeklyResponse(result?.weekly, plan.spaceId)
    const shopping = repository.useWeeklyMeal(plan.spaceId, result.mealPlan, result.shoppingList)
    return {weekly, shopping}
  }
  const saved = readDemoWeek(plan.weekStart)
  if (!saved || saved.plan.version !== plan.version) throw new Error('这周安排已更新，请刷新后再试。')
  const day = saved.plan.days.find(item => item.date === date)
  if (!day) throw new Error('找不到这一天的安排。')
  const key = dayKey(plan, date)
  const store = repository.getStore()
  if (!store.weeklyMeals?.[key] && day.items.some(item => {
    const recipe = store.recipes.find(recipe => recipe.id === item.recipeId)
    return !recipe || recipe.version !== day.recipeVersions?.[item.recipeId]
  })) throw new Error('图鉴里的菜谱已更新，请重新安排这一天。')
  const {brief} = compileDemoMemory(readDemoMemory())
  await repository.confirmPlan(dayConfirmation(day, brief.hardConstraints), {key, pantryNames: brief.pantry.map(item => item.name)})
  return {weekly: withDemoConfirmations(saved.plan), shopping: repository.getStore().shopping!}
}
