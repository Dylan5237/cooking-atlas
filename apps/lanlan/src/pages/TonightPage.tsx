import { mealEnergy } from '../../shared/energy'
import twinBowlsBannerUrl from '../assets/picnic/twin-bowls-banner.webp'
import ginghamPeekUrl from '../assets/picnic/gingham-peek-strip.webp'
import { EnergySummary } from '../components/EnergySummary'
import { CompleteMealDialog } from '../components/CompleteMealDialog'
import { PicnicButton } from '../components/PicnicUI'
import {
  ShoppingBoard,
  buildShopDiffReport,
  type ShopDiffReport,
} from '../components/ShoppingBoard'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Dish, Meal } from '../../contract'
import {
  chinaDateOffset,
  chinaToday,
  formatChinaDateLabel,
  formatChinaDateTime,
  formatShortYmd,
  formatMealDaySlot,
  formatMealFullLabel,
} from '../lib/date'
import {
  canCancelMeal,
  getMemberName,
  isChef,
  isMealActive,
} from '../lib/domainView'
import {
  readSessionJson,
  scopedStorageKey,
  storageIdentityOf,
  writeSessionJson,
} from '../lib/storage'
import { useApp } from '../state/AppContext'
import '../styles/dinner-flow.css'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { DishFallbackCard } from '../components/DishFallbackCard'
import { Drawer } from '../components/Drawer'
import { PhotoFrame } from '../components/PhotoFrame'
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FlameIcon,
  PlusIcon,
  SparkleIcon,
  SwapIcon,
  TrashIcon,
} from '../components/Icons'

type Props = {
  onGoMenu: () => void
  onOpenDish: (id: string) => void
  onOpenCook: (mealId: string) => void
  onOpenShopping?: (mealId?: string) => void
}

type AdjustDraft = {
  dishIds: string[]
  reply: string
  baseVersion?: number
}

function getMealDishIds(meal: Meal): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const id of meal.dishIds) {
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  for (const snap of meal.snapshots) {
    if (!seen.has(snap.id)) {
      seen.add(snap.id)
      out.push(snap.id)
    }
  }
  return out
}

function getMealStatusLabel(status: Meal['status']): string {
  if (status === 'requested') return '待主厨接单'
  if (status === 'accepted') return '主厨排菜中'
  if (status === 'confirmed') return '已确认 · 采买与做饭'
  if (status === 'completed') return '已开饭'
  return '已取消'
}

function readMealQueryParam(): string | null {
  if (typeof window === 'undefined') return null
  const raw = new URLSearchParams(window.location.search).get('meal')
  return raw && raw.trim() ? raw.trim() : null
}

function compareActiveMealsForTonight(
  a: Meal,
  b: Meal,
  today: string,
  chef: boolean,
): number {
  const bucket = (d: string) => (d === today ? 0 : d > today ? 1 : 2)
  const ba = bucket(a.date)
  const bb = bucket(b.date)
  if (ba !== bb) return ba - bb
  if (a.date !== b.date) {
    return ba === 1 ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)
  }
  if (chef && a.date !== today) {
    const aReq = a.status === 'requested' ? 0 : 1
    const bReq = b.status === 'requested' ? 0 : 1
    if (aReq !== bReq) return aReq - bReq
  }
  if (a.slot !== b.slot) return a.slot === 'lunch' ? -1 : 1
  return b.updatedAt.localeCompare(a.updatedAt)
}

function pickInitialTonightMealId(
  meals: Meal[],
  today: string,
  chef: boolean,
): string | null {
  const active = meals.filter(isMealActive)
  if (active.length > 0) {
    return [...active].sort((a, b) => compareActiveMealsForTonight(a, b, today, chef))[0].id
  }
  const todayCompleted = meals
    .filter(m => m.status === 'completed' && m.date === today)
    .sort((a, b) => (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt))
  if (todayCompleted.length > 0) return todayCompleted[0].id

  const recentCompleted = meals
    .filter(m => m.status === 'completed')
    .sort((a, b) => (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt))
  return recentCompleted[0]?.id ?? null
}

function isAdjustDirty(draft: AdjustDraft, meal: Meal): boolean {
  if (draft.dishIds.length !== meal.dishIds.length) return true
  for (let i = 0; i < draft.dishIds.length; i++) {
    if (draft.dishIds[i] !== meal.dishIds[i]) return true
  }
  return draft.reply.trim() !== meal.reply.trim()
}

function describeAdjustDelta(draft: AdjustDraft, meal: Meal): string {
  const curSet = new Set(meal.dishIds)
  const draftSet = new Set(draft.dishIds)
  const added = draft.dishIds.filter(id => !curSet.has(id)).length
  const removed = meal.dishIds.filter(id => !draftSet.has(id)).length
  const parts: string[] = []
  if (added > 0) parts.push(`加 ${added} 道菜`)
  if (removed > 0) parts.push(`撤 ${removed} 道菜`)
  if (parts.length === 0 && draft.dishIds.length === meal.dishIds.length) {
    const reordered = draft.dishIds.some((id, i) => id !== meal.dishIds[i])
    if (reordered) parts.push('调整了菜序')
  }
  if (draft.reply.trim() !== meal.reply.trim()) parts.push('改了回复')
  return parts.length > 0 ? parts.join('、') : '有未保存修改'
}

function formatMealDuration(dishes: Array<Dish | null>): string {
  let known = 0
  let unknown = 0
  for (const dish of dishes) {
    if (dish && typeof dish.minutes === 'number' && Number.isFinite(dish.minutes) && dish.minutes > 0) {
      known += dish.minutes
    } else {
      unknown += 1
    }
  }
  if (known <= 0) return ''
  if (unknown > 0) return `已知约 ${known} 分钟`
  return `整桌约 ${known} 分钟`
}

export function TonightPage({ onGoMenu, onOpenDish, onOpenCook, onOpenShopping }: Props) {
  const {
    state,
    tray,
    executeCommand,
    isCommandBusy,
    orderSheetOpen,
    setOrderSheetOpen,
    aiRecommendOpen,
    setAiRecommendOpen,
    pantryOpen,
    dishEditor,
    memoryDrawer,
    setMemoryDrawer,
    tonightTargetMealId,
    clearTonightTargetMealId,
    openLightbox,
  } = useApp()

  const [selectedMealId, setSelectedMealId] = useState<string | null>(() => {
    if (!state) return null
    const nonCancelled = state.meals.filter(m => m.status !== 'cancelled')
    if (tonightTargetMealId && nonCancelled.some(m => m.id === tonightTargetMealId)) {
      return tonightTargetMealId
    }
    const queryMealId = readMealQueryParam()
    if (queryMealId && nonCancelled.some(m => m.id === queryMealId)) {
      return queryMealId
    }
    return pickInitialTonightMealId(state.meals, chinaToday(), isChef(state))
  })
  const [selectionSource, setSelectionSource] = useState<'auto' | 'manual' | 'explicit'>(() => {
    if (!state) return 'auto'
    const nonCancelled = state.meals.filter(m => m.status !== 'cancelled')
    if (tonightTargetMealId && nonCancelled.some(m => m.id === tonightTargetMealId)) {
      return 'explicit'
    }
    const queryMealId = readMealQueryParam()
    if (queryMealId && nonCancelled.some(m => m.id === queryMealId)) {
      return 'explicit'
    }
    return 'auto'
  })
  const [arrivedMealIds, setArrivedMealIds] = useState<string[]>([])
  const [dismissedArrivalIds, setDismissedArrivalIds] = useState<string[]>([])
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false)
  const [completeConfirmOpen, setCompleteConfirmOpen] = useState(false)
  const [confirmIgnoreDraftOpen, setConfirmIgnoreDraftOpen] = useState(false)

  // 主厨调菜抽屉与草稿保护（按 mealId 隔离）
  const [adjustOpen, setAdjustOpen] = useState(false)
  const [adjustView, setAdjustView] = useState<'edit' | 'pick'>('edit')
  const [draftDishIds, setDraftDishIds] = useState<string[]>([])
  const [draftReply, setDraftReply] = useState('')
  const [adjustBaseVersion, setAdjustBaseVersion] = useState<number>(1)
  const [stashedDrafts, setStashedDrafts] = useState<Record<string, AdjustDraft>>({})
  const [adjustConflict, setAdjustConflict] = useState<string | null>(null)
  const [adjustError, setAdjustError] = useState<string | null>(null)
  const [closeGuardOpen, setCloseGuardOpen] = useState(false)
  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null)
  const [pickerSearch, setPickerSearch] = useState('')

  // 共享采购清单差异反馈（调菜后由主餐单传入 ShoppingBoard 展示）
  const [shopDiff, setShopDiff] = useState<ShopDiffReport | null>(null)

  const latestStateRef = useRef(state)
  latestStateRef.current = state
  const knownSessionKeyRef = useRef<string | null>(null)
  const knownMealIdsRef = useRef<Set<string>>(new Set())
  const adjustSessionRef = useRef<{
    open: boolean
    meal: Meal | null
    draftDishIds: string[]
    draftReply: string
    adjustBaseVersion: number
  }>({
    open: false,
    meal: null,
    draftDishIds: [],
    draftReply: '',
    adjustBaseVersion: 1,
  })

  const sessionStoragePrefix = state
    ? scopedStorageKey(storageIdentityOf(state), 'adjust:')
    : null

  function readSessionAdjustDraft(mealId: string): AdjustDraft | null {
    if (!sessionStoragePrefix) return null
    const raw = readSessionJson<unknown>(`${sessionStoragePrefix}${encodeURIComponent(mealId)}`, null)
    if (!raw || typeof raw !== 'object') return null
    const obj = raw as Record<string, unknown>
    if (!Array.isArray(obj.dishIds) || !obj.dishIds.every(x => typeof x === 'string')) return null
    if (typeof obj.reply !== 'string') return null
    const baseVersion =
      typeof obj.baseVersion === 'number' && Number.isInteger(obj.baseVersion) && obj.baseVersion >= 1
        ? obj.baseVersion
        : undefined
    return { dishIds: obj.dishIds, reply: obj.reply, baseVersion }
  }

  function writeSessionAdjustDraft(mealId: string, draft: AdjustDraft | null) {
    if (!sessionStoragePrefix) return
    const key = `${sessionStoragePrefix}${encodeURIComponent(mealId)}`
    if (!draft) {
      try {
        window.sessionStorage.removeItem(key)
      } catch {
        // ignore
      }
      return
    }
    writeSessionJson(key, draft)
  }

  const mealsToShow = useMemo(() => {
    if (!state) return []
    const today = chinaToday()
    const chefRole = isChef(state)
    const sorted = state.meals
      .filter(m => m.status !== 'cancelled')
      .sort((a, b) => {
        const rank = (m: Meal) =>
          m.status === 'requested' ? 0 : isMealActive(m) ? 1 : 2
        const ra = rank(a)
        const rb = rank(b)
        if (ra !== rb) return ra - rb
        if (ra < 2) return compareActiveMealsForTonight(a, b, today, chefRole)
        if (a.date !== b.date) return b.date.localeCompare(a.date)
        return (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt)
      })
    const requestedCount = sorted.filter(m => m.status === 'requested').length
    const limit = Math.max(8, requestedCount)
    const sliced = sorted.slice(0, limit)
    if (selectedMealId && !sliced.some(m => m.id === selectedMealId)) {
      const selected = sorted.find(m => m.id === selectedMealId)
      if (selected) {
        if (sliced.length >= limit && sliced[sliced.length - 1]?.status === 'completed') {
          sliced[sliced.length - 1] = selected
        } else {
          sliced.push(selected)
        }
      }
    }
    return sliced
  }, [state, selectedMealId])

  const allRequestedMeals = useMemo(() => {
    if (!state) return []
    const today = chinaToday()
    const chefRole = isChef(state)
    return state.meals
      .filter(m => m.status === 'requested')
      .sort((a, b) => compareActiveMealsForTonight(a, b, today, chefRole))
  }, [state])

  useEffect(() => {
    const onPopState = () => {
      const queryMealId = readMealQueryParam()
      const current = latestStateRef.current
      if (!queryMealId || !current) return
      if (current.meals.some(m => m.id === queryMealId && m.status !== 'cancelled')) {
        setSelectedMealId(queryMealId)
        setSelectionSource('explicit')
        setArrivedMealIds(prev => prev.filter(id => id !== queryMealId))
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    if (!state || !tonightTargetMealId) return
    const valid = state.meals.some(
      m => m.id === tonightTargetMealId && m.status !== 'cancelled',
    )
    clearTonightTargetMealId()
    if (!valid) return

    const adj = adjustSessionRef.current
    if (adj.open && adj.meal && adj.meal.id !== tonightTargetMealId) {
      if (isAdjustDirty({ dishIds: adj.draftDishIds, reply: adj.draftReply }, adj.meal)) {
        saveStashedDraft(adj.meal.id, {
          dishIds: adj.draftDishIds,
          reply: adj.draftReply,
          baseVersion: adj.adjustBaseVersion,
        })
      }
      setAdjustOpen(false)
      setCloseGuardOpen(false)
    }
    setSelectedMealId(tonightTargetMealId)
    setSelectionSource('explicit')
    setArrivedMealIds(prev => prev.filter(id => id !== tonightTargetMealId))
  }, [tonightTargetMealId, state, clearTonightTargetMealId])

  useEffect(() => {
    if (!state) return
    if (selectedMealId && state.meals.some(m => m.id === selectedMealId && m.status !== 'cancelled')) {
      return
    }
    setSelectedMealId(pickInitialTonightMealId(state.meals, chinaToday(), isChef(state)))
    setSelectionSource('auto')
  }, [state, selectedMealId])

  useEffect(() => {
    if (!state) return
    const sessionKey = `${state.id}:${state.me.id}`
    const allIds = new Set(state.meals.map(m => m.id))
    const activeSet = new Set(state.meals.filter(isMealActive).map(m => m.id))

    if (knownSessionKeyRef.current !== sessionKey) {
      knownSessionKeyRef.current = sessionKey
      knownMealIdsRef.current = allIds
      setArrivedMealIds([])
      setDismissedArrivalIds([])
      return
    }

    const newlyArrived = state.meals
      .filter(
        m =>
          !knownMealIdsRef.current.has(m.id) &&
          isMealActive(m) &&
          m.by !== state.me.id,
      )
      .map(m => m.id)

    for (const id of allIds) {
      knownMealIdsRef.current.add(id)
    }

    setArrivedMealIds(prev => {
      const retained = prev.filter(id => activeSet.has(id))
      const merged = [...retained]
      for (const id of newlyArrived) {
        if (!merged.includes(id)) merged.push(id)
      }
      if (merged.length === prev.length && merged.every((id, idx) => id === prev[idx])) {
        return prev
      }
      return merged
    })

    setDismissedArrivalIds(prev => {
      const retained = prev.filter(id => activeSet.has(id))
      return retained.length === prev.length ? prev : retained
    })
  }, [state])

  const meal = useMemo(() => {
    if (!state || !selectedMealId) return null
    return state.meals.find(m => m.id === selectedMealId) ?? null
  }, [state, selectedMealId])

  adjustSessionRef.current = {
    open: adjustOpen,
    meal,
    draftDishIds,
    draftReply,
    adjustBaseVersion,
  }

  // 切换身份或餐单时尝试从本机 sessionStorage 恢复暂存调菜草稿
  useEffect(() => {
    if (!meal || !state || !isChef(state)) return
    if (stashedDrafts[meal.id]) return
    const stored = readSessionAdjustDraft(meal.id)
    if (!stored) return
    const activeIds = new Set(state.dishes.filter(d => !d.archived).map(d => d.id))
    const filteredIds = stored.dishIds.filter(id => activeIds.has(id))
    if (filteredIds.length === 0) {
      writeSessionAdjustDraft(meal.id, null)
      return
    }
    const cleanDraft = { ...stored, dishIds: filteredIds }
    if (isAdjustDirty(cleanDraft, meal)) {
      setStashedDrafts(prev => ({ ...prev, [meal.id]: cleanDraft }))
    } else {
      writeSessionAdjustDraft(meal.id, null)
    }
  }, [meal?.id, state?.id, state?.me.id])

  useEffect(() => {
    setShopDiff(current => (current && current.mealId === meal?.id ? current : null))
  }, [meal?.id])

  if (!state) return null

  const chef = isChef(state)
  const activeDishes = state.dishes.filter(d => !d.archived)
  const today = chinaToday()
  const tomorrow = chinaDateOffset(1)
  const yesterday = chinaDateOffset(-1)
  const mealDaySlot = meal ? formatMealDaySlot(meal, today, tomorrow, yesterday) : '这顿'
  const mealFullLabel = meal ? formatMealFullLabel(meal) : '本餐'
  const isFutureMeal = Boolean(meal && meal.date > today)

  function resolveDishDisplay(
    dishId: string,
    currentMeal: Meal,
  ): { title: string; photo: string | null; live: Dish | null } {
    const live = state!.dishes.find(d => d.id === dishId) ?? null
    const snap = currentMeal.snapshots.find(s => s.id === dishId)
    const preferSnapshot =
      currentMeal.status === 'confirmed' || currentMeal.status === 'completed'
    if (preferSnapshot && snap) {
      return {
        title: snap.title.trim() ? snap.title : (live?.title ?? '已记录菜品'),
        photo: snap.photo !== undefined ? snap.photo : (live?.photo ?? null),
        live,
      }
    }
    return {
      title: live?.title ?? snap?.title ?? '已记录菜品',
      photo: live?.photo ?? snap?.photo ?? null,
      live,
    }
  }

  function clearStashedDraft(mealId: string) {
    setStashedDrafts(prev => {
      if (!prev[mealId]) return prev
      const next = { ...prev }
      delete next[mealId]
      return next
    })
    writeSessionAdjustDraft(mealId, null)
  }

  function saveStashedDraft(mealId: string, draft: AdjustDraft) {
    setStashedDrafts(prev => ({ ...prev, [mealId]: draft }))
    writeSessionAdjustDraft(mealId, draft)
  }

  function openAdjustPanel() {
    if (!meal) return
    const existingStash = stashedDrafts[meal.id] ?? readSessionAdjustDraft(meal.id)
    const activeIds = new Set(activeDishes.map(d => d.id))
    if (existingStash) {
      const validIds = existingStash.dishIds.filter(id => activeIds.has(id))
      setDraftDishIds(validIds.length > 0 ? validIds : meal.dishIds)
      setDraftReply(existingStash.reply)
      setAdjustBaseVersion(existingStash.baseVersion ?? meal.version)
    } else {
      setDraftDishIds(meal.dishIds)
      setDraftReply(meal.reply)
      setAdjustBaseVersion(meal.version)
    }
    setAdjustView('edit')
    setReplaceTargetId(null)
    setPickerSearch('')
    setAdjustConflict(null)
    setAdjustError(null)
    setCloseGuardOpen(false)
    setAdjustOpen(true)
  }

  const currentAdjustDraft: AdjustDraft = { dishIds: draftDishIds, reply: draftReply }
  const adjustDirty = Boolean(meal && isAdjustDirty(currentAdjustDraft, meal))
  const stashedForCurrentMeal = meal && chef ? stashedDrafts[meal.id] ?? null : null
  const hasActiveStash = Boolean(
    meal && stashedForCurrentMeal && isAdjustDirty(stashedForCurrentMeal, meal),
  )

  function requestCloseAdjustDrawer() {
    if (!meal) {
      setAdjustOpen(false)
      return
    }
    if (adjustDirty) {
      setAdjustView('edit')
      setCloseGuardOpen(true)
      return
    }
    clearStashedDraft(meal.id)
    setCloseGuardOpen(false)
    setAdjustOpen(false)
  }

  function handleStashAndClose() {
    if (!meal) return
    saveStashedDraft(meal.id, {
      dishIds: draftDishIds,
      reply: draftReply,
      baseVersion: adjustBaseVersion,
    })
    setCloseGuardOpen(false)
    setAdjustOpen(false)
  }

  function handleDiscardAndClose() {
    if (!meal) return
    clearStashedDraft(meal.id)
    setDraftDishIds(meal.dishIds)
    setDraftReply(meal.reply)
    setAdjustConflict(null)
    setAdjustError(null)
    setCloseGuardOpen(false)
    setAdjustOpen(false)
  }

  async function handleAccept() {
    if (!meal) return
    const label = formatMealDaySlot(meal, chinaToday(), chinaDateOffset(1), chinaDateOffset(-1))
    await executeCommand(
      { type: 'accept', id: meal.id, version: meal.version },
      { lockKey: `accept:${meal.id}`, successText: `已接单（${label}），可以开始排菜或确认采购` },
    )
  }

  async function handleConfirmDirect(targetMeal: Meal) {
    const label = formatMealDaySlot(targetMeal, chinaToday(), chinaDateOffset(1), chinaDateOffset(-1))
    const res = await executeCommand(
      { type: 'confirm', id: targetMeal.id, version: targetMeal.version },
      { lockKey: `confirm:${targetMeal.id}`, successText: `${label}菜单已确认，已生成共享采购清单` },
    )
    if (res.ok) {
      clearStashedDraft(targetMeal.id)
      setConfirmIgnoreDraftOpen(false)
      setAdjustOpen(false)
    }
  }

  async function handleCancel() {
    if (!meal) return
    const label = formatMealDaySlot(meal, chinaToday(), chinaDateOffset(1), chinaDateOffset(-1))
    const res = await executeCommand(
      { type: 'cancel', id: meal.id, version: meal.version },
      {
        lockKey: `cancel:${meal.id}`,
        successText: chef ? `已取消${label}安排` : `已撤回${label}点单`,
      },
    )
    if (res.ok) {
      clearStashedDraft(meal.id)
      setCancelConfirmOpen(false)
      setAdjustOpen(false)
      setSelectedMealId(null)
      setSelectionSource('auto')
    }
  }

  async function handleComplete() {
    if (!meal) return
    const actionToday = chinaToday()
    const label = formatMealDaySlot(meal, actionToday, chinaDateOffset(1), chinaDateOffset(-1))
    const early = meal.date > actionToday
    const res = await executeCommand(
      { type: 'complete', id: meal.id, version: meal.version },
      {
        lockKey: `complete:${meal.id}`,
        successText: early
          ? `已将原计划${label}提前到今天开饭，按今天记入餐厅日记并保留原计划日期`
          : `开饭啦！${label}已记入餐厅日记，快去记下每道菜的味道`,
      },
    )
    if (res.ok) {
      clearStashedDraft(meal.id)
      setCompleteConfirmOpen(false)
      setSelectionSource('auto')
    }
  }

  async function handleSaveAdjust(options: { andConfirm?: boolean } = {}) {
    if (!meal) return
    if (isCommandBusy(`adjust:${meal.id}`) || isCommandBusy(`confirm:${meal.id}`)) return
    setAdjustError(null)
    setAdjustConflict(null)

    const latestMeal =
      latestStateRef.current?.meals.find(m => m.id === meal.id) ?? meal
    const latestLabel = formatMealDaySlot(
      latestMeal,
      chinaToday(),
      chinaDateOffset(1),
      chinaDateOffset(-1),
    )

    if (!adjustDirty && options.andConfirm && latestMeal.status === 'accepted') {
      const res = await executeCommand(
        { type: 'confirm', id: latestMeal.id, version: latestMeal.version },
        {
          lockKey: `confirm:${latestMeal.id}`,
          silentError: true,
          successText: `${latestLabel}菜单已确认，已生成共享采购清单`,
        },
      )
      if (res.ok) {
        latestStateRef.current = res.state
        clearStashedDraft(latestMeal.id)
        setAdjustOpen(false)
      } else if (res.conflict) {
        setAdjustConflict('这份餐单刚刚在另一端变动过，请再确认一次。')
      } else {
        setAdjustError(res.error.message)
      }
      return
    }

    if (draftDishIds.length === 0) {
      setAdjustError('菜单至少保留一道菜')
      return
    }

    const prevShoppingSnapshot =
      latestMeal.status === 'confirmed' ? [...latestMeal.shopping] : []

    const res = await executeCommand(
      {
        type: 'adjust',
        id: latestMeal.id,
        version: adjustBaseVersion,
        dishIds: draftDishIds,
        reply: draftReply.trim(),
      },
      {
        lockKey: `adjust:${latestMeal.id}`,
        silentError: true,
        successText: options.andConfirm
          ? undefined
          : latestMeal.status === 'confirmed'
            ? '已更新菜单并同步采购清单'
            : '已保存菜单调整与回复',
      },
    )

    if (!res.ok) {
      if (res.conflict) {
        if (res.latestState) latestStateRef.current = res.latestState
        const refreshedMeal = res.latestState?.meals.find(m => m.id === latestMeal.id)
        if (refreshedMeal) setAdjustBaseVersion(refreshedMeal.version)
        setAdjustConflict('这份餐单刚在另一端更新过，已为你保留当前草稿，可点下方按钮按最新餐单保存。')
      } else {
        setAdjustError(res.error.message)
      }
      return
    }

    latestStateRef.current = res.state
    clearStashedDraft(latestMeal.id)
    setAdjustConflict(null)

    const updatedMeal = res.state.meals.find(m => m.id === latestMeal.id)
    if (latestMeal.status === 'confirmed' && updatedMeal) {
      setShopDiff(buildShopDiffReport(updatedMeal.id, prevShoppingSnapshot, updatedMeal.shopping))
    }

    if (options.andConfirm && updatedMeal && updatedMeal.status === 'accepted') {
      const updatedLabel = formatMealDaySlot(
        updatedMeal,
        chinaToday(),
        chinaDateOffset(1),
        chinaDateOffset(-1),
      )
      const confirmRes = await executeCommand(
        { type: 'confirm', id: updatedMeal.id, version: updatedMeal.version },
        {
          lockKey: `confirm:${updatedMeal.id}`,
          silentError: true,
          successText: `已保存${updatedLabel}调菜并确认，共享采购清单已生成`,
        },
      )
      if (confirmRes.ok) {
        latestStateRef.current = confirmRes.state
        setAdjustOpen(false)
      } else if (confirmRes.conflict) {
        setAdjustConflict('菜单调整已保存，但餐单刚刚又在另一端更新，请再点一次「确认菜单并生成采购」。')
      } else {
        setAdjustError(`菜单调整已保存，但确认失败：${confirmRes.error.message}`)
      }
      return
    }

    setAdjustOpen(false)
  }

  const pickerCandidates = activeDishes.filter(d => {
    const q = pickerSearch.trim().toLowerCase()
    const matchQ = !q || `${d.title} ${d.category}`.toLowerCase().includes(q)
    if (!matchQ) return false
    if (replaceTargetId) return !draftDishIds.includes(d.id) || d.id === replaceTargetId
    return !draftDishIds.includes(d.id)
  })

  // 计算原点单与当前菜单差异
  const mealDiff = meal
    ? (() => {
        const reqSet = new Set(meal.requestedIds)
        const curSet = new Set(meal.dishIds)
        const removed = meal.requestedIds.filter(id => !curSet.has(id))
        const added = meal.dishIds.filter(id => !reqSet.has(id))
        const changed = removed.length > 0 || added.length > 0
        return { reqSet, curSet, removed, added, changed }
      })()
    : null

  const adjustBusy = meal ? isCommandBusy(`adjust:${meal.id}`) : false
  const confirmBusy = meal ? isCommandBusy(`confirm:${meal.id}`) : false

  const otherPendingMeals = meal
    ? allRequestedMeals.filter(m => m.id !== meal.id)
    : allRequestedMeals

  const isUserOperating =
    adjustOpen ||
    closeGuardOpen ||
    cancelConfirmOpen ||
    completeConfirmOpen ||
    confirmIgnoreDraftOpen ||
    Boolean(memoryDrawer) ||
    orderSheetOpen ||
    aiRecommendOpen ||
    pantryOpen ||
    Boolean(dishEditor)

  const pendingArrivals = arrivedMealIds
    .map(id => state.meals.find(m => m.id === id))
    .filter(
      (m): m is Meal =>
        Boolean(
          m &&
            isMealActive(m) &&
            m.id !== selectedMealId &&
            !dismissedArrivalIds.includes(m.id),
        ),
    )
    .sort((a, b) => {
      const aReq = a.status === 'requested' ? 0 : 1
      const bReq = b.status === 'requested' ? 0 : 1
      if (aReq !== bReq) return aReq - bReq
      return compareActiveMealsForTonight(a, b, today, chef)
    })

  const showArrivalBanner = Boolean(
    meal && meal.status === 'completed' && !isUserOperating && pendingArrivals.length > 0,
  )
  const primaryArrival = showArrivalBanner ? pendingArrivals[0] : null

  const completedDishIds = meal && meal.status === 'completed' ? getMealDishIds(meal) : []
  const myMemoriesByDish = new Map<string, Meal['memories'][number]>()
  if (meal && meal.status === 'completed') {
    for (const mem of meal.memories) {
      if (mem.by === state.me.id) {
        myMemoriesByDish.set(mem.dishId, mem)
      }
    }
  }
  const totalCompletedDishCount = completedDishIds.length
  const writtenCountByMe = completedDishIds.filter(id => myMemoriesByDish.has(id)).length
  const firstUnwrittenDishId = completedDishIds.find(id => !myMemoriesByDish.has(id))
  const allWrittenByMe = totalCompletedDishCount > 0 && writtenCountByMe === totalCompletedDishCount
  const someWrittenByMe = writtenCountByMe > 0 && writtenCountByMe < totalCompletedDishCount
  const ordererName = meal ? getMemberName(state, meal.by) : '家人'

  function selectMealFromBar(nextId: string) {
    setAdjustOpen(false)
    setCloseGuardOpen(false)
    setSelectedMealId(nextId)
    setSelectionSource('manual')
    setArrivedMealIds(prev => prev.filter(id => id !== nextId))
  }

  return (
    <div data-selection-source={selectionSource}>
      <header className="page-topbar">
        <div className="topbar-row">
          <h1 className="topbar-title">共享餐桌</h1>
          <div className="topbar-actions">
            {activeDishes.length > 0 && (
              <PicnicButton
                size="sm"
                onClick={() => setAiRecommendOpen(true)}
              >
                <SparkleIcon size={15} />
                <span>配一桌</span>
              </PicnicButton>
            )}
            {tray.dishIds.length > 0 && (
              <PicnicButton
                variant="primary"
                size="sm"
                onClick={() => setOrderSheetOpen(true)}
              >
                <span>递交已选({tray.dishIds.length})</span>
              </PicnicButton>
            )}
          </div>
        </div>

        {/* 多个餐期快速切换与待接曝光 */}
        {(mealsToShow.length > 1 || (chef && otherPendingMeals.length > 0)) && (
          <div className="df-meal-bar">
            {chef && otherPendingMeals.length > 0 && (
              <>
                <button
                  type="button"
                  className="df-pending-jump"
                  aria-label={`还有 ${otherPendingMeals.length} 份待接点单，点击查看最近一份`}
                  onClick={() => selectMealFromBar(otherPendingMeals[0].id)}
                >
                  <span className="df-meal-chip-dot" aria-hidden="true" />
                  <span>待接 {otherPendingMeals.length}</span>
                </button>
                <span className="df-meal-bar-sep" aria-hidden="true" />
              </>
            )}

            <div className="cat-strip">
              {mealsToShow.map(item => {
                const isSelected = meal?.id === item.id
                const showPendingDot = item.status === 'requested' && !isSelected
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`cat-chip ${isSelected ? 'active' : showPendingDot ? 'df-meal-chip-pending' : ''}`}
                    onClick={() => selectMealFromBar(item.id)}
                  >
                    {showPendingDot && <span className="df-meal-chip-dot" aria-hidden="true" />}
                    <span>
                      {formatChinaDateLabel(item.date)} · {item.slot === 'lunch' ? '午' : '晚'}
                    </span>
                    <span className={`df-meal-chip-status ${showPendingDot ? 'pending' : ''}`}>
                      ({item.status === 'requested'
                        ? '待接'
                        : item.status === 'accepted'
                          ? '排菜'
                          : item.status === 'confirmed'
                            ? '采买'
                            : '已完'})
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </header>

      <section className="page-section">
        {!meal || !mealDiff ? (
          <div className="paper-block" style={{ padding: '32px 20px', textAlign: 'center' }}>
            <h2 className="serif" style={{ margin: '0 0 8px', fontSize: 20 }}>
              {chef ? '餐桌还没有新点单' : '还没定下下一顿菜单'}
            </h2>
            <p style={{ margin: '0 0 18px', fontSize: 14, color: 'var(--ink-secondary)' }}>
              {chef
                ? '去菜单里挑几道想烧的菜，或者用「帮我配一桌」快速搭好一桌。'
                : '翻翻自家菜单点几道喜欢的，可预约今天或明天的午餐、晚餐。'}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center' }}>
              <PicnicButton variant="primary" onClick={onGoMenu}>
                去菜单选菜
              </PicnicButton>
              {activeDishes.length > 0 && (
                <PicnicButton onClick={() => setAiRecommendOpen(true)}>
                  <SparkleIcon size={16} />
                  <span>帮我配一桌</span>
                </PicnicButton>
              )}
            </div>
          </div>
        ) : (
          <div className="df-stack" style={{ gap: 16 }}>
            {primaryArrival && (
              <div className="df-arrival-banner" role="status">
                <div className="df-arrival-body">
                  <div className="df-arrival-title">
                    {chef && primaryArrival.status === 'requested'
                      ? `收到新点单 · ${formatChinaDateLabel(primaryArrival.date)} · ${primaryArrival.slot === 'lunch' ? '午餐' : '晚餐'}`
                      : `有新的餐单安排 · ${formatChinaDateLabel(primaryArrival.date)} · ${primaryArrival.slot === 'lunch' ? '午餐' : '晚餐'}`}
                  </div>
                  <div className="df-arrival-sub">
                    {getMemberName(state, primaryArrival.by)}点了 {primaryArrival.dishIds.length} 道菜
                    {pendingArrivals.length > 1
                      ? `（另有 ${pendingArrivals.length - 1} 份新安排）`
                      : chef && primaryArrival.status === 'requested'
                        ? '，等你接单'
                        : ''}
                  </div>
                </div>
                <div className="df-banner-actions">
                  <PicnicButton
                    variant="primary"
                    size="sm"
                    onClick={() => selectMealFromBar(primaryArrival.id)}
                  >
                    {chef && primaryArrival.status === 'requested' ? '去接单' : '立即查看'}
                  </PicnicButton>
                  <PicnicButton
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setDismissedArrivalIds(prev => [
                        ...new Set([...prev, ...pendingArrivals.map(item => item.id)]),
                      ])
                    }
                  >
                    稍后
                  </PicnicButton>
                </div>
              </div>
            )}

            {/* 餐单头部与本餐菜品（Plan C 双边框餐单 + 欢呼碗插图横幅） */}
            <div className="ll-menu-parchment">
              {meal.status !== 'completed' && (
                <div className="ll-twin-banner" style={{ marginBottom: 12 }}>
                  <img src={twinBowlsBannerUrl} alt="" aria-hidden="true" width={460} height={112} />
                </div>
              )}
              <div className="df-meal-header">
                <div className="df-meal-meta-row">
                  <div className="df-meal-date tabular">
                    {mealFullLabel}
                    {meal.scheduledDate && `（原定 ${meal.scheduledDate}）`}
                    {(() => {
                      const ids = meal.dishIds.length > 0 ? meal.dishIds : meal.snapshots.map(s => s.id)
                      const dur = formatMealDuration(
                        ids.map(id => resolveDishDisplay(id, meal).live),
                      )
                      return dur ? ` · ${dur}` : ''
                    })()}
                  </div>

                  <span
                    className={`tag ${
                      meal.status === 'confirmed'
                        ? 'tag-olive'
                        : meal.status === 'completed'
                          ? 'tag'
                          : 'tag-accent'
                    }`}
                    style={{ flexShrink: 0 }}
                  >
                    {getMealStatusLabel(meal.status)}
                  </span>
                </div>

                {mealDiff.changed ? (
                  <>
                    <h2 className="df-meal-title">
                      {meal.slot === 'lunch' ? '午餐' : '晚餐'}餐单 · 共 {meal.dishIds.length} 道菜
                    </h2>
                    <div className="df-meal-origin">
                      最初由{ordererName}点了 {meal.requestedIds.length} 道
                      {mealDiff.added.length > 0 && mealDiff.removed.length === 0
                        ? `，主厨添了 ${mealDiff.added.length} 道`
                        : mealDiff.removed.length > 0 && mealDiff.added.length === 0
                          ? `，主厨撤下 ${mealDiff.removed.length} 道`
                          : `，主厨加 ${mealDiff.added.length} 道、撤 ${mealDiff.removed.length} 道`}
                    </div>
                  </>
                ) : (
                  <h2 className="df-meal-title">
                    {ordererName}点的 {meal.dishIds.length} 道菜
                  </h2>
                )}
              </div>

              {(meal.note || meal.reply) && (
                <div className="df-stack-sm" style={{ marginTop: 12 }}>
                  {meal.note && (
                    <div className="df-quote df-quote-accent">
                      <div className="df-quote-label">{ordererName}的点餐备注</div>
                      <div className="df-quote-text">{meal.note}</div>
                    </div>
                  )}
                  {meal.reply && (
                    <div className="df-quote df-quote-olive">
                      <div className="df-quote-label">主厨回复</div>
                      <div className="df-quote-text">{meal.reply}</div>
                    </div>
                  )}
                </div>
              )}

              {meal.status === 'completed' && totalCompletedDishCount > 0 && (
                <div
                  className={`df-completed-progress ${allWrittenByMe ? 'is-done' : ''}`}
                  role="status"
                >
                  {writtenCountByMe === 0
                    ? `你还没写这顿记忆（共 ${totalCompletedDishCount} 道菜）`
                    : someWrittenByMe
                      ? `你已写 ${writtenCountByMe} / ${totalCompletedDishCount} 道 · 还有 ${totalCompletedDishCount - writtenCountByMe} 道待写`
                      : `你已写完这顿全部 ${totalCompletedDishCount} 道记忆，可随时回看或修改`}
                </div>
              )}

              {/* 本餐菜品清单（完成态下区分本人已写/待写，支持inline回读与直接修改） */}
              {meal.status === 'completed' ? (
                <ul className="df-hairline-list" style={{ marginTop: 10 }}>
                  {completedDishIds.map(id => {
                    const info = resolveDishDisplay(id, meal)
                    const isChefAdded = !mealDiff.reqSet.has(id)
                    const myMemory = myMemoriesByDish.get(id) ?? null
                    const hasContent = Boolean(
                      myMemory &&
                        (myMemory.rating !== null ||
                          myMemory.again ||
                          myMemory.note.trim() ||
                          myMemory.photo),
                    )
                    return (
                      <li key={id} className="df-completed-dish-item">
                        <div className="df-completed-dish-top">
                          <button
                            type="button"
                            className="df-dish-link"
                            onClick={() => info.live && onOpenDish(id)}
                            style={{ cursor: info.live ? 'pointer' : 'default' }}
                          >
                            <div className="df-dish-thumb-sm">
                              {info.photo ? (
                                <PhotoFrame photoId={info.photo} alt={info.title} size="thumb" ratio="1x1" />
                              ) : (
                                <DishFallbackCard
                                  dish={{
                                    title: info.title,
                                    category: info.live?.category ?? '菜品',
                                    ingredients: info.live?.ingredients ?? [],
                                    signature: false,
                                  }}
                                  ratio="1x1"
                                />
                              )}
                            </div>
                            <div className="df-dish-meta">
                              <div className="df-dish-title-row">
                                <span className="df-dish-title" style={{ fontSize: 15 }}>
                                  {info.title}
                                </span>
                                {isChefAdded && (
                                  <span className="tag tag-accent">
                                    {mealDiff.removed.length > 0 ? '主厨换加' : '主厨加菜'}
                                  </span>
                                )}
                                <span className={`tag ${myMemory ? 'tag-olive' : ''}`}>
                                  {myMemory ? '我已写' : '待写'}
                                </span>
                              </div>
                              {info.live?.minutes && (
                                <div className="df-dish-sub tabular">约 {info.live.minutes} 分钟</div>
                              )}
                            </div>
                          </button>

                          <PicnicButton
                            variant={myMemory ? 'primary' : 'ghost'}
                            size="sm"
                            className="df-completed-action-btn"
                            aria-label={
                              myMemory
                                ? `修改「${info.title}」的我的记录`
                                : `写「${info.title}」的餐后记忆`
                            }
                            onClick={() => setMemoryDrawer({ mealId: meal.id, dishId: id })}
                          >
                            {myMemory ? '修改' : '写这道'}
                          </PicnicButton>
                        </div>

                        {myMemory && (
                          <div className="df-completed-mem">
                            <div className="df-completed-mem-meta tabular">
                              <strong style={{ color: 'var(--ink-primary)' }}>我的记录</strong>
                              {myMemory.rating !== null && <span>· {myMemory.rating} 分</span>}
                              {myMemory.again && (
                                <span style={{ color: 'var(--accent-ink)', fontWeight: 500 }}>
                                  · 下次还想吃
                                </span>
                              )}
                              {myMemory.photo && <span>· 已传实拍</span>}
                            </div>
                            {myMemory.note.trim() ? (
                              <div className="df-completed-mem-note">{myMemory.note}</div>
                            ) : !hasContent ? (
                              <div className="df-completed-mem-empty">
                                已保存空白记录，可点右侧「修改」补充
                              </div>
                            ) : null}
                            {myMemory.photo && (
                              <div className="df-completed-mem-photo">
                                <PhotoFrame
                                  photoId={myMemory.photo}
                                  alt={`${info.title} 我的实拍`}
                                  size="thumb"
                                  ratio="4x3"
                                  onZoom={openLightbox ? (src, alt) => openLightbox(src, alt) : undefined}
                                />
                              </div>
                            )}
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <ul className="df-hairline-list" style={{ marginTop: 14 }}>
                  {(meal.dishIds.length > 0 ? meal.dishIds : meal.snapshots.map(s => s.id)).map(id => {
                    const info = resolveDishDisplay(id, meal)
                    const isChefAdded = !mealDiff.reqSet.has(id)
                    return (
                      <li key={id} className="df-dish-row">
                        <button
                          type="button"
                          className="df-dish-link"
                          onClick={() => info.live && onOpenDish(id)}
                          style={{ cursor: info.live ? 'pointer' : 'default' }}
                        >
                          <div className="df-dish-thumb-sm">
                            {info.photo ? (
                              <PhotoFrame photoId={info.photo} alt={info.title} size="thumb" ratio="1x1" />
                            ) : (
                              <DishFallbackCard
                                dish={{
                                  title: info.title,
                                  category: info.live?.category ?? '菜品',
                                  ingredients: info.live?.ingredients ?? [],
                                  signature: false,
                                }}
                                ratio="1x1"
                              />
                            )}
                          </div>
                          <div className="df-dish-meta">
                            <div className="df-dish-title-row">
                              <span className="df-dish-title" style={{ fontSize: 15 }}>
                                {info.title}
                              </span>
                              {isChefAdded && (
                                <span className="tag tag-accent">
                                  {mealDiff.removed.length > 0 ? '主厨换加' : '主厨加菜'}
                                </span>
                              )}
                            </div>
                            {info.live?.minutes && (
                              <div className="df-dish-sub tabular">约 {info.live.minutes} 分钟</div>
                            )}
                          </div>
                        </button>

                        {info.live && <ChevronRightIcon size={16} style={{ color: 'var(--ink-tertiary)', flexShrink: 0 }} />}
                      </li>
                    )
                  })}
                </ul>
              )}

              <EnergySummary key={meal.id} energy={mealEnergy(meal, state.dishes)} servings={2} compact />

              {mealDiff.removed.length > 0 && (
                <div className="df-change-summary">
                  原定未保留：
                  {mealDiff.removed.map((id, i) => (
                    <span key={id} className="df-strike-dish" style={{ marginRight: 6 }}>
                      {i > 0 ? '、' : ''}
                      {resolveDishDisplay(id, meal).title}
                    </span>
                  ))}
                </div>
              )}

              {/* 主厨暂存未保存调菜草稿提醒（收起后依然清晰可恢复或放弃） */}
              {hasActiveStash && stashedForCurrentMeal && (
                <div className="df-adjust-draft-bar">
                  <span>
                    你有未保存的调菜草稿（{describeAdjustDelta(stashedForCurrentMeal, meal)}）
                  </span>
                  <div className="df-banner-actions">
                    <PicnicButton
                      variant="primary"
                      size="sm"
                      onClick={openAdjustPanel}
                    >
                      恢复调菜
                    </PicnicButton>
                    <PicnicButton
                      size="sm"
                      onClick={() => clearStashedDraft(meal.id)}
                    >
                      放弃草稿
                    </PicnicButton>
                  </div>
                </div>
              )}

              {/* 状态动作按钮区 */}
              <div className="df-action-primary-row">
                {meal.status === 'requested' && chef && (
                  <PicnicButton
                    variant="primary"
                    style={{ flex: 1 }}
                    disabled={isCommandBusy(`accept:${meal.id}`)}
                    onClick={() => void handleAccept()}
                  >
                    {isCommandBusy(`accept:${meal.id}`) ? '接单中…' : `接单，排${mealDaySlot}菜单`}
                  </PicnicButton>
                )}

                {meal.status === 'accepted' && chef && (
                  hasActiveStash ? (
                    <>
                      <PicnicButton
                        variant="primary"
                        style={{ flex: 1 }}
                        onClick={openAdjustPanel}
                      >
                        继续调菜并确认
                      </PicnicButton>
                      <PicnicButton
                        disabled={confirmBusy}
                        onClick={() => setConfirmIgnoreDraftOpen(true)}
                      >
                        按原单确认
                      </PicnicButton>
                    </>
                  ) : (
                    <>
                      <PicnicButton onClick={openAdjustPanel}>
                        调菜 / 写回复
                      </PicnicButton>
                      <PicnicButton
                        variant="primary"
                        style={{ flex: 1 }}
                        disabled={confirmBusy}
                        onClick={() => void handleConfirmDirect(meal)}
                      >
                        {confirmBusy ? '确认中…' : '确认菜单并生成采购'}
                      </PicnicButton>
                    </>
                  )
                )}

                {meal.status === 'confirmed' && (
                  <>
                    <PicnicButton
                      style={{ flex: 1 }}
                      onClick={() => onOpenCook(meal.id)}
                    >
                      <FlameIcon size={16} />
                      <span>做饭模式</span>
                    </PicnicButton>
                    {chef && (
                      <PicnicButton
                        variant="olive"
                        style={{ flex: 1 }}
                        disabled={isCommandBusy(`complete:${meal.id}`)}
                        onClick={() => setCompleteConfirmOpen(true)}
                      >
                        完成开饭
                      </PicnicButton>
                    )}
                  </>
                )}

                {meal.status === 'completed' && (
                  <PicnicButton
                    variant={allWrittenByMe ? 'default' : 'primary'}
                    style={{ flex: 1 }}
                    onClick={() =>
                      setMemoryDrawer(
                        someWrittenByMe && firstUnwrittenDishId
                          ? { mealId: meal.id, dishId: firstUnwrittenDishId }
                          : { mealId: meal.id },
                      )
                    }
                  >
                    {writtenCountByMe === 0
                      ? `写下${mealDaySlot}评价与随记`
                      : someWrittenByMe
                        ? `继续写剩余 ${totalCompletedDishCount - writtenCountByMe} 道（已写 ${writtenCountByMe}/${totalCompletedDishCount}）`
                        : `查看 / 修改${mealDaySlot}我的记录`}
                  </PicnicButton>
                )}
              </div>

              {(meal.status === 'confirmed' && chef) || canCancelMeal(state, meal) ? (
                <div className="df-action-secondary-row">
                  {meal.status === 'confirmed' && chef ? (
                    <PicnicButton
                      size="sm"
                      onClick={openAdjustPanel}
                    >
                      {hasActiveStash ? '继续调菜（有草稿）' : '调整本餐菜品'}
                    </PicnicButton>
                  ) : (
                    <span />
                  )}

                  {canCancelMeal(state, meal) && (
                    <PicnicButton
                      variant="danger-outline"
                      size="sm"
                      disabled={isCommandBusy(`cancel:${meal.id}`)}
                      onClick={() => setCancelConfirmOpen(true)}
                    >
                      {chef ? '取消这顿安排' : '撤回点单'}
                    </PicnicButton>
                  )}
                </div>
              ) : null}

              {meal.status === 'requested' && !chef && (
                <div style={{ marginTop: 10, fontSize: 13, color: 'var(--ink-secondary)' }}>
                  {mealDaySlot}点单已于 {formatChinaDateTime(meal.createdAt)} 发出，主厨接单前可以随时撤回。
                </div>
              )}
              {meal.status === 'accepted' && !chef && (
                <div style={{ marginTop: 10, fontSize: 13, color: 'var(--ink-secondary)' }}>
                  主厨已接单，等确认{mealDaySlot}菜单后，会自动生成共享采购清单。
                </div>
              )}
            </div>

            {/* 共享采购清单（confirmed 状态展开，双方可操作并可跨端回读） */}
            {meal.status === 'confirmed' && (
              <div className="paper-block">
                <ShoppingBoard
                  meal={meal}
                  shopDiff={shopDiff}
                  onDismissShopDiff={() => setShopDiff(null)}
                  onOpenFullShopping={onOpenShopping ? () => onOpenShopping(meal.id) : undefined}
                />
              </div>
            )}
          </div>
        )}
      </section>

      {/* 主厨调菜独立抽屉（解决手机键盘/底栏遮挡、同步保草稿、保存即确认路径清晰） */}
      {meal && chef && (
        <Drawer
          open={adjustOpen}
          onClose={requestCloseAdjustDrawer}
          busy={adjustBusy || confirmBusy}
          title={
            adjustView === 'pick'
              ? replaceTargetId
                ? '换一道替补菜'
                : '加一道菜进本餐'
              : meal.status === 'confirmed'
                ? '调整已确认菜单'
                : '调整本餐菜品与回复'
          }
          subtitle={
            adjustView === 'pick'
              ? '挑完自动回到调菜草稿，保存后才正式生效'
              : meal.status === 'confirmed'
                ? '保存后会按新菜品差量同步共享采购清单'
                : '保存后才生效，也可以直接保存并确认生成采购清单'
          }
          footer={
            adjustView === 'pick' ? (
              <PicnicButton
                disabled={adjustBusy || confirmBusy}
                onClick={() => {
                  setAdjustView('edit')
                  setReplaceTargetId(null)
                }}
              >
                <ChevronLeftIcon size={16} />
                <span>返回调菜列表</span>
              </PicnicButton>
            ) : (
              <div className="df-footer-stack">
                <PicnicButton
                  disabled={adjustBusy || confirmBusy}
                  onClick={requestCloseAdjustDrawer}
                >
                  {adjustDirty ? '暂存 / 收起' : '收起'}
                </PicnicButton>
                {meal.status === 'accepted' ? (
                  <>
                    {adjustDirty && (
                      <PicnicButton
                        disabled={adjustBusy || confirmBusy}
                        onClick={() => void handleSaveAdjust({ andConfirm: false })}
                      >
                        {adjustBusy ? '保存中…' : '只保存调整'}
                      </PicnicButton>
                    )}
                    <PicnicButton
                      variant="primary"
                      disabled={adjustBusy || confirmBusy}
                      onClick={() => void handleSaveAdjust({ andConfirm: true })}
                    >
                      {adjustBusy || confirmBusy
                        ? '处理中…'
                        : adjustDirty
                          ? '保存并确认菜单'
                          : '确认菜单并生成采购'}
                    </PicnicButton>
                  </>
                ) : (
                  <PicnicButton
                    variant="primary"
                    disabled={adjustBusy || (!adjustDirty && !adjustConflict)}
                    onClick={() => void handleSaveAdjust({ andConfirm: false })}
                  >
                    {adjustBusy
                      ? '更新中…'
                      : adjustConflict
                        ? '按最新餐单保存调整'
                        : '保存并更新采购'}
                  </PicnicButton>
                )}
              </div>
            )
          }
        >
          {adjustView === 'pick' ? (
            <div className="df-stack">
              <div className="field" style={{ marginBottom: 0 }}>
                <input
                  className="input input-inline"
                  type="search"
                  placeholder="搜菜名或分类…"
                  value={pickerSearch}
                  onChange={e => setPickerSearch(e.target.value)}
                />
              </div>
              {pickerCandidates.length === 0 ? (
                <div className="df-inline-banner">
                  <span>没有更多可选的在架菜品</span>
                </div>
              ) : (
                <ul className="df-hairline-list">
                  {pickerCandidates.map(d => (
                    <li key={d.id} className="df-dish-row" style={{ padding: '9px 0' }}>
                      <div className="df-dish-link" style={{ minHeight: 48 }}>
                        <div className="df-dish-thumb-sm">
                          {d.photo ? (
                            <PhotoFrame photoId={d.photo} alt={d.title} size="thumb" ratio="1x1" />
                          ) : (
                            <DishFallbackCard dish={d} ratio="1x1" />
                          )}
                        </div>
                        <div className="df-dish-meta">
                          <div className="df-dish-title" style={{ fontSize: 15 }}>{d.title}</div>
                          <div className="df-dish-sub tabular">
                            {d.category || '家常菜'}
                            {d.minutes ? ` · ${d.minutes} 分钟` : ''}
                          </div>
                        </div>
                      </div>
                      <PicnicButton
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          if (replaceTargetId) {
                            setDraftDishIds(prev => prev.map(x => (x === replaceTargetId ? d.id : x)))
                          } else {
                            setDraftDishIds(prev => (prev.includes(d.id) ? prev : [...prev, d.id]))
                          }
                          setReplaceTargetId(null)
                          setAdjustView('edit')
                        }}
                      >
                        选这道
                      </PicnicButton>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div className="df-stack" style={{ paddingBottom: 16 }}>
              <div className="ll-peek-strip">
                <img src={ginghamPeekUrl} alt="" aria-hidden="true" width={460} height={76} />
              </div>
              {closeGuardOpen && adjustDirty && (
                <div className="df-adjust-guard" role="alert">
                  <div style={{ fontWeight: 600, fontSize: 14 }}>
                    还有未保存的调菜修改（{describeAdjustDelta(currentAdjustDraft, meal)}）
                  </div>
                  <div style={{ fontSize: 13 }}>
                    可以先把草稿暂存下来稍后继续，或者放弃这次修改。
                  </div>
                  <div className="df-banner-actions">
                    <PicnicButton
                      variant="primary"
                      size="sm"
                      onClick={handleStashAndClose}
                    >
                      暂存草稿收起
                    </PicnicButton>
                    <PicnicButton
                      variant="danger-outline"
                      size="sm"
                      onClick={handleDiscardAndClose}
                    >
                      放弃未保存修改
                    </PicnicButton>
                    <PicnicButton
                      size="sm"
                      onClick={() => setCloseGuardOpen(false)}
                    >
                      继续调菜
                    </PicnicButton>
                  </div>
                </div>
              )}

              <div>
                <div className="section-heading" style={{ marginBottom: 4 }}>
                  本餐菜品（当前 {draftDishIds.length} 道）
                </div>
                <div className="df-hairline-list">
                  {draftDishIds.map(id => {
                    const info = resolveDishDisplay(id, meal)
                    return (
                      <div key={id} className="df-adjust-row">
                        <div className="df-dish-link" style={{ minHeight: 44 }}>
                          <div className="df-dish-thumb-sm" style={{ width: 42, height: 42 }}>
                            {info.photo ? (
                              <PhotoFrame photoId={info.photo} alt={info.title} size="thumb" ratio="1x1" />
                            ) : (
                              <DishFallbackCard
                                dish={{
                                  title: info.title,
                                  category: info.live?.category ?? '菜品',
                                  ingredients: info.live?.ingredients ?? [],
                                  signature: false,
                                }}
                                ratio="1x1"
                              />
                            )}
                          </div>
                          <span style={{ fontSize: 15, fontWeight: 500 }}>{info.title}</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                          <PicnicButton
                            size="sm"
                            onClick={() => {
                              setPickerSearch('')
                              setReplaceTargetId(id)
                              setAdjustView('pick')
                            }}
                          >
                            <SwapIcon size={13} />
                            <span>换一道</span>
                          </PicnicButton>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`移除 ${info.title}`}
                            disabled={draftDishIds.length <= 1}
                            onClick={() => setDraftDishIds(prev => prev.filter(x => x !== id))}
                          >
                            <TrashIcon size={16} />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>

              <PicnicButton
                block
                disabled={draftDishIds.length >= 30}
                onClick={() => {
                  setPickerSearch('')
                  setReplaceTargetId('')
                  setAdjustView('pick')
                }}
              >
                <PlusIcon size={16} />
                <span>加一道菜进这顿</span>
              </PicnicButton>

              <div className="field" style={{ marginBottom: 0 }}>
                <label className="field-label" htmlFor="chef-reply-input">
                  <span>回复给点菜人</span>
                  <span className="field-hint tabular">{draftReply.length}/500</span>
                </label>
                <textarea
                  id="chef-reply-input"
                  className="textarea"
                  rows={2}
                  maxLength={500}
                  placeholder="例如：加个玉米排骨汤，晚点一起吃。"
                  value={draftReply}
                  onFocus={e => {
                    const el = e.currentTarget
                    window.setTimeout(() => {
                      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
                    }, 180)
                  }}
                  onChange={e => setDraftReply(e.target.value)}
                />
              </div>

              {adjustConflict && (
                <div className="df-inline-banner df-inline-banner-amber">
                  <span>{adjustConflict}</span>
                  <div className="df-banner-actions">
                    <PicnicButton
                      size="sm"
                      onClick={() => {
                        clearStashedDraft(meal.id)
                        setDraftDishIds(meal.dishIds)
                        setDraftReply(meal.reply)
                        setAdjustBaseVersion(meal.version)
                        setAdjustConflict(null)
                      }}
                    >
                      放弃草稿，同步最新菜单
                    </PicnicButton>
                  </div>
                </div>
              )}

              {adjustError && (
                <div className="df-inline-banner df-inline-banner-danger">
                  <span>{adjustError}</span>
                </div>
              )}
            </div>
          )}
        </Drawer>
      )}

      <ConfirmDialog
        open={confirmIgnoreDraftOpen}
        title="还有未保存的调菜草稿"
        message="确认后将忽略你暂存的调菜修改，直接按上方当前显示的原菜单生成共享采购清单。"
        confirmLabel="仍按原单确认"
        cancelLabel="回去看看草稿"
        busy={confirmBusy}
        onCancel={() => setConfirmIgnoreDraftOpen(false)}
        onConfirm={() => {
          if (meal) void handleConfirmDirect(meal)
        }}
      />

      <ConfirmDialog
        open={cancelConfirmOpen}
        title={
          meal
            ? chef
              ? `取消${mealDaySlot}安排？`
              : `撤回${mealDaySlot}点单？`
            : chef
              ? '取消这顿餐期安排？'
              : '撤回刚才的点单？'
        }
        message={
          meal
            ? chef
              ? `取消后，${mealFullLabel}将不再保留在餐桌计划中，如需再吃可重新点单。`
              : `主厨还没接单，现在可以撤回${mealFullLabel}的点单并回菜单重新挑菜。`
            : chef
              ? '取消后本餐不再保留在餐桌计划中，如需再吃可重新点单。'
              : '主厨还没接单，现在可以撤回并回到菜单重新挑菜。'
        }
        confirmLabel={chef ? '确认取消' : '确认撤回'}
        danger
        busy={meal ? isCommandBusy(`cancel:${meal.id}`) : false}
        onCancel={() => setCancelConfirmOpen(false)}
        onConfirm={() => void handleCancel()}
      />

      <CompleteMealDialog
        open={completeConfirmOpen}
        title={
          isFutureMeal
            ? '提前到今天开饭？'
            : meal
              ? `确认${mealDaySlot}已完成并开饭？`
              : '确认已完成并开饭？'
        }
        message={
          isFutureMeal
            ? `原计划在 ${mealFullLabel}。现在开饭将按今天（${formatShortYmd(today)}）实际日期记入餐厅日记，同时保留原计划日期便于回看，两人都可以按菜写下这一顿的口味和感受。`
            : meal
              ? `完成后，${mealFullLabel}将放进餐厅日记，两人都可以按菜写下这一顿的口味和感受。`
              : '完成后这顿菜将放进餐厅日记，两人都可以按菜写下这一顿的口味和感受。'
        }
        confirmLabel={isFutureMeal ? '提前到今天开饭' : '上菜开饭'}
        dishNames={
          meal
            ? (meal.dishIds.length > 0 ? meal.dishIds : meal.snapshots.map(s => s.id)).map(
                id => resolveDishDisplay(id, meal).title,
              )
            : []
        }
        isEarlyCompletion={Boolean(meal && meal.shopping.some(item => item.status === 'needed'))}
        busy={meal ? isCommandBusy(`complete:${meal.id}`) : false}
        onClose={() => setCompleteConfirmOpen(false)}
        onConfirm={() => void handleComplete()}
      />
    </div>
  )
}
