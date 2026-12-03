import type { Recipe } from '@cooking-atlas/shared'
import { dishRole, knownMealRestriction } from '@cooking-atlas/meal-engine'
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
    label: '工作日快手菜',
    prompt: '工作日想快点做完，每道菜30分钟左右，冰箱里有番茄和鸡蛋',
    meal: 'dinner',
    maxMinutes: 30,
  },
  {
    label: '奶奶想吃软一点的菜',
    prompt: '奶奶想吃软一点的，来点汤和主食',
    meal: 'dinner',
  },
  {
    label: '2人轻食·不吃主食',
    prompt: '今晚 2 个人轻食一点，不吃主食',
    servings: 2,
    meal: 'dinner',
    stapleOff: true,
  },
]

const CN_NUM: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
}

function readCnOrDigitNumber(value: string): number | undefined {
  const s = String(value || '').trim()
  if (!s) return undefined
  if (/^\d+$/.test(s)) return Number(s)
  if (s === '十') return 10
  if (s.startsWith('十') && s.length === 2 && CN_NUM[s[1]] !== undefined) return 10 + CN_NUM[s[1]]
  if (s.endsWith('十') && s.length === 2 && CN_NUM[s[0]] !== undefined) return CN_NUM[s[0]] * 10
  if (s.length === 1 && CN_NUM[s] !== undefined) return CN_NUM[s]
  return undefined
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
  vegetarian?: boolean
  vegan?: boolean
  unresolvedAllergen: string | null
  fridgeItems: string[]
  pantryItems: string[]
}

const CLOCK_TIME_RE = /(?:\d+|[零〇一二两三四五六七八九十]+)\s*(?:点(?:半|钟|\s*(?:\d+|[零〇一二两三四五六七八九十]+)\s*分?)?|:\s*\d{2})(?!餐)/g
const COOKING_TIME_RE = /做(?:好|饭|菜|完|出)|烹饪|烹调|下厨|备餐|准备|耗时|用时|花时|每道|上限|控制在|不超过|不能超过|不要超过|别超过|不多于|最多|限时|之内|以内|内|搞定|完成|能吃上/
const NON_COOKING_TIME_AFTER_RE = /^(?:后|前|以后|之前|之后)(?!能)|^(?:左右)?(?:到家|到店|下班|出门|接人|提醒|跑步|运动|步行|开车|送达|以前吃过)/
const NON_COOKING_TIME_BEFORE_RE = /(?:提前|距离|还差|倒计时|跑步|等(?:待)?|步行|开车|路程)\s*$/
const NO_STAPLE_RE = /(?:不(?:需要|想要|想吃|搭配|准备|安排|提供|配|加|吃|用|要)|别(?:放|加|配|安排|做)?|无|去掉|省略|取消|省掉)\s*(?:再|加|做|准备|提供|搭配|安排|额外的|任何|一份)*\s*主食|主食(?:的话|就|可以)?(?:不要|不用|不吃|免了|取消|省略)/

const ALLERGY_RE = /过敏|不耐受/
const STRICT_AVOID_RE = /(?:不能|不可|不许|不可以|严禁)(?:吃|碰|接触|食用|摄入|添加|放|用)|忌口|避开|忌食|禁食|禁用|禁止|不碰|不含/
const NEEDS_TARGET_RE = /(?:不能|不可|不许|不可以|严禁)(?:吃|碰|接触|食用|摄入|添加|放|用)|忌口|不吃|不碰|不含|避开|忌食|禁食|禁用|禁止/
const WITHOUT_OR_DISH_RE = /(?:不能|不可|不许|不可以|严禁)(?:吃|碰|接触|食用|摄入|添加|放|用)|忌口(?:的食材)?\s*(?:是|为|有|包括|[:：])\s*|不(?:吃|碰|含|加|放|用|想吃)|避(?:免(?:使用|吃|食用|用|放)?|开)|忌食|禁食|禁用|禁止(?:吃|放|用)?|不要(?:加|吃|放|安排|配|搭配|准备|用)?|别(?:吃|加|放|配|安排|用|做)?|(?:^|[要择])无(?:需)?/
const WITHOUT_DIET_RE = /^(?:荤(?:菜|食|腥)?|肉(?:类)?|主食)(?:的?便当|了|吧)?$/
const VAGUE_TARGET_RE = /^(?:某种|某些|一种|一些|有的|部分|其他|其它|特定|具体|啥|什么)?(?:食物|食材|调料|调味料|配料|坚果类|海鲜类|水产类|豆类|谷物|发物|东西)+$/

function cleanConstraintTarget(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:因为|请|提醒|注意|本餐|这餐|这顿|今天|今晚|另外|照顾|麻烦|其实|家里有?|全家|医生说|但是|但|只有)+\s*/, '')
    .replace(/^(?:我们|我家|我|小朋友|孩子|家人|小孩|宝宝|成人|有人|大家|爸爸|妈妈|奶奶|爷爷|姥姥|姥爷|外婆|外公)+\s*/, '')
    .replace(/^(?:都|也|特别|尤其|会|有(?!机)|对|是|任何|所有|少量的|一点点|太|过于|一丁点|一口|含有)+\s*/, '')
    .replace(/(?:可能|比较|会|都|也|有|严重|轻度|重度|中度|轻微|容易|的)+\s*$/, '')
    .replace(/(?:都|也|了|吧|也不行)\s*$/, '')
    .replace(/^[\s:：()（）「」“”]+|[\s:：()（）「」“”]+$/g, '')
    .trim()
}

// 支付宝官方编译器的解析器不支持正则后行断言（lookbehind），
// 用占位符先标记分隔位置再切分，保住“菜名中间的和/与/及/或才算分隔”的原语义。
function splitTargetList(raw: string): string[] {
  return raw
    .replace(/以及|或者/g, '\u0000')
    .replace(/([\p{L}\p{N}])[和与及或]([\p{L}\p{N}])/gu, '$1\u0000$2')
    .split(/[、/\u0000]/)
}

function extractClauseTargets(clause: string): { raw: string; strictRequired: boolean } | undefined {
  const explicit = clause.match(/(?:过敏原|忌口)\s*(?:是|为|有|包括|[:：])\s*(.*)|(?:过敏|忌口|不耐受)\s*[（(]([^）)]+)[）)]/)
  if (explicit) return { raw: explicit[1] ?? explicit[2], strictRequired: true }
  const allergy = clause.match(/^(.*?)(?:过敏|不耐受)/)
  if (allergy) {
    const rest = clause.slice(allergy[0].length)
    return { raw: ALLERGY_RE.test(rest) ? '' : allergy[1], strictRequired: true }
  }
  const backwards = clause.match(/^(.+?)(?:不要|不吃|别放|不加)(?:了|吧)?$/)
  if (backwards) return { raw: backwards[1], strictRequired: STRICT_AVOID_RE.test(backwards[0]) || VAGUE_TARGET_RE.test(cleanConstraintTarget(backwards[1])) }
  const without = clause.match(WITHOUT_OR_DISH_RE)
  if (without) {
    const raw = clause.slice(without.index! + without[0].length)
    return {
      raw,
      strictRequired: STRICT_AVOID_RE.test(without[0]) || (NEEDS_TARGET_RE.test(without[0]) && VAGUE_TARGET_RE.test(cleanConstraintTarget(raw))),
    }
  }
  if (STRICT_AVOID_RE.test(clause) || ALLERGY_RE.test(clause)) return { raw: '', strictRequired: true }
  return undefined
}

/**
 * 从一句话需求中解析可控的约束、人数/餐次提示、未明确过敏原与冰箱已有食材，
 * 用于同步界面约束条、安全拦截与采购核对提示。
 */
export function parsePromptHints(text: string, recipes: Recipe[], profilePantry: string[] = []): PromptHints {
  const src = String(text || '').normalize('NFKC')

  // 人数：忽略纯过敏说明分句
  const dinerText = src
    .split(/[，,。；;！？!?\n]/)
    .filter(clause => !/过敏|忌口/.test(clause) || /吃饭|用餐|就餐|配餐|安排/.test(clause))
    .join('，')
  let servings: number | undefined
  const numPeople = dinerText.match(/(\d+)\s*个?人/)
  if (numPeople) {
    servings = Math.max(1, Math.min(12, Number(numPeople[1])))
  } else {
    const cnPeople = dinerText.match(/([一二两三四五六七八九十])\s*个?人/)
    const parsed = cnPeople ? readCnOrDigitNumber(cnPeople[1]) : undefined
    if (parsed) servings = Math.max(1, Math.min(12, parsed))
  }
  if (servings === undefined) {
    const groupMatches = [...dinerText.matchAll(/(\d+|[一二两三四五六七八九十])\s*(?:(?:位|名|个)\s*)?(?:成年人|成人|大人|孩子|儿童|小孩|长辈|老人)/g)]
    if (groupMatches.length) {
      const sum = groupMatches.reduce((acc, m) => acc + (readCnOrDigitNumber(m[1]) || 0), 0)
      if (sum > 0) servings = Math.max(1, Math.min(12, sum))
    } else {
      const guestMatch = dinerText.match(/(?:给|为|共)\s*(\d+|[一二两三四五六七八九十])\s*(?:位|名)(?=\s|就餐|用餐|吃饭|[，,。；;！？!?]|$)/)
      const parsed = guestMatch ? readCnOrDigitNumber(guestMatch[1]) : undefined
      if (parsed) servings = Math.max(1, Math.min(12, parsed))
    }
  }

  let meal: 'lunch' | 'dinner' | undefined
  if (/晚餐|晚饭|今晚|晚上|傍晚/.test(src)) meal = 'dinner'
  else if (/午餐|午饭|中午|午间|便当/.test(src)) meal = 'lunch'

  const withoutClock = src.replace(CLOCK_TIME_RE, '')
  let maxMinutes: number | undefined
  if (/半\s*个?\s*小时/.test(withoutClock)) {
    maxMinutes = 30
  } else {
    const minMatches = [...withoutClock.matchAll(/(\d+|[一二两三四五六七八九十]+)\s*分(?:钟)?/g)]
    const validLimits: number[] = []
    for (const m of minMatches) {
      const idx = m.index || 0
      const before = withoutClock.slice(0, idx).split(/[，,。；;！？!?\n]/).pop()?.trim() || ''
      const after = withoutClock.slice(idx + m[0].length).split(/[，,。；;！？!?\n]/)[0]?.trim() || ''
      if (NON_COOKING_TIME_AFTER_RE.test(after) || NON_COOKING_TIME_BEFORE_RE.test(before)) continue
      const standalone = /^(?:最好|大约|约|希望|尽量)?$/.test(before) && /^(?:左右)?$/.test(after)
      if (!standalone && !COOKING_TIME_RE.test(before + after) && !/快手|快点|简单快/.test(before + after)) continue
      const val = readCnOrDigitNumber(m[1])
      if (val && val > 0) validLimits.push(Math.max(5, Math.min(180, val)))
    }
    if (validLimits.length) maxMinutes = Math.min(...validLimits)
    else if (/快手|快点/.test(withoutClock)) maxMinutes = 30
  }

  const exclusionText = src.replace(/(?:没有|并无|无)(?:任何|已知(?:的)?)?(?:食物|食材)?(?:过敏(?:史|问题|情况)?(?!原)(?:和忌口)?|忌口)|(?:不会|从不|不)过敏/g, '')
  const dietText = exclusionText.replace(/(?:不要|不用|不必|无需|不需要|不想|非)\s*(?:全素|纯素|素食|吃素|素餐|素便当)/g, '')
  let vegetarian = /素食|吃素|素餐|素便当|全素|纯素|纯植物|无荤|全(?:部|桌)素菜|\bvegan\b|\bvegetarian\b/i.test(dietText) || undefined
  const vegan = /纯素|全素|严格素食|纯植物|\bvegan\b/i.test(dietText) || undefined
  let stapleOff = NO_STAPLE_RE.test(exclusionText) ? true : undefined

  const restrictions = new Set<string>()
  let unresolvedAllergen: string | null = null

  const clauses = exclusionText
    .replace(/(过敏|不耐受)(?:、|(?=(?:所以)?(?:不能|不要|不吃|不碰|不含|避开)))/g, '$1，')
    .split(/(?:[，,。；;！？!?\n]|(?=(?:也|且|并且|还)(?:对|不能|不要|不吃|不碰|不含|避开)))/)

  for (const clause of clauses) {
    if (!clause.trim()) continue
    if (/(?:家庭|家里|现有)?档案/.test(clause) && /(?:按|遵守|参考|考虑|见|看).*(?:档案)|(?:过敏|忌口).*(?:档案)/.test(clause)) continue
    const targets = extractClauseTargets(clause)
    if (!targets) continue
    const parts = splitTargetList(targets.raw).map(cleanConstraintTarget)

    for (const target of parts) {
      if (!target) {
        if (targets.strictRequired && !unresolvedAllergen) unresolvedAllergen = clause.trim()
        continue
      }
      if (WITHOUT_DIET_RE.test(target)) {
        if (target.startsWith('主食')) stapleOff = true
        else vegetarian = true
        continue
      }
      const normalizedTarget = target.replace(/^辣的菜$|^辣的食物$/, '辣')
      const resolved = knownMealRestriction(normalizedTarget, recipes)
      if (resolved) {
        restrictions.add(resolved)
        continue
      }
      const matchedRecipe = recipes.find(r => r.title === target)
      if (matchedRecipe && !ALLERGY_RE.test(clause)) {
        continue
      }
      if (targets.strictRequired && !unresolvedAllergen) {
        unresolvedAllergen = target
      }
    }
  }

  // 提取冰箱/家里可能有食材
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
  return {
    servings,
    meal,
    maxMinutes,
    stapleOff,
    restrictions: [...restrictions],
    vegetarian,
    vegan,
    unresolvedAllergen,
    fridgeItems,
    pantryItems,
  }
}

/**
 * 将用户的文字输入与下方控件的「最后明确选择」对齐后再发给服务端，
 * 避免原文写 4 人、后来点成 2 人或切换餐次/主食时仍按旧文字执行。
 */
export function composeEffectiveAgentRequest(
  rawText: string,
  controls: {
    people: number
    meal: 'lunch' | 'dinner'
    stapleMode: 'auto' | 'off' | 'custom'
    stapleTitle?: string
  },
  recipes: Recipe[],
): string {
  let text = String(rawText || '').trim()
  if (!text) return ''

  // 1. 先按当前主食选择清理或同步不吃主食词，避免与后续拼接冲突
  if (controls.stapleMode !== 'off' && NO_STAPLE_RE.test(text)) {
    text = text
      .replace(new RegExp(`[，,、\\s]*(?:${NO_STAPLE_RE.source})`, 'g'), '')
      .replace(/^[，,、\s]+|[，,、\s]+$/g, '')
  }

  const hints = parsePromptHints(text, recipes)
  const targetMealWord = controls.meal === 'lunch' ? '午餐' : '晚餐'

  // 2. 人数对齐（保护纯过敏描述子句不被改写）
  const peoplePattern = /(?:\d+|[零〇一二两三四五六七八九十]+)\s*个?\s*人/g
  if (peoplePattern.test(text)) {
    text = text
      .split(/([，,。；;！？!?\n])/)
      .map(seg => {
        if (/^[，,。；;！？!?\n]$/.test(seg)) return seg
        if (/过敏|忌口/.test(seg) && !/吃饭|用餐|就餐|配餐|安排/.test(seg)) return seg
        return seg.replace(peoplePattern, `${controls.people}人`)
      })
      .join('')
  } else if (hints.servings !== controls.people) {
    text = text ? `${controls.people}人用餐，${text}` : `${controls.people}人用餐`
  }

  // 3. 餐次对齐（服务端以今晚/晚餐优先于午餐/便当，需显式替换冲突词）
  if (controls.meal === 'lunch') {
    if (/晚餐|晚饭|今晚|晚上|傍晚/.test(text)) {
      text = text.replace(/今晚|晚餐|晚饭|晚上|傍晚/g, '午餐')
    } else if (!/午餐|午饭|中午|午间|便当/.test(text)) {
      text = `今天午餐，${text}`
    }
  } else {
    if (/午饭|午餐|中午|午间|便当/.test(text)) {
      text = text.replace(/午饭|午餐|中午|午间|便当/g, targetMealWord)
    } else if (!/晚餐|晚饭|今晚|晚上|傍晚/.test(text)) {
      text = `今晚${targetMealWord}，${text}`
    }
  }

  // 4. 补齐显式主食选择
  if (controls.stapleMode === 'off') {
    if (!NO_STAPLE_RE.test(text)) {
      text = `${text.replace(/[，,。；;！？!?\s]+$/, '')}，不吃主食`
    }
  } else if (controls.stapleMode === 'custom' && controls.stapleTitle) {
    text = `${text.replace(/[，,。；;！？!?\s]+$/, '')}，主食选${controls.stapleTitle}`
  }

  return text.replace(/([，,])\1+/g, '$1').trim()
}

/**
 * 格式化当前实际生效的请求摘要：优先展示已生效的人数、餐次、主食安排、忌口与限时，
 * 避免顶部状态条继续展示已被控制条覆盖的旧描述（原始输入仅保留在编辑草稿）。
 */
export function formatEffectiveSummary(opts: {
  people: number
  meal: 'lunch' | 'dinner'
  stapleMode: 'auto' | 'off' | 'custom'
  stapleTitle?: string
  restrictions?: string[]
  maxMinutes?: number
  vegetarian?: boolean
  vegan?: boolean
  effectiveRequest?: string
}): string {
  const mealLabel = opts.meal === 'lunch' ? '午餐' : '晚餐'
  const parts: string[] = [`${opts.people}人${mealLabel}`]

  if (opts.stapleMode === 'off') {
    parts.push('不吃主食')
  } else if (opts.stapleMode === 'custom' && opts.stapleTitle) {
    parts.push(`主食${opts.stapleTitle}`)
  }

  const uniqueRestrictions = [...new Set((opts.restrictions || []).map(x => String(x || '').trim()).filter(Boolean))]
  if (uniqueRestrictions.length) {
    parts.push(`避开${uniqueRestrictions.join('、')}`)
  }

  if (opts.vegan) {
    parts.push('纯素')
  } else if (opts.vegetarian) {
    parts.push('素食')
  }

  if (opts.maxMinutes !== undefined) {
    parts.push(`单菜≤${opts.maxMinutes}分`)
  }

  if (parts.length === 1 && opts.effectiveRequest) {
    const cleaned = opts.effectiveRequest
      .trim()
      .replace(/^(?:今天午餐|今晚晚餐|晚餐|午餐|(?:\d+|[零〇一二两三四五六七八九十]+)\s*个?人(?:用餐|吃饭)?)[，,\s]*/g, '')
      .replace(/^(?:今天午餐|今晚晚餐|(?:\d+|[零〇一二两三四五六七八九十]+)\s*个?人(?:用餐|吃饭)?)[，,\s]*/g, '')
      .trim()
    if (cleaned) parts.push(cleaned)
  }

  return parts.join(' · ')
}

/** 找出菜谱中命中用户「冰箱可能有」的食材名称 */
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
 * 严格按同一份本餐约束 + 手动排除列表，得出当前未入选且被排除的菜谱及原因。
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

const CLARIFY_NUT_ALL = '避开核桃/腰果/杏仁等树坚果（不含花生）'
const CLARIFY_NUT_AND_PEANUT = '同时避开树坚果和花生（最稳妥）'
const CLARIFY_SEAFOOD_ALL = '避开全部海鲜（鱼、虾、蟹、贝类）'
const CLARIFY_SHELLFISH = '仅避开虾和蟹'
const CLARIFY_SOY = '避开大豆和豆制品（含豆腐、酱油）'

/**
 * 把澄清按钮选项转成后端能明确解析的标准限制，并替换原文中的模糊过敏词，
 * 避免旧的模糊短语留存导致再次陷入澄清。
 */
export function applyClarificationToPrompt(originalText: string, choice: string): string {
  const text = String(originalText || '').trim()
  let canonical = choice
  let replacePattern: RegExp | null = null

  if (choice === CLARIFY_NUT_ALL) {
    canonical = '不能吃坚果'
    replacePattern = /(?:对\s*)?(?:坚果类|树坚果|果仁|坚果)\s*(?:过敏|不耐受)/g
  } else if (choice === CLARIFY_NUT_AND_PEANUT) {
    canonical = '不能吃坚果和花生'
    replacePattern = /(?:对\s*)?(?:坚果类|树坚果|果仁|坚果)\s*(?:过敏|不耐受)/g
  } else if (choice === CLARIFY_SEAFOOD_ALL) {
    canonical = '不能吃海鲜'
    replacePattern = /(?:对\s*)?(?:海鲜类|水产类|海产|水产|海鲜)\s*(?:过敏|不耐受)/g
  } else if (choice === CLARIFY_SHELLFISH) {
    canonical = '不能吃虾和蟹'
    replacePattern = /(?:对\s*)?(?:海鲜类|水产类|海产|水产|海鲜)\s*(?:过敏|不耐受)/g
  } else if (choice === CLARIFY_SOY) {
    canonical = '不能吃大豆'
    replacePattern = /(?:对\s*)?(?:豆类|豆制品|黄豆|大豆)\s*(?:过敏|不耐受)/g
  }

  if (replacePattern && replacePattern.test(text)) {
    return text.replace(replacePattern, canonical)
  }
  return text ? `${text}，${canonical}` : canonical
}

/**
 * 把服务端错误或前端检测到的未澄清过敏原转成普通家庭用户能听懂的提示与安全下一步。
 * 绝不把服务端举例词（如“例如鸡蛋、花生”）误当成用户原话，也绝不给未澄清过敏原放行兜底入口。
 */
export function friendlyAgentError(error: unknown, originalRequest = ''): FriendlyAgentErrorInfo {
  const code = String((error as any)?.code || (error as Error)?.message || error)
  const detail = String((error as any)?.detail || '')
  const userSrc = String(originalRequest || '').normalize('NFKC')

  if (code === 'AGENT_NEEDS_CLARIFICATION') {
    const isNut = /坚果|果仁|树坚果/.test(userSrc)
    const isSeafood = /海鲜|海产|水产/.test(userSrc)
    const isSoy = /豆类|豆制品/.test(userSrc)
    if (isNut) {
      return {
        title: '请确认坚果的忌口范围',
        message: '你提到了坚果相关忌口。树坚果（核桃、腰果、杏仁等）和花生在菜谱里分开判断，请选清楚要避开的范围，或回输入框写明具体食材。',
        isClarification: true,
        suggestions: [CLARIFY_NUT_ALL, CLARIFY_NUT_AND_PEANUT],
        canFallbackLocal: false,
      }
    }
    if (isSeafood) {
      return {
        title: '请确认海鲜的忌口范围',
        message: '你提到了海鲜相关忌口，请选一下要避开的范围，或回输入框写明具体食材。',
        isClarification: true,
        suggestions: [CLARIFY_SEAFOOD_ALL, CLARIFY_SHELLFISH],
        canFallbackLocal: false,
      }
    }
    if (isSoy) {
      return {
        title: '请确认豆类的忌口范围',
        message: '你提到了豆类相关忌口，是否同时避开豆腐、酱油等豆制品？',
        isClarification: true,
        suggestions: [CLARIFY_SOY],
        canFallbackLocal: false,
      }
    }
    return {
      title: '请先写明具体要避开的食材',
      message: '还没明确具体不能吃哪样食材，为了安全，暂时不生成菜单。点下方回去写明具体食材（如花生、鸡蛋、虾、牛奶、核桃等）即可。',
      isClarification: true,
      suggestions: [],
      canFallbackLocal: false,
    }
  }
  if (code === 'DEMO_BUDGET_EXHAUSTED') {
    return {
      title: '今天的推荐次数已用完',
      message: '今天在线搭配已到上限，可以先按现有菜谱帮你搭一桌，或明天再来。',
      isClarification: false,
      suggestions: [],
      canFallbackLocal: true,
    }
  }
  if (code === 'RATE_LIMITED' || code === 'DEMO_BUSY') {
    return {
      title: '现在用的人比较多',
      message: '可以先按现有菜谱帮你搭一桌，或者等几秒再试一次。',
      isClarification: false,
      suggestions: [],
      canFallbackLocal: true,
    }
  }
  if (code === 'AGENT_NOT_CONFIGURED' || code === 'MODEL_NOT_CONFIGURED') {
    return {
      title: '在线推荐暂未开启',
      message: '当前只能按家里现有菜谱和忌口为你基础搭配，复杂描述会忽略部分细节。',
      isClarification: false,
      suggestions: [],
      canFallbackLocal: true,
    }
  }
  const safeDetail = detail && !/TARO_APP_|URL|IP|ECONN|ERR_|statusCode|http|token|API/i.test(detail)
    ? detail.replace(/智能体/g, '推荐服务').replace(/本地规则引擎|本地配餐引擎/g, '现有菜谱规则')
    : ''
  return {
    title: '这次没能搭好菜单',
    message: safeDetail
      ? `${safeDetail}。你可以按现有菜谱先搭一桌，或改改想法再试一次。`
      : '网络有点忙，暂时没连上推荐服务。你可以先按现有菜谱搭一桌，或稍后再试一次。',
    isClarification: false,
    suggestions: [],
    canFallbackLocal: true,
  }
}

/** 菜品列表里的推荐理由转为自然家常表达；没有增量依据时不硬编重复分类文案 */
export function displayDishReason(
  rawReason: string | undefined,
  opts: { isWish?: boolean; isCustomStaple?: boolean } = {},
): string {
  if (opts.isWish) return '家人想吃'
  const reason = (rawReason || '').trim()
  if (opts.isCustomStaple || reason === '已指定主食' || reason === '自己选的主食') return '自己选的主食'
  if (reason === '同类换菜' || reason === '刚换的这道') return '刚换的这道'
  if (reason === '符合家庭偏好') return '已收藏'
  if (
    !reason ||
    reason === '响应家人点菜' ||
    reason === '兼顾菜品结构与多样性' ||
    reason === '荤素搭配' ||
    reason === '搭配主食' ||
    reason === '配餐主食' ||
    reason === '配餐主食 · 自动搭配'
  ) {
    return ''
  }
  return reason
}

const TRACE_NAME_MAP: Record<string, string> = {
  get_family_profile: '查看家人忌口与口味偏好',
  search_recipes: '翻找自家菜谱',
  get_recipe_detail: '核对菜谱里的食材和做法',
  propose_menu: '按人数和荤素搭配菜单',
}

/** 真实工具调用轨迹转为展开区可读说明 */
export function friendlyTraceLabel(step: { type: string; name?: string; detail: string; ms?: number }): string {
  if (step.name && TRACE_NAME_MAP[step.name]) {
    return step.ms && step.ms > 0 ? `${TRACE_NAME_MAP[step.name]}（${step.ms}ms）` : TRACE_NAME_MAP[step.name]
  }
  return step.detail
    .replace(/智能体/g, '推荐服务')
    .replace(/本地配餐引擎/g, '基础搭配')
}

/** 通用操作错误转为普通用户能听懂的原因，原始信息仅记入控制台日志 */
export function friendlyErrorMessage(error: unknown, fallbackMessage: string): string {
  const code = String((error as any)?.code || (error as Error)?.message || error || '')
  const detail = String((error as any)?.detail || '')
  if (code) console.warn('[cooking-atlas]', code, detail)

  if (/OWNER_REQUIRED/i.test(code)) return '只有掌勺者可以做这项操作'
  if (/MEAL_CONSTRAINT_CONFLICT/i.test(code)) return detail || '有菜品和家人的忌口或时间要求冲突'
  if (/RECIPE_NOT_FOUND/i.test(code)) return '这道菜谱已经被删掉了，请刷新后再试'
  if (/TRIAL_CODE_INVALID/i.test(code)) return '试用码不对，请核对后再输入'
  if (/TRIAL_LOGIN_DISABLED/i.test(code)) return '目前还没有开放试用码登录，请联系家庭空间创建人'
  if (/SPACE_NOT_FOUND|INVITE_CODE/i.test(code)) return '没找到对应的家庭图鉴，请核对邀请码'
  if (/UNAUTHORIZED/i.test(code)) return '登录已经过期，请重新进入'
  if (/PHOTO_INVALID/i.test(code)) return '请选 5MB 以内的 JPG、PNG 或 WebP 照片'
  if (/ALBUM_PERMISSION_DENIED/i.test(code)) return '需要先开启相册权限，才能保存菜谱图片'
  if (/REQUEST_TOO_LONG/i.test(code)) return '写得太长了，请精简到 500 字以内'
  if (/NETWORK|timeout|ECONN|Failed to fetch|request:fail/i.test(code + ' ' + detail)) {
    return '网络连接不太稳定，请稍后再试一次'
  }
  if (/[\u4e00-\u9fa5]/.test(detail) && !/[A-Z_]{4,}|http|IP|ERR_|statusCode/i.test(detail)) {
    return detail
  }
  if (/[\u4e00-\u9fa5]/.test(code) && !/[A-Z_]{4,}|http|IP|ERR_|statusCode/i.test(code)) {
    return code
  }
  return fallbackMessage
}
