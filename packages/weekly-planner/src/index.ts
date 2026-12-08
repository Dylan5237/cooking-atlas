import {dishRole, mealConstraintViolation, recommendMeal, stapleKind} from '@cooking-atlas/meal-engine'
import type {MealConstraints} from '@cooking-atlas/meal-engine'
import type {MealPlanItem, Recipe, ShoppingItem} from '@cooking-atlas/shared'
import {buildShoppingList, FRIDGE_POSSIBLE_NOTE, isPlainCookingWater} from '@cooking-atlas/shopping-engine'

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

export type DayRequest = {
  date: string
  enabled?: boolean
  mealType?: 'lunch' | 'dinner'
  servings?: number
  presentMemberNames?: string[]
  maxMinutes?: number
  theme?: string
  lockedRecipeIds?: string[]
  requestedRecipeIds?: string[]
  note?: string
}

export type WeeklyPlanInput = {
  spaceId: string
  weekStart: string
  recipes: Recipe[]
  profile: {
    defaultServings: number
    restrictions: Array<{memberName: string; ingredient: string; type: 'allergy' | 'avoid'; severity?: 'mild' | 'strict'}>
    tastes?: string[]
  }
  favoriteRecipeIds?: string[]
  dislikedRecipeIds?: string[]
  recentRecipeIds?: string[]
  recentRecipeFrequency?: Record<string, number>
  leftoverRecipeIds?: string[]
  pantryNames?: string[]
  days: DayRequest[]
}

export type WeeklyDay = {
  date: string
  dayIndex: Weekday
  enabled: boolean
  status: 'planned' | 'locked' | 'skipped' | 'empty'
  mealType: 'lunch' | 'dinner'
  servings: number
  presentMemberNames?: string[]
  maxMinutes?: number
  theme?: string
  items: Array<{
    recipeId: string
    title: string
    role: ReturnType<typeof dishRole>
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

type DaySlot = {
  day: WeeklyDay
  candidates: Recipe[]
  requested: Recipe[]
}

const WEEKDAYS: Weekday[] = [0, 1, 2, 3, 4, 5, 6]
const DAY_MS = 86_400_000
const REPEAT_WINDOW = 3

const normalize = (name: string) => name.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
const unique = <T>(values: T[]) => [...new Set(values)]

function dietaryConstraints(
  familyRestrictions: WeeklyPlanInput['profile']['restrictions'],
  day: Pick<WeeklyDay, 'presentMemberNames' | 'theme'>,
): MealConstraints {
  const present = day.presentMemberNames && new Set(day.presentMemberNames.map(normalize))
  const restrictions = unique(familyRestrictions.filter(({memberName}) => {
    const member = normalize(memberName)
    return !present || !member || present.has(member)
  }).map(({ingredient}) => ingredient))
  const diet = normalize(day.theme ?? '')
  return {restrictions, vegetarian: /素食|素菜|vegetarian/.test(diet), vegan: /纯素|全素|vegan/.test(diet)}
}

function weeklyItem(recipe: Recipe, servings: number, reason: string): WeeklyDay['items'][number] {
  return {
    recipeId: recipe.id,
    title: recipe.title,
    role: dishRole(recipe),
    reason,
    servings,
    cookingMinutes: recipe.cookingMinutes,
    keyIngredients: unique(recipe.ingredients.map(ingredient => ingredient.name.trim()).filter(Boolean)),
  }
}

function checkSelections(
  ids: string[],
  recipes: Map<string, Recipe>,
  constraints: MealConstraints,
  label: string,
  warnings: string[],
): Recipe[] {
  return unique(ids).flatMap(id => {
    const recipe = recipes.get(id)
    const violation = recipe ? mealConstraintViolation(recipe, constraints) : `图鉴中找不到菜谱 ${id}。`
    if (violation) warnings.push(`${label}：${violation}`)
    return recipe && !violation ? [recipe] : []
  })
}

function preserveDay(
  day: WeeklyDay,
  recipes: Map<string, Recipe>,
  restrictions: WeeklyPlanInput['profile']['restrictions'],
): WeeklyDay {
  const constraints = dietaryConstraints(restrictions, day)
  const warnings: string[] = []
  const items = day.items.filter(item => {
    const recipe = recipes.get(item.recipeId)
    const violation = recipe
      ? mealConstraintViolation(recipe, constraints) ?? mealConstraintViolation({
        ...recipe, title: item.title,
        ingredients: item.keyIngredients.map(name => ({name, quantity: null, unit: ''})),
      }, constraints)
      : `图鉴中找不到菜谱 ${item.title}。`
    if (violation) warnings.push(`原菜谱已移除：${violation}`)
    return !violation
  })
  const emptied = warnings.length > 0 && items.length === 0
  if (emptied) warnings.push('原有菜谱已无法安排，请检查家庭限制和图鉴后重排这一天。')
  return {
    ...day,
    ...(day.presentMemberNames && {presentMemberNames: [...day.presentMemberNames]}),
    status: emptied ? 'empty' : day.status,
    items: items.map(item => ({...item, keyIngredients: [...item.keyIngredients]})),
    warnings: unique([...day.warnings, ...warnings]),
  }
}

function prepareDay(
  date: string,
  dayIndex: Weekday,
  request: DayRequest | undefined,
  input: WeeklyPlanInput,
  recipes: Map<string, Recipe>,
): DaySlot {
  const enabled = request?.enabled ?? true
  const day: WeeklyDay = {
    date, dayIndex, enabled,
    status: enabled ? 'empty' : 'skipped',
    mealType: request?.mealType ?? 'dinner',
    servings: Math.max(1, Math.min(20, Math.floor((request?.servings ?? input.profile.defaultServings) || 1))),
    presentMemberNames: request?.presentMemberNames?.slice(),
    maxMinutes: request?.maxMinutes ?? (dayIndex < 5 ? 30 : 60),
    theme: request?.theme,
    items: [],
    warnings: [],
    note: request?.note,
  }
  const slot: DaySlot = {day, candidates: [], requested: []}
  if (!enabled) return slot

  const diet = dietaryConstraints(input.profile.restrictions, day)
  const constraints = {...diet, maxMinutes: day.maxMinutes}
  const requested = checkSelections(request?.requestedRecipeIds ?? [], recipes, constraints, '家人点菜未纳入', day.warnings)
  if (request?.lockedRecipeIds?.length) {
    const locked = checkSelections(request.lockedRecipeIds, recipes, constraints, '锁定菜谱未纳入', day.warnings)
    day.items = locked.map(recipe => weeklyItem(recipe, day.servings, '用户已锁定'))
    if (locked.length) day.status = 'locked'
    else day.warnings.push('没有符合本餐限制的锁定菜谱，请重新选择。')
    for (const recipe of requested) {
      if (!locked.includes(recipe)) day.warnings.push(`家人点菜未纳入：本餐已锁定，未安排${recipe.title}。`)
    }
    return slot
  }

  slot.candidates = [...recipes.values()].filter(recipe => !mealConstraintViolation(recipe, constraints))
  slot.requested = requested
  if (slot.candidates.length) return slot
  if (!recipes.size) day.warnings.push('图鉴暂无菜谱，无法安排这一天。')
  else if ([...recipes.values()].some(recipe => !mealConstraintViolation(recipe, diet))) {
    day.warnings.push(`没有符合每道菜 ${day.maxMinutes} 分钟上限的可用菜谱，请调整时间或补充图鉴。`)
  } else {
    day.warnings.push('没有符合家庭过敏、忌口或本餐饮食要求的菜谱，请检查图鉴的完整食材记录。')
  }
  return slot
}

function isMainCourse(recipe: Recipe): boolean {
  const role = dishRole(recipe)
  return role === 'main' || role === 'veg' || (role === 'staple' && stapleKind(recipe) === 'meal')
}

function chooseLead(pool: Recipe[], requested: Recipe[], adjacentRoles: Set<WeeklyDay['items'][number]['role'] | undefined>): Recipe | undefined {
  const mains = pool.filter(isMainCourse)
  return requested.find(isMainCourse) ?? mains.find(recipe => !adjacentRoles.has(dishRole(recipe))) ??
    mains[0] ?? requested[0] ?? pool.find(recipe => !adjacentRoles.has(dishRole(recipe))) ?? pool[0]
}

function ingredientNames(names: string[]): Set<string> {
  return new Set(names.filter(name => !isPlainCookingWater(name)).map(normalize).filter(Boolean))
}

function themeScore(theme: string, recipe: Recipe, searchable: string): number {
  if (!theme) return 0
  if (/快手|quick/.test(theme)) return recipe.cookingMinutes <= 20 ? 6 : 0
  if (/慢炖|slow/.test(theme)) return /炖|煲|焖|stew/.test(searchable) ? 6 : 0
  if (/有鱼|鱼餐|fish/.test(theme)) {
    return recipe.ingredients.some(ingredient => /鱼|fish/i.test(ingredient.name) && !/鱼露|豉油|fish\s*sauce/i.test(ingredient.name)) ? 6 : 0
  }
  return searchable.includes(theme) ? 6 : 0
}

function fillsMenuGap(
  current: ReturnType<typeof recommendMeal>,
  alternative: ReturnType<typeof recommendMeal>,
): boolean {
  const selected = current.items.map(({recipe}) => recipe)
  const proposed = alternative.items.map(({recipe}) => recipe)
  const isMealStaple = (recipe: Recipe) => dishRole(recipe) === 'staple' && stapleKind(recipe) === 'meal'
  const hasMain = selected.some(isMainCourse)
  const proposedHasMain = proposed.some(isMainCourse)
  if (hasMain !== proposedHasMain) return proposedHasMain
  if (selected.some(isMealStaple) && !proposed.some(isMealStaple)) return false
  const coveredRoles = new Set(selected.map(dishRole)).size
  const proposedRoles = new Set(proposed.map(dishRole)).size
  return proposedRoles > coveredRoles || (proposedRoles === coveredRoles && proposed.length > selected.length)
}

function planDay(slot: DaySlot, timeline: DaySlot[], input: WeeklyPlanInput, recent: Map<string, number>): WeeklyDay {
  const {day, candidates, requested} = slot
  const index = day.dayIndex
  const earlier = timeline.slice(0, index).flatMap(({day}) => day.items)
  const used = new Set(earlier.map(item => item.recipeId))
  const otherDishes = timeline.map(({day: neighbor, requested, candidates}, i) => {
    if (i === index) return []
    // A later day with one compliant recipe needs it more than this day does.
    const reserved = i > index && candidates.length === 1 ? candidates : requested
    return [...neighbor.items.map(item => item.recipeId), ...reserved.map(recipe => recipe.id)]
  })
  const inWeek = new Set(otherDishes.flat())
  const nearby = new Set(otherDishes.slice(Math.max(0, index - REPEAT_WINDOW), index + REPEAT_WINDOW + 1).flat())
  const adjacentRoles = new Set([timeline[index - 1]?.day.items[0]?.role, timeline[index + 1]?.day.items[0]?.role])
  const roleCounts = {main: 0, veg: 0, soup: 0, staple: 0}
  for (const item of earlier) roleCounts[item.role]++
  const pantry = ingredientNames(input.pantryNames ?? [])
  const yesterday = ingredientNames(timeline[index - 1]?.day.items.flatMap(item => item.keyIngredients) ?? [])
  const weekIngredients = ingredientNames(earlier.flatMap(item => item.keyIngredients))
  const favorites = new Set(input.favoriteRecipeIds)
  const dislikes = new Set(input.dislikedRecipeIds)
  const leftovers = new Set(input.leftoverRecipeIds)
  const tastes = unique((input.profile.tastes ?? []).map(normalize).filter(Boolean))
  const theme = normalize(day.theme ?? '')
  const leftoverDay = /剩菜|leftover/i.test(`${day.theme ?? ''} ${day.note ?? ''}`)

  const ranked = candidates.map(recipe => {
    const names = recipe.ingredients.map(ingredient => ingredient.name)
    const searchable = normalize([recipe.title, recipe.category, recipe.description, ...names].join(' '))
    let score = themeScore(theme, recipe, searchable)
    if (favorites.has(recipe.id)) score += 5
    if (dislikes.has(recipe.id)) score -= 8
    score -= 4 * (recent.get(recipe.id) ?? 0)
    if (used.has(recipe.id)) score -= 5
    if (leftovers.has(recipe.id) && !used.has(recipe.id)) score += leftoverDay ? 20 : 8
    score += 4 * tastes.filter(taste => searchable.includes(taste)).length
    for (const name of ingredientNames(names)) {
      if (pantry.has(name)) score += 2
      if (yesterday.has(name)) score += 3
      if (weekIngredients.has(name)) score += 1
    }
    score -= Math.min(3, roleCounts[dishRole(recipe)])
    return {recipe, score}
  }).sort((a, b) => b.score - a.score || (a.recipe.id < b.recipe.id ? -1 : a.recipe.id > b.recipe.id ? 1 : 0))
    .map(({recipe}) => recipe)
  slot.candidates = ranked

  const requestedIds = new Set(requested.map(recipe => recipe.id))
  const unused = ranked.filter(recipe => !inWeek.has(recipe.id) || requestedIds.has(recipe.id))
  const longRepeats = ranked.filter(recipe => inWeek.has(recipe.id) && !nearby.has(recipe.id) && !requestedIds.has(recipe.id))
  const shortRepeats = ranked.filter(recipe => nearby.has(recipe.id) && !requestedIds.has(recipe.id))
  const constraints = {...dietaryConstraints(input.profile.restrictions, day), maxMinutes: day.maxMinutes}
  const select = (pool: Recipe[], excluded: Recipe[]) => {
    const lead = chooseLead(pool, requested, adjacentRoles)
    const mealStaple = lead && dishRole(lead) === 'staple' && stapleKind(lead) === 'meal' ? lead : undefined
    const singleDish = day.servings === 1 && !mealStaple ? lead : undefined
    const selection = recommendMeal({
      recipes: [...pool, ...excluded],
      servings: day.servings,
      mealType: day.mealType,
      // The weekly ranking already accounts for favorites. In relaxed pools the meal engine's
      // favorite bonus must leave unused dishes ahead of optional repeats of the same role.
      favoriteRecipeIds: pool === unused ? input.favoriteRecipeIds ?? [] : [],
      recentRecipeIds: unique([...recent.keys(), ...inWeek]),
      requestedRecipeIds: [...requestedIds, ...(singleDish ? [singleDish.id] : [])],
      stapleRecipeId: mealStaple?.id,
      excludedRecipeIds: excluded.map(recipe => recipe.id),
      restrictions: constraints.restrictions,
      constraints,
      allowNewSuggestions: false,
    })
    return {pool, mealStaple, singleDish, selection}
  }
  const outsideWindow = [...unused, ...longRepeats]
  let best = select(unused, [...longRepeats, ...shortRepeats])
  if (longRepeats.length) {
    const alternative = select(outsideWindow, shortRepeats)
    if (fillsMenuGap(best.selection, alternative.selection)) best = alternative
  }
  if (shortRepeats.length) {
    const alternative = select([...outsideWindow, ...shortRepeats], [])
    if (fillsMenuGap(best.selection, alternative.selection)) best = alternative
  }
  const {pool, mealStaple, singleDish, selection} = best
  const items = selection.items.map(({recipe, reason}) => {
    const explanation = requestedIds.has(recipe.id) ? '响应家人点菜'
      : leftovers.has(recipe.id) && !used.has(recipe.id) ? '优先安排已有剩菜'
        : recipe === singleDish ? '本餐主菜，兼顾全周搭配'
          : favorites.has(recipe.id) && dishRole(recipe) !== 'staple' ? '符合家庭偏好' : reason
    return weeklyItem(recipe, day.servings, explanation)
  })
  const selected = new Set(items.map(item => item.recipeId))
  const actualLead = mealStaple ?? chooseLead(pool.filter(recipe => selected.has(recipe.id)), requested, adjacentRoles)
  const leadIndex = items.findIndex(item => item.recipeId === actualLead?.id)
  if (leadIndex > 0) items.unshift(...items.splice(leadIndex, 1))

  return {...day, items, warnings: [...day.warnings, ...selection.warnings], status: 'planned'}
}

function isFixedDish(slot: DaySlot, recipeId: string): boolean {
  return !slot.candidates.length || slot.requested.some(recipe => recipe.id === recipeId)
}

function replaceAvoidableRepeats(timeline: DaySlot[], recipes: Map<string, Recipe>): void {
  type Position = {slot: DaySlot; itemIndex: number}
  const assigned = new Map<string, Position>()
  const repeats: Position[] = []
  const reserved = new Set(timeline.flatMap(slot => slot.day.items
    .filter(item => isFixedDish(slot, item.recipeId)).map(item => item.recipeId)))
  for (const slot of timeline) {
    slot.day.items.forEach(({recipeId}, itemIndex) => {
      if (isFixedDish(slot, recipeId)) return
      const position = {slot, itemIndex}
      if (reserved.has(recipeId) || assigned.has(recipeId)) repeats.push(position)
      else assigned.set(recipeId, position)
    })
  }

  // Move earlier suggestions to compliant alternatives of the same role when a later
  // date needs their recipe. A chain of replacements only takes effect if an unused dish ends it.
  function assign(position: Position, seen: Set<string>): boolean {
    const {slot, itemIndex} = position
    const item = slot.day.items[itemIndex]
    const kind = item.role === 'staple' ? stapleKind(recipes.get(item.recipeId)!) : undefined
    for (const recipe of slot.candidates) {
      if (reserved.has(recipe.id) || seen.has(recipe.id) || dishRole(recipe) !== item.role) continue
      if (kind && stapleKind(recipe) !== kind) continue
      if (slot.day.items.some((dish, i) => i !== itemIndex && dish.recipeId === recipe.id)) continue
      seen.add(recipe.id)
      const previous = assigned.get(recipe.id)
      if (previous && !assign(previous, seen)) continue
      assigned.set(recipe.id, position)
      if (recipe.id !== item.recipeId) {
        slot.day.items[itemIndex] = weeklyItem(recipe, item.servings, '兼顾全周搭配，避免菜谱重复')
      }
      return true
    }
    return false
  }

  for (const position of repeats) assign(position, new Set())
}

function warnAboutRepeats(timeline: DaySlot[]): void {
  const occurrences = new Map<string, Array<{dayIndex: Weekday; fixed: boolean}>>()
  for (const slot of timeline) {
    for (const item of slot.day.items) {
      const entries = occurrences.get(item.recipeId) ?? []
      entries.push({dayIndex: slot.day.dayIndex, fixed: isFixedDish(slot, item.recipeId)})
      occurrences.set(item.recipeId, entries)
    }
  }
  for (const slot of timeline) {
    if (!slot.candidates.length) continue
    const {dayIndex, items, warnings} = slot.day
    const requests: string[] = []
    const longerGaps: string[] = []
    const shorterGaps: string[] = []
    for (const item of items) {
      const overlaps = occurrences.get(item.recipeId)?.filter(other =>
        other.dayIndex < dayIndex || (other.dayIndex > dayIndex && other.fixed))
      if (!overlaps?.length) continue
      if (isFixedDish(slot, item.recipeId)) requests.push(item.title)
      else if (overlaps.some(other => Math.abs(other.dayIndex - dayIndex) <= REPEAT_WINDOW)) shorterGaps.push(item.title)
      else longerGaps.push(item.title)
    }
    if (requests.length) warnings.push(`为保留家人点菜，以下菜谱本周重复：${requests.join('、')}。`)
    if (longerGaps.length) warnings.push(`可用菜谱不足，以下菜谱本周重复（间隔超过 3 天）：${longerGaps.join('、')}。`)
    if (shorterGaps.length) warnings.push(`可用菜谱不足，以下菜谱在 3 天内重复：${shorterGaps.join('、')}。`)
  }
}

function fixedDayRepeatWarnings(timeline: DaySlot[]): string[] {
  const fixedDishes = new Set<string>()
  return timeline.filter(slot => !slot.candidates.length).flatMap(({day}) => {
    const repeated = day.items.filter(item => fixedDishes.has(item.recipeId))
    for (const item of day.items) fixedDishes.add(item.recipeId)
    return repeated.length
      ? [`${day.date} 为保留固定日菜单，以下菜谱本周重复：${repeated.map(item => item.title).join('、')}。`]
      : []
  })
}

function shoppingPreview(input: WeeklyPlanInput, recipes: Map<string, Recipe>, days: WeeklyDay[], id: string): ShoppingItem[] {
  const items: MealPlanItem[] = days.flatMap(day => day.items.map(item => {
    const recipe = recipes.get(item.recipeId)!
    return {
      recipeId: item.recipeId, recipeTitle: item.title, source: 'library',
      servings: recipe.servings, plannedServings: item.servings, snapshotIngredients: recipe.ingredients,
    }
  }))
  if (!items.length) return []
  const list = buildShoppingList({
    id, spaceId: input.spaceId, title: '本周安排', mealType: 'dinner',
    servings: input.profile.defaultServings, status: 'draft', items, createdAt: input.weekStart,
  }, {fridgeItems: input.pantryNames})
  return list.items.map((item, i) => ({
    ...item, id: `preview-${i + 1}`,
    note: item.note === FRIDGE_POSSIBLE_NOTE ? '家里可能有 · 请核对' : item.note,
  }))
}

function buildWeek(input: WeeklyPlanInput, previous?: WeeklyPlan, affectedDates: string[] = []): WeeklyPlan {
  const start = new Date(`${input.weekStart}T00:00:00Z`)
  const validStart = start.getUTCDay() === 1 && start.toISOString().slice(0, 10) === input.weekStart
  const dates = validStart ? WEEKDAYS.map(i => new Date(start.getTime() + i * DAY_MS).toISOString().slice(0, 10)) : []
  const recipes = new Map(input.recipes.map(recipe => [recipe.id, recipe]))
  const requests = new Map(input.days.map(request => [request.date, request]))
  const recent = new Map((input.recentRecipeIds ?? []).map(id => [id, 1]))
  for (const [id, count] of Object.entries(input.recentRecipeFrequency ?? {})) {
    if (Number.isSafeInteger(count) && count > 0) recent.set(id, count)
  }
  const oldDays = new Map(previous?.days.map(day => [day.date, day]))
  const affected = new Set(affectedDates)
  const timeline = dates.map((date, i): DaySlot => {
    const oldDay = oldDays.get(date)
    if (oldDay && (oldDay.status === 'locked' || !affected.has(date))) {
      return {day: preserveDay(oldDay, recipes, input.profile.restrictions), candidates: [], requested: []}
    }
    return prepareDay(date, WEEKDAYS[i], requests.get(date), input, recipes)
  })
  for (const slot of timeline) {
    if (slot.candidates.length) slot.day = planDay(slot, timeline, input, recent)
  }
  replaceAvoidableRepeats(timeline, recipes)
  warnAboutRepeats(timeline)
  const id = previous?.id ?? `week_${input.spaceId}_${input.weekStart}`
  const days = timeline.map(slot => slot.day)
  const items = days.flatMap(day => day.items)
  const warnings = days.flatMap(day => day.warnings.map(warning => `${day.date} ${warning}`))
  return {
    id,
    spaceId: input.spaceId,
    weekStart: input.weekStart,
    status: previous?.status ?? 'draft',
    days,
    shoppingPreview: shoppingPreview(input, recipes, days, id),
    warnings: validStart ? [...warnings, ...fixedDayRepeatWarnings(timeline)]
      : ['周起始日期无效，请填写 YYYY-MM-DD 格式的周一日期。'],
    stats: {
      plannedDays: days.filter(day => day.items.length).length,
      skippedDays: days.filter(day => day.status === 'skipped').length,
      lockedDays: days.filter(day => day.status === 'locked').length,
      uniqueRecipeCount: new Set(items.map(item => item.recipeId)).size,
      estimatedCookMinutes: items.reduce((minutes, item) => minutes + item.cookingMinutes, 0),
    },
    version: previous ? previous.version + 1 : 1,
  }
}

export function planWeek(input: WeeklyPlanInput): WeeklyPlan {
  return buildWeek(input)
}

export function replanWeek(input: WeeklyPlanInput, previous: WeeklyPlan, affectedDates: string[]): WeeklyPlan {
  if (previous.spaceId !== input.spaceId || previous.weekStart !== input.weekStart) return planWeek(input)
  return buildWeek(input, previous, affectedDates)
}
