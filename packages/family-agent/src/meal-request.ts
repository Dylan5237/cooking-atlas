import {knownMealRestriction} from '@cooking-atlas/meal-engine'
import type {MealConstraints} from '@cooking-atlas/meal-engine'
import type {FamilyAgentData} from './index'

const NUMBER = '(?:\\d+(?:\\.\\d+)?|[零〇一二两三四五六七八九十百千]+)'
const DURATIONS = new RegExp(
  `(?<halfHour>半\\s*个?\\s*小时)|(?<hours>${NUMBER})\\s*个?\\s*(?<half>半)?\\s*小时(?:\\s*(?<extra>${NUMBER})\\s*分(?:钟)?)?|(?<minutes>${NUMBER})\\s*分(?:钟)?`,
  'g',
)
const CLOCK_TIME = new RegExp(`${NUMBER}\\s*(?:点(?:半|钟|\\s*${NUMBER}\\s*分?)?|:\\s*\\d{2})(?!餐)`, 'g')
const COOKING_TIME = /做(?:好|饭|菜|完|出)|烹饪|烹调|下厨|备餐|准备|耗时|用时|花时|每道|上限|控制在|不超过|不能超过|不要超过|别超过|不多于|最多|限时|之内|以内|内|搞定|完成|能吃上/
const NON_COOKING_TIME = /^(?:后|前|以后|之前|之后)(?!能)|^(?:左右)?(?:到家|到店|下班|出门|接人|提醒|跑步|运动|步行|开车|送达|以前吃过)/
const PRECEDED_BY_NON_COOKING = /(?:提前|距离|还差|倒计时|跑步|等(?:待)?|步行|开车|路程)\s*$/
const CLAUSE_END = /[，,。；;！？!?\n]/

function readNumber(value: string): number {
  if (/^\d/.test(value)) return Number(value)
  const digits = '零一二三四五六七八九'
  const units: Record<string, number> = {十: 10, 百: 100, 千: 1000}
  let total = 0
  let section = 0
  for (const char of value.replace(/两/g, '二').replace(/〇/g, '零')) {
    if (units[char]) {
      total += (section || 1) * units[char]
      section = 0
    } else {
      section = section * 10 + digits.indexOf(char)
    }
  }
  return total + section
}

function cookingTime(text: string): {maxMinutes?: number; nonCookingTime: boolean} {
  const withoutClock = text.replace(CLOCK_TIME, '')
  const durations = [...withoutClock.matchAll(DURATIONS)]
  const limits = durations.flatMap(match => {
    const preceding = withoutClock.slice(0, match.index).split(CLAUSE_END)
    const before = preceding[preceding.length - 1].trim()
    const after = withoutClock.slice(match.index + match[0].length).split(CLAUSE_END)[0].trim()
    if (NON_COOKING_TIME.test(after) || PRECEDED_BY_NON_COOKING.test(before)) return []
    if (/^数|^成绩|^评分/.test(after) || /(?:得分|扣了|评分|打分|打了|成绩)\s*$/.test(before)) return []
    const standalone = /^(?:最好|大约|约|希望|尽量)?$/.test(before) && /^(?:左右)?$/.test(after)
    if (!standalone && !COOKING_TIME.test(before + after) && !/快手|简单快/.test(before + after)) return []
    const {halfHour, hours, half, extra, minutes} = match.groups!
    const limit = halfHour ? 30 : hours ? readNumber(hours) * 60 + (half ? 30 : 0) + (extra ? readNumber(extra) : 0) : readNumber(minutes)
    return [Math.floor(limit)]
  })
  if (limits.length) return {maxMinutes: Math.min(...limits), nonCookingTime: false}
  if (/快手|快点|简单快/.test(withoutClock)) return {maxMinutes: 35, nonCookingTime: false}
  return {nonCookingTime: withoutClock !== text || durations.length > 0}
}

function requestedServings(text: string): number | undefined {
  const diners = text.split(CLAUSE_END).filter(clause => !/过敏|忌口/.test(clause) || /吃饭|用餐|就餐|配餐|安排/.test(clause)).join('，')
  const total = diners.match(new RegExp(`(${NUMBER})\\s*个?\\s*人`))
  if (total) return readNumber(total[1])
  const groups = [...diners.matchAll(new RegExp(`(${NUMBER})\\s*(?:(?:位|名|个)\\s*)?(?:成年人|成人|大人|孩子|儿童|小孩|长辈|老人)`, 'g'))]
  if (groups.length) return groups.reduce((sum, match) => sum + readNumber(match[1]), 0)
  const guests = diners.match(new RegExp(`(?:给|为|共)\\s*(${NUMBER})\\s*(?:位|名)(?=\\s|就餐|用餐|吃饭|[，,。；;！？!?]|$)`))
  return guests ? readNumber(guests[1]) : undefined
}

const NO_STAPLE = /(?:不(?:需要|想要|想吃|搭配|准备|安排|提供|配|加|吃|用|要)|别(?:放|加|配|安排|做)?|无|去掉|省略|取消|省掉)\s*(?:再|加|做|准备|提供|搭配|安排|额外的|任何|一份)*\s*主食|主食(?:的话|就|可以)?(?:不要|不用|不吃|免了|取消|省略)/
const WITHOUT_OR_DISH = /(?:不能|不可|不许|不可以|严禁)(?:吃|碰|接触|食用|摄入|添加|放|用)|忌口(?:的食材)?\s*(?:是|为|有|包括|[:：])\s*|不(?:吃|碰|含|加|放|用|想吃)|避(?:免(?:使用|吃|食用|用|放)?|开)|忌食|禁食|禁用|禁止(?:吃|放|用)?|不要(?:加|吃|放|安排|配|搭配|准备|用)?|别(?:吃|加|放|配|安排|用|做)?|(?:^|[要择])无(?:需)?/
const NEEDS_TARGET = /(?:不能|不可|不许|不可以|严禁)(?:吃|碰|接触|食用|摄入|添加|放|用)|忌口|不吃|不碰|不含|避开|忌食|禁食|禁用|禁止/
const ALLERGY = /过敏|不耐受/
const PROFILE_REFERENCE = /(?:家庭|家里|现有)?档案(?:里|中|中的|里的)?(?:的)?(?:过敏|忌口|食材限制|要求|限制)?/
const WITHOUT_DIET = /^(?:荤(?:菜|食|腥)?|肉(?:类)?|主食)(?:的?便当|了|吧)?$/

function cleanTarget(raw: string, members: string[]): string {
  let text = raw.trim().replace(/^(?:因为|请|提醒|注意|本餐|这餐|这顿|今天|今晚|另外|照顾|麻烦|其实|家里有?|全家|医生说|但是|但|只有)+\s*/, '')
  const member = members.find(name => text.startsWith(name))
  if (member) text = text.slice(member.length).trim()
  return text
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

function mealTargets(clause: string): {raw: string; required: boolean} | undefined {
  const explicitAllergen = clause.match(/(?:过敏原|忌口)\s*(?:是|为|有|包括|[:：])\s*(.*)|(?:过敏|忌口)\s*\(([^)]+)\)/)
  if (explicitAllergen) return {raw: explicitAllergen[1] ?? explicitAllergen[2], required: true}
  const allergy = clause.match(/^(.*?)(?:过敏|不耐受)/)
  if (allergy) {
    // 同一分句仍有其他未分隔的过敏描述，避免只解析第一项。
    const rest = clause.slice(allergy[0].length)
    return {raw: ALLERGY.test(rest) ? '' : allergy[1], required: true}
  }
  const backwards = clause.match(/^(.+?)(?:不要|不吃|别放|不加)(?:了|吧)?$/)
  if (backwards) return {raw: backwards[1], required: NEEDS_TARGET.test(backwards[0])}
  const without = clause.match(WITHOUT_OR_DISH)
  if (without) return {raw: clause.slice(without.index! + without[0].length), required: NEEDS_TARGET.test(without[0])}
  if (NEEDS_TARGET.test(clause)) return {raw: '', required: true}
  return undefined
}

export function interpretMealRequest(request: string, data: FamilyAgentData) {
  const text = request.normalize('NFKC')
  const restrictions = new Set(data.profile.restrictions.map(restriction => restriction.ingredient.trim()).filter(Boolean))
  const excludedRecipeIds = new Set<string>()
  const exclusionText = text.replace(/(?:没有|并无|无)(?:任何|已知(?:的)?)?(?:食物|食材)?(?:过敏(?:史|问题|情况)?(?!原)(?:和忌口)?|忌口)|(?:不会|从不|不)过敏/g, '')
  const dietText = exclusionText.replace(/(?:不要|不用|不必|无需|不需要|不想|非)\s*(?:全素|纯素|素食|吃素|素餐|素便当)/g, '')
  let vegetarian = /素食|吃素|素餐|素便当|全素|纯素|纯植物|无荤|全(?:部|桌)素菜|\bvegan\b|\bvegetarian\b/i.test(dietText)
  const vegan = /纯素|全素|严格素食|纯植物|\bvegan\b/i.test(dietText)
  let noStaple = NO_STAPLE.test(exclusionText)
  let clarification: string | undefined
  const members = data.profile.members.map(member => member.name).filter(Boolean).sort((a, b) => b.length - a.length)
  const clauses = exclusionText.replace(/(过敏|不耐受)(?:、|(?=(?:所以)?(?:不能|不要|不吃|不碰|不含|避开)))/g, '$1，')
    .split(/(?:[，,。；;！？!?\n]|(?=(?:也|且|并且|还)(?:对|不能|不要|不吃|不碰|不含|避开)))/)
  for (const clause of clauses) {
    if (PROFILE_REFERENCE.test(clause) && restrictions.size && /(?:按|遵守|参考|考虑|见|看).*(?:档案)|(?:过敏|忌口).*(?:档案)/.test(clause)) continue
    const targets = mealTargets(clause)
    if (!targets) continue
    const targetList = splitTargetList(targets.raw).map(item => cleanTarget(item, members))
    for (const target of targetList) {
      if (WITHOUT_DIET.test(target)) {
        if (target.startsWith('主食')) noStaple = true
        else vegetarian = true
        continue
      }
      const restriction = knownMealRestriction(target.replace(/^辣的菜$|^辣的食物$/, '辣'), data.recipes)
      if (restriction) {
        restrictions.add(restriction)
        continue
      }
      const recipe = data.recipes.find(recipe => recipe.title === target)
      if (recipe && !ALLERGY.test(clause)) {
        excludedRecipeIds.add(recipe.id)
        continue
      }
      if (targets.required) clarification = '请说明本餐需要避开的具体食材（例如鸡蛋、花生），我再配餐。'
    }
  }

  const {maxMinutes, nonCookingTime} = cookingTime(text)
  const servings = requestedServings(text)
  const dinner = /晚餐|晚饭|今晚|晚上|傍晚/.test(text)
  const mealType = dinner ? 'dinner' as const : /午饭|午餐|中午|午间|便当/.test(text) ? 'lunch' as const : undefined
  const constraints: MealConstraints = {restrictions: [...restrictions]}
  if (maxMinutes !== undefined) constraints.maxMinutes = maxMinutes
  if (vegetarian) constraints.vegetarian = true
  if (vegan) constraints.vegan = true
  if (noStaple) constraints.staplePolicy = 'none'
  if (excludedRecipeIds.size) constraints.excludedRecipeIds = [...excludedRecipeIds]
  return {constraints, servings, mealType, clarification, nonCookingTime}
}
