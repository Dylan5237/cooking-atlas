import type {
  Dish,
  DishInput,
  Ingredient,
  Meal,
  Memory,
  Person,
  State,
} from '../../contract'
import { ingredientEnergy } from '../../shared/energy'
import { foodEnergy } from '../../shared/foods'
import { chinaToday } from './date'

export const DEFAULT_CATEGORIES = ['荤菜', '素菜', '汤羹', '主食', '凉菜', '甜点', '快手菜']

export function isChef(state: State): boolean {
  return state.me.role === 'chef'
}

export function getMember(state: State, id: string): Person | undefined {
  return state.members.find(member => member.id === id)
}

export function getMemberName(state: State, id: string): string {
  return getMember(state, id)?.name ?? '家人'
}

export function getPartner(state: State): Person | undefined {
  return state.members.find(member => member.id !== state.me.id)
}

export function getChefMember(state: State): Person | undefined {
  return state.members.find(member => member.role === 'chef')
}

export function getTasterMember(state: State): Person | undefined {
  return state.members.find(member => member.role === 'taster')
}

export function isMealActive(meal: Meal): boolean {
  return meal.status === 'requested' || meal.status === 'accepted' || meal.status === 'confirmed'
}

/** 精确对齐 server/domain.ts 取消权限规则 */
export function canCancelMeal(state: State, meal: Meal): boolean {
  if (meal.status === 'completed' || meal.status === 'cancelled') return false
  if (state.me.role === 'chef') return true
  return meal.by === state.me.id && meal.status === 'requested'
}

export function isDishUsedInActiveMeal(state: State, dishId: string): boolean {
  return state.meals.some(meal => isMealActive(meal) && meal.dishIds.includes(dishId))
}

export function getFavoritesSet(state: State): Set<string> {
  return new Set(state.favorites[state.me.id] ?? [])
}

/** 严格白名单构造 DishInput，确保 editDish/addDish 绝不传多余字段 */
export function toDishInput(raw: DishInput): DishInput {
  const title = raw.title.trim()
  const category = (raw.category ?? '').trim()
  const description = (raw.description ?? '').trim()
  const photo = raw.photo ?? null

  let minutes: number | null = null
  if (typeof raw.minutes === 'number' && Number.isFinite(raw.minutes) && raw.minutes >= 1) {
    minutes = Math.min(1440, Math.round(raw.minutes))
  }

  let servings = 2
  if (typeof raw.servings === 'number' && Number.isFinite(raw.servings) && raw.servings >= 1) {
    servings = Math.min(50, Math.round(raw.servings))
  }

  let manualKcal: number | null = null
  if (
    typeof raw.manualKcal === 'number' &&
    Number.isFinite(raw.manualKcal) &&
    raw.manualKcal >= 0 &&
    raw.manualKcal <= 100000
  ) {
    manualKcal = raw.manualKcal === 0 ? 0 : raw.manualKcal
  }

  const ingredients: Ingredient[] = (raw.ingredients ?? [])
    .map(item => {
      const name = item.name.trim()
      if (!name) return null
      const quantity =
        typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity > 0
          ? Number(item.quantity)
          : null
      const unitRaw = (item.unit ?? '').trim()
      const unit = unitRaw || '适量'
      const note = (item.note ?? '').trim()
      const clean: Ingredient = { name, quantity, unit }
      if (note) clean.note = note.slice(0, 80)
      return clean
    })
    .filter((entry): entry is Ingredient => entry !== null)

  const steps = (raw.steps ?? [])
    .map(step => step.trim())
    .filter(Boolean)

  return {
    title,
    category,
    photo,
    description,
    minutes,
    servings,
    manualKcal,
    ingredients,
    steps,
    signature: Boolean(raw.signature),
  }
}

export function dishToInput(dish: Dish): DishInput {
  return toDishInput({
    title: dish.title,
    category: dish.category,
    photo: dish.photo,
    description: dish.description,
    minutes: dish.minutes,
    servings: dish.servings,
    manualKcal: dish.manualKcal ?? null,
    ingredients: dish.ingredients,
    steps: dish.steps,
    signature: dish.signature,
  })
}

export type ManualKcalParseResult =
  | { kind: 'empty' }
  | { kind: 'valid'; value: number }
  | { kind: 'invalid'; message: string }

const MANUAL_KCAL_DECIMAL_RE = /^\d+(?:\.\d+)?$/
const MANUAL_KCAL_INVALID_MSG = '整份菜谱总热量请填写 0–100000 之间的千卡数，或留空按食材估算'

/** 校验整份菜谱手填热量（千卡），支持 0 与小数，拒绝科学计数法、负数或超限值。 */
export function parseManualKcalText(raw: string): ManualKcalParseResult {
  const text = raw.trim()
  if (!text) return { kind: 'empty' }
  if (!MANUAL_KCAL_DECIMAL_RE.test(text)) {
    return { kind: 'invalid', message: MANUAL_KCAL_INVALID_MSG }
  }
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0 || value > 100000) {
    return { kind: 'invalid', message: MANUAL_KCAL_INVALID_MSG }
  }
  return { kind: 'valid', value: value === 0 ? 0 : value }
}

/** 先按分量折算后四舍五入；极小正值不显示为 0。 */
export function formatKcalNumber(kcal: number): string {
  if (!Number.isFinite(kcal) || kcal <= 0) return '0'
  if (kcal < 0.5) return '< 1'
  return String(Math.round(kcal))
}

export function formatKcal(kcal: number): string {
  return `${formatKcalNumber(kcal)} 千卡`
}

export function formatApproxKcal(kcal: number, exactManual = false): string {
  if (!Number.isFinite(kcal) || kcal <= 0) return '0 千卡'
  if (kcal < 0.5) return '< 1 千卡'
  if (exactManual && Math.abs(kcal - Math.round(kcal)) < 1e-9) {
    return `${Math.round(kcal)} 千卡`
  }
  return `约 ${Math.round(kcal)} 千卡`
}

export type IngredientEnergyInspection =
  | { status: 'counted'; kcal: number }
  | { status: 'zero' }
  | { status: 'missing'; reason: '表中未收录' | '缺少克重' | '需改用克重' }

/** 以 shared/energy.ts 为唯一口径，诊断单项食材在所选份数下是否计入及未计入原因。 */
export function inspectIngredientEnergy(
  ingredient: Ingredient,
  baseServings = 2,
  targetServings = baseServings,
): IngredientEnergyInspection {
  const baseKcal = ingredientEnergy(ingredient)
  if (baseKcal !== null) {
    if (baseKcal === 0) return { status: 'zero' }
    const recipeServings =
      typeof baseServings === 'number' && Number.isFinite(baseServings) && baseServings > 0
        ? baseServings
        : 2
    const displayServings =
      typeof targetServings === 'number' && Number.isFinite(targetServings) && targetServings > 0
        ? targetServings
        : recipeServings
    return { status: 'counted', kcal: baseKcal * (displayServings / recipeServings) }
  }

  const name = String(ingredient.name ?? '').trim()
  if (!Object.prototype.hasOwnProperty.call(foodEnergy, name)) {
    return { status: 'missing', reason: '表中未收录' }
  }
  const quantity = ingredient.quantity
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0) {
    return { status: 'missing', reason: '缺少克重' }
  }
  return { status: 'missing', reason: '需改用克重' }
}

export function scaleIngredientQuantity(
  quantity: number | null,
  baseServings: number,
  targetServings: number,
): number | null {
  if (quantity === null) return null
  const ratio = baseServings > 0 ? targetServings / baseServings : 1
  const scaled = quantity * ratio
  return Math.round(scaled * 100) / 100
}

export function formatIngredientAmount(
  item: Ingredient,
  baseServings = 2,
  targetServings = baseServings,
): string {
  const scaled = scaleIngredientQuantity(item.quantity, baseServings, targetServings)
  if (scaled === null) return item.unit || '适量'
  return `${scaled}${item.unit}`
}

export type DishMealRecord = {
  meal: Meal
  orderIndex: number // 1 = 首次试做, 2 = 第2次...
  memories: Memory[]
}

export type DishStats = {
  cookedCount: number
  orderedCount: number
  firstCookedMeal: Meal | null
  lastCookedMeal: Meal | null
  latestChefNote: string | null
  wantAgainActive: boolean
  avgRating: number | null
  history: DishMealRecord[]
}

export function sortMealsChronological(meals: Meal[]): Meal[] {
  return [...meals].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1
    if (a.slot !== b.slot) return a.slot === 'lunch' ? -1 : 1
    return (a.completedAt ?? a.createdAt).localeCompare(b.completedAt ?? b.createdAt)
  })
}

export function computeAllDishStats(state: State): Map<string, DishStats> {
  const chefIds = new Set(state.members.filter(m => m.role === 'chef').map(m => m.id))
  const completedMeals = sortMealsChronological(
    state.meals.filter(meal => meal.status === 'completed'),
  )
  const orderedCounts = new Map<string, number>()
  for (const meal of state.meals) {
    if (meal.status === 'cancelled') continue
    for (const id of meal.dishIds) {
      orderedCounts.set(id, (orderedCounts.get(id) ?? 0) + 1)
    }
  }

  const map = new Map<string, DishStats>()
  const ensure = (dishId: string): DishStats => {
    let entry = map.get(dishId)
    if (!entry) {
      entry = {
        cookedCount: 0,
        orderedCount: orderedCounts.get(dishId) ?? 0,
        firstCookedMeal: null,
        lastCookedMeal: null,
        latestChefNote: null,
        wantAgainActive: false,
        avgRating: null,
        history: [],
      }
      map.set(dishId, entry)
    }
    return entry
  }

  for (const dish of state.dishes) {
    ensure(dish.id)
  }

  for (const meal of completedMeals) {
    const mealDishIds = new Set<string>([
      ...meal.dishIds,
      ...meal.snapshots.map(s => s.id),
    ])
    for (const dishId of mealDishIds) {
      const entry = ensure(dishId)
      const orderIndex = entry.history.length + 1
      const memories = meal.memories.filter(m => m.dishId === dishId)
      entry.history.push({ meal, orderIndex, memories })
      entry.cookedCount = entry.history.length
      if (!entry.firstCookedMeal) entry.firstCookedMeal = meal
      entry.lastCookedMeal = meal
    }
  }

  for (const [, entry] of map) {
    const ratings: number[] = []
    let latestChefUpdatedAt = ''
    for (const rec of entry.history) {
      for (const mem of rec.memories) {
        if (typeof mem.rating === 'number') ratings.push(mem.rating)
        if (chefIds.has(mem.by) && mem.note.trim()) {
          if (!latestChefUpdatedAt || mem.updatedAt >= latestChefUpdatedAt) {
            latestChefUpdatedAt = mem.updatedAt
            entry.latestChefNote = mem.note.trim()
          }
        }
      }
    }
    if (ratings.length > 0) {
      entry.avgRating = Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10
    }
    const latestRec = entry.history[entry.history.length - 1]
    if (latestRec) {
      entry.wantAgainActive = latestRec.memories.some(m => m.again)
    }
  }

  return map
}

export function pickDefaultTonightMealId(meals: Meal[]): string | null {
  const today = chinaToday()
  const active = meals.filter(isMealActive)
  if (active.length > 0) {
    const sorted = [...active].sort((a, b) => {
      const aToday = a.date === today ? 0 : 1
      const bToday = b.date === today ? 0 : 1
      if (aToday !== bToday) return aToday - bToday
      if (a.date !== b.date) return a.date < b.date ? -1 : 1
      return b.updatedAt.localeCompare(a.updatedAt)
    })
    return sorted[0].id
  }
  const todayCompleted = meals
    .filter(m => m.status === 'completed' && m.date === today)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  if (todayCompleted.length > 0) return todayCompleted[0].id

  const recentCompleted = meals
    .filter(m => m.status === 'completed')
    .sort((a, b) => (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt))
  return recentCompleted[0]?.id ?? null
}

/** 识别从微信整段粘贴的邀请文案或纯码 */
export function extractInviteCode(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const matched =
    /(?:邀请码|code|码)[：:\s]*([A-Za-z0-9]{4,16})/i.exec(trimmed) ??
    /\b([A-Za-z0-9]{4,16})\b/.exec(trimmed)
  if (matched) return matched[1]
  return trimmed.replace(/\s+/g, '')
}

/** 从做菜步骤中提取时间提示（分钟），用于做饭模式快捷倒计时 */
export function parseStepMinutes(step: string): number | null {
  const minMatch = /(\d{1,3})\s*(?:分钟|min)/i.exec(step)
  if (minMatch) {
    const val = Number(minMatch[1])
    if (val >= 1 && val <= 180) return val
  }
  if (/半小时|半个钟头/.test(step)) return 30
  return null
}

export function formatRatingText(rating: number | null): string {
  if (rating === null) return '未打分'
  if (rating >= 5) return '5分 · 惊艳超爱'
  if (rating === 4) return '4分 · 很稳好吃'
  if (rating === 3) return '3分 · 不错可微调'
  if (rating === 2) return '2分 · 下次换做法'
  return '1分 · 踩雷总结'
}

export type StateChangeNotice = {
  mealId?: string
  text: string
  route?: string
}

/** 对比多端增量，生成柔和的餐厅同步提示 */
export function detectStateChanges(prev: State, next: State): StateChangeNotice | null {
  if (next.members.length > prev.members.length) {
    const newcomer = next.members.find(m => !prev.members.some(pm => pm.id === m.id))
    if (newcomer) {
      return { text: `${newcomer.name} 已入座${next.name}`, route: '/menu' }
    }
  }

  const previous = new Map(prev.meals.map(meal => [meal.id, meal]))
  // 先提示对方刚点的新餐，避免一次同步还带有别桌的采购变动时跳错餐单。
  const arrived = next.meals.find(m =>
    !previous.has(m.id) && m.by !== next.me.id && m.status === 'requested',
  )
  if (arrived) {
    const slot = arrived.slot === 'lunch' ? '午餐' : '晚餐'
    return { text: `${getMemberName(next, arrived.by)} 点好了${slot}菜单`, route: '/tonight', mealId: arrived.id }
  }
  for (const meal of next.meals) {
    const oldMeal = previous.get(meal.id)
    const slotName = meal.slot === 'lunch' ? '午餐' : '晚餐'
    if (!oldMeal) continue
    if (oldMeal.status !== meal.status) {
      if (meal.status === 'accepted') return { text: '主厨已接单，正在安排菜单', route: '/tonight', mealId: meal.id }
      if (meal.status === 'confirmed') return { text: '菜单已确认，采购清单已同步', route: '/tonight', mealId: meal.id }
      if (meal.status === 'completed') return { text: '本餐已完成，可以写下双人餐后记忆了', route: '/tonight', mealId: meal.id }
      if (meal.status === 'cancelled') return { text: `${slotName}安排已取消` }
    }
    if (oldMeal.version !== meal.version) {
      if (meal.memories.length > oldMeal.memories.length) {
        return { text: '对方写下了新的餐后评价与心得', route: '/journal' }
      }
      const shopChanged = meal.shopping.some(item => {
        const prevItem = oldMeal.shopping.find(pi => pi.id === item.id)
        return !prevItem || prevItem.status !== item.status
      })
      if (shopChanged || meal.shopping.length > oldMeal.shopping.length) {
        return { text: '采购清单进度已同步更新', route: '/tonight', mealId: meal.id }
      }
      if (JSON.stringify(oldMeal.dishIds) !== JSON.stringify(meal.dishIds) || oldMeal.reply !== meal.reply) {
        return { text: meal.reply ? '主厨调整了菜单并留下说明' : '主厨调整了菜单', route: '/tonight', mealId: meal.id }
      }
    }
  }

  if (next.wishes.length > prev.wishes.length) {
    const latestWish = next.wishes[next.wishes.length - 1]
    if (latestWish && latestWish.by !== next.me.id) {
      return { text: `${getMemberName(next, latestWish.by)} 许了个新愿望：${latestWish.title}`, route: '/wishes' }
    }
  }
  const newlyUnlocked = next.wishes.find(w => w.unlockedAt && !prev.wishes.find(pw => pw.id === w.id)?.unlockedAt)
  if (newlyUnlocked) {
    return { text: `愿望「${newlyUnlocked.title}」已学会并上架菜单`, route: `/menu/${newlyUnlocked.dishId ?? ''}` }
  }
  if (next.dishes.length > prev.dishes.length) {
    const newDish = next.dishes[next.dishes.length - 1]
    if (newDish && !isChef(next)) {
      return { text: `主厨上新了一道「${newDish.title}」`, route: `/menu/${newDish.id}` }
    }
  }
  return null
}
