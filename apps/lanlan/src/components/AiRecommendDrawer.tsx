import { dishEnergy, sumEnergy } from '../../shared/energy'
import { EnergySummary } from './EnergySummary'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Dish } from '../../contract'
import { ApiError, callAi } from '../lib/api'
import { useApp } from '../state/AppContext'
import '../styles/dinner-flow.css'
import { Drawer } from './Drawer'
import { DishFallbackCard } from './DishFallbackCard'
import { PhotoFrame } from './PhotoFrame'
import { RefreshIcon, SparkleIcon, SwapIcon } from './Icons'

const QUICK_PROMPTS = [
  '清淡好消化，30 分钟内开饭',
  '两菜一汤，带个下饭荤菜',
  '家里剩菜不多，快手解决',
  '周末慢慢炖一道硬菜',
]

const TABLE_TIME_OPTIONS: Array<{ label: string; val: number | undefined }> = [
  { label: '不限时长', val: undefined },
  { label: '20分钟内', val: 20 },
  { label: '30分钟内', val: 30 },
  { label: '45分钟内', val: 45 },
  { label: '60分钟内', val: 60 },
  { label: '90分钟内', val: 90 },
]

type RecommendResult = {
  source: 'ai' | 'local'
  message: string
  dishIds: string[]
  lockedIds: string[]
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
  const { state, tray, setTrayDishes, executeCommand, isCommandBusy } = useApp()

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
        message: res.message,
        dishIds: finalIds,
        lockedIds: initialKeepIds.filter(id => latestMap.has(id)),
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
        message: res.message,
        dishIds: updatedDishIds,
        lockedIds: nextLocked.filter(id => latestMap.has(id)),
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
        message: res.message,
        dishIds: next.finalIds,
        lockedIds: lockedIds.filter(id => latestMap.has(id)),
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
          message: res.message,
          dishIds: finalIds,
          lockedIds,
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
          <div className="field" style={{ marginBottom: 0 }}>
            <label className="field-label" htmlFor="ai-rec-text">
              <span>今晚想吃什么风格</span>
              <span className="field-hint">可留空按默认家常口味搭</span>
            </label>
            <textarea
              id="ai-rec-text"
              className="textarea"
              rows={2}
              maxLength={300}
              placeholder="例如：清淡点、想喝汤、冰箱还有两个鸡蛋…"
              value={text}
              onChange={e => setText(e.target.value)}
            />
          </div>

          <div className="df-chip-row">
            {QUICK_PROMPTS.map(snippet => (
              <button
                key={snippet}
                type="button"
                className={`cat-chip ${text === snippet ? 'active' : ''}`}
                style={{ border: '1px solid var(--line-hairline)' }}
                onClick={() => setText(snippet)}
              >
                {snippet}
              </button>
            ))}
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
            <div className="df-consent-title">使用外部 AI 时会发送什么</div>
            <div className="df-consent-body">
              开启外部 AI 时，会发送你这次填的条件和时限，以及在架候选菜的菜名、分类、耗时和食材名；若文字里提到冰箱或家里存菜，会一并发送家庭常备清单；勾选上方偏好参考时，会附上你的汇总分类偏好。账号、口令、邀请码、照片和餐后评价原文不会随此请求发送，输入框内请勿填写隐私。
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
                <div className="df-consent-check-hint">仅本次打开有效，关掉抽屉后需要重新勾选</div>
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
              <button
                type="button"
                className="btn btn-primary btn-block"
                disabled={!consent}
                onClick={() => void runInitialRecommend(true)}
              >
                <SparkleIcon size={16} />
                <span>
                  {state.ai.text
                    ? '同意并请 AI 搭一桌'
                    : '尝试外部 AI 配餐（未配置时改用本地规则）'}
                </span>
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-block"
                onClick={() => void runInitialRecommend(false)}
              >
                不用外部 AI，直接按本店规则配一桌
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="df-stack">
          {/* 结果头部：突出整桌用时、道数与时限，弱化后台回执 */}
          <div className="df-rec-hero">
            <div className="df-rec-hero-top">
              <span className={`tag ${result.source === 'ai' ? 'tag-olive' : 'tag-amber'}`}>
                {result.source === 'ai' ? 'AI 搭配' : '本店规则搭配'}
              </span>
              {maxMinutes && (
                <span className="tag tabular">整桌限 {maxMinutes} 分钟内</span>
              )}
            </div>
            <div className="df-rec-total tabular">
              {recommendedDishes.length > 0
                ? `推荐 ${recommendedDishes.length} 道 · ${tableSummary.headline}`
                : '当前条件暂无刚好合适的菜'}
            </div>
            {(text.trim() || result.lockedIds.length > 0) && (
              <div className="df-rec-sub">
                {text.trim() ? `按「${text.trim()}」挑选` : '按家常口味搭配'}
                {result.lockedIds.length > 0 ? ` · 已保留 ${result.lockedIds.length} 道已选菜` : ''}
              </div>
            )}
          </div>

          {recommendedDishes.length > 0 && (
            <EnergySummary energy={sumEnergy(recommendedDishes.map(dish => dishEnergy(dish, 2)))} servings={2} compact />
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
                  style={{ minHeight: 38, fontSize: 13 }}
                  onClick={() => setPreserveExtraTrayOnAdopt(true)}
                >
                  和这桌一起保留
                </button>
                <button
                  type="button"
                  className={`df-pill-btn ${!preserveExtraTrayOnAdopt ? 'active' : ''}`}
                  style={{ minHeight: 38, fontSize: 13 }}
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

          {result.message && (
            <details className="df-disclosure">
              <summary className="df-disclosure-summary">
                <span>查看这次配餐的处理明细</span>
              </summary>
              <div className="df-disclosure-body">{result.message}</div>
            </details>
          )}
        </div>
      )}
    </Drawer>
  )
}
