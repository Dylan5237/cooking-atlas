import type { Recipe } from '@cooking-atlas/shared'
import { dishRole } from '@cooking-atlas/meal-engine'
import type { MealConstraints } from '@cooking-atlas/meal-engine'

export type QuickChip = {
  label: string
  prompt: string
  servings?: number
  meal?: 'lunch' | 'dinner'
  maxMinutes?: number
  stapleOff?: boolean
}

export const AI_QUICK_CHIPS: QuickChip[] = [
  {
    label: '4人清淡·无辣无花生',
    prompt: '今晚 4 个人，清淡一点，孩子不能吃辣也不能碰花生，冰箱里有番茄、鸡蛋和青菜，希望每道菜半小时左右能做好',
    servings: 4,
    meal: 'dinner',
    maxMinutes: 30,
  },
  {
    label: '快手30分钟',
    prompt: '工作日想快点，30分钟左右做好，冰箱里有番茄和鸡蛋',
    meal: 'dinner',
    maxMinutes: 30,
  },
  {
    label: '奶奶软烂·带汤主食',
    prompt: '奶奶想吃软一点的，来点汤和主食',
    meal: 'dinner',
  },
  {
    label: '2人轻食·不安排主食',
    prompt: '今晚 2 个人轻食一点，不安排主食',
    servings: 2,
    meal: 'dinner',
    stapleOff: true,
  },
]

const CN_NUM: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
}

const FRIDGE_ALIAS_GROUPS: string[][] = [
  ['番茄', '西红柿'],
  ['土豆', '马铃薯'],
  ['大蒜', '蒜', '蒜瓣', '蒜末'],
  ['生姜', '姜', '姜片', '老姜'],
  ['小葱', '葱', '香葱', '葱花'],
  ['青菜', '油菜', '小白菜', '上海青'],
  ['鸡蛋', '土鸡蛋'],
  ['大米', '米'],
  ['黄瓜', '青瓜'],
  ['西兰花', '绿菜花'],
  ['豆腐', '嫩豆腐'],
  ['牛肉', '牛肉末'],
]

function normalizeFood(value: string): string {
  return String(value || '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '')
}

function sameFood(a: string, b: string): boolean {
  const na = normalizeFood(a)
  const nb = normalizeFood(b)
  if (!na || !nb) return false
  if (na === nb) return true
  const group = FRIDGE_ALIAS_GROUPS.find(g => g.some(item => normalizeFood(item) === na))
  return !!group && group.some(item => normalizeFood(item) === nb)
}

export type PromptHints = {
  servings?: number
  meal?: 'lunch' | 'dinner'
  maxMinutes?: number
  stapleOff?: boolean
  restrictions: string[]
  fridgeItems: string[]
  pantryItems: string[]
}

/**
 * 从一句话需求中解析可控的约束、人数/餐次提示与冰箱已有食材，
 * 用于同步界面约束条与采购清单库存预标。
 */
export function parsePromptHints(text: string, recipes: Recipe[], profilePantry: string[] = []): PromptHints {
  const src = String(text || '').normalize('NFKC')
  let servings: number | undefined
  const numPeople = src.match(/(\d+)\s*个?人/)
  if (numPeople) {
    servings = Math.max(1, Math.min(12, Number(numPeople[1])))
  } else {
    const cnPeople = src.match(/([一二两三四五六七八九十])\s*个?人/)
    if (cnPeople && CN_NUM[cnPeople[1]]) {
      servings = CN_NUM[cnPeople[1]]
    }
  }

  let meal: 'lunch' | 'dinner' | undefined
  if (/午餐|午饭|中午|午间|便当/.test(src)) meal = 'lunch'
  else if (/晚餐|晚饭|今晚|晚上|傍晚/.test(src)) meal = 'dinner'

  let maxMinutes: number | undefined
  if (/半\s*个?\s*小时/.test(src)) {
    maxMinutes = 30
  } else {
    const minMatch = src.match(/(\d+)\s*分(?:钟)?/)
    if (minMatch && !/点\s*\d+\s*分/.test(src.slice(Math.max(0, (minMatch.index || 0) - 4), (minMatch.index || 0) + minMatch[0].length))) {
      maxMinutes = Math.max(5, Math.min(180, Number(minMatch[1])))
    } else if (/快手|快点/.test(src)) {
      maxMinutes = 30
    }
  }

  const stapleOff = /(?:不安排主食|不要主食|不吃主食|免主食|无主食)/.test(src) ? true : undefined

  // 仅从否定/忌口子句提取限制，避免「冰箱里有鸡蛋」误判为忌口
  const restrictions = new Set<string>()
  const clauses = src.split(/[，,。；;！？!?\n]/)
  for (const clause of clauses) {
    if (!/(?:不能|不可|不吃|不碰|忌口|避开|过敏|无)/.test(clause)) continue
    if (/辣/.test(clause)) restrictions.add('辣椒')
    if (/花生/.test(clause)) restrictions.add('花生')
    if (/海鲜|虾|蟹|鱼/.test(clause)) {
      if (/海鲜/.test(clause)) restrictions.add('海鲜')
      if (/虾/.test(clause)) restrictions.add('虾')
      if (/蟹/.test(clause)) restrictions.add('蟹')
      if (/鱼/.test(clause)) restrictions.add('鱼')
    }
    if (/鸡蛋|蛋/.test(clause)) restrictions.add('鸡蛋')
    if (/牛奶|奶/.test(clause)) restrictions.add('牛奶')
    if (/坚果/.test(clause)) restrictions.add('坚果')
  }

  // 提取冰箱/家里已有食材
  const knownIngredients = new Set<string>()
  for (const r of recipes) {
    for (const ing of r.ingredients || []) {
      if (ing.name?.trim()) knownIngredients.add(ing.name.trim())
    }
  }
  const fridgeSet = new Set<string>()
  const fridgeMatches = src.matchAll(/(?:冰箱(?:里|中)?(?:还)?有|冰箱(?:里|中)?的|家里(?:现)?有|手头有|现有|剩(?:下|了)?)\s*([^，,。；;！？!?\n]+)/g)
  for (const m of fridgeMatches) {
    const chunk = (m[1] || '').split(/(?:希望|想要|尽量|可以|能|最好|但|不过)/)[0] || ''
    const tokens = chunk
      .split(/[、和与及跟\s]+/)
      .map(t => t.replace(/^(?:一些|一点|几个|几颗|两|三|些)/, '').replace(/(?:等|之类的|吧|了)$/, '').trim())
      .filter(t => t.length >= 1 && t.length <= 12)
    for (const token of tokens) {
      const matched = [...knownIngredients].find(k => sameFood(k, token))
      fridgeSet.add(matched || token)
    }
  }

  const fridgeItems = [...fridgeSet]
  const pantryItems = profilePantry.filter(p => !fridgeItems.some(f => sameFood(f, p)))
  return { servings, meal, maxMinutes, stapleOff, restrictions: [...restrictions], fridgeItems, pantryItems }
}

/** 找出菜谱中命中用户「冰箱已有」的食材名称（用于菜品卡轻胶囊展示） */
export function matchRecipeFridgeItems(recipe: Recipe, fridgeItems: string[]): string[] {
  if (!fridgeItems.length) return []
  const hits: string[] = []
  for (const ing of recipe.ingredients || []) {
    if (fridgeItems.some(f => sameFood(ing.name, f)) && !hits.includes(ing.name)) {
      hits.push(ing.name)
    }
    if (hits.length >= 4) break
  }
  return hits
}

export type ExcludedRecipeInfo = {
  recipe: Recipe
  reason: string
}

/**
 * 严格按同一份本餐约束 + 手动排除列表，得出当前未入选且被排除的菜谱及原因，
 * 保证「已按条件自动避开 N 道菜」与上方菜单列表 100% 一致。
 */
export function computeExcludedRecipes(
  recipes: Recipe[],
  chosenIds: string[],
  constraints: MealConstraints,
  excludedIds: string[],
  violationFn: (recipeId: string, c: MealConstraints) => string | undefined,
): ExcludedRecipeInfo[] {
  const chosenSet = new Set(chosenIds)
  const out: ExcludedRecipeInfo[] = []
  for (const recipe of recipes) {
    if (chosenSet.has(recipe.id)) continue
    const violation = violationFn(recipe.id, constraints)
    if (violation) {
      out.push({ recipe, reason: violation })
    } else if (excludedIds.includes(recipe.id)) {
      out.push({ recipe, reason: `${recipe.title}已从本餐移出` })
    }
  }
  return out
}

/**
 * 单菜轻量替换：保持本餐约束与其余菜品不变，优先替换同角色（荤/素/汤/主食）候选。
 * 无合适替换时返回 null。
 */
export function swapSingleDish(opts: {
  targetId: string
  currentIds: string[]
  recipes: Recipe[]
  constraints: MealConstraints
  excludedIds: string[]
  favoriteIds: string[]
  recentIds: string[]
  violationFn: (recipeId: string, c: MealConstraints) => string | undefined
}): Recipe | null {
  const { targetId, currentIds, recipes, constraints, excludedIds, favoriteIds, recentIds, violationFn } = opts
  const target = recipes.find(r => r.id === targetId)
  if (!target) return null
  const targetRole = dishRole(target)
  const blocked = new Set([...currentIds, ...excludedIds, targetId])
  const candidates = recipes.filter(r => {
    if (blocked.has(r.id)) return false
    if (violationFn(r.id, constraints)) return false
    if (targetRole !== 'staple' && dishRole(r) === 'staple') return false
    if (targetRole === 'staple' && dishRole(r) !== 'staple') return false
    return true
  })
  if (!candidates.length) return null
  const score = (r: Recipe) =>
    (dishRole(r) === targetRole ? 20 : 0) +
    (favoriteIds.includes(r.id) ? 5 : 0) -
    (recentIds.includes(r.id) ? 4 : 0)
  candidates.sort((a, b) => score(b) - score(a) || a.cookingMinutes - b.cookingMinutes)
  return candidates[0]
}

export type FriendlyAgentErrorInfo = {
  title: string
  message: string
  isClarification: boolean
  suggestions: string[]
  canFallbackLocal: boolean
}

/** 把服务端错误码转为用户可理解、可继续操作的人性化引导（不暴露环境变量或 IP 术语） */
export function friendlyAgentError(error: unknown): FriendlyAgentErrorInfo {
  const code = String((error as any)?.code || (error as Error)?.message || error)
  const detail = String((error as any)?.detail || '')

  if (code === 'AGENT_NEEDS_CLARIFICATION') {
    const isNut = /坚果|核桃|腰果|花生/.test(detail)
    return {
      title: '需要补充一点忌口细节',
      message: isNut
        ? '图鉴中暂未标注“坚果类”全部细分项，请问是否同时排除核桃与腰果？'
        : detail || '请补充本餐需要避开的具体食材，我再为您配餐。',
      isClarification: true,
      suggestions: isNut ? ['全部排除核桃与腰果', '仅避开花生'] : ['避开花生与辣椒', '避开海鲜', '按家庭默认忌口配餐'],
      canFallbackLocal: true,
    }
  }
  if (code === 'DEMO_BUDGET_EXHAUSTED') {
    return {
      title: '智能体今日体验额度已用完',
      message: '智能体今日体验额度已用完，可直接使用本地规则引擎为您按忌口配餐。',
      isClarification: false,
      suggestions: [],
      canFallbackLocal: true,
    }
  }
  if (code === 'RATE_LIMITED' || code === 'DEMO_BUSY') {
    return {
      title: '智能体当前繁忙',
      message: '当前配餐请求较多，可直接使用本地规则引擎为您按忌口配餐，或稍后重试。',
      isClarification: false,
      suggestions: [],
      canFallbackLocal: true,
    }
  }
  if (code === 'AGENT_NOT_CONFIGURED' || code === 'MODEL_NOT_CONFIGURED') {
    return {
      title: '智能体服务暂未启用',
      message: '当前环境未启用云端智能体，可直接使用本地规则引擎为您按忌口配餐。',
      isClarification: false,
      suggestions: [],
      canFallbackLocal: true,
    }
  }
  return {
    title: '智能体暂时未能生成菜单',
    message: detail && !/TARO_APP_|IP|ECONN|statusCode|http/i.test(detail)
      ? `${detail}，您也可以使用本地规则引擎按忌口配餐。`
      : '智能体当前繁忙或网络波动，可直接使用本地规则引擎为您按忌口配餐。',
    isClarification: false,
    suggestions: [],
    canFallbackLocal: true,
  }
}
