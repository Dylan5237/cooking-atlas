import type { MealPlan, ShoppingList, ShoppingItem, Ingredient } from '@cooking-atlas/shared'

export type ShoppingBuildOptions = {
  fridgeItems?: string[]
  pantryItems?: string[]
}

export const FRIDGE_POSSIBLE_NOTE = '冰箱可能有 · 请核对够不够'
export const PANTRY_POSSIBLE_NOTE = '家里常备 · 请核对够不够'

export function isPossibleStockNote(note?: string): boolean {
  return !!note && (note === FRIDGE_POSSIBLE_NOTE || note === PANTRY_POSSIBLE_NOTE || note.includes('请核对'))
}

const DISCRETE_UNITS = new Set(['个', '颗', '根', '瓣', '片', '块', '盒', '条', '张', '碗', '把', '束'])
const WEIGHT_VOLUME_UNITS = new Set(['g', '克', 'ml', '毫升'])

const NON_CONDIMENT_PREFIX = /^(?:油菜|油麦菜|油豆腐|油面筋|油条|青椒|红椒|彩椒|尖椒|甜椒|柿子椒|灯笼椒|酱牛肉|酱肘子|酱排骨|酱鸭|糖醋)/
const CONDIMENT_PATTERN = /(?:食用油|植物油|花生油|菜籽油|橄榄油|玉米油|葵花籽油|香油|麻油|猪油|黄油|蒸鱼豉油|豉油|酱油|生抽|老抽|蚝油|料酒|黄酒|米酒|香醋|陈醋|米醋|白醋|醋|食盐|精盐|盐|白糖|冰糖|红糖|绵白糖|糖|胡椒|花椒|八角|桂皮|香叶|孜然|五香|十三香|豆瓣酱|甜面酱|辣椒酱|辣椒油|辣椒面|辣椒粉|淀粉|生粉|味精|鸡精|鸡粉|番茄酱|沙拉酱|蜂蜜|芝麻|^[油盐酱醋糖]$)/
const PLAIN_COOKING_WATER_NAMES = new Set(['水', '清水', '温水', '温开水', '开水', '沸水', '热水', '冷水', '凉水', '凉白开', '白开水', '自来水', '冰水'])

const PRESTOCK_ALIAS_GROUPS: string[][] = [
  ['番茄', '西红柿'],
  ['土豆', '马铃薯'],
  ['大蒜', '蒜', '蒜瓣', '蒜末'],
  ['生姜', '姜', '姜片', '姜丝', '老姜'],
  ['小葱', '葱', '香葱', '葱花', '大葱'],
  ['青菜', '油菜', '小白菜', '上海青'],
  ['鸡蛋', '土鸡蛋'],
  ['大米', '粳米', '丝苗米', '东北大米'],
  ['食用油', '植物油'],
  ['食盐', '盐', '精盐'],
]

function normalizeName(name: string): string {
  return String(name || '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '')
}

/** 普通烹饪用水（水、清水、温水、开水等）不列入待买采购项；矿泉水、椰子水等特殊水类保留 */
export function isPlainCookingWater(name: string): boolean {
  return PLAIN_COOKING_WATER_NAMES.has(normalizeName(name))
}

function aliasGroupFor(normalized: string): string[] | undefined {
  return PRESTOCK_ALIAS_GROUPS.find(group => group.some(alias => normalizeName(alias) === normalized))
}

function matchesPrestock(itemName: string, candidates?: string[]): boolean {
  if (!candidates?.length) return false
  const target = normalizeName(itemName)
  if (!target) return false
  const targetGroup = aliasGroupFor(target)
  return candidates.some(raw => {
    const candidate = normalizeName(raw)
    if (!candidate) return false
    if (candidate === target) return true
    if (targetGroup && targetGroup.some(alias => normalizeName(alias) === candidate)) return true
    return false
  })
}

/**
 * 采购清单分类：优先识别常备调料（避免「蒸鱼豉油」因含「鱼」字被误分入肉蛋生鲜），
 * 同时排除「油菜」「青椒」「酱牛肉」等易混淆生鲜食材。
 */
export function classifyShoppingItem(name: string): 'fresh' | 'condiment' {
  const cleaned = String(name || '').trim()
  if (!cleaned) return 'fresh'
  if (NON_CONDIMENT_PREFIX.test(cleaned)) return 'fresh'
  return CONDIMENT_PATTERN.test(cleaned) ? 'condiment' : 'fresh'
}

/**
 * 采购份量展示格式化：
 * - 未知/适量不伪造数值；
 * - 个数类单位向上取整；
 * - g/ml 按 <15 取整、15~100 按 5 步进、>100 按 10 步进。
 */
export function formatShoppingQuantity(quantity: number | null | undefined, unit: string): string {
  const cleanUnit = String(unit || '').trim()
  if (quantity == null || !Number.isFinite(quantity)) {
    return cleanUnit === '适量' ? '适量' : (cleanUnit || '待核对')
  }
  if (DISCRETE_UNITS.has(cleanUnit)) {
    return `${Math.ceil(quantity)}${cleanUnit}`
  }
  const lowerUnit = cleanUnit.toLowerCase()
  if (WEIGHT_VOLUME_UNITS.has(lowerUnit)) {
    let rounded: number
    if (quantity < 15) {
      rounded = Math.ceil(quantity)
    } else if (quantity <= 100) {
      rounded = Math.ceil(quantity / 5) * 5
    } else {
      rounded = Math.ceil(quantity / 10) * 10
    }
    const prefix = Math.abs(rounded - quantity) < 1e-6 ? '' : '约'
    return `${prefix}${rounded}${cleanUnit}`
  }
  return `${Number(quantity.toFixed(2))}${cleanUnit}`
}

export function buildShoppingList(plan: MealPlan, options?: ShoppingBuildOptions): ShoppingList {
  const map = new Map<string, ShoppingItem>()
  for (const item of plan.items) {
    for (const ing of item.snapshotIngredients as Ingredient[]) {
      if (isPlainCookingWater(ing.name)) continue
      const unit = (ing.unit || '适量').trim()
      const key = ing.name.trim().toLowerCase() + '|' + unit.toLowerCase()
      /* 份量语义：item.servings=快照对应的原配方份数；plannedServings=本项计划份数（缺省用整桌 plan.servings）。未知用量(null)不猜数值 */
      const planned = item.plannedServings ?? plan.servings
      const qty = ing.quantity === null ? null : (ing.quantity * planned) / Math.max(1, item.servings)
      const old = map.get(key)
      if (old) {
        if (old.quantity !== null && qty !== null) {
          old.quantity += qty
          old.displayQuantity = String(Number(old.quantity.toFixed(2))) + old.unit
        } else if (old.quantity === null && qty !== null) {
          old.quantity = qty
          old.displayQuantity = String(Number(qty.toFixed(2))) + old.unit
        }
        if (item.recipeId && !old.sourceRecipeIds.includes(item.recipeId)) {
          old.sourceRecipeIds.push(item.recipeId)
        }
      } else {
        const inFridge = matchesPrestock(ing.name, options?.fridgeItems)
        const inPantry = !inFridge && matchesPrestock(ing.name, options?.pantryItems)
        // 冰箱或常备仅提示家里可能有，未知足量时保留待购状态，由用户核对后标为「家里有」
        const status: ShoppingItem['status'] = 'needed'
        const note = inFridge ? FRIDGE_POSSIBLE_NOTE : inPantry ? PANTRY_POSSIBLE_NOTE : ing.note
        map.set(key, {
          id: Math.random().toString(36).slice(2, 10),
          name: ing.name,
          quantity: qty,
          unit,
          displayQuantity: qty === null ? unit : String(Number(qty.toFixed(2))) + unit,
          status,
          sourceRecipeIds: item.recipeId ? [item.recipeId] : [],
          note,
        })
      }
    }
  }
  const now = new Date().toISOString()
  return {
    id: Math.random().toString(36).slice(2, 10),
    spaceId: plan.spaceId,
    mealPlanId: plan.id,
    title: plan.title + ' · 采购清单',
    status: 'active',
    items: [...map.values()],
    createdAt: now,
    updatedAt: now,
  }
}
