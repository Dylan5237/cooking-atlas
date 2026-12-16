import { parseConstraints, extractMentionedPantry, ingredientMatches, conflictsWithAvoidance } from '../../shared/mealConditions'
import { dishEnergy, sumEnergy } from '../../shared/energy'
import { EnergySummary } from './EnergySummary'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Dish } from '../../contract'
import { ApiError, callAi } from '../lib/api'
import { useApp } from '../state/AppContext'
import '../styles/dinner-flow.css'
import '../styles/ux-polish.css'
import '../styles/recommend.css'
import { Drawer } from './Drawer'
import { DishFallbackCard } from './DishFallbackCard'
import { PhotoFrame } from './PhotoFrame'
import { RefreshIcon, SparkleIcon, SwapIcon } from './Icons'

type StylePreset = {
  id: string
  label: string
  promptText: string
  suggestedMinutes?: number
}

const STYLE_PRESETS: StylePreset[] = [
  { id: 'light', label: '清淡好消化', promptText: '清淡好消化', suggestedMinutes: 30 },
  { id: 'balanced', label: '两菜一汤，带个下饭荤菜', promptText: '两菜一汤，带个下饭荤菜' },
  { id: 'quick', label: '快手省事，优先清冰箱', promptText: '快手省事，优先清冰箱' },
  { id: 'stew', label: '周末慢慢炖一道硬菜', promptText: '周末慢慢炖一道硬菜' },
]

const TABLE_TIME_OPTIONS: Array<{ label: string; val: number | undefined }> = [
  { label: '不限时长', val: undefined },
  { label: '20分钟内', val: 20 },
  { label: '30分钟内', val: 30 },
  { label: '45分钟内', val: 45 },
  { label: '60分钟内', val: 60 },
  { label: '90分钟内', val: 90 },
]

function composeRecommendText(customText: string, preset: StylePreset | null): string {
  const trimmed = customText.trim()
  if (!preset) return trimmed
  if (!trimmed) return preset.promptText
  if (trimmed.includes(preset.promptText)) return trimmed
  const normalized = trimmed.replace(/[，,、]+$/, '')
  const sep = /[。！？；;!?]$/.test(normalized) ? '' : '；'
  return `${normalized}${sep}${preset.promptText}`
}

const KEPT_CONFLICT_RE =
  /(?:保留(?:的「[^」]+」|菜|项).*?(?:不完全符合|不符合|冲突|缺少耗时|超过|已用完|无法核对|已忽略|没有可替换|没有其他可选))|(?:已选菜.*?(?:冲突|不符合))/

function extractKeptConflictNotes(sentences: string[]): string[] {
  const out: string[] = []
  for (const raw of sentences) {
    const line = raw.trim()
    if (!line || !KEPT_CONFLICT_RE.test(line)) continue
    if (!out.includes(line)) out.push(line)
  }
  return out
}

function mentionedIngredients(text: string): string[] {
  return extractMentionedPantry(text, parseConstraints(text).avoidTerms).map(item => item.original)
}

function dishUsesTerm(dish: Dish, term: string): boolean {
  return dish.ingredients.some(item => ingredientMatches(term, item.name))
}

function isKeptAvoidConflictError(err: unknown): err is ApiError {
  return err instanceof ApiError && err.code === 'KEPT_AVOID_CONFLICT'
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
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null)
  const [maxMinutes, setMaxMinutes] = useState<number | undefined>(undefined)
  const [maxMinutesSource, setMaxMinutesSource] = useState<'none' | 'preset' | 'user'>('none')
  const [useHistory, setUseHistory] = useState(true)
  const [consent, setConsent] = useState(false)
  const [keepTrayDishes, setKeepTrayDishes] = useState(false)
  const [preserveExtraTrayOnAdopt, setPreserveExtraTrayOnAdopt] = useState(false)

  const [loading, setLoading] = useState(false)
  const [pendingAction, setPendingAction] = useState<PendingAction>(null)
  const [swappingDishId, setSwappingDishId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [keptAvoidConflictError, setKeptAvoidConflictError] = useState(false)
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
      setKeptAvoidConflictError(false)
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
    setKeptAvoidConflictError(false)
    setInlineNotice(null)
    setPreserveExtraTrayOnAdopt(false)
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
    setKeptAvoidConflictError(false)
    if (result) {
      setError(null)
      setInlineNotice('已取消这次请求，已为你保留当前搭配。')
    } else {
      setError('已取消本次配餐请求。')
    }
  }

  const selectedPreset = useMemo(
    () => STYLE_PRESETS.find(preset => preset.id === selectedPresetId) ?? null,
    [selectedPresetId],
  )
  const composedText = useMemo(
    () => composeRecommendText(text, selectedPreset),
    [text, selectedPreset],
  )

  function handleCustomTextChange(nextValue: string) {
    setText(nextValue)
    if (maxMinutesSource === 'preset' && parseConstraints(nextValue).maxMinutes !== null) {
      setMaxMinutes(undefined)
      setMaxMinutesSource('none')
    }
  }

  function handleTogglePreset(preset: StylePreset) {
    if (selectedPresetId === preset.id) {
      setSelectedPresetId(null)
      if (maxMinutesSource === 'preset') {
        setMaxMinutes(undefined)
        setMaxMinutesSource('none')
      }
      return
    }
    setSelectedPresetId(preset.id)
    if (maxMinutesSource !== 'user') {
      const customDetectedMinutes = parseConstraints(text).maxMinutes
      if (customDetectedMinutes !== null) {
        if (maxMinutesSource === 'preset') {
          setMaxMinutes(undefined)
          setMaxMinutesSource('none')
        }
      } else if (preset.suggestedMinutes !== undefined) {
        setMaxMinutes(preset.suggestedMinutes)
        setMaxMinutesSource('preset')
      } else if (maxMinutesSource === 'preset') {
        setMaxMinutes(undefined)
        setMaxMinutesSource('none')
      }
    }
  }

  async function requestRecommendOnce(
    params: {
      useConsent: boolean
      excludeIds?: string[]
      keepIds?: string[]
      swapOne?: boolean
    },
    signal: AbortSignal,
  ) {
    const cleanText = composedText || '今晚帮我们搭一桌合口味的家常菜'
    return callAi(
      {
        task: 'recommend',
        text: cleanText,
        ...(maxMinutes ? { maxMinutes } : {}),
        ...(params.excludeIds?.length ? { excludeIds: params.excludeIds } : {}),
        ...(params.keepIds?.length ? { keepIds: params.keepIds } : {}),
        ...(params.swapOne ? { swapOne: true } : {}),
        consent: params.useConsent,
        useHistory,
      },
      signal,
    )
  }

  async function runInitialRecommend(useConsent: boolean) {
    setError(null)
    setKeptAvoidConflictError(false)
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
        appliedText: composedText,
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
      } else if (isKeptAvoidConflictError(err)) {
        setError(err.message)
        setKeptAvoidConflictError(true)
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
    setKeptAvoidConflictError(false)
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
          swapOne: true,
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
            swapOne: true,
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
      } else if (isKeptAvoidConflictError(err)) {
        setError(err.message)
        setKeptAvoidConflictError(true)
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
    setKeptAvoidConflictError(false)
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
      } else if (isKeptAvoidConflictError(err)) {
        setError(err.message)
        setKeptAvoidConflictError(true)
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
    setKeptAvoidConflictError(false)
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
        if (isKeptAvoidConflictError(err)) {
          setError(err.message)
          setKeptAvoidConflictError(true)
        } else if (!(err instanceof ApiError && err.code === 'ABORTED')) {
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
    const constraints = parseConstraints(result.appliedText)
    const latestMap = getLatestActiveMap()
    const latestResultDishes: Dish[] = []
    for (const id of result.dishIds) {
      const dish = latestMap.get(id)
      if (!dish) return
      latestResultDishes.push(dish)
    }
    if (latestResultDishes.some(dish => conflictsWithAvoidance(dish, constraints))) return

    const extraExisting = tray.dishIds.filter(id => latestMap.has(id) && !result.dishIds.includes(id))
    const extraHasConflict = extraExisting.some(id => {
      const dish = latestMap.get(id)
      return dish ? conflictsWithAvoidance(dish, constraints) : false
    })
    const mergeExtras = preserveExtraTrayOnAdopt && !extraHasConflict
    const finalDishIds =
      mergeExtras && extraExisting.length > 0 ? [...extraExisting, ...result.dishIds] : result.dishIds
    if (finalDishIds.length > 30 || finalDishIds.some(id => !latestMap.has(id))) return
    if (
      finalDishIds.some(id => {
        const dish = latestMap.get(id)
        return dish ? conflictsWithAvoidance(dish, constraints) : true
      })
    ) {
      return
    }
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

  const appliedTextValue = result ? result.appliedText : composedText
  const resultConstraints = parseConstraints(appliedTextValue)
  const recommendedDishes = (result?.dishIds ?? [])
    .map(id => activeDishMap.get(id))
    .filter((d): d is NonNullable<typeof d> => Boolean(d))

  const extraTrayDishes = result
    ? activeTrayIds
        .filter(id => !result.dishIds.includes(id))
        .map(id => activeDishMap.get(id))
        .filter((d): d is Dish => Boolean(d))
    : []
  const conflictingExtraTrayDishes = result
    ? extraTrayDishes.filter(dish => conflictsWithAvoidance(dish, resultConstraints))
    : []
  const hasConflictingExtraTray = conflictingExtraTrayDishes.length > 0
  const conflictingExtraTitles = [...new Set(conflictingExtraTrayDishes.map(dish => dish.title))]
  const mergeExtraWithResult = preserveExtraTrayOnAdopt && !hasConflictingExtraTray && extraTrayDishes.length > 0
  const proposedDishes = mergeExtraWithResult ? [...extraTrayDishes, ...recommendedDishes] : recommendedDishes
  const tableSummary = summarizeTableMinutes(proposedDishes)
  const tooManyDishes = proposedDishes.length > 30
  const missingResultTitles = result
    ? result.dishIds
        .filter(id => !activeDishMap.has(id))
        .map(id => state.dishes.find(dish => dish.id === id)?.title ?? '已下架菜品')
    : []
  const resultAvoidConflictDishes = result
    ? recommendedDishes.filter(dish => conflictsWithAvoidance(dish, resultConstraints))
    : []
  const resultAvoidConflictIds = new Set(resultAvoidConflictDishes.map(dish => dish.id))
  const resultInvalidForAdopt =
    missingResultTitles.length > 0 || resultAvoidConflictDishes.length > 0
  const formConstraints = parseConstraints(composedText)
  const textDetectedMinutes = formConstraints.maxMinutes
  const formEffectiveMinutes =
    maxMinutes !== undefined && textDetectedMinutes !== null
      ? Math.min(maxMinutes, textDetectedMinutes)
      : maxMinutes ?? textDetectedMinutes ?? undefined
  const formMentionedIngredients = mentionedIngredients(composedText)
  const formAvoidLabels = [
    ...(formConstraints.avoidSpicy ? ['不吃辣'] : []),
    ...formConstraints.avoidTerms.filter(term => !(term === '辣' && formConstraints.avoidSpicy)),
  ]

  const resultTextMinutes = resultConstraints.maxMinutes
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
  const keptConflictNotes = extractKeptConflictNotes(messageSentences)
  const conflictCoversTime = keptConflictNotes.some(line =>
    /超过整桌|缺少耗时|无法核对整桌|已用完整桌/.test(line),
  )
  const timeNotMet =
    resultEffectiveMinutes !== undefined &&
    (tableSummary.unknownCount > 0 || tableSummary.knownMinutes > resultEffectiveMinutes)

  const resultMentionedTokens = result ? mentionedIngredients(result.appliedText) : []
  const unmatched = resultMentionedTokens.filter(token => !proposedDishes.some(d => dishUsesTerm(d, token)))
  const resultUsesPantry = result ? resultConstraints.usePantry : false
  const resultAvoidLabels = result
    ? [
        ...(resultConstraints.avoidSpicy ? ['不吃辣'] : []),
        ...resultConstraints.avoidTerms.filter(term => !(term === '辣' && resultConstraints.avoidSpicy)),
      ]
    : []
  const storedPantryList = state.pantry
    .map(item => item.trim())
    .filter(Boolean)

  const lockedSet = new Set(result?.lockedIds ?? [])

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="帮我配一桌"
      bodyKey={result ? 'recommendations' : 'conditions'}
      subtitle={result ? undefined : '优先从自家菜单挑选，菜单外灵感另放'}
      footer={
        result ? (
          <div className="df-footer-stack rec-footer-stack">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={loading}
              onClick={() => {
                setResult(null)
                setPreserveExtraTrayOnAdopt(false)
                setError(null)
                setKeptAvoidConflictError(false)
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
              className="btn btn-primary rec-footer-primary"
              disabled={loading || recommendedDishes.length === 0 || tooManyDishes || resultInvalidForAdopt}
              onClick={handleAdoptTable}
            >
              {extraTrayDishes.length ? (mergeExtraWithResult ? '合并后核对' : '替换后核对') : '就按这桌点单'}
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
        <div className="df-stack rec-form-stack">
          {!isOnline ? (
            <div className="df-inline-banner df-inline-banner-amber" role="status">
              <strong>当前设备处于离线状态</strong>
              <span>
                暂时连不上餐厅。你可以先手动挑菜，联网后再配餐。
              </span>
            </div>
          ) : !state.ai.text ? (
            <div className="rec-mode-strip">
              <strong>本店规则配餐</strong>
              <span>外部 AI 未启用，仅按自家菜单挑选，不外发数据。</span>
            </div>
          ) : null}

          <div className="field" style={{ marginBottom: 0 }}>
            <label className="field-label rec-field-label" htmlFor="ai-rec-text">
              <span>想吃的食材、忌口或要求</span>
              <span className="field-hint">手写保留，不随预设覆盖</span>
            </label>
            <textarea
              id="ai-rec-text"
              disabled={loading}
              className="textarea rec-textarea"
              rows={2}
              maxLength={300}
              placeholder="例如：家里有洋葱和瘦肉，不吃辣…"
              value={text}
              onChange={e => handleCustomTextChange(e.target.value)}
            />
          </div>

          <div className="field" style={{ marginBottom: 0 }}>
            <div className="df-rec-preset-head">
              <span className="field-label rec-field-label" style={{ marginBottom: 0 }}>
                <span>快捷风格</span>
                <span className="field-hint">可选，再点取消</span>
              </span>
              {selectedPreset && (
                <button
                  type="button"
                  disabled={loading}
                  className="btn btn-compact btn-ghost"
                  onClick={() => handleTogglePreset(selectedPreset)}
                >
                  清除风格
                </button>
              )}
            </div>
            <div className="rec-preset-row">
              {STYLE_PRESETS.map(preset => {
                const active = selectedPresetId === preset.id
                return (
                  <button
                    key={preset.id}
                    disabled={loading}
                    aria-pressed={active}
                    type="button"
                    className={`cat-chip rec-preset-chip ${active ? 'active' : ''}`}
                    onClick={() => handleTogglePreset(preset)}
                  >
                    {preset.label}
                  </button>
                )
              })}
            </div>
          </div>

          {storedPantryList.length > 0 && (
            <div className="rec-pantry-inline">
              常备食材：{storedPantryList.slice(0, 6).join('、')}
              {storedPantryList.length > 6 ? ` 等 ${storedPantryList.length} 项` : ''}（提到家里存菜时优先参考）
            </div>
          )}

          <div className="field" style={{ marginBottom: 0 }}>
            <div className="field-label rec-field-label">
              <span>整桌合计时限</span>
              <span className="field-hint">按依次做完估，未填耗时略过</span>
            </div>
            <div className="rec-time-grid">
              {TABLE_TIME_OPTIONS.map(opt => (
                <button
                  key={opt.label}
                  disabled={loading}
                  aria-pressed={maxMinutes === opt.val}
                  type="button"
                  className={`df-pill-btn rec-time-btn ${maxMinutes === opt.val ? 'active' : ''}`}
                  onClick={() => {
                    setMaxMinutes(opt.val)
                    setMaxMinutesSource('user')
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {maxMinutesSource === 'preset' && maxMinutes !== undefined && selectedPreset && (
              <div className="ux-rec-hint-line">
                已随「{selectedPreset.label}」附带 {maxMinutes} 分钟内，点上方可改或选不限。
              </div>
            )}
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

          <div className="rec-switches">
            {activeTrayIds.length > 0 && (
              <label className="df-switch-row">
                <div>
                  <div className="df-switch-title">带上待点单里已选的 {activeTrayIds.length} 道菜</div>
                  <div className="df-switch-desc">
                    {keepTrayDishes ? '保留' : '不带上'} {activeTrayTitles.slice(0, 3).join('、')}
                    {activeTrayTitles.length > 3 ? ` 等 ${activeTrayTitles.length} 道` : ''}
                  </div>
                </div>
                <input
                  type="checkbox"
                  className="df-checkbox"
                  disabled={loading}
                  checked={keepTrayDishes}
                  aria-label={`带上待点单里已选的 ${activeTrayIds.length} 道菜`}
                  onChange={e => {
                    setKeepTrayDishes(e.target.checked)
                    if (keptAvoidConflictError) {
                      setError(null)
                      setKeptAvoidConflictError(false)
                    }
                  }}
                />
              </label>
            )}

            <label className="df-switch-row">
              <div>
                <div className="df-switch-title">参考我的收藏与偏好</div>
                <div className="df-switch-desc">
                  按收藏、评分与近期记录调整（外发仅含汇总分类）
                </div>
              </div>
              <input
                type="checkbox"
                className="df-checkbox"
                disabled={loading}
                checked={useHistory}
                aria-label="参考我的收藏与偏好"
                onChange={e => setUseHistory(e.target.checked)}
              />
            </label>
          </div>

          <div className="df-rec-preview rec-preview" aria-live="polite">
            <div className="df-rec-preview-label">本次实际将提交</div>
            <div className="df-rec-preview-text">
              {composedText || '未填具体条件，将按家常口味配一桌'}
            </div>
            <div className="df-switch-desc">
              {state.ai.text && consent
                ? [useHistory ? '有偏好时附分类汇总' : '不附偏好', formConstraints.usePantry && storedPantryList.length ? '附常备食材' : '不附常备清单'].join(' · ')
                : useHistory ? '店内参考我的偏好，不外发' : '不参考偏好，不外发'}
            </div>
            {(selectedPreset ||
              formAvoidLabels.length > 0 ||
              formMentionedIngredients.length > 0 ||
              formEffectiveMinutes !== undefined) && (
              <div className="df-rec-preview-tags">
                {selectedPreset && <span className="tag tag-accent">风格：{selectedPreset.label}</span>}
                {formAvoidLabels.map(label => (
                  <span key={label} className="tag tag-amber">
                    {label === '不吃辣' ? '忌口：不吃辣' : `避开：${label}`}
                  </span>
                ))}
                {formMentionedIngredients.length > 0 && (
                  <span className="tag tag-olive">这次提到：{formMentionedIngredients.join('、')}</span>
                )}
                {formEffectiveMinutes !== undefined && (
                  <span className="tag tabular">整桌 {formEffectiveMinutes} 分钟内</span>
                )}
              </div>
            )}
          </div>

          {state.ai.text && (
            <div className="df-consent-panel rec-consent-panel">
              <div className="rec-consent-head">
                <div className="df-consent-title">请外部 AI 配餐时，会发送什么？</div>
                <span className="rec-consent-scope">仅本次有效，关闭失效</span>
              </div>
              <div className="df-consent-body rec-consent-body">
                发送本次文字、时限和候选菜的名称、分类、耗时、食材名。提到家中食材时会附常备清单，勾选偏好时会附分类汇总。自动附带的信息不含账号、照片和评价原文。请勿输入隐私。
              </div>
              <label className="df-consent-check rec-consent-check">
                <input
                  type="checkbox"
                  className="df-checkbox"
                  disabled={loading}
                  checked={consent}
                  aria-label="本次同意发送上述配餐信息"
                  onChange={e => setConsent(e.target.checked)}
                />
                <div>
                  <div className="df-consent-check-title">本次同意发送上述配餐信息</div>
                  <div className="df-consent-check-hint">
                    换菜、换一桌也会发送。也可以只用本店规则。
                  </div>
                </div>
              </label>
            </div>
          )}

          {error && (
            <div
              className="df-inline-banner df-inline-banner-amber"
              role={keptAvoidConflictError ? 'alert' : undefined}
            >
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
                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  disabled={!isOnline}
                  onClick={() => void runInitialRecommend(false)}
                >
                  按本店规则配一桌（不外发）
                </button>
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
        <div className="df-stack rec-result-stack">
          {/* 外部模型失败/未配置时，顶部第一时间显式提醒回退事实 */}
          {isFallbackLocal && (
            <div className="ux-fallback-banner rec-fallback-strip" role="status">
              <div className="rec-fallback-head">
                <span className="tag tag-amber ux-tag-nowrap">已回退本店规则</span>
                <span>{fallbackLeadReason}</span>
              </div>
              <div>未采用外部 AI，可直接换菜或点单。</div>
            </div>
          )}

          {/* 紧凑结果页眉：来源、道数、整桌用时与关键条件一目了然，首屏直达菜品 */}
          <div className="rec-result-head">
            <div className="rec-result-tags">
              <span className={`tag ${result.source === 'ai' ? 'tag-olive' : 'tag-amber'}`}>
                {result.source === 'ai' ? '外部 AI 搭配' : '本店规则搭配'}
              </span>
              {resultEffectiveMinutes !== undefined && (
                <span className="tag tabular">目标 {resultEffectiveMinutes} 分钟内</span>
              )}
              {result.lockedIds.length > 0 && (
                <span className="tag tag-accent tabular">保留 {result.lockedIds.length} 道</span>
              )}
            </div>
            <div className="rec-result-total tabular">
              {recommendedDishes.length > 0
                ? `${mergeExtraWithResult ? '合并后' : '推荐'} ${proposedDishes.length} 道 · ${tableSummary.headline}`
                : '当前条件暂无刚好合适的菜'}
            </div>
            {(result.appliedText || resultAvoidLabels.length > 0) && (
              <div className="rec-result-cond">
                {resultAvoidLabels.map(label => (
                  <span key={label} className="tag tag-amber">
                    {label === '不吃辣' ? '不吃辣' : `避开 ${label}`}
                  </span>
                ))}
                {result.appliedText && (
                  <span className="rec-result-cond-text" title={result.appliedText}>
                    你的条件「{result.appliedText}」
                  </span>
                )}
              </div>
            )}
          </div>

          {proposedDishes.length > 0 && unmatched.length > 0 && (
            <div className="df-switch-desc" role="status">
              这桌菜谱没列出{unmatched.slice(0, 3).join('、')}{unmatched.length > 3 ? `等 ${unmatched.length} 样食材` : ''}，可以换一道。
            </div>
          )}

          {keptConflictNotes.length > 0 && (
            <div className="df-rec-conflict-box rec-conflict-compact" role="alert">
              <div className="df-rec-conflict-title">保留的已选菜与本次条件有冲突</div>
              <ul className="df-rec-conflict-list">
                {keptConflictNotes.map((line, idx) => (
                  <li key={idx}>{line}</li>
                ))}
              </ul>
              <div className="df-rec-conflict-hint">
                已为你保留原选菜品；可点对应菜旁的「换一道」，或点下方「改条件」取消保留已选菜。
              </div>
            </div>
          )}

          {resultInvalidForAdopt && (
            <div className="notice notice-amber rec-notice-compact" role="alert">
              这桌里的
              {[
                ...missingResultTitles.map(title => `「${title}」已下架`),
                ...resultAvoidConflictDishes.map(dish => `「${dish.title}」现在与本次忌口冲突`),
              ].join('、')}
              ，不能采纳；请点「换一桌」或「改条件」重新配餐后再点单。
            </div>
          )}

          {timeNotMet && !conflictCoversTime && !mergeExtraWithResult && (
            <div className="notice notice-amber rec-notice-compact" role="status">
              {tableSummary.unknownCount
                ? '有菜没填用时，暂时无法核对整桌时限。'
                : '这桌超过了预期时间。可换一道菜，或回到条件里取消保留已选菜。'}
            </div>
          )}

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
            <div
              className="df-inline-banner df-inline-banner-amber"
              role={keptAvoidConflictError ? 'alert' : undefined}
            >
              <span>{error}</span>
              {!keptAvoidConflictError && (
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
              )}
            </div>
          )}

          {recommendedDishes.length === 0 ? (
            <div className="df-inline-banner">
              <span>没有找到符合当前条件的在架菜品，点下方「改条件」放宽时限或换个说法试试。</span>
            </div>
          ) : (
            <ul className="df-hairline-list rec-dish-list">
              {recommendedDishes.map(dish => {
                const isLocked = lockedSet.has(dish.id)
                const hasKeptConflict =
                  isLocked && keptConflictNotes.some(line => line.includes(`「${dish.title}」`))
                const isSwappingThis = loading && swappingDishId === dish.id
                return (
                  <li key={dish.id} className="df-dish-row rec-dish-row">
                    <div className="df-dish-link rec-dish-main">
                      <div className="df-dish-thumb rec-dish-thumb">
                        {dish.photo ? (
                          <PhotoFrame photoId={dish.photo} alt={dish.title} size="thumb" ratio="1x1" priority />
                        ) : (
                          <DishFallbackCard dish={dish} ratio="1x1" />
                        )}
                      </div>
                      <div className="df-dish-meta">
                        <div className="df-dish-title-row">
                          <span className="df-dish-title">{dish.title}</span>
                          {isLocked && <span className="tag tag-accent">原已选</span>}
                          {hasKeptConflict && <span className="tag tag-amber">与本次条件冲突</span>}
                          {resultAvoidConflictIds.has(dish.id) && (
                            <span className="tag tag-amber">与本次忌口冲突</span>
                          )}
                        </div>
                        <div className="df-dish-sub tabular">
                          {dish.category || '家常菜'}
                          {dish.minutes ? ` · 约 ${dish.minutes} 分钟` : ' · 未填耗时'}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="btn btn-sm btn-secondary rec-dish-swap-btn"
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

          {tooManyDishes && (
            <div className="notice notice-amber rec-notice-compact" role="status">
              合起来超过一桌 30 道的上限。可以先精简待点单，或只用新搭配。
            </div>
          )}

          {extraTrayDishes.length > 0 && (
            <div className="df-inline-banner rec-tray-banner" role={hasConflictingExtraTray ? 'alert' : undefined}>
              {hasConflictingExtraTray ? (
                <div>
                  待点单里的「{conflictingExtraTitles.join('、')}」与本次忌口冲突，不能和这桌合并。点「替换后核对」只用这桌，采纳前不会更改待点单。
                </div>
              ) : (
                <>
                  <div>
                    待点单里已有「{extraTrayDishes.map(d => d.title).slice(0, 3).join('、')}
                    {extraTrayDishes.length > 3 ? ` 等 ${extraTrayDishes.length} 道` : ''}」，点单时怎么处理？
                  </div>
                  <div className="rec-tray-actions">
                    <button
                      type="button"
                      className={`df-pill-btn ${preserveExtraTrayOnAdopt ? 'active' : ''}`}
                      aria-pressed={preserveExtraTrayOnAdopt}
                      onClick={() => setPreserveExtraTrayOnAdopt(true)}
                    >
                      和这桌一起保留
                    </button>
                    <button
                      type="button"
                      className={`df-pill-btn ${!preserveExtraTrayOnAdopt ? 'active' : ''}`}
                      aria-pressed={!preserveExtraTrayOnAdopt}
                      onClick={() => setPreserveExtraTrayOnAdopt(false)}
                    >
                      只用这桌替换
                    </button>
                  </div>
                  {mergeExtraWithResult && (
                    <div role="status" className={timeNotMet ? 'notice notice-amber rec-notice-compact' : 'tabular'}>
                      合并后共 {proposedDishes.length} 道，{tableSummary.headline}。
                      {timeNotMet && (tableSummary.unknownCount
                        ? '有菜未填耗时，无法核对时限。'
                        : `超过 ${resultEffectiveMinutes} 分钟的目标，可改选「只用这桌替换」。`)}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {recommendedDishes.length > 0 && (
            <EnergySummary
              energy={sumEnergy(proposedDishes.map(dish => dishEnergy(dish, 2)))}
              servings={2}
              compact
              scopeLabel={mergeExtraWithResult ? '合并后' : '这桌菜'}
            />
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

          <details className="df-disclosure rec-disclosure">
            <summary className="df-disclosure-summary rec-disclosure-summary">
              <span>这一桌怎么选的 · 查看配餐明细</span>
            </summary>
            <div className="df-disclosure-body rec-disclosure-body">
              <div className="ux-rec-audit rec-disclosure-audit">
                <div className="ux-rec-audit-row" style={{ borderTop: 0, paddingTop: 0 }}>
                  <span className="ux-rec-audit-label">本次输入条件</span>
                  <div className="ux-rec-audit-val">
                    {result.appliedText || '默认家常口味'}
                    {resultEffectiveMinutes !== undefined ? ` · 预期 ${resultEffectiveMinutes} 分钟内` : ' · 不限总时长'}
                    {result.appliedUseHistory ? ' · 参考本人收藏与评分' : ' · 未参考个人历史'}
                    {!result.requestedExternal ? ' · 未调用外部 AI' : ''}
                  </div>
                </div>

                {resultAvoidLabels.length > 0 && (
                  <div className="ux-rec-audit-row">
                    <span className="ux-rec-audit-label">本次忌口</span>
                    <div className="ux-rec-token-list">
                      {resultAvoidLabels.map(label => (
                        <span key={label} className="tag tag-amber">
                          {label === '不吃辣' ? '不吃辣' : `避开 ${label}`}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {resultMentionedTokens.length > 0 && (
                  <div className="ux-rec-audit-row">
                    <span className="ux-rec-audit-label">这次提到的食材（不改常备清单）</span>
                    <div className="ux-rec-token-list">
                      {resultMentionedTokens.map(token => {
                        const matched = !unmatched.includes(token)
                        return (
                          <span
                            key={token}
                            className={`tag ${matched ? 'tag-olive' : ''}`}
                          >
                            {token} · {matched ? '菜谱里有' : '菜谱未列出'}
                          </span>
                        )
                      })}
                    </div>
                  </div>
                )}

                <div className="ux-rec-audit-row">
                  <span className="ux-rec-audit-label">常备食材</span>
                  {!resultUsesPantry ? (
                    <div className="ux-rec-audit-val" style={{ color: 'var(--ink-secondary)' }}>
                      这次没有优先考虑常备食材。
                    </div>
                  ) : storedPantryList.length === 0 ? (
                    <div className="ux-rec-audit-val" style={{ color: 'var(--ink-secondary)' }}>
                      还没记录常备食材。
                    </div>
                  ) : (
                    <div className="ux-rec-token-list">
                      {storedPantryList.map(item => {
                        const matched = proposedDishes.some(d => dishUsesTerm(d, item))
                        return (
                          <span
                            key={item}
                            className={`tag ${matched ? 'tag-olive' : ''}`}
                          >
                            {item} · {matched ? '菜谱里有' : '菜谱未列出'}
                          </span>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>

              {messageSentences.length > 0 && (
                <div className="rec-disclosure-divider">
                  <ul className="ux-disclosure-list">
                    {messageSentences.map((line, idx) => (
                      <li key={idx}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </details>
        </div>
      )}
    </Drawer>
  )
}
