/**
 * 配餐自然语言条件的纯 TS 规则：服务端与前端共用。
 * 不依赖 Node、浏览器、网络、环境变量或任何凭据。
 */

import type { Dish } from '../contract'

export type RecommendConstraints = {
  servings: number
  maxMinutes: number | null
  tired: boolean
  noOil: boolean
  usePantry: boolean
  avoidSpicy: boolean
  avoidTerms: string[]
}

export const PANTRY_ALIAS_GROUPS: string[][] = [
  ['番茄', '西红柿'],
  ['土豆', '马铃薯', '洋芋'],
  ['洋葱', '圆葱', '洋葱丝', '洋葱丁'],
  ['黄瓜', '青瓜'],
  ['西兰花', '西蓝花'],
  ['大蒜', '蒜', '蒜瓣', '蒜末', '蒜蓉', '蒜泥', '蒜片'],
  ['生姜', '姜', '姜片', '姜丝', '姜末', '老姜'],
  ['小葱', '葱', '香葱', '葱花', '大葱', '葱段'],
  ['鸡蛋', '土鸡蛋', '蛋', '蛋液', '鸡蛋液'],
  ['青菜', '油菜', '小白菜', '上海青'],
  ['食用油', '植物油'],
  ['食盐', '盐', '精盐'],
  ['大米', '粳米', '米'],
  ['猪肉', '瘦肉', '猪瘦肉', '瘦猪肉', '里脊肉', '猪里脊', '猪里脊肉', '肉丝', '肉末', '肉片'],
  ['五花肉', '猪五花', '猪五花肉'],
  ['牛肉', '牛里脊', '瘦牛肉', '牛腩'],
  ['鸡肉', '鸡胸肉', '鸡腿肉'],
  ['虾仁', '鲜虾仁', '虾'],
]

export function normalizeName(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '')
}

export function normalizeText(value: string): string {
  return value.normalize('NFKC').toLowerCase()
}

export function aliasGroupFor(value: string): string[] | undefined {
  const target = normalizeName(value)
  return PANTRY_ALIAS_GROUPS.find(list => list.some(alias => normalizeName(alias) === target))
}

/** 精确同名或同一别名组命中；不做包含匹配，避免“鸡蛋面”命中“鸡蛋”。 */
export function ingredientMatches(term: string, ingredientName: string): boolean {
  const target = normalizeName(term)
  const ing = normalizeName(ingredientName)
  if (!target || !ing) return false
  if (target === ing) return true
  const group = aliasGroupFor(target)
  return group ? group.some(alias => normalizeName(alias) === ing) : false
}

const SPICY_RE = /辣|麻婆|剁椒|泡椒|麻辣|水煮鱼|水煮肉|花椒|藤椒|小米椒|朝天椒|红油/

function aliasAppearsInText(alias: string, text: string): boolean {
  if (!alias) return false
  if (alias === '葱') return text.replace(/洋葱|圆葱/g, '').includes('葱')
  if (alias === '米') {
    return text.replace(/小米|糯米|玉米|薏米|高粱米|花生米|虾米/g, '').includes('米')
  }
  return text.includes(alias)
}

function avoidanceTermInText(term: string, text: string): boolean {
  if (!term) return false
  if (term === '葱' || term === '米') return aliasAppearsInText(term, text)
  if (text.includes(term)) return true
  const group = aliasGroupFor(term)
  if (!group) return false
  return group.some(alias => aliasAppearsInText(normalizeName(alias), text))
}

/**
 * 只按菜名、分类、用料与备注识别明确忌口；口味辅助，不构成医疗建议或安全保证。
 * 照片轻录等没有用料记录的菜仍可由菜名/分类命中。
 */
export function conflictsWithAvoidance(
  dish: Pick<Dish, 'title' | 'category' | 'ingredients'>,
  c: Pick<RecommendConstraints, 'avoidSpicy' | 'avoidTerms'>,
): boolean {
  const ingredients = Array.isArray(dish.ingredients) ? dish.ingredients : []
  const parts = [
    dish.title,
    dish.category,
    ...ingredients.flatMap(item => [item?.name, item?.note]),
  ].filter((value): value is string => typeof value === 'string')
  const search = normalizeText(parts.join(' '))
  const terms = (Array.isArray(c.avoidTerms) ? c.avoidTerms : [])
    .map(term => normalizeText(typeof term === 'string' ? term : '').trim())
    .filter(Boolean)
  if (!search) return false
  const avoidSpicy = c.avoidSpicy || terms.some(term => term.includes('辣'))
  if (avoidSpicy && SPICY_RE.test(search)) return true
  if (!terms.length) return false
  const names = ingredients
    .map(item => (item && typeof item.name === 'string' ? item.name : ''))
    .filter(Boolean)
  return terms.some(term =>
    avoidanceTermInText(term, search) || names.some(name => ingredientMatches(term, name)),
  )
}

export function parseChineseNumber(token: string): number | null {
  if (/^\d+$/.test(token)) return Number(token)
  const digits: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  if (token === '十') return 10
  if (token.length === 1) return digits[token] ?? null
  if (token.includes('十')) {
    const [tensRaw, onesRaw] = token.split('十')
    const tens = tensRaw ? digits[tensRaw] : 1
    const ones = onesRaw ? digits[onesRaw] : 0
    if (tens === undefined || ones === undefined) return null
    return tens * 10 + ones
  }
  return null
}

export function extractMinutesFromText(text: string): number | null {
  const found: number[] = []
  let working = text
  if (/(?:一个半|1个半)\s*(?:小时|钟)/.test(working)) {
    found.push(90)
    working = working.replace(/(?:一个半|1个半)\s*(?:小时|钟)/g, '')
  }
  if (/(?:半|半个)\s*(?:小时|钟)/.test(working)) found.push(30)
  if (/一刻钟/.test(working)) found.push(15)
  const digitMinutes = working.match(/(\d{1,3})\s*(?:分钟|min)/i)
  if (digitMinutes) found.push(Number(digitMinutes[1]))
  const cnMinutes = working.match(/([一二两三四五六七八九十]{1,3})\s*(?:分钟|min)/i)
  if (cnMinutes) {
    const value = parseChineseNumber(cnMinutes[1])
    if (value !== null) found.push(value)
  }
  const hours = working.match(/(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*(?:个)?\s*小时/)
  if (hours) {
    const value = parseChineseNumber(hours[1])
    if (value !== null) found.push(value * 60)
  }
  const valid = found.filter(n => Number.isFinite(n) && n > 0 && n <= 1440)
  return valid.length ? Math.min(...valid) : null
}

const STOP_AVOID_TERMS = new Set(['了', '的', '太油', '油腻', '太油腻', '什么', '太多', '很多', '这个', '那个', '东西', '重口'])

export function parseConstraints(text: string): RecommendConstraints {
  let working = text
  let servings = 2
  const servingsMatch = working.match(/(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*(?:个|位)?\s*(?:人|人份)/)
  if (servingsMatch) {
    const value = parseChineseNumber(servingsMatch[1])
    if (value !== null && value >= 1) servings = Math.min(20, Math.max(1, Math.floor(value)))
  }

  const maxMinutes = extractMinutesFromText(working)
  const tired = /累了|好累|太累|比较累|挺累|有点累|疲惫|不想做饭|不想麻烦|省事|简单(?:点|的)?|快手|轻松|越简单越好|不要太麻烦/.test(working)
  let noOil = /少油|清淡|不油腻|不太油腻|不想吃.{0,4}油|低油|少盐|健康(?:点|些)?|减脂|轻食/.test(working)
  if (/不吃太油|不要油腻|别太油|不要太油|不要太油腻|不想吃太油/.test(working)) noOil = true
  const usePantry = /冰箱|存货|库存|现有食材|家中食材|家里食材|清库存|清冰箱|消耗掉|用掉|有什么食材|(?:家里|家中|手头|厨房里?)(?:也|还)?(?:有(?!点)|还剩|剩下?|剩着|存着|放着|现有|存的|存货)/.test(working)

  let avoidSpicy = /不吃辣|不要辣|不能吃辣|忌辣|少辣|免辣|不辣/.test(working)
  const avoidTerms: string[] = []
  const avoidPattern = /(?:不想吃|不要吃|不能吃|不吃|别吃|不要|别放|不放|不加|别加|忌口?)/g
  const avoidStop = /[，。；,.;:：!?！？\n\s0-9]|就行|即可|就好|也可以|都行|但是|不过|然后|另外|还有|家里|家中|冰箱|厨房|想|要|吃/
  const avoidMatches = [...working.matchAll(avoidPattern)]
  for (let i = 0; i < avoidMatches.length; i++) {
    const match = avoidMatches[i]
    const start = (match.index ?? 0) + match[0].length
    const end = avoidMatches[i + 1]?.index ?? working.length
    // 「忌口：鸡蛋 和 大蒜」里的排版空格不应截断清单，换行仍可结束一条要求。
    const raw = working.slice(start, end)
      .replace(/^[ \t]*[:：]?[ \t]*/, '')
      .replace(/[ \t]*([和跟与及、])[ \t]*/g, '$1')
    const stopIndex = raw.search(avoidStop)
    const head = stopIndex >= 0 ? raw.slice(0, stopIndex) : raw
    for (const piece of head.split(/和|跟|与|及|、/)) {
      let term = piece.trim().replace(/(?:吧|了|的|啊|呀|哦|也|都|还|又)+$/, '')
      if (term.includes('辣')) avoidSpicy = true
      if (!term || STOP_AVOID_TERMS.has(term)) continue
      if (!/^[一-龥A-Za-z]+$/.test(term)) continue
      if (/的|了|^太|^多|^什么/.test(term)) continue
      const normalized = term.normalize('NFKC').toLowerCase()
      if (!avoidTerms.includes(normalized)) avoidTerms.push(normalized)
    }
  }

  return { servings, maxMinutes, tired, noOil, usePantry, avoidSpicy, avoidTerms }
}

const PANTRY_TOKEN_STOP = /什么|怎么|就|做|吃|买|喝|半小时|分钟|一桌|清淡|少油/

/** 把“番茄鸡蛋”这类连写的常见食材拆成已知别名；拆不全就保留原词，不猜。 */
function splitMentionedToken(token: string): string[] {
  const normalized = normalizeName(token)
  const aliases = [...new Set(PANTRY_ALIAS_GROUPS.flat().map(normalizeName))]
    .filter(alias => alias.length >= 2)
    .sort((a, b) => b.length - a.length)
  const pieces: string[] = []
  let index = 0
  while (index < normalized.length) {
    const hit = aliases.find(alias => normalized.startsWith(alias, index))
    if (!hit) return [token]
    pieces.push(hit)
    index += hit.length
  }
  return pieces.length > 1 ? pieces : [token]
}

/** 从「家里还有半颗洋葱和一些瘦肉」这类表达里提取食材名，只用于本次优先加权，不写入库存。 */
export function extractMentionedPantry(
  text: string,
  avoidTerms: string[],
): Array<{ original: string; normalized: string }> {
  const out: Array<{ original: string; normalized: string }> = []
  const seen = new Set<string>()
  const blocked = avoidTerms.map(normalizeName).filter(Boolean)
  const pattern = /(?:家里|家中|冰箱里?|厨房里?|手头)(?:也|还)?(?:有|剩下?|剩着|存着|放着|现有|还剩)\s*([^，。；,.;!?！？\n]+)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) {
    for (const part of match[1].split(/以及|还有|和|、|与|跟|及|，|,|\s+/)) {
      let token = part.trim().replace(/^(?:还有|还|有|剩下?)\s*/, '')
      for (let i = 0; i < 2; i++) {
        // 五花肉、三文鱼和八角的首字属于食材名。数字只有跟着量词时才能剥离。
        token = token.replace(/^(?:一些|一点|(?:半|几|[一二两三四五六七八九十\d]+)(?:千克|公斤|[颗根个块片把碗杯勺斤克条只棵瓣头朵袋包盒瓶罐撮]))/, '')
      }
      token = token.replace(/[的了]$/, '').trim()
      if (!token || token.length > 12) continue
      if (!/^[一-龥A-Za-z][一-龥A-Za-z0-9]*$/.test(token) || PANTRY_TOKEN_STOP.test(token)) continue
      for (const piece of splitMentionedToken(token)) {
        const normalized = normalizeName(piece)
        if (blocked.some(term => normalized === term || normalized.includes(term))) continue
        if (seen.has(normalized)) continue
        seen.add(normalized)
        out.push({ original: piece, normalized })
        if (out.length >= 20) return out
      }
    }
  }
  return out
}
