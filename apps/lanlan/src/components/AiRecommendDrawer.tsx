import { dishEnergy, sumEnergy } from '../../shared/energy'
import { EnergySummary } from './EnergySummary'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Dish } from '../../contract'
import { ApiError, callAi } from '../lib/api'
import { useApp } from '../state/AppContext'
import '../styles/dinner-flow.css'
import '../styles/ux-polish.css'
import { Drawer } from './Drawer'
import { DishFallbackCard } from './DishFallbackCard'
import { PhotoFrame } from './PhotoFrame'
import { RefreshIcon, SparkleIcon, SwapIcon } from './Icons'

const QUICK_PROMPTS: Array<{ text: string; maxMinutes?: number }> = [
  { text: '清淡好消化，30 分钟内开饭', maxMinutes: 30 },
  { text: '两菜一汤，带个下饭荤菜' },
  { text: '家里剩菜不多，快手解决' },
  { text: '周末慢慢炖一道硬菜' },
]

const TABLE_TIME_OPTIONS: Array<{ label: string; val: number | undefined }> = [
  { label: '不限时长', val: undefined },
  { label: '20分钟内', val: 20 },
  { label: '30分钟内', val: 30 },
  { label: '45分钟内', val: 45 },
  { label: '60分钟内', val: 60 },
  { label: '90分钟内', val: 90 },
]

const PANTRY_ALIAS_GROUPS: string[][] = [
  ['番茄', '西红柿'],
  ['土豆', '马铃薯'],
  ['大蒜', '蒜', '蒜瓣', '蒜末', '蒜蓉', '蒜泥'],
  ['生姜', '姜', '姜片', '姜丝', '姜末', '老姜'],
  ['小葱', '葱', '香葱', '葱花', '大葱', '葱段'],
  ['鸡蛋', '土鸡蛋', '蛋', '蛋液'],
  ['青菜', '油菜', '小白菜', '上海青'],
  ['食用油', '植物油'],
  ['食盐', '盐', '精盐'],
  ['大米', '粳米', '米'],
  ['猪肉', '瘦肉', '五花肉', '里脊肉', '肉丝', '肉末', '肉片', '肉'],
]

const PANTRY_TOKEN_STOP = /什么|怎么|就|做|吃|买|喝/

function normalizeTokenName(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '')
}

function parseCnNumToken(token: string): number | null {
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

function extractTextMinutes(text: string): number | null {
  if (!text.trim()) return null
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
    const val = parseCnNumToken(cnMinutes[1])
    if (val !== null) found.push(val)
  }
  const hours = working.match(/(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*(?:个)?\s*小时/)
  if (hours) {
    const val = parseCnNumToken(hours[1])
    if (val !== null) found.push(val * 60)
  }
  const valid = found.filter(n => Number.isFinite(n) && n > 0 && n <= 1440)
  return valid.length ? Math.min(...valid) : null
}

function extractMentionedIngredients(text: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const pattern = /(?:家里|家中|冰箱里?|厨房里?)(?:还)?(?:有|剩下?|存着|放着|现有|还剩)\s*([^，。；,.;!?！？\n]+)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) {
    for (const part of match[1].split(/以及|还有|和|、|与|跟/)) {
      let token = part.trim().replace(/^(?:还有|还|有|剩下?)\s*/, '')
      for (let i = 0; i < 2; i++) {
        token = token.replace(
          /^(?:一些|一点|半|几|[一二两三四五六七八九十\d]+)(?:[颗根个块片把碗杯勺斤克条只棵瓣头朵袋包盒瓶罐撮])?/,
          '',
        )
      }
      token = token.replace(/[的了]$/, '').trim()
      if (!token || token.length > 12) continue
      if (!/^[一-龥A-Za-z][一-龥A-Za-z0-9]*$/.test(token) || PANTRY_TOKEN_STOP.test(token)) continue
      const normalized = normalizeTokenName(token)
      if (seen.has(normalized)) continue
      seen.add(normalized)
      out.push(token)
      if (out.length >= 20) return out
    }
  }
  return out
}

function detectUsesPantryText(text: string): boolean {
  return /冰箱|存货|库存|现有食材|家中食材|家里食材|清库存|清冰箱|消耗掉|用掉|有什么食材|(?:家里|家中)(?:还?有|还剩|剩|存的|现有|存货)/.test(
    text,
  )
}

function tokenMatchesIngredient(term: string, ingredientName: string): boolean {
  const target = normalizeTokenName(term)
  const ing = normalizeTokenName(ingredientName)
  if (!target || !ing) return false
  if (ing === target) return true
  const group = PANTRY_ALIAS_GROUPS.find(list =>
    list.some(alias => normalizeTokenName(alias) === target),
  )
  if (group && group.some(alias => normalizeTokenName(alias) === ing)) return true
  if (target.length >= 2 && ing.includes(target)) return true
  if (ing.length >= 2 && target.includes(ing)) return true
  return false
}

function dishUsesTerm(dish: Dish, term: string): boolean {
  return dish.ingredients.some(item => tokenMatchesIngredient(term, item.name))
}

function splitMessageSentences(message: string): string[] {
  return message
    .split(/(?<=[。！？!?])\s*/)
    .map(s => s.trim())
    .filter(Boolean)
}

type RecommendResult = {
  source: 'ai' | 'local'
  requestedExternal: boolean
  message: string
  dishIds: string[]
  lockedIds: string[]
  appliedText: string
  appliedMaxMinutes: number | undefined
  appliedUseHistory: boolean
  suggestion?: string
}

type PendingAction = 'initial' | 'swap' | 'refresh' | null

type Props = {
  open: boolean
  onClose: () => void
  onOrderReady: () => void
}

function summarizeTableMinutes(dishes: Dish[]): {
  knownMinutes: number
  unknownCount: number
  headline: string
} {
  let knownMinutes = 0
  let unknownCount = 0
  for (const dish of dishes) {
    if (typeof dish.minutes === 'number' && Number.isFinite(dish.minutes) && dish.minutes > 0) {
      knownMinutes += dish.minutes
    } else {
      unknownCount += 1
    }
  }
  if (dishes.length === 0) {
    return { knownMinutes: 0, unknownCount: 0, headline: '暂无推荐菜品' }
  }
  if (knownMinutes === 0) {
    return { knownMinutes: 0, unknownCount, headline: `整桌 ${dishes.length} 道（耗时待补）` }
  }
  if (unknownCount > 0) {
    return {
      knownMinutes,
      unknownCount,
      headline: `整桌约 ${knownMinutes} 分钟起（另有 ${unknownCount} 道未填耗时）`,
    }
  }
  return { knownMinutes, unknownCount: 0, headline: `整桌合计约 ${knownMinutes} 分钟` }
}

function haveSameDishSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const setA = new Set(a)
  return b.every(id => setA.has(id))
}

function mergeLockedIds(candidateIds: string[], lockedIds: string[], activeMap: Map<string, Dish>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const id of lockedIds) {
    if (activeMap.has(id) && !seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  for (const id of candidateIds) {
    if (activeMap.has(id) && !seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

export function AiRecommendDrawer({ open, onClose, onOrderReady }: Props) {
  const { state, isOnline, tray, setTrayDishes, executeCommand, isCommandBusy } = useApp()

  const [text, setText] = useState('')
  const [maxMinutes, setMaxMinutes] = useState<number | undefined>(undefined)
  const [useHistory, setUseHistory] = useState(true)
  const [consent, setConsent] = useState(false)
  const [keepTrayDishes, setKeepTrayDishes] = useState(false)
  const [preserveExtraTrayOnAdopt, setPreserveExtraTrayOnAdopt] = useState(true)

  const [loading, setLoading] = useState(false)
  const [pendingAction, setPendingAction] = useState<PendingAction>(null)
  const [swappingDishId, setSwappingDishId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [inlineNotice, setInlineNotice] = useState<string | null>(null)
  const [result, setResult] = useState<RecommendResult | null>(null)

  const [lastUsedConsent, setLastUsedConsent] = useState(false)
  const [wishSentForSuggestion, setWishSentForSuggestion] = useState(false)

  const abortRef = useRef<AbortController | null>(null)
  const reqSeqRef = useRef(0)
  const isOpenRef = useRef(open)
  isOpenRef.current = open
  const stateRef = useRef(state)
  stateRef.current = state
  const triedSwapExcludedRef = useRef<Record<string, string[]>>({})
  const triedTableExcludedRef = useRef<string[]>([])

  const activeDishMap = useMemo(() => {
    const map = new Map<string, Dish>()
    if (!state) return map
    for (const d of state.dishes) {
      if (!d.archived) map.set(d.id, d)
    }
    return map
  }, [state])

  const activeTrayIds = useMemo(
    () => tray.dishIds.filter(id => activeDishMap.has(id)),
    [tray.dishIds, activeDishMap],
  )

  const activeTrayTitles = useMemo(
    () => activeTrayIds.map(id => activeDishMap.get(id)?.title).filter((t): t is string => Boolean(t)),
    [activeTrayIds, activeDishMap],
  )

  // 每次关闭抽屉或组件卸载：立刻作废未完成请求，重置授权勾选与单次会话态，防止下次默认已授权或旧结果回写
  useEffect(() => {
    if (!open) {
      reqSeqRef.current += 1
      abortRef.current?.abort()
      abortRef.current = null
      setConsent(false)
      setLastUsedConsent(false)
      setLoading(false)
      setPendingAction(null)
      setSwappingDishId(null)
      setError(null)
      setInlineNotice(null)
      setResult(null)
      setWishSentForSuggestion(false)
      triedSwapExcludedRef.current = {}
      triedTableExcludedRef.current = []
      return
    }
    setConsent(false)
    setLastUsedConsent(false)
    setError(null)
    setInlineNotice(null)
    setPreserveExtraTrayOnAdopt(true)
    setKeepTrayDishes(activeTrayIds.length > 0 && activeTrayIds.length <= 3)
  }, [open])

  useEffect(() => {
    return () => {
      reqSeqRef.current += 1
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [])

  if (!state) return null

  function getLatestActiveMap(): Map<string, Dish> {
    const latest = stateRef.current
    const map = new Map<string, Dish>()
    if (!latest) return map
    for (const dish of latest.dishes) {
      if (!dish.archived) map.set(dish.id, dish)
    }
    return map
  }

  function handleCancelRequest() {
    reqSeqRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    setLoading(false)
    setPendingAction(null)
    setSwappingDishId(null)
    if (result) {
      setError(null)
      setInlineNotice('已取消这次请求，已为你保留当前搭配。')
    } else {
      setError('已取消本次配餐请求。')
    }
  }

  async function requestRecommendOnce(
    params: {
      useConsent: boolean
      excludeIds?: string[]
      keepIds?: string[]
    },
    signal: AbortSignal,
  ) {
    const cleanText = text.trim() || '今晚帮我们搭一桌合口味的家常菜'
    return callAi(
      {
        task: 'recommend',
        text: cleanText,
        ...(maxMinutes ? { maxMinutes } : {}),
        ...(params.excludeIds?.length ? { excludeIds: params.excludeIds } : {}),
        ...(params.keepIds?.length ? { keepIds: params.keepIds } : {}),
        consent: params.useConsent,
        useHistory,
      },
      signal,
    )
  }

  async function runInitialRecommend(useConsent: boolean) {
    setError(null)
    setInlineNotice(null)
    if (useConsent && !consent) {
      setError('请先勾选下方的外发同意项，或直接用本店规则配一桌。')
      return
    }

    const seq = ++reqSeqRef.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setLoading(true)
    setPendingAction('initial')
    setSwappingDishId(null)
    setLastUsedConsent(useConsent)

    const initialKeepIds = keepTrayDishes ? [...activeTrayIds] : []

    try {
      const res = await requestRecommendOnce(
        { useConsent, keepIds: initialKeepIds },
        controller.signal,
      )
      if (reqSeqRef.current !== seq || !isOpenRef.current) return

      const latestMap = getLatestActiveMap()
      const validIds = (res.dishIds ?? []).filter(id => latestMap.has(id))
      const finalIds = initialKeepIds.length > 0
        ? mergeLockedIds(validIds, initialKeepIds, latestMap)
        : validIds

      triedSwapExcludedRef.current = {}
      triedTableExcludedRef.current = [...finalIds]

      setResult({
        source: res.source,
        requestedExternal: useConsent,
        message: res.message,
        dishIds: finalIds,
        lockedIds: initialKeepIds.filter(id => latestMap.has(id)),
        appliedText: text.trim(),
        appliedMaxMinutes: maxMinutes,
        appliedUseHistory: useHistory,
        suggestion: res.suggestion,
      })
      setWishSentForSuggestion(false)
      if (finalIds.length === 0) {
        setInlineNotice('没有找到符合当前条件的在架菜，可试试放宽整桌合计时限或换个描述。')
      }
    } catch (err) {
      if (reqSeqRef.current !== seq || !isOpenRef.current) return
      if (err instanceof ApiError && err.code === 'ABORTED') {
        setError('已取消本次配餐请求。')
      } else {
        const msg = err instanceof ApiError ? err.message : '智能配餐暂时没连上'
        setError(`${msg}。可以直接用本店规则配一桌，或关闭后手动挑菜。`)
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      if (reqSeqRef.current === seq && isOpenRef.current) {
        setLoading(false)
        setPendingAction(null)
      }
    }
  }

  async function handleSwapOne(targetId: string) {
    if (!result) return
    const prevResult = result
    const effectiveConsent = lastUsedConsent && consent
    const targetTitle = activeDishMap.get(targetId)?.title ?? '这道菜'
    const keepIds = prevResult.dishIds.filter(id => id !== targetId && activeDishMap.has(id))
    const prevTried = triedSwapExcludedRef.current[targetId] ?? []
    const fullExclude = [...new Set([...prevTried, targetId])]

    setError(null)
    setInlineNotice(null)

    const seq = ++reqSeqRef.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setLoading(true)
    setPendingAction('swap')
    setSwappingDishId(targetId)

    try {
      let res = await requestRecommendOnce(
        {
          useConsent: effectiveConsent,
          excludeIds: fullExclude,
          keepIds,
        },
        controller.signal,
      )
      if (reqSeqRef.current !== seq || !isOpenRef.current) return

      const latestMap = getLatestActiveMap()
      const extractReplacements = (ids: string[] | undefined) => {
        const valid = (ids ?? []).filter(id => latestMap.has(id))
        const keepSet = new Set(keepIds)
        const lostKept = keepIds.some(id => latestMap.has(id) && !valid.includes(id))
        const replacements = valid.filter(id => id !== targetId && !keepSet.has(id))
        return { valid, lostKept, replacements }
      }

      let candidate = extractReplacements(res.dishIds)

      // 若累计排除把可轮换的菜都排除了，回退只排除当前这 1 道再试一次
      if ((candidate.replacements.length === 0 || candidate.lostKept) && fullExclude.length > 1) {
        res = await requestRecommendOnce(
          {
            useConsent: effectiveConsent,
            excludeIds: [targetId],
            keepIds,
          },
          controller.signal,
        )
        if (reqSeqRef.current !== seq || !isOpenRef.current) return
        candidate = extractReplacements(res.dishIds)
        triedSwapExcludedRef.current[targetId] = [targetId]
      } else {
        triedSwapExcludedRef.current[targetId] = fullExclude
      }

      if (candidate.replacements.length === 0 || candidate.lostKept) {
        // 无其他候选：严格保留旧菜与当前这桌结果，不丢掉任何已有菜
        setResult(current =>
          current
            ? {
                ...current,
                suggestion: res.suggestion ?? current.suggestion,
              }
            : current,
        )
        setInlineNotice(
          maxMinutes
            ? `当前整桌 ${maxMinutes} 分钟时限内没有其他可替换「${targetTitle}」的菜，已为你保留原搭配。`
            : `当前条件下没有其他可替换「${targetTitle}」的菜，已为你保留原搭配。`,
        )
        return
      }

      const nextDishId = candidate.replacements[0]
      const updatedDishIds: string[] = []
      const seen = new Set<string>()
      for (const id of prevResult.dishIds) {
        const mappedId = id === targetId ? nextDishId : id
        if (latestMap.has(mappedId) && !seen.has(mappedId)) {
          seen.add(mappedId)
          updatedDishIds.push(mappedId)
        }
      }
      for (const extraId of candidate.replacements.slice(1)) {
        if (!seen.has(extraId) && updatedDishIds.length < prevResult.dishIds.length) {
          seen.add(extraId)
          updatedDishIds.push(extraId)
        }
      }

      const nextLocked = prevResult.lockedIds.map(id => (id === targetId ? nextDishId : id))
      setResult({
        source: res.source,
        requestedExternal: effectiveConsent,
        message: res.message,
        dishIds: updatedDishIds,
        lockedIds: nextLocked.filter(id => latestMap.has(id)),
        appliedText: prevResult.appliedText,
        appliedMaxMinutes: prevResult.appliedMaxMinutes,
        appliedUseHistory: prevResult.appliedUseHistory,
        suggestion: res.suggestion ?? prevResult.suggestion,
      })
      if (res.suggestion && res.suggestion !== prevResult.suggestion) {
        setWishSentForSuggestion(false)
      }
    } catch (err) {
      if (reqSeqRef.current !== seq || !isOpenRef.current) return
      if (err instanceof ApiError && err.code === 'ABORTED') {
        setInlineNotice('已取消换菜，已为你保留当前搭配。')
      } else {
        const msg = err instanceof ApiError ? err.message : '换菜请求暂时没连上'
        setError(`${msg}，已为你保留当前这桌搭配。`)
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      if (reqSeqRef.current === seq && isOpenRef.current) {
        setLoading(false)
        setPendingAction(null)
        setSwappingDishId(null)
      }
    }
  }

  async function handleRefreshTable() {
    if (!result) return
    const prevResult = result
    const effectiveConsent = lastUsedConsent && consent
    const lockedIds = prevResult.lockedIds.filter(id => activeDishMap.has(id))
    const lockedSet = new Set(lockedIds)

    if (lockedIds.length > 0 && prevResult.dishIds.every(id => lockedSet.has(id))) {
      setInlineNotice('这几道都是你保留的待点单菜品，可以点单菜旁的「换一道」，或返回取消保留后再换一桌。')
      return
    }

    const currentNonLocked = prevResult.dishIds.filter(id => !lockedSet.has(id))
    const fullExclude = [
      ...new Set([...triedTableExcludedRef.current, ...currentNonLocked].filter(id => !lockedSet.has(id))),
    ]

    setError(null)
    setInlineNotice(null)

    const seq = ++reqSeqRef.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setLoading(true)
    setPendingAction('refresh')
    setSwappingDishId(null)

    try {
      let res = await requestRecommendOnce(
        {
          useConsent: effectiveConsent,
          excludeIds: fullExclude,
          ...(lockedIds.length ? { keepIds: lockedIds } : {}),
        },
        controller.signal,
      )
      if (reqSeqRef.current !== seq || !isOpenRef.current) return

      const latestMap = getLatestActiveMap()
      const evaluate = (ids: string[] | undefined) => {
        const valid = (ids ?? []).filter(id => latestMap.has(id))
        const finalIds = lockedIds.length > 0 ? mergeLockedIds(valid, lockedIds, latestMap) : valid
        const missingLocked = lockedIds.some(id => latestMap.has(id) && !valid.includes(id))
        const sameAsOld = haveSameDishSet(finalIds, prevResult.dishIds)
        return { valid, finalIds, missingLocked, sameAsOld }
      }

      let next = evaluate(res.dishIds)
      if ((next.valid.length === 0 || next.sameAsOld || next.missingLocked) && fullExclude.length > currentNonLocked.length) {
        res = await requestRecommendOnce(
          {
            useConsent: effectiveConsent,
            excludeIds: currentNonLocked,
            ...(lockedIds.length ? { keepIds: lockedIds } : {}),
          },
          controller.signal,
        )
        if (reqSeqRef.current !== seq || !isOpenRef.current) return
        next = evaluate(res.dishIds)
        triedTableExcludedRef.current = [...currentNonLocked]
      } else {
        triedTableExcludedRef.current = fullExclude
      }

      if (next.valid.length === 0 || next.sameAsOld || next.missingLocked) {
        // 无其他新组合：保留旧结果不丢失
        setResult(current =>
          current
            ? {
                ...current,
                suggestion: res.suggestion ?? current.suggestion,
              }
            : current,
        )
        setInlineNotice('菜单里暂时没有另一桌符合当前条件的搭配，已为你保留现在这桌。')
        return
      }

      triedTableExcludedRef.current = [...new Set([...triedTableExcludedRef.current, ...next.finalIds])]
      setResult({
        source: res.source,
        requestedExternal: effectiveConsent,
        message: res.message,
        dishIds: next.finalIds,
        lockedIds: lockedIds.filter(id => latestMap.has(id)),
        appliedText: prevResult.appliedText,
        appliedMaxMinutes: prevResult.appliedMaxMinutes,
        appliedUseHistory: prevResult.appliedUseHistory,
        suggestion: res.suggestion,
      })
      setWishSentForSuggestion(false)
    } catch (err) {
      if (reqSeqRef.current !== seq || !isOpenRef.current) return
      if (err instanceof ApiError && err.code === 'ABORTED') {
        setInlineNotice('已取消换一桌，已为你保留当前搭配。')
      } else {
        const msg = err instanceof ApiError ? err.message : '换一桌请求暂时没连上'
        setError(`${msg}，已为你保留当前这桌搭配。`)
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      if (reqSeqRef.current === seq && isOpenRef.current) {
        setLoading(false)
        setPendingAction(null)
      }
    }
  }

  function handleRetryLocalInResult() {
    if (!result) {
      void runInitialRecommend(false)
      return
    }
    const prevResult = result
    setError(null)
    setInlineNotice(null)
    const seq = ++reqSeqRef.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setLoading(true)
    setPendingAction('refresh')
    setLastUsedConsent(false)

    void (async () => {
      try {
        const lockedIds = prevResult.lockedIds.filter(id => activeDishMap.has(id))
        const nonLocked = prevResult.dishIds.filter(id => !lockedIds.includes(id))
        const res = await requestRecommendOnce(
          {
            useConsent: false,
            excludeIds: nonLocked,
            ...(lockedIds.length ? { keepIds: lockedIds } : {}),
          },
          controller.signal,
        )
        if (reqSeqRef.current !== seq || !isOpenRef.current) return
        const latestMap = getLatestActiveMap()
        const valid = (res.dishIds ?? []).filter(id => latestMap.has(id))
        const finalIds = lockedIds.length > 0 ? mergeLockedIds(valid, lockedIds, latestMap) : valid
        if (valid.length === 0 || haveSameDishSet(finalIds, prevResult.dishIds)) {
          setInlineNotice('按本地规则暂未找到其他搭配，已为你保留当前这桌。')
          return
        }
        setResult({
          source: res.source,
          requestedExternal: false,
          message: res.message,
          dishIds: finalIds,
          lockedIds,
          appliedText: prevResult.appliedText,
          appliedMaxMinutes: prevResult.appliedMaxMinutes,
          appliedUseHistory: prevResult.appliedUseHistory,
          suggestion: res.suggestion,
        })
      } catch (err) {
        if (reqSeqRef.current !== seq || !isOpenRef.current) return
        if (!(err instanceof ApiError && err.code === 'ABORTED')) {
          setError('本地规则重试失败，已保留当前搭配。')
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null
        if (reqSeqRef.current === seq && isOpenRef.current) {
          setLoading(false)
          setPendingAction(null)
        }
      }
    })()
  }

  function handleAdoptTable() {
    if (!result || result.dishIds.length === 0) return
    const extraExisting = activeTrayIds.filter(id => !result.dishIds.includes(id))
    const finalDishIds =
      preserveExtraTrayOnAdopt && extraExisting.length > 0
        ? [...extraExisting, ...result.dishIds]
        : result.dishIds
    setTrayDishes(finalDishIds)
    onClose()
    onOrderReady()
  }

  async function handleSaveSuggestionToWish(suggestion: string) {
    const title = suggestion.trim().slice(0, 60)
    if (!title) return
    const res = await executeCommand(
      {
        type: 'wish',
        title,
        note: '来自配餐时的外部灵感，想学了再上架',
      },
      {
        lockKey: 'wish:ai-suggestion',
        successText: '已把这份灵感记进许愿池',
      },
    )
    if (res.ok) setWishSentForSuggestion(true)
  }

  const recommendedDishes = (result?.dishIds ?? [])
    .map(id => activeDishMap.get(id))
    .filter((d): d is NonNullable<typeof d> => Boolean(d))

  const tableSummary = summarizeTableMinutes(recommendedDishes)
  const extraTrayDishes = result
    ? activeTrayIds
        .filter(id => !result.dishIds.includes(id))
        .map(id => activeDishMap.get(id))
        .filter((d): d is Dish => Boolean(d))
    : []

  const textDetectedMinutes = extractTextMinutes(text)
  const formEffectiveMinutes =
    maxMinutes !== undefined && textDetectedMinutes !== null
      ? Math.min(maxMinutes, textDetectedMinutes)
      : maxMinutes ?? textDetectedMinutes ?? undefined
  const formMentionedIngredients = extractMentionedIngredients(text)

  const appliedTextValue = result ? result.appliedText : text.trim()
  const resultTextMinutes = extractTextMinutes(appliedTextValue)
  const resultEffectiveMinutes = result
    ? result.appliedMaxMinutes !== undefined && resultTextMinutes !== null
      ? Math.min(result.appliedMaxMinutes, resultTextMinutes)
      : result.appliedMaxMinutes ?? resultTextMinutes ?? undefined
    : undefined

  const isFallbackLocal = Boolean(
    result &&
      result.source === 'local' &&
      (result.requestedExternal ||
        /外部模型.*(?:失败|超时|异常|不合规|未采用)|未配置外部模型/.test(result.message)),
  )
  const messageSentences = result ? splitMessageSentences(result.message) : []
  const fallbackLeadReason = isFallbackLocal ? messageSentences[0] ?? '外部模型暂时不可用，已改用内置规则配餐。' : null

  const resultMentionedTokens = result ? extractMentionedIngredients(result.appliedText) : []
  const resultUsesPantry = result
    ? detectUsesPantryText(result.appliedText) || /家中食材清单/.test(result.message)
    : false
  const storedPantryList = state.pantry
    .map(item => item.trim())
    .filter(Boolean)

  const lockedSet = new Set(result?.lockedIds ?? [])

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="帮我配一桌"
      subtitle="优先从自家菜单挑选，图鉴外灵感另放一栏"
      footer={
        result ? (
          <div className="df-footer-stack">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={loading}
              onClick={() => {
                setResult(null)
                setError(null)
                setInlineNotice(null)
              }}
            >
              改条件
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={loading}
              onClick={() => void handleRefreshTable()}
            >
              <RefreshIcon size={15} />
              <span>换一桌</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={loading || recommendedDishes.length === 0}
              onClick={handleAdoptTable}
            >
              就按这桌点单
            </button>
          </div>
        ) : (
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            自己去挑菜
          </button>
        )
      }
    >
      {activeDishMap.size === 0 ? (
        <div className="df-inline-banner df-inline-banner-amber">
          <span>菜单里还没有在架菜品，请主厨先录入几道菜后再来配一桌。</span>
        </div>
      ) : !result ? (
        <div className="df-stack">
          {!isOnline ? (
            <div className="df-inline-banner df-inline-banner-amber" role="status">
              <strong>当前设备处于离线状态</strong>
              <span>
                暂时连不上餐厅服务器，无法在线执行配餐；联网后可直接按「本店规则」或授权外部 AI 挑选，也可先关闭抽屉在菜单手动挑菜。
              </span>
            </div>
          ) : !state.ai.text ? (
            <div className="ux-mode-guide">
              <div>
                <strong>本店规则配一桌（无需外发数据）</strong>
              </div>
              <span>
                当前未开启外部 AI，将直接使用本店规则：只从自家菜单里按你的风格条件、整桌合计时限、个人收藏与常备清单挑选，绝不虚构菜品或库存。
              </span>
            </div>
          ) : null}

          <div className="field" style={{ marginBottom: 0 }}>
            <label className="field-label" htmlFor="ai-rec-text">
              <span>今晚想吃什么风格（本次条件）</span>
              <span className="field-hint">可留空按默认家常口味搭</span>
            </label>
            <textarea
              id="ai-rec-text"
              className="textarea"
              rows={2}
              maxLength={300}
              placeholder="例如：清淡点、想喝汤、家里还有洋葱和瘦肉…"
              value={text}
              onChange={e => setText(e.target.value)}
            />
          </div>

          <div className="df-chip-row">
            {QUICK_PROMPTS.map(preset => (
              <button
                key={preset.text}
                type="button"
                className={`cat-chip ${text === preset.text ? 'active' : ''}`}
                style={{ border: '1px solid var(--line-hairline)' }}
                onClick={() => {
                  setText(preset.text)
                  if (preset.maxMinutes !== undefined) {
                    setMaxMinutes(preset.maxMinutes)
                  }
                }}
              >
                {preset.text}
              </button>
            ))}
          </div>

          <div className="ux-rec-pantry-note">
            {formMentionedIngredients.length > 0 && (
              <div style={{ marginBottom: 4, color: 'var(--ink-primary)' }}>
                <strong>本次文字提到的手头食材：</strong>
                {formMentionedIngredients.join('、')}（仅用于本次匹配，不改动常备清单）
              </div>
            )}
            <div>
              <strong>小馆常备清单（库存）：</strong>
              {storedPantryList.length > 0
                ? `${storedPantryList.slice(0, 6).join('、')}${storedPantryList.length > 6 ? ` 等 ${storedPantryList.length} 项` : ''}（仅在文字提到家里/冰箱有存菜时优先参考）`
                : '当前为空；不会把未登记食材当成库存，也不虚构家中存菜。'}
            </div>
          </div>

          <div className="field" style={{ marginBottom: 0 }}>
            <div className="field-label">
              <span>整桌合计时限</span>
              <span className="field-hint">按依次做完估算，未填耗时的菜会跳过</span>
            </div>
            <div className="df-chip-row">
              {TABLE_TIME_OPTIONS.map(opt => (
                <button
                  key={opt.label}
                  type="button"
                  className={`df-pill-btn ${maxMinutes === opt.val ? 'active' : ''}`}
                  onClick={() => setMaxMinutes(opt.val)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {textDetectedMinutes !== null && maxMinutes === undefined && (
              <div className="ux-rec-hint-line">
                已识别文字里的「{textDetectedMinutes} 分钟内」，将按整桌合计不超过 {textDetectedMinutes} 分钟挑选。
              </div>
            )}
            {formEffectiveMinutes !== undefined &&
              maxMinutes !== undefined &&
              textDetectedMinutes !== null &&
              textDetectedMinutes < maxMinutes && (
                <div className="ux-rec-hint-line">
                  文字中提到了更紧的「{textDetectedMinutes} 分钟」，本次将按较严上限 {formEffectiveMinutes} 分钟筛选。
                </div>
              )}
          </div>

          {activeTrayIds.length > 0 && (
            <label className="df-switch-row">
              <div>
                <div className="df-switch-title">带上待点单里已选的 {activeTrayIds.length} 道菜</div>
                <div className="df-switch-desc">
                  保留 {activeTrayTitles.slice(0, 3).join('、')}
                  {activeTrayTitles.length > 3 ? ` 等 ${activeTrayTitles.length} 道` : ''}，其余由系统补齐一桌
                </div>
              </div>
              <input
                type="checkbox"
                className="df-checkbox"
                checked={keepTrayDishes}
                onChange={e => setKeepTrayDishes(e.target.checked)}
              />
            </label>
          )}

          <label className="df-switch-row" style={activeTrayIds.length > 0 ? { borderTop: 0, paddingTop: 2 } : undefined}>
            <div>
              <div className="df-switch-title">参考我的收藏与偏好</div>
              <div className="df-switch-desc">
                按你的收藏、评分与近期记录排菜；用外部 AI 时仅会附上你常点的汇总分类偏好（不含评价原文）
              </div>
            </div>
            <input
              type="checkbox"
              className="df-checkbox"
              checked={useHistory}
              onChange={e => setUseHistory(e.target.checked)}
            />
          </label>

          <div className="df-consent-panel">
            <div className="df-consent-title">
              {state.ai.text ? '外部 AI 授权与失败回退说明' : '外部 AI 能力说明（当前未配置）'}
            </div>
            <div className="df-consent-body">
              {state.ai.text
                ? '仅当你勾选下方同意后，才会发送本次条件、时限、在架候选菜（菜名、分类、耗时、食材名），以及提到存菜时的小馆常备清单和汇总分类偏好。账号、口令、邀请码、照片和餐后评价原文绝不发送。若未勾选或外部模型连接失败，将自动按本店规则配餐。'
                : '本店目前未配置外部 AI 模型，不会外发任何信息。你可以直接点击「按本店规则配一桌」完成挑选；如果仍点「尝试外部 AI 配餐」，系统也会立刻转入本店规则并明确说明。'}
            </div>
            <label className="df-consent-check">
              <input
                type="checkbox"
                className="df-checkbox"
                style={{ marginTop: 2 }}
                checked={consent}
                onChange={e => setConsent(e.target.checked)}
              />
              <div>
                <div className="df-consent-check-title">本次同意发送上述配餐信息</div>
                <div className="df-consent-check-hint">
                  仅本次打开有效，关掉抽屉后需要重新勾选；不勾选也可直接使用下方「本店规则」
                </div>
              </div>
            </label>
          </div>

          {error && (
            <div className="df-inline-banner df-inline-banner-amber">
              <span>{error}</span>
            </div>
          )}

          {loading ? (
            <div className="df-rec-swap-bar">
              <span>正在为你从自家菜单挑选搭配…</span>
              <button
                type="button"
                className="btn btn-compact btn-secondary"
                onClick={handleCancelRequest}
              >
                取消
              </button>
            </div>
          ) : (
            <div className="df-stack-sm">
              {!state.ai.text ? (
                <>
                  <button
                    type="button"
                    className="btn btn-primary btn-block"
                    disabled={!isOnline}
                    onClick={() => void runInitialRecommend(false)}
                  >
                    按本店规则配一桌（不外发）
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-block"
                    disabled={!consent || !isOnline}
                    onClick={() => void runInitialRecommend(true)}
                  >
                    <SparkleIcon size={16} />
                    <span>尝试外部 AI 配餐（未配置时自动转本地规则）</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-primary btn-block"
                    disabled={!consent || !isOnline}
                    onClick={() => void runInitialRecommend(true)}
                  >
                    <SparkleIcon size={16} />
                    <span>同意并请 AI 搭一桌</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-block"
                    disabled={!isOnline}
                    onClick={() => void runInitialRecommend(false)}
                  >
                    不用外部 AI，直接按本店规则配一桌
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="df-stack">
          {/* 外部模型失败/未配置时，顶部第一时间显式提醒回退事实 */}
          {isFallbackLocal && (
            <div className="ux-fallback-banner" role="status">
              <div className="ux-fallback-head">
                <span className="tag tag-amber ux-tag-nowrap">已回退本店规则</span>
                <span>{fallbackLeadReason}</span>
              </div>
              <div>
                未采用外部 AI 结果，以下搭配仅按本店在架菜单与内置规则挑选，绝不虚构菜品或库存。
              </div>
            </div>
          )}

          {/* 结果头部：突出整桌用时、道数与时限 */}
          <div className="df-rec-hero">
            <div className="df-rec-hero-top">
              <span className={`tag ${result.source === 'ai' ? 'tag-olive' : 'tag-amber'}`}>
                {result.source === 'ai' ? '外部 AI 搭配' : '本店规则搭配'}
              </span>
              {resultEffectiveMinutes !== undefined && (
                <span className="tag tabular">整桌限 {resultEffectiveMinutes} 分钟内</span>
              )}
            </div>
            <div className="df-rec-total tabular">
              {recommendedDishes.length > 0
                ? `推荐 ${recommendedDishes.length} 道 · ${tableSummary.headline}`
                : '当前条件暂无刚好合适的菜'}
            </div>
            {(result.appliedText || result.lockedIds.length > 0) && (
              <div className="df-rec-sub">
                {result.appliedText ? `按「${result.appliedText}」挑选` : '按家常口味搭配'}
                {result.lockedIds.length > 0 ? ` · 已保留 ${result.lockedIds.length} 道已选菜` : ''}
              </div>
            )}
          </div>

          {recommendedDishes.length > 0 && (
            <EnergySummary
              energy={sumEnergy(recommendedDishes.map(dish => dishEnergy(dish, 2)))}
              servings={2}
              compact
              scopeLabel="本桌合计"
            />
          )}

          {/* 条件与库存透明对照卡：清楚区分本次条件提到食材 vs 小馆常备清单 */}
          <div className="ux-rec-audit">
            <div className="ux-rec-audit-title">本次条件与库存使用说明</div>

            <div className="ux-rec-audit-row" style={{ borderTop: 0, paddingTop: 0 }}>
              <span className="ux-rec-audit-label">本次输入条件</span>
              <div className="ux-rec-audit-val">
                {result.appliedText || '默认家常口味'}
                {resultEffectiveMinutes !== undefined ? ` · 整桌 ≤ ${resultEffectiveMinutes} 分钟` : ' · 不限总时长'}
                {result.appliedUseHistory ? ' · 参考本人收藏与评分' : ' · 未参考个人历史'}
                {result.source === 'local' ? ' · 未外发任何信息' : ''}
              </div>
            </div>

            {resultMentionedTokens.length > 0 && (
              <div className="ux-rec-audit-row">
                <span className="ux-rec-audit-label">本次文字提到的手头食材（未写入常备清单）</span>
                <div className="ux-rec-token-list">
                  {resultMentionedTokens.map(token => {
                    const matched = recommendedDishes.some(d => dishUsesTerm(d, token))
                    return (
                      <span
                        key={token}
                        className={`tag ${matched ? 'tag-olive' : ''}`}
                      >
                        {token} · {matched ? '本桌已用' : '本桌未用'}
                      </span>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="ux-rec-audit-row">
              <span className="ux-rec-audit-label">小馆常备清单（长期库存）</span>
              {!resultUsesPantry ? (
                <div className="ux-rec-audit-val" style={{ color: 'var(--ink-secondary)' }}>
                  本次条件未触发库存优先匹配，未按常备清单加权。
                </div>
              ) : storedPantryList.length === 0 ? (
                <div className="ux-rec-audit-val" style={{ color: 'var(--ink-secondary)' }}>
                  小馆常备清单为空（系统不虚构家中存菜，仅优先看上方你本次提到的食材）。
                </div>
              ) : (
                <div className="ux-rec-token-list">
                  {storedPantryList.map(item => {
                    const matched = recommendedDishes.some(d => dishUsesTerm(d, item))
                    return (
                      <span
                        key={item}
                        className={`tag ${matched ? 'tag-olive' : ''}`}
                      >
                        {item} · {matched ? '本桌已用' : '常备未用'}
                      </span>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          {loading && (
            <div className="df-rec-swap-bar">
              <span>
                {pendingAction === 'swap'
                  ? `正在为「${activeDishMap.get(swappingDishId ?? '')?.title ?? '这道菜'}」找另一道替换…`
                  : '正在重新挑一桌搭配…'}
              </span>
              <button
                type="button"
                className="btn btn-compact btn-secondary"
                onClick={handleCancelRequest}
              >
                取消
              </button>
            </div>
          )}

          {inlineNotice && (
            <div className="df-inline-banner">
              <span>{inlineNotice}</span>
            </div>
          )}

          {error && (
            <div className="df-inline-banner df-inline-banner-amber">
              <span>{error}</span>
              <div className="df-banner-actions">
                <button
                  type="button"
                  className="btn btn-compact btn-secondary"
                  disabled={loading}
                  onClick={handleRetryLocalInResult}
                >
                  改用本店规则重试
                </button>
              </div>
            </div>
          )}

          {recommendedDishes.length === 0 ? (
            <div className="df-inline-banner">
              <span>没有找到符合当前条件的在架菜品，点下方「改条件」放宽时限或换个说法试试。</span>
            </div>
          ) : (
            <ul className="df-hairline-list">
              {recommendedDishes.map(dish => {
                const isLocked = lockedSet.has(dish.id)
                const isSwappingThis = loading && swappingDishId === dish.id
                return (
                  <li key={dish.id} className="df-dish-row">
                    <div className="df-dish-link" style={{ minHeight: 56 }}>
                      <div className="df-dish-thumb">
                        {dish.photo ? (
                          <PhotoFrame photoId={dish.photo} alt={dish.title} size="thumb" ratio="1x1" />
                        ) : (
                          <DishFallbackCard dish={dish} ratio="1x1" />
                        )}
                      </div>
                      <div className="df-dish-meta">
                        <div className="df-dish-title-row">
                          <span className="df-dish-title">{dish.title}</span>
                          {isLocked && <span className="tag tag-accent">原已选</span>}
                        </div>
                        <div className="df-dish-sub tabular">
                          {dish.category || '家常菜'}
                          {dish.minutes ? ` · 约 ${dish.minutes} 分钟` : ' · 未填耗时'}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      disabled={loading}
                      onClick={() => void handleSwapOne(dish.id)}
                    >
                      <SwapIcon size={14} />
                      <span>{isSwappingThis ? '更换中…' : '换一道'}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}

          {extraTrayDishes.length > 0 && (
            <div className="df-inline-banner">
              <div>
                待点单里已有「{extraTrayDishes.map(d => d.title).slice(0, 3).join('、')}
                {extraTrayDishes.length > 3 ? ` 等 ${extraTrayDishes.length} 道` : ''}」，点单时怎么处理？
              </div>
              <div className="df-chip-row">
                <button
                  type="button"
                  className={`df-pill-btn ${preserveExtraTrayOnAdopt ? 'active' : ''}`}
                  style={{ minHeight: 44, fontSize: 13 }}
                  onClick={() => setPreserveExtraTrayOnAdopt(true)}
                >
                  和这桌一起保留
                </button>
                <button
                  type="button"
                  className={`df-pill-btn ${!preserveExtraTrayOnAdopt ? 'active' : ''}`}
                  style={{ minHeight: 44, fontSize: 13 }}
                  onClick={() => setPreserveExtraTrayOnAdopt(false)}
                >
                  只用这桌替换
                </button>
              </div>
            </div>
          )}

          {result.suggestion && (
            <div className="df-rec-wish">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className="tag">菜单外灵感 · 不会放进这桌</span>
              </div>
              <p className="df-rec-wish-text">{result.suggestion}</p>
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                disabled={wishSentForSuggestion || isCommandBusy('wish:ai-suggestion')}
                onClick={() => void handleSaveSuggestionToWish(result.suggestion!)}
              >
                {wishSentForSuggestion ? '已记进许愿池' : '先记进许愿池'}
              </button>
            </div>
          )}

          {messageSentences.length > 0 && (
            <details className="df-disclosure">
              <summary className="df-disclosure-summary">
                <span>查看完整处理回执（{messageSentences.length} 条）</span>
              </summary>
              <div className="df-disclosure-body">
                <ul className="ux-disclosure-list">
                  {messageSentences.map((line, idx) => (
                    <li key={idx}>{line}</li>
                  ))}
                </ul>
              </div>
            </details>
          )}
        </div>
      )}
    </Drawer>
  )
}
