import type { Dish, DishInput, Energy, Ingredient, Meal } from '../contract'
import { foodEnergy } from './foods'

const MASS_TO_GRAMS: Record<string, number> = {
  克: 1,
  g: 1,
  千克: 1000,
  kg: 1000,
  公斤: 1000,
  毫克: 0.001,
  mg: 0.001,
  市斤: 500,
  斤: 500,
  市两: 50,
  两: 50,
}

const PLAIN_WATER_NAMES = new Set([
  '水', '清水', '温水', '温开水', '开水', '沸水', '热水', '冷水', '凉水', '凉白开', '白开水', '自来水', '冰水',
])
const ZERO_KCAL_NAMES = new Set([...PLAIN_WATER_NAMES, '盐', '食盐', '精盐'])
const TWO_PEOPLE = 2

function cleanName(name: string): string {
  return String(name ?? '').trim()
}

function lookupFood(name: string) {
  if (!Object.prototype.hasOwnProperty.call(foodEnergy, name)) return undefined
  return foodEnergy[name]
}

/**
 * 单个食材在原始用量下的千卡。只接受已知质量单位，不推断个、瓣、适量、ml、包装重量等。
 * 清水、盐及数据表中每 100g 为 0 的食材视为确认 0 千卡，未知一律返回 null。
 */
export function ingredientEnergy(ingredient: Ingredient): number | null {
  const name = cleanName(ingredient.name)
  const food = lookupFood(name)
  if (ZERO_KCAL_NAMES.has(name) || food?.kcal === 0) return 0
  if (!food) return null
  const quantity = ingredient.quantity
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0) return null
  const unit = String(ingredient.unit ?? '').replace(/\s+/g, '').toLowerCase()
  const factor = MASS_TO_GRAMS[unit]
  if (typeof factor !== 'number') return null
  const grams = quantity * factor
  return (food.kcal * grams) / 100
}

/**
 * 单道菜在指定份数下的热量。默认按原菜谱份数，未填份数按 2 人份。
 * manualKcal 是原菜谱全部份数的手填总量，优先于食材估算并按份数折算，0 也是有效手填值。
 */
export function dishEnergy(dish: DishInput, servings?: number): Energy {
  const rawRecipeServings = dish.servings
  const recipeServings = typeof rawRecipeServings === 'number' && Number.isFinite(rawRecipeServings) && rawRecipeServings > 0
    ? rawRecipeServings
    : TWO_PEOPLE
  const targetServings = typeof servings === 'number' && Number.isFinite(servings) && servings > 0
    ? servings
    : recipeServings
  const ratio = targetServings / recipeServings

  if (dish.manualKcal !== undefined && dish.manualKcal !== null) {
    return { kcal: dish.manualKcal * ratio, missing: [], source: 'manual' }
  }

  const ingredients = dish.ingredients ?? []
  if (ingredients.length === 0) {
    return { kcal: null, missing: [dish.title], source: 'unknown' }
  }

  let known = 0
  let hasKnown = false
  const missing: string[] = []
  const seen = new Set<string>()
  for (const ingredient of ingredients) {
    const kcal = ingredientEnergy(ingredient)
    if (kcal !== null) {
      known += kcal
      hasKnown = true
      continue
    }
    const label = cleanName(ingredient.name)
    if (!seen.has(label)) {
      seen.add(label)
      missing.push(label)
    }
  }

  if (!hasKnown || (known === 0 && missing.length)) return { kcal: null, missing, source: 'unknown' }
  if (missing.length > 0) return { kcal: known * ratio, missing, source: 'mixed' }
  return { kcal: known * ratio, missing: [], source: 'ingredients' }
}

/** 汇总多道菜或多餐的热量；只累加已知部分，遗漏去重，不把未知当成 0。 */
export function sumEnergy(items: readonly Energy[]): Energy {
  if (items.length === 0) return { kcal: null, missing: [], source: 'unknown' }

  let known = 0
  let hasKnown = false
  const missing: string[] = []
  const seen = new Set<string>()
  let allManual = true
  let allIngredients = true
  for (const item of items) {
    for (const name of item.missing) {
      if (!seen.has(name)) {
        seen.add(name)
        missing.push(name)
      }
    }
    if (item.kcal !== null) {
      known += item.kcal
      hasKnown = true
    }
    if (item.source !== 'manual') allManual = false
    if (item.source !== 'ingredients') allIngredients = false
  }

  if (!hasKnown || (known === 0 && missing.length)) return { kcal: null, missing, source: 'unknown' }
  if (missing.length > 0) return { kcal: known, missing, source: 'mixed' }
  if (allManual) return { kcal: known, missing: [], source: 'manual' }
  if (allIngredients) return { kcal: known, missing: [], source: 'ingredients' }
  return { kcal: known, missing: [], source: 'mixed' }
}

function snapshotEnergy(snapshot: Meal['snapshots'][number]): Energy {
  const energy = snapshot.energy
  if (!energy || energy.kcal === null) {
    return { kcal: null, missing: [snapshot.title], source: 'unknown' }
  }
  const missing: string[] = []
  const seen = new Set<string>()
  for (const name of energy.missing) {
    if (!seen.has(name)) {
      seen.add(name)
      missing.push(name)
    }
  }
  return { kcal: energy.kcal, missing, source: energy.source }
}

/**
 * 整餐热量。点单/接单按实时菜谱每道两人份；确认/完成永远按双人快照。
 * 历史快照缺能量或未知时只用菜名标出，不倒推当前菜谱。
 */
export function mealEnergy(meal: Meal, dishes: readonly Dish[]): Energy {
  if (meal.status === 'requested' || meal.status === 'accepted') {
    return sumEnergy(meal.dishIds.map(id => {
      const dish = dishes.find(item => item.id === id)
      if (!dish) return { kcal: null, missing: [id], source: 'unknown' as const }
      return dishEnergy(dish, TWO_PEOPLE)
    }))
  }

  if (meal.status === 'confirmed' || meal.status === 'completed') {
    const items: Energy[] = []
    const used = new Set<string>()
    for (const id of meal.dishIds) {
      const snapshot = meal.snapshots.find(item => item.id === id)
      if (snapshot) {
        used.add(snapshot.id)
        items.push(snapshotEnergy(snapshot))
      } else {
        const title = dishes.find(item => item.id === id)?.title ?? id
        items.push({ kcal: null, missing: [title], source: 'unknown' })
      }
    }
    for (const snapshot of meal.snapshots) {
      if (!used.has(snapshot.id)) items.push(snapshotEnergy(snapshot))
    }
    return sumEnergy(items)
  }

  return { kcal: null, missing: [], source: 'unknown' }
}
