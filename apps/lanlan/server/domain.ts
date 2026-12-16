import { randomUUID } from 'node:crypto'
import type {
  Dish,
  DishInput,
  Ingredient,
  Meal,
  Memory,
  Person,
  Restaurant,
  ShoppingItem,
} from '../contract'
import {
  buildShoppingList,
  formatShoppingQuantity,
  isPlainCookingWater,
} from '@cooking-atlas/shopping-engine'
import { dishEnergy } from '../shared/energy'
import { completionDate } from './meal-date'

type ErrorStatus = 400 | 403 | 404 | 409
type Obj = Record<string, unknown>
type ShoppingRecord = ShoppingItem & {
  unit?: string
  quantity?: number | null
  uncertain?: boolean
  note?: string
  unknownCount?: number
}
type FreshShoppingItem = ShoppingRecord & { unit: string; quantity: number | null; uncertain: boolean }

const MEAL_SLOTS = new Set(['lunch', 'dinner'])
const SHOPPING_STATUSES = new Set(['needed', 'have', 'purchased'])
const ACTIVE_MEAL_STATUSES = new Set<Meal['status']>(['requested', 'accepted', 'confirmed'])
const ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/
const PHOTO_PATTERN = /^[A-Za-z0-9._-]{1,128}$/
const TWO_PEOPLE = 2
const PLACEHOLDER_UNITS = ['待补充', '少许', '适量', '少量', '若干', '待定', '未知']
const PLACEHOLDER_UNIT_SET = new Set(PLACEHOLDER_UNITS)
const UNIT_ALIAS_GROUPS: string[][] = [
  ['g', '克'],
  ['公斤', 'kg', '千克'],
]

const DISH_FIELDS = [
  'title', 'category', 'photo', 'description', 'minutes', 'servings',
  'manualKcal', 'ingredients', 'steps', 'signature',
] as const
const INGREDIENT_FIELDS = ['name', 'quantity', 'unit', 'note'] as const

function fail(statusCode: ErrorStatus, code: string, message: string): never {
  throw Object.assign(new Error(message), { statusCode, code })
}

function uid(): string {
  return randomUUID()
}

function requirePlainObject(value: unknown, label: string): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(400, 'INVALID_INPUT', `${label}格式不正确`)
  }
  return value as Obj
}

function asObject(value: unknown, allowed: readonly string[], label: string): Obj {
  const raw = requirePlainObject(value, label)
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) {
      fail(400, 'UNKNOWN_FIELD', `${label}包含无法识别的字段：${key}`)
    }
  }
  return raw
}

function hasOwn(raw: Obj, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(raw, key)
}

function hasValue(raw: Obj, key: string): boolean {
  return hasOwn(raw, key) && raw[key] !== undefined
}

function readString(
  value: unknown,
  label: string,
  min = 1,
  max = 200,
): string {
  if (typeof value !== 'string') fail(400, 'INVALID_INPUT', `${label}必须为文本`)
  const text = value.trim()
  if (text.length < min) fail(400, 'INVALID_INPUT', min === 1 ? `${label}不能为空` : `${label}至少需要 ${min} 个字符`)
  if (text.length > max) fail(400, 'INVALID_INPUT', `${label}不能超过 ${max} 个字符`)
  return text
}

function readOptionalString(
  value: unknown,
  label: string,
  max = 500,
  fallback = '',
): string {
  if (value === undefined) return fallback
  if (typeof value !== 'string') fail(400, 'INVALID_INPUT', `${label}必须为文本`)
  const text = value.trim()
  if (text.length > max) fail(400, 'INVALID_INPUT', `${label}不能超过 ${max} 个字符`)
  return text
}

function readBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') fail(400, 'INVALID_INPUT', `${label}必须为布尔值`)
  return value
}

function readVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    fail(400, 'INVALID_INPUT', '版本号不正确')
  }
  return value
}

function readId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    fail(400, 'INVALID_INPUT', `${label}不正确`)
  }
  return value
}

function readArray(value: unknown, label: string, max: number): unknown[] {
  if (!Array.isArray(value)) fail(400, 'INVALID_INPUT', `${label}必须为数组`)
  if (value.length > max) fail(400, 'INVALID_INPUT', `${label}最多 ${max} 项`)
  return value
}

function readStringArray(
  value: unknown,
  label: string,
  options: { maxItems: number; maxLength: number; allowEmpty?: boolean },
): string[] {
  const list = readArray(value, label, options.maxItems)
  return list.map((entry, index) => {
    if (typeof entry !== 'string') fail(400, 'INVALID_INPUT', `${label}第 ${index + 1} 项必须为文本`)
    const text = entry.trim()
    if (!options.allowEmpty && !text) fail(400, 'INVALID_INPUT', `${label}第 ${index + 1} 项不能为空`)
    if (text.length > options.maxLength) fail(400, 'INVALID_INPUT', `${label}第 ${index + 1} 项不能超过 ${options.maxLength} 个字符`)
    return text
  })
}

function readNullablePhoto(
  value: unknown,
  label: string,
  ownsPhoto: (id: string) => boolean,
): string | null {
  if (value === undefined) fail(400, 'INVALID_INPUT', `${label}不能为空`)
  if (value === null) return null
  if (typeof value !== 'string' || !PHOTO_PATTERN.test(value)) {
    fail(400, 'INVALID_INPUT', `${label}格式不正确`)
  }
  if (!ownsPhoto(value)) {
    fail(400, 'INVALID_PHOTO', `${label}不存在或不属于当前餐厅`)
  }
  return value
}

function parseChinaDate(value: unknown): string {
  if (typeof value !== 'string') fail(400, 'INVALID_INPUT', '用餐日期必须为 YYYY-MM-DD')
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) fail(400, 'INVALID_INPUT', '用餐日期必须为真实有效的 YYYY-MM-DD')
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1 || month < 1 || month > 12 || day < 1) {
    fail(400, 'INVALID_INPUT', '用餐日期不存在')
  }
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
  if (day > days) fail(400, 'INVALID_INPUT', '用餐日期不存在')
  return value
}

function resolveMember(store: Restaurant, actor: Person): Person {
  if (!actor || typeof actor.id !== 'string') {
    fail(403, 'FORBIDDEN', '当前成员不属于当前餐厅')
  }
  const member = store.members.find(item => item.id === actor.id)
  if (!member) fail(403, 'FORBIDDEN', '当前成员不属于当前餐厅')
  return member
}

function requireChef(member: Person): void {
  if (member.role !== 'chef') fail(403, 'FORBIDDEN', '仅主厨可以执行此操作')
}

function requireVersion(entity: { version: number }, version: number): void {
  if (entity.version !== version) {
    fail(409, 'VERSION_CONFLICT', '数据已变动，请刷新后重试')
  }
}

function findDish(store: Restaurant, id: string): Dish {
  const dish = store.dishes.find(item => item.id === id)
  if (!dish) fail(404, 'NOT_FOUND', '菜品不存在')
  return dish
}

function findMeal(store: Restaurant, id: string): Meal {
  const meal = store.meals.find(item => item.id === id)
  if (!meal) fail(404, 'NOT_FOUND', '餐期安排不存在')
  return meal
}

function readUniqueDishIds(value: unknown, label: string): string[] {
  const raw = readArray(value, label, 30)
  if (raw.length === 0) fail(400, 'INVALID_INPUT', '至少需要选择一道菜')
  const seen = new Set<string>()
  const ids: string[] = []
  for (const entry of raw) {
    const id = readId(entry, '菜品 ID')
    if (seen.has(id)) fail(400, 'DUPLICATE_DISH', '同一道菜不能重复选择')
    seen.add(id)
    ids.push(id)
  }
  return ids
}

function requireActiveDishes(store: Restaurant, ids: string[]): Dish[] {
  return ids.map(id => {
    const dish = findDish(store, id)
    if (dish.archived) fail(409, 'DISH_ARCHIVED', `菜品「${dish.title}」已归档，不能使用`)
    return dish
  })
}

function normalizeIngredient(value: unknown, index: number): Ingredient {
  const raw = asObject(value, INGREDIENT_FIELDS, `第 ${index + 1} 项食材`)
  const name = readString(raw.name, `第 ${index + 1} 项食材名称`, 1, 40)
  if (!hasOwn(raw, 'quantity') || raw.quantity === undefined) {
    fail(400, 'INVALID_INPUT', `第 ${index + 1} 项食材用量必须为数字或 null`)
  }
  let quantity: number | null
  if (raw.quantity === null) {
    quantity = null
  } else {
    if (typeof raw.quantity !== 'number' || !Number.isFinite(raw.quantity) || raw.quantity <= 0 || raw.quantity > 100000) {
      fail(400, 'INVALID_INPUT', `第 ${index + 1} 项食材用量必须为大于 0 的数字或 null`)
    }
    quantity = raw.quantity
  }
  const unit = readString(raw.unit, `第 ${index + 1} 项食材单位`, 1, 20)
  const ingredient: Ingredient = { name, quantity, unit }
  if (raw.note !== undefined) {
    if (typeof raw.note !== 'string') fail(400, 'INVALID_INPUT', `第 ${index + 1} 项食材备注必须为文本`)
    const note = raw.note.trim()
    if (note.length > 80) fail(400, 'INVALID_INPUT', `第 ${index + 1} 项食材备注不能超过 80 个字符`)
    if (note) ingredient.note = note
  }
  return ingredient
}

function normalizeDishInput(
  value: unknown,
  ownsPhoto: (id: string) => boolean,
): Partial<Required<DishInput>> & { title: string } {
  const raw = asObject(value, DISH_FIELDS, '菜品')
  const input: Partial<Required<DishInput>> & { title: string } = {
    title: readString(raw.title, '菜名', 1, 60),
  }
  if (hasValue(raw, 'category')) {
    input.category = readOptionalString(raw.category, '菜品分类', 30)
  }
  if (hasValue(raw, 'photo')) {
    input.photo = readNullablePhoto(raw.photo, '菜品图片', ownsPhoto)
  }
  if (hasValue(raw, 'description')) {
    input.description = readOptionalString(raw.description, '菜品描述', 1000)
  }
  if (hasValue(raw, 'minutes')) {
    if (raw.minutes === null) {
      input.minutes = null
    } else {
      if (typeof raw.minutes !== 'number' || !Number.isInteger(raw.minutes) || raw.minutes < 1 || raw.minutes > 1440) {
        fail(400, 'INVALID_INPUT', '制作分钟数必须为 1–1440 的整数或 null')
      }
      input.minutes = raw.minutes
    }
  }
  if (hasValue(raw, 'servings')) {
    if (typeof raw.servings !== 'number' || !Number.isInteger(raw.servings) || raw.servings < 1 || raw.servings > 50) {
      fail(400, 'INVALID_INPUT', '菜品份数必须为 1–50 的整数')
    }
    input.servings = raw.servings
  }
  if (hasValue(raw, 'manualKcal')) {
    if (raw.manualKcal === null) {
      input.manualKcal = null
    } else {
      if (typeof raw.manualKcal !== 'number' || !Number.isFinite(raw.manualKcal) || raw.manualKcal < 0 || raw.manualKcal > 100000) {
        fail(400, 'INVALID_INPUT', '手填热量必须为 0–100000 的千卡数或 null')
      }
      input.manualKcal = raw.manualKcal
    }
  }
  if (hasValue(raw, 'ingredients')) {
    input.ingredients = readArray(raw.ingredients, '食材列表', 100).map((item, index) => normalizeIngredient(item, index))
  }
  if (hasValue(raw, 'steps')) {
    input.steps = readArray(raw.steps, '步骤列表', 50).map((step, index) => {
      if (typeof step !== 'string') fail(400, 'INVALID_INPUT', `第 ${index + 1} 步必须为文本`)
      const text = step.trim()
      if (!text) fail(400, 'INVALID_INPUT', `第 ${index + 1} 步不能为空`)
      if (text.length > 500) fail(400, 'INVALID_INPUT', `第 ${index + 1} 步不能超过 500 个字符`)
      return text
    })
  }
  if (hasValue(raw, 'signature')) {
    input.signature = readBoolean(raw.signature, '招牌标记')
  }
  return input
}

function completeDishInput(input: Partial<Required<DishInput>> & { title: string }): Required<DishInput> {
  return {
    title: input.title,
    category: input.category ?? '',
    photo: input.photo ?? null,
    description: input.description ?? '',
    minutes: input.minutes ?? null,
    servings: input.servings ?? 2,
    manualKcal: input.manualKcal ?? null,
    ingredients: input.ingredients ?? [],
    steps: input.steps ?? [],
    signature: input.signature ?? false,
  }
}

function engineKey(name: string, unit: string): string {
  return `${name.trim().toLowerCase()}|${(unit || '适量').trim().toLowerCase()}`
}

function formatItemDisplay(quantity: number | null, unit: string, uncertain: boolean): string {
  if (quantity === null) return unit === '适量' ? '适量' : '用量待核对'
  const text = formatShoppingQuantity(quantity, unit)
  return uncertain ? `至少 ${text} · 另有用量待核对` : text
}

function normalizeUnit(unit: string): string {
  return unit.trim().toLowerCase()
}

function aliasGroupForUnit(unit: string): string[] | undefined {
  const normalized = normalizeUnit(unit)
  return UNIT_ALIAS_GROUPS.find(group => group.includes(normalized))
}

function canonicalMatchUnit(unit: string): string {
  const normalized = normalizeUnit(unit)
  return aliasGroupForUnit(unit)?.[0] ?? normalized
}

function isPlaceholderUnit(unit: string): boolean {
  return PLACEHOLDER_UNIT_SET.has(unit.trim())
}

type RawShoppingGroup = {
  name: string
  unit: string
  quantity: number | null
  dishIds: string[]
  notes: string[]
  unknownCount: number
  placeholder: boolean
  order: number
}

type ShoppingGroup = {
  name: string
  unit: string
  quantity: number | null
  dishIds: string[]
  note?: string
  unknownCount: number
  order: number
}

function combineShoppingGroups(groups: RawShoppingGroup[], unit: string): ShoppingGroup {
  const ordered = [...groups].sort((a, b) => a.order - b.order)
  const quantities = ordered.flatMap(group => group.quantity === null ? [] : [group.quantity])
  const dishIds: string[] = []
  for (const group of ordered) {
    for (const id of group.dishIds) {
      if (!dishIds.includes(id)) dishIds.push(id)
    }
  }
  const notes = [...new Set(ordered.flatMap(group => group.notes))].sort()
  const combined: ShoppingGroup = {
    name: ordered[0].name,
    unit,
    quantity: quantities.length ? quantities.reduce((sum, value) => sum + value, 0) : null,
    dishIds,
    unknownCount: ordered.reduce((sum, group) => sum + group.unknownCount, 0),
    order: ordered[0].order,
  }
  if (notes.length) combined.note = notes[0]
  return combined
}

function pickMergedUnit(groups: RawShoppingGroup[]): string {
  if (groups.length === 1) return groups[0].unit
  const aliasGroup = aliasGroupForUnit(groups[0].unit)
  if (aliasGroup) {
    const present = new Set(groups.map(group => normalizeUnit(group.unit)))
    const alias = aliasGroup.find(unit => present.has(unit))
    if (alias) return alias
  }
  return groups[0].unit
}

function pickPlaceholderUnit(groups: RawShoppingGroup[]): string {
  if (groups.length === 1) return groups[0].unit
  const present = new Set(groups.map(group => normalizeUnit(group.unit)))
  return PLACEHOLDER_UNITS.find(unit => present.has(unit)) ?? groups[0].unit
}

function generateShoppingItems(
  store: Restaurant,
  meal: Meal,
  dishes: Dish[],
  now: string,
): FreshShoppingItem[] {
  const unknownCounts = new Map<string, number>()
  for (const dish of dishes) {
    for (const ing of dish.ingredients) {
      if (ing.quantity === null && !isPlainCookingWater(ing.name)) {
        const key = engineKey(ing.name, ing.unit)
        unknownCounts.set(key, (unknownCounts.get(key) ?? 0) + 1)
      }
    }
  }
  const list = buildShoppingList({
    id: meal.id,
    spaceId: store.id,
    title: `${meal.date} ${meal.slot === 'lunch' ? '午餐' : '晚餐'}`,
    mealType: meal.slot,
    servings: TWO_PEOPLE,
    status: 'confirmed',
    items: dishes.map(dish => ({
      recipeId: dish.id,
      recipeTitle: dish.title,
      servings: dish.servings,
      plannedServings: TWO_PEOPLE,
      source: 'library' as const,
      snapshotIngredients: dish.ingredients,
    })),
    createdAt: meal.createdAt,
    confirmedAt: now,
  }, { pantryItems: store.pantry })

  const rawItems: RawShoppingGroup[] = list.items.map((item, index) => ({
    name: item.name,
    unit: item.unit,
    quantity: item.quantity,
    dishIds: [...item.sourceRecipeIds],
    notes: item.note ? [item.note] : [],
    unknownCount: unknownCounts.get(engineKey(item.name, item.unit)) ?? 0,
    placeholder: item.quantity === null && isPlaceholderUnit(item.unit),
    order: index,
  }))
  const buckets = new Map<string, RawShoppingGroup[]>()
  for (const raw of rawItems) {
    const key = normalizeItemKey(raw.name)
    const bucket = buckets.get(key)
    if (bucket) bucket.push(raw)
    else buckets.set(key, [raw])
  }

  const results: (ShoppingGroup & { displayQuantity: string; uncertain: boolean })[] = []
  const pushGroup = (group: ShoppingGroup, displayQuantity: string, uncertain: boolean) => {
    results.push({ ...group, displayQuantity, uncertain })
  }
  for (const bucket of buckets.values()) {
    const explicit = bucket.filter(raw => !raw.placeholder)
    const placeholders = bucket.filter(raw => raw.placeholder)
    const explicitBuckets = new Map<string, RawShoppingGroup[]>()
    for (const raw of explicit) {
      const aliasGroup = aliasGroupForUnit(raw.unit)
      const unitKey = aliasGroup ? `alias:${aliasGroup[0]}` : `unit:${normalizeUnit(raw.unit)}`
      const existing = explicitBuckets.get(unitKey)
      if (existing) existing.push(raw)
      else explicitBuckets.set(unitKey, [raw])
    }
    const explicitGroups = [...explicitBuckets.values()].map(entries => {
      const unit = pickMergedUnit(entries)
      return { group: combineShoppingGroups(entries, unit), raw: entries }
    })

    if (explicitGroups.length === 1 && placeholders.length > 0) {
      const target = explicitGroups[0]
      const group = combineShoppingGroups([...target.raw, ...placeholders], target.group.unit)
      pushGroup(group, formatItemDisplay(group.quantity, group.unit, true), true)
      continue
    }
    for (const entry of explicitGroups) {
      const group = entry.group
      const uncertain = group.unknownCount > 0
      pushGroup(group, formatItemDisplay(group.quantity, group.unit, uncertain), uncertain)
    }
    if (placeholders.length > 0) {
      const unit = pickPlaceholderUnit(placeholders)
      const group = combineShoppingGroups(placeholders, unit)
      group.quantity = null
      const distinctUnits = new Set(placeholders.map(raw => normalizeUnit(raw.unit))).size
      pushGroup(group, distinctUnits > 1 ? '用量待核对' : formatItemDisplay(null, unit, true), true)
    }
  }
  results.sort((a, b) => a.order - b.order)
  const dishOrder = new Map(dishes.map((dish, index) => [dish.id, index]))
  return results.map(group => {
    const generated: FreshShoppingItem = {
      id: uid(),
      name: group.name,
      displayQuantity: group.displayQuantity,
      status: 'needed',
      dishIds: [...group.dishIds].sort((a, b) => (dishOrder.get(a) ?? 0) - (dishOrder.get(b) ?? 0)),
      unit: group.unit,
      quantity: group.quantity,
      uncertain: group.uncertain,
    }
    if (group.unknownCount > 0) generated.unknownCount = group.unknownCount
    if (group.note) generated.note = group.note
    return generated
  })
}

function normalizeItemKey(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '')
}

function shoppingMatchKey(item: Pick<ShoppingRecord, 'name' | 'unit'>): string {
  return `${normalizeItemKey(item.name)}|${normalizeItemKey(canonicalMatchUnit(item.unit ?? ''))}`
}

function needsReview(prev: ShoppingRecord, fresh: FreshShoppingItem): boolean {
  if (prev.quantity === undefined) return prev.displayQuantity !== fresh.displayQuantity
  const freshUnknown = fresh.unknownCount ?? (fresh.uncertain ? 1 : 0)
  const unknownIncreased = prev.unknownCount !== undefined && freshUnknown > prev.unknownCount
  if (prev.quantity === null) {
    return fresh.quantity !== null
      || Boolean(fresh.uncertain) !== Boolean(prev.uncertain)
      || unknownIncreased
  }
  if (fresh.quantity === null) return true
  if (fresh.uncertain && !prev.uncertain) return true
  if (unknownIncreased) return true
  return fresh.quantity > prev.quantity
}

function reviewDisplay(fresh: FreshShoppingItem, prev: ShoppingRecord): string {
  if (fresh.displayQuantity.includes('待核对')) return fresh.displayQuantity
  const increased = typeof prev.quantity === 'number'
    && typeof fresh.quantity === 'number'
    && fresh.quantity > prev.quantity
  return `${fresh.displayQuantity} · ${increased ? '用量增加' : '用量有变'}，待核对`
}

function reuseShoppingItem(prev: ShoppingRecord, fresh: FreshShoppingItem, review: boolean): FreshShoppingItem {
  const next: FreshShoppingItem = {
    ...prev,
    name: fresh.name,
    displayQuantity: review ? reviewDisplay(fresh, prev) : fresh.displayQuantity,
    status: review ? 'needed' : prev.status,
    dishIds: fresh.dishIds,
    unit: fresh.unit,
    quantity: fresh.quantity,
    uncertain: fresh.uncertain,
  }
  const note = prev.note ?? fresh.note
  if (note) next.note = note
  else delete next.note
  if (fresh.unknownCount !== undefined) next.unknownCount = fresh.unknownCount
  else delete next.unknownCount
  return next
}

/** 已确认餐换菜：按名称与单位元数据匹配并差量更新，保留未增量项的采购状态与手添项 */
function reconcileShopping(previous: ShoppingRecord[], fresh: FreshShoppingItem[]): ShoppingRecord[] {
  const buckets = new Map<string, ShoppingRecord[]>()
  const legacyBuckets = new Map<string, ShoppingRecord[]>()
  const manualBuckets = new Map<string, ShoppingRecord[]>()
  const consumedManual = new Set<string>()
  for (const item of previous) {
    if (item.dishIds.length === 0) {
      const key = normalizeItemKey(item.name)
      const bucket = manualBuckets.get(key)
      if (bucket) bucket.push(item)
      else manualBuckets.set(key, [item])
      continue
    }
    const key = item.unit ? shoppingMatchKey(item) : normalizeItemKey(item.name)
    const target = item.unit ? buckets : legacyBuckets
    const bucket = target.get(key)
    if (bucket) bucket.push(item)
    else target.set(key, [item])
  }

  const takeManual = (key: string): ShoppingRecord | undefined => {
    const item = manualBuckets.get(key)?.shift()
    if (item) consumedManual.add(item.id)
    return item
  }
  const takeGenerated = (item: FreshShoppingItem): ShoppingRecord | undefined => {
    const exact = buckets.get(shoppingMatchKey(item))?.shift()
    if (exact) return exact
    return legacyBuckets.get(normalizeItemKey(item.name))?.shift()
  }

  const generated = fresh.map(item => {
    const manual = takeManual(normalizeItemKey(item.name))
    const reusable = takeGenerated(item)
    if (reusable) return reuseShoppingItem(reusable, item, needsReview(reusable, item))
    if (manual) return reuseShoppingItem(manual, item, manual.status !== 'needed')
    return item
  })
  const remainingManual = previous.filter(item =>
    item.dishIds.length === 0 && !consumedManual.has(item.id))
  return [...generated, ...remainingManual]
}

function sameIngredients(a: Ingredient[], b: Ingredient[]): boolean {
  return a.length === b.length && a.every((item, index) => {
    const other = b[index]
    return item.name === other.name
      && item.quantity === other.quantity
      && item.unit === other.unit
      && (item.note ?? '') === (other.note ?? '')
  })
}

function changesCookContent(dish: Dish, input: Partial<Required<DishInput>> & { title: string }): boolean {
  if (input.servings !== undefined && input.servings !== dish.servings) return true
  if (input.minutes !== undefined && input.minutes !== dish.minutes) return true
  if (input.steps !== undefined) {
    if (input.steps.length !== dish.steps.length || input.steps.some((step, index) => step !== dish.steps[index])) {
      return true
    }
  }
  if (input.ingredients !== undefined && !sameIngredients(input.ingredients, dish.ingredients)) return true
  return false
}

function copyCookSnapshot(dish: Dish): NonNullable<Meal['snapshots'][number]['cook']> {
  return {
    servings: dish.servings,
    minutes: dish.minutes,
    ingredients: dish.ingredients.map(item => ({ ...item })),
    steps: [...dish.steps],
  }
}

function stripCookSnapshots(meal: Meal): void {
  for (const snapshot of meal.snapshots) {
    if (snapshot.cook !== undefined) delete snapshot.cook
  }
}

function buildSnapshots(dishes: Dish[]): Meal['snapshots'] {
  return dishes.map(dish => ({
    id: dish.id,
    title: dish.title,
    photo: dish.photo,
    energy: dishEnergy(dish, TWO_PEOPLE),
  }))
}

function touchesDish(meal: Meal, dishId: string): boolean {
  return meal.dishIds.includes(dishId)
}

export function applyCommand(
  store: Restaurant,
  actor: Person,
  input: unknown,
  ownsPhoto: (id: string) => boolean,
): void {
  const rawInput = requirePlainObject(input, '命令')
  const type = rawInput.type
  if (typeof type !== 'string' || !type) fail(400, 'INVALID_INPUT', '缺少命令类型')

  const member = resolveMember(store, actor)
  const now = new Date().toISOString()

  switch (type) {
    case 'invite': {
      fail(400, 'UNSUPPORTED_COMMAND', '邀请命令由服务端单独处理')
      break
    }

    case 'profile': {
      const cmd = asObject(rawInput, ['type', 'name', 'avatar'], '个人资料命令')
      const name = readString(cmd.name, '昵称', 1, 30)
      if (!hasOwn(cmd, 'avatar')) fail(400, 'INVALID_INPUT', '头像不能为空')
      const avatar = readNullablePhoto(cmd.avatar, '头像', ownsPhoto)
      member.name = name
      member.avatar = avatar
      break
    }

    case 'restaurant': {
      requireChef(member)
      const cmd = asObject(rawInput, ['type', 'name', 'hours'], '餐厅命令')
      store.name = readString(cmd.name, '餐厅名称', 1, 40)
      store.hours = readString(cmd.hours, '营业时间', 1, 80)
      break
    }

    case 'pantry': {
      const cmd = asObject(rawInput, ['type', 'items'], '家中食材命令')
      const items = readStringArray(cmd.items, '家中食材', { maxItems: 200, maxLength: 40 })
      store.pantry = [...new Set(items)]
      break
    }

    case 'addDish': {
      requireChef(member)
      const cmd = asObject(rawInput, ['type', 'dish', 'wishId'], '添加菜品命令')
      const dishInput = completeDishInput(normalizeDishInput(cmd.dish, ownsPhoto))
      let wish: Restaurant['wishes'][number] | undefined
      if (cmd.wishId !== undefined) {
        const wishId = readId(cmd.wishId, '愿望 ID')
        wish = store.wishes.find(item => item.id === wishId)
        if (!wish) fail(404, 'NOT_FOUND', '愿望不存在')
        if (wish.dishId !== null || wish.unlockedAt !== null) {
          fail(409, 'WISH_ALREADY_UNLOCKED', '该愿望已关联菜品，不能重复解锁')
        }
      }
      const dish: Dish = {
        ...dishInput,
        id: uid(),
        createdAt: now,
        updatedAt: now,
        version: 1,
        archived: false,
      }
      store.dishes.push(dish)
      if (wish) {
        wish.dishId = dish.id
        wish.unlockedAt = now
      }
      break
    }

    case 'editDish': {
      requireChef(member)
      const cmd = asObject(rawInput, ['type', 'id', 'version', 'dish'], '编辑菜品命令')
      const id = readId(cmd.id, '菜品 ID')
      const version = readVersion(cmd.version)
      const dishInput = normalizeDishInput(cmd.dish, ownsPhoto)
      const dish = findDish(store, id)
      requireVersion(dish, version)
      if (changesCookContent(dish, dishInput)) {
        for (const meal of store.meals) {
          if (meal.status !== 'confirmed' || !touchesDish(meal, id)) continue
          const snapshot = meal.snapshots.find(item => item.id === id)
          if (snapshot && snapshot.cook === undefined) {
            snapshot.cook = copyCookSnapshot(dish)
          }
        }
      }
      Object.assign(dish, dishInput, {
        updatedAt: now,
        version: dish.version + 1,
      })
      break
    }

    case 'archiveDish': {
      requireChef(member)
      const cmd = asObject(rawInput, ['type', 'id', 'version', 'archived'], '归档菜品命令')
      const id = readId(cmd.id, '菜品 ID')
      const version = readVersion(cmd.version)
      const archived = readBoolean(cmd.archived, '归档标记')
      const dish = findDish(store, id)
      requireVersion(dish, version)
      if (archived && store.meals.some(meal => ACTIVE_MEAL_STATUSES.has(meal.status) && touchesDish(meal, id))) {
        fail(409, 'DISH_IN_USE', '该菜仍关联未结束的餐，不能归档')
      }
      dish.archived = archived
      dish.updatedAt = now
      dish.version += 1
      break
    }

    case 'favorite': {
      const cmd = asObject(rawInput, ['type', 'dishId', 'on'], '收藏命令')
      const dishId = readId(cmd.dishId, '菜品 ID')
      const on = readBoolean(cmd.on, '收藏状态')
      const dish = findDish(store, dishId)
      if (on && dish.archived) fail(409, 'DISH_ARCHIVED', '已归档的菜不能收藏')
      const current = store.favorites[member.id] ?? []
      if (on) {
        if (!current.includes(dishId)) store.favorites[member.id] = [...current, dishId]
      } else {
        store.favorites[member.id] = current.filter(id => id !== dishId)
      }
      break
    }

    case 'wish': {
      const cmd = asObject(rawInput, ['type', 'title', 'note'], '许愿命令')
      const title = readString(cmd.title, '愿望标题', 1, 60)
      const note = readOptionalString(cmd.note, '愿望说明', 500)
      store.wishes.push({
        id: uid(),
        title,
        note,
        by: member.id,
        createdAt: now,
        dishId: null,
        unlockedAt: null,
      })
      break
    }

    case 'order': {
      const cmd = asObject(rawInput, ['type', 'date', 'slot', 'dishIds', 'note'], '点餐命令')
      const date = parseChinaDate(cmd.date)
      if (typeof cmd.slot !== 'string' || !MEAL_SLOTS.has(cmd.slot)) {
        fail(400, 'INVALID_INPUT', '餐期只能是午餐或晚餐')
      }
      const slot = cmd.slot as Meal['slot']
      const dishIds = readUniqueDishIds(cmd.dishIds, '点菜列表')
      const note = readOptionalString(cmd.note, '点餐备注', 500)
      requireActiveDishes(store, dishIds)
      if (store.meals.some(meal => meal.date === date && meal.slot === slot && ACTIVE_MEAL_STATUSES.has(meal.status))) {
        fail(409, 'MEAL_CONFLICT', '当天该餐期已有未结束的安排')
      }
      const meal: Meal = {
        id: uid(),
        date,
        slot,
        by: member.id,
        note,
        requestedIds: [...dishIds],
        dishIds: [...dishIds],
        reply: '',
        status: 'requested',
        version: 1,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        snapshots: [],
        shopping: [],
        memories: [],
      }
      store.meals.push(meal)
      break
    }

    case 'accept': {
      requireChef(member)
      const cmd = asObject(rawInput, ['type', 'id', 'version'], '接单命令')
      const id = readId(cmd.id, '餐期安排 ID')
      const version = readVersion(cmd.version)
      const meal = findMeal(store, id)
      requireVersion(meal, version)
      if (meal.status !== 'requested') fail(409, 'INVALID_STATE', '只有待接单的安排可以接单')
      meal.status = 'accepted'
      meal.updatedAt = now
      meal.version += 1
      break
    }

    case 'cancel': {
      const cmd = asObject(rawInput, ['type', 'id', 'version'], '取消命令')
      const id = readId(cmd.id, '餐期安排 ID')
      const version = readVersion(cmd.version)
      const meal = findMeal(store, id)
      requireVersion(meal, version)
      if (meal.status === 'completed') fail(409, 'INVALID_STATE', '已完成的餐不能取消')
      if (meal.status === 'cancelled') fail(409, 'INVALID_STATE', '该安排已经取消')
      if (member.role !== 'chef') {
        if (meal.by !== member.id) fail(403, 'FORBIDDEN', '只能撤回自己发起的点餐')
        if (meal.status !== 'requested') fail(409, 'INVALID_STATE', '主厨已接单，不能撤回点餐')
      }
      meal.status = 'cancelled'
      stripCookSnapshots(meal)
      meal.updatedAt = now
      meal.version += 1
      break
    }

    case 'confirm': {
      requireChef(member)
      const cmd = asObject(rawInput, ['type', 'id', 'version'], '确认命令')
      const id = readId(cmd.id, '餐期安排 ID')
      const version = readVersion(cmd.version)
      const meal = findMeal(store, id)
      requireVersion(meal, version)
      if (meal.status !== 'accepted') fail(409, 'INVALID_STATE', '只有已接单的安排可以确认')
      const dishes = requireActiveDishes(store, meal.dishIds)
      const shopping = generateShoppingItems(store, meal, dishes, now)
      meal.snapshots = buildSnapshots(dishes)
      meal.shopping = shopping
      meal.status = 'confirmed'
      meal.updatedAt = now
      meal.version += 1
      break
    }

    case 'adjust': {
      requireChef(member)
      const cmd = asObject(rawInput, ['type', 'id', 'version', 'dishIds', 'reply'], '调整菜单命令')
      const id = readId(cmd.id, '餐期安排 ID')
      const version = readVersion(cmd.version)
      const dishIds = readUniqueDishIds(cmd.dishIds, '菜品列表')
      const reply = cmd.reply === undefined ? undefined : readOptionalString(cmd.reply, '主厨回复', 500)
      const meal = findMeal(store, id)
      requireVersion(meal, version)
      if (meal.status !== 'accepted' && meal.status !== 'confirmed') {
        fail(409, 'INVALID_STATE', '只有已接单或已确认的安排可以调整')
      }
      const dishes = requireActiveDishes(store, dishIds)
      if (meal.status === 'confirmed') {
        const fresh = generateShoppingItems(store, meal, dishes, now)
        meal.shopping = reconcileShopping(meal.shopping, fresh)
        meal.snapshots = buildSnapshots(dishes)
      }
      meal.dishIds = [...dishIds]
      if (reply !== undefined) meal.reply = reply
      meal.updatedAt = now
      meal.version += 1
      break
    }

    case 'complete': {
      requireChef(member)
      const cmd = asObject(rawInput, ['type', 'id', 'version'], '完成命令')
      const id = readId(cmd.id, '餐期安排 ID')
      const version = readVersion(cmd.version)
      const meal = findMeal(store, id)
      requireVersion(meal, version)
      if (meal.status !== 'confirmed') fail(409, 'INVALID_STATE', '只有已确认的安排可以标记完成')
      const dates = completionDate(meal, now)
      if (dates) Object.assign(meal, dates)
      meal.status = 'completed'
      stripCookSnapshots(meal)
      meal.completedAt = now
      meal.updatedAt = now
      meal.version += 1
      break
    }

    case 'shop': {
      const cmd = asObject(rawInput, ['type', 'id', 'version', 'itemId', 'status'], '采购命令')
      const id = readId(cmd.id, '餐期安排 ID')
      const version = readVersion(cmd.version)
      const itemId = readId(cmd.itemId, '采购项 ID')
      if (typeof cmd.status !== 'string' || !SHOPPING_STATUSES.has(cmd.status)) {
        fail(400, 'INVALID_INPUT', '采购状态不正确')
      }
      const status = cmd.status as ShoppingItem['status']
      const meal = findMeal(store, id)
      requireVersion(meal, version)
      if (meal.status !== 'confirmed') fail(409, 'INVALID_STATE', '只有已确认且未完成的餐可以操作采购')
      const item = meal.shopping.find(entry => entry.id === itemId)
      if (!item) fail(404, 'NOT_FOUND', '采购项不存在')
      item.status = status
      meal.updatedAt = now
      meal.version += 1
      break
    }

    case 'extra': {
      const cmd = asObject(rawInput, ['type', 'id', 'version', 'name'], '手添采购项命令')
      const id = readId(cmd.id, '餐期安排 ID')
      const version = readVersion(cmd.version)
      const name = readString(cmd.name, '采购项名称', 1, 40)
      const meal = findMeal(store, id)
      requireVersion(meal, version)
      if (meal.status !== 'confirmed') fail(409, 'INVALID_STATE', '只有已确认且未完成的餐可以添加采购项')
      if (isPlainCookingWater(name)) fail(400, 'INVALID_INPUT', '普通清水无需加入采购清单')
      const key = normalizeItemKey(name)
      if (meal.shopping.some(item => normalizeItemKey(item.name) === key)) {
        fail(409, 'DUPLICATE_ITEM', '采购清单中已有该物品')
      }
      const extra: ShoppingRecord = {
        id: uid(),
        name,
        displayQuantity: '待核对',
        status: 'needed',
        dishIds: [],
      }
      meal.shopping.push(extra)
      meal.updatedAt = now
      meal.version += 1
      break
    }

    case 'memory': {
      const cmd = asObject(
        rawInput,
        ['type', 'id', 'version', 'dishId', 'note', 'rating', 'again', 'photo'],
        '用餐记忆命令',
      )
      const id = readId(cmd.id, '餐期安排 ID')
      const version = readVersion(cmd.version)
      const dishId = readId(cmd.dishId, '菜品 ID')
      let note: string | undefined
      if (cmd.note !== undefined) {
        if (typeof cmd.note !== 'string') fail(400, 'INVALID_INPUT', '心得必须为文本')
        note = cmd.note.trim()
        if (note.length > 1000) fail(400, 'INVALID_INPUT', '心得不能超过 1000 个字符')
      }
      let rating: number | null | undefined
      if (cmd.rating !== undefined) {
        if (cmd.rating === null) {
          rating = null
        } else {
          if (typeof cmd.rating !== 'number' || !Number.isInteger(cmd.rating) || cmd.rating < 1 || cmd.rating > 5) {
            fail(400, 'INVALID_INPUT', '评分必须为 1–5 的整数或 null')
          }
          rating = cmd.rating
        }
      }
      const again = cmd.again === undefined ? undefined : readBoolean(cmd.again, '下次还想吃')
      let photo: string | null | undefined
      if (cmd.photo !== undefined) {
        photo = readNullablePhoto(cmd.photo, '记忆照片', ownsPhoto)
      }
      const meal = findMeal(store, id)
      requireVersion(meal, version)
      if (meal.status !== 'completed') fail(409, 'INVALID_STATE', '只有已完成的餐可以记录评价')
      const inMeal = meal.dishIds.includes(dishId) || meal.snapshots.some(item => item.id === dishId)
      if (!inMeal) fail(400, 'INVALID_REFERENCE', '只能评价本餐中的菜品')
      const existing = meal.memories.find(item => item.by === member.id && item.dishId === dishId)
      if (existing) {
        if (note !== undefined) existing.note = note
        if (rating !== undefined) existing.rating = rating
        if (again !== undefined) existing.again = again
        if (photo !== undefined) existing.photo = photo
        existing.updatedAt = now
      } else {
        const memory: Memory = {
          dishId,
          by: member.id,
          note: note ?? '',
          rating: rating ?? null,
          again: again ?? false,
          photo: photo ?? null,
          updatedAt: now,
        }
        meal.memories.push(memory)
      }
      meal.updatedAt = now
      meal.version += 1
      break
    }

    default:
      fail(400, 'UNKNOWN_COMMAND', '未知命令')
  }
}
