import { mealEnergy } from '../../shared/energy'
import { EnergySummary } from '../components/EnergySummary'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Dish, Meal, ShoppingItem } from '../../contract'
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
import {
  runShopStatusChange,
  snapshotShoppingItem,
  type ShopUndoGuard,
  type ShoppingItemSnapshot,
} from '../lib/shoppingSync'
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
}

type AdjustDraft = {
  dishIds: string[]
  reply: string
  baseVersion?: number
}

type ShopUndoState = {
  mealId: string
  itemId: string
  name: string
  prevStatus: ShoppingItem['status']
  nextStatus: ShoppingItem['status']
  itemSnapshot: ShoppingItemSnapshot
}

type ShopUnsavedNotice = {
  mealId: string
  itemId: string
  text: string
}

type ShopDiffReport = {
  mealId: string
  added: string[]
  removed: string[]
  changed: string[]
  unchanged: boolean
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

function parseShoppingQtyParts(displayQuantity: string): {
  qtyText: string
  warnTag: string | null
} {
  const reviewMatch = /^(.+?)\s*·\s*(用量增加|用量有变)，待核对$/.exec(displayQuantity)
  if (reviewMatch) {
    return { qtyText: reviewMatch[1], warnTag: `${reviewMatch[2]} · 待核对` }
  }
  if (displayQuantity.includes('另有用量待核对')) {
    return {
      qtyText: displayQuantity.replace(/\s*·\s*另有用量待核对/, ''),
      warnTag: '含待核对用量',
    }
  }
  if (displayQuantity === '用量待核对' || displayQuantity === '待核对') {
    return { qtyText: displayQuantity, warnTag: null }
  }
  return { qtyText: displayQuantity, warnTag: null }
}

function buildShopDiffReport(
  mealId: string,
  prevItems: ShoppingItem[],
  nextItems: ShoppingItem[],
): ShopDiffReport {
  const prevByName = new Map<string, ShoppingItem>()
  const nextByName = new Map<string, ShoppingItem>()
  for (const item of prevItems) prevByName.set(item.name.trim().toLowerCase(), item)
  for (const item of nextItems) nextByName.set(item.name.trim().toLowerCase(), item)

  const added: string[] = []
  const removed: string[] = []
  const changed: string[] = []

  for (const [key, nextItem] of nextByName.entries()) {
    const prevItem = prevByName.get(key)
    if (!prevItem) {
      added.push(`${nextItem.name}（${nextItem.displayQuantity}）`)
      continue
    }
    const prevQty = parseShoppingQtyParts(prevItem.displayQuantity).qtyText
    const nextQty = parseShoppingQtyParts(nextItem.displayQuantity).qtyText
    const revertedToNeeded = prevItem.status !== 'needed' && nextItem.status === 'needed'
    if (prevQty !== nextQty || nextItem.displayQuantity !== prevItem.displayQuantity || revertedToNeeded) {
      if (prevQty !== nextQty) {
        changed.push(`${nextItem.name}：${prevQty} → ${nextQty}${revertedToNeeded ? '（已回到待买）' : ''}`)
      } else if (revertedToNeeded) {
        changed.push(`${nextItem.name}（用量有变，已回到待买）`)
      } else {
        changed.push(`${nextItem.name}：${nextItem.displayQuantity}`)
      }
    }
  }

  for (const [key, prevItem] of prevByName.entries()) {
    if (!nextByName.has(key)) {
      removed.push(prevItem.name)
    }
  }

  return {
    mealId,
    added,
    removed,
    changed,
    unchanged: added.length === 0 && removed.length === 0 && changed.length === 0,
  }
}

export function TonightPage({ onGoMenu, onOpenDish, onOpenCook }: Props) {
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
    setPantryOpen,
    dishEditor,
    memoryDrawer,
    setMemoryDrawer,
    tonightTargetMealId,
    clearTonightTargetMealId,
    pushToast,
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

  // 共享采购清单交互态（流内撤销条、用量变化摘要、跨端同步提示、串行队列）
  const [extraName, setExtraName] = useState('')
  const [extraError, setExtraError] = useState<string | null>(null)
  const [showDoneShop, setShowDoneShop] = useState(false)
  const [pendingShopIds, setPendingShopIds] = useState<Record<string, boolean>>({})
  const [shopUndo, setShopUndo] = useState<ShopUndoState | null>(null)
  const [shopSyncNote, setShopSyncNote] = useState<string | null>(null)
  const [shopUnsaved, setShopUnsaved] = useState<Record<string, ShopUnsavedNotice>>({})
  const [shopDiff, setShopDiff] = useState<ShopDiffReport | null>(null)

  const latestStateRef = useRef(state)
  latestStateRef.current = state
  const shopQueueRef = useRef<Promise<void>>(Promise.resolve())
  const shopUndoTimerRef = useRef<number | null>(null)
  const prevMealRef = useRef<Meal | null>(null)
  const selfMutatingShopMealRef = useRef<string | null>(null)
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

  // 监听同一餐的远端同步变化（例如另一端勾选采购或调菜，本端及时更新提示）
  const hasShopConflict = Object.values(shopUnsaved).some(notice => notice.mealId === meal?.id)
  useEffect(() => {
    const prev = prevMealRef.current
    prevMealRef.current = meal
    if (!meal) {
      setShopSyncNote(null)
      return
    }
    if (!prev || prev.id !== meal.id) {
      setShopSyncNote(null)
      setShopUndo(current => (current && current.mealId === meal.id ? current : null))
      setShopDiff(current => (current && current.mealId === meal.id ? current : null))
      return
    }
    if (hasShopConflict) {
      setShopSyncNote(null)
      selfMutatingShopMealRef.current = null
      return
    }
    if (prev.version !== meal.version) {
      if (selfMutatingShopMealRef.current === meal.id) {
        selfMutatingShopMealRef.current = null
        return
      }
      if (prev.status === 'confirmed' && meal.status === 'confirmed') {
        const changedCount = meal.shopping.filter(item => {
          const oldItem = prev.shopping.find(pi => pi.id === item.id)
          return (
            !oldItem ||
            oldItem.status !== item.status ||
            oldItem.displayQuantity !== item.displayQuantity
          )
        }).length
        const removedCount = prev.shopping.filter(
          oldItem => !meal.shopping.some(item => item.id === oldItem.id),
        ).length
        if (changedCount > 0 || removedCount > 0) {
          setShopSyncNote('已同步另一端更新的采购清单与用量。')
        }
      }
    }
  }, [meal, hasShopConflict])

  useEffect(() => {
    return () => {
      if (shopUndoTimerRef.current !== null) window.clearTimeout(shopUndoTimerRef.current)
    }
  }, [])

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
    selfMutatingShopMealRef.current = latestMeal.id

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
      selfMutatingShopMealRef.current = null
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
      setShopUndo(null)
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

  function showShopUndoBar(nextUndo: ShopUndoState) {
    if (shopUndoTimerRef.current !== null) {
      window.clearTimeout(shopUndoTimerRef.current)
    }
    setShopUndo(nextUndo)
    shopUndoTimerRef.current = window.setTimeout(() => {
      setShopUndo(null)
      shopUndoTimerRef.current = null
    }, 5200)
  }

  function clearUndoForItem(targetMealId: string, itemId: string) {
    setShopUndo(current =>
      current && current.mealId === targetMealId && current.itemId === itemId ? null : current,
    )
  }

  function setShopUnsavedNotice(targetMealId: string, itemId: string, text: string) {
    setShopUnsaved(prev => ({
      ...prev,
      [`${targetMealId}:${itemId}`]: { mealId: targetMealId, itemId, text },
    }))
  }

  function clearShopUnsavedNotice(targetMealId: string, itemId: string) {
    const key = `${targetMealId}:${itemId}`
    setShopUnsaved(prev => {
      if (!prev[key]) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  function dismissShopUnsavedNotice(key: string) {
    setShopUnsaved(prev => {
      if (!prev[key]) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  function renderShopUnsavedNotices(targetMealId: string) {
    return Object.entries(shopUnsaved)
      .filter(([, notice]) => notice.mealId === targetMealId)
      .map(([noticeKey, notice]) => (
        <div
          key={noticeKey}
          className="df-inline-banner df-inline-banner-amber"
          role="alert"
          style={{ marginBottom: 10 }}
        >
          <div className="df-shop-notice-row">
            <span className="df-shop-notice-text">{notice.text}</span>
            <button
              type="button"
              className="btn btn-compact btn-ghost df-shop-notice-dismiss"
              onClick={() => dismissShopUnsavedNotice(noticeKey)}
            >
              知道了
            </button>
          </div>
        </div>
      ))
  }

  function enqueueShopStatus(
    targetMealId: string,
    itemId: string,
    itemName: string,
    nextStatus: ShoppingItem['status'],
    opts: { undoGuard?: ShopUndoGuard } = {},
  ) {
    setShopSyncNote(null)
    setPendingShopIds(prev => ({ ...prev, [itemId]: true }))
    const clickedItem = latestStateRef.current?.meals
      .find(m => m.id === targetMealId)
      ?.shopping.find(item => item.id === itemId)
    const expectedItem = opts.undoGuard
      ? undefined
      : clickedItem
        ? snapshotShoppingItem(clickedItem)
        : undefined

    shopQueueRef.current = shopQueueRef.current
      .catch(() => {})
      .then(async () => {
        try {
          const outcome = await runShopStatusChange(
            {
              mealId: targetMealId,
              itemId,
              itemName,
              nextStatus,
              expectedItem,
              undoGuard: opts.undoGuard,
            },
            () => latestStateRef.current,
            async command => {
              const latestMeal = latestStateRef.current?.meals.find(m => m.id === targetMealId)
              if (latestMeal) selfMutatingShopMealRef.current = latestMeal.id
              const res = await executeCommand(command, {
                lockKey: `shop:${itemId}`,
                silentError: true,
              })
              if (res.ok) latestStateRef.current = res.state
              else if (res.latestState) latestStateRef.current = res.latestState
              return res
            },
          )
          if (outcome.state) latestStateRef.current = outcome.state
          if (outcome.kind === 'applied') {
            clearShopUnsavedNotice(targetMealId, itemId)
            if (opts.undoGuard) {
              clearUndoForItem(targetMealId, itemId)
            } else {
              showShopUndoBar({
                mealId: targetMealId,
                itemId,
                name: itemName,
                prevStatus: outcome.prevStatus,
                nextStatus,
                itemSnapshot: outcome.itemSnapshot,
              })
            }
          } else if (outcome.kind === 'already-synced') {
            selfMutatingShopMealRef.current = null
            clearShopUnsavedNotice(targetMealId, itemId)
            if (opts.undoGuard) clearUndoForItem(targetMealId, itemId)
          } else if (outcome.kind === 'blocked') {
            selfMutatingShopMealRef.current = null
            setShopUnsavedNotice(targetMealId, itemId, outcome.message)
            if (opts.undoGuard) clearUndoForItem(targetMealId, itemId)
          } else {
            selfMutatingShopMealRef.current = null
            setShopUnsavedNotice(targetMealId, itemId, outcome.message)
            if (!outcome.unknownResult && opts.undoGuard) clearUndoForItem(targetMealId, itemId)
            pushToast({ kind: 'error', text: outcome.errorMessage })
          }
        } finally {
          setPendingShopIds(prev => {
            if (!prev[itemId]) return prev
            const next = { ...prev }
            delete next[itemId]
            return next
          })
        }
      })
  }

  async function handleAddExtra(e: React.FormEvent) {
    e.preventDefault()
    if (!meal) return
    setExtraError(null)
    const clean = extraName.trim()
    if (!clean) return
    if (clean.length > 40) {
      setExtraError('名称不能超过 40 个字')
      return
    }
    const latestMeal = latestStateRef.current?.meals.find(m => m.id === meal.id) ?? meal
    selfMutatingShopMealRef.current = latestMeal.id
    const res = await executeCommand(
      {
        type: 'extra',
        id: latestMeal.id,
        version: latestMeal.version,
        name: clean,
      },
      { lockKey: `extra:${latestMeal.id}`, silentError: true },
    )
    if (res.ok) {
      latestStateRef.current = res.state
      setExtraName('')
    } else {
      selfMutatingShopMealRef.current = null
      setExtraError(res.error.message)
    }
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
    Boolean(dishEditor) ||
    extraName.trim().length > 0 ||
    Object.keys(pendingShopIds).length > 0 ||
    Boolean(shopUndo)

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
              <button
                type="button"
                className="btn btn-compact btn-secondary"
                onClick={() => setAiRecommendOpen(true)}
              >
                <SparkleIcon size={15} />
                <span>配一桌</span>
              </button>
            )}
            {tray.dishIds.length > 0 && (
              <button
                type="button"
                className="btn btn-compact btn-primary"
                onClick={() => setOrderSheetOpen(true)}
              >
                <span>递交已选({tray.dishIds.length})</span>
              </button>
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
              <button type="button" className="btn btn-primary" onClick={onGoMenu}>
                去菜单选菜
              </button>
              {activeDishes.length > 0 && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setAiRecommendOpen(true)}
                >
                  <SparkleIcon size={16} />
                  <span>帮我配一桌</span>
                </button>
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
                  <button
                    type="button"
                    className="btn btn-compact btn-primary"
                    onClick={() => selectMealFromBar(primaryArrival.id)}
                  >
                    {chef && primaryArrival.status === 'requested' ? '去接单' : '立即查看'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-compact btn-ghost"
                    onClick={() =>
                      setDismissedArrivalIds(prev => [
                        ...new Set([...prev, ...pendingArrivals.map(item => item.id)]),
                      ])
                    }
                  >
                    稍后
                  </button>
                </div>
              </div>
            )}

            {/* 餐单头部与本餐菜品 */}
            <div className="paper-block">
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

                          <button
                            type="button"
                            className={`btn btn-compact ${myMemory ? 'btn-secondary' : 'btn-ghost'} df-completed-action-btn`}
                            aria-label={
                              myMemory
                                ? `修改「${info.title}」的我的记录`
                                : `写「${info.title}」的餐后记忆`
                            }
                            onClick={() => setMemoryDrawer({ mealId: meal.id, dishId: id })}
                          >
                            {myMemory ? '修改' : '写这道'}
                          </button>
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
                    <button
                      type="button"
                      className="btn btn-compact btn-primary"
                      onClick={openAdjustPanel}
                    >
                      恢复调菜
                    </button>
                    <button
                      type="button"
                      className="btn btn-compact btn-secondary"
                      onClick={() => clearStashedDraft(meal.id)}
                    >
                      放弃草稿
                    </button>
                  </div>
                </div>
              )}

              {/* 状态动作按钮区（清晰主次分组，避免与调菜未保存输入并存误提交） */}
              <div className="df-action-primary-row">
                {meal.status === 'requested' && chef && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ flex: 1 }}
                    disabled={isCommandBusy(`accept:${meal.id}`)}
                    onClick={() => void handleAccept()}
                  >
                    {isCommandBusy(`accept:${meal.id}`) ? '接单中…' : `接单，排${mealDaySlot}菜单`}
                  </button>
                )}

                {meal.status === 'accepted' && chef && (
                  hasActiveStash ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ flex: 1 }}
                        onClick={openAdjustPanel}
                      >
                        继续调菜并确认
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={confirmBusy}
                        onClick={() => setConfirmIgnoreDraftOpen(true)}
                      >
                        按原单确认
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={openAdjustPanel}
                      >
                        调菜 / 写回复
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ flex: 1 }}
                        disabled={confirmBusy}
                        onClick={() => void handleConfirmDirect(meal)}
                      >
                        {confirmBusy ? '确认中…' : '确认菜单并生成采购'}
                      </button>
                    </>
                  )
                )}

                {meal.status === 'confirmed' && (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ flex: 1 }}
                      onClick={() => onOpenCook(meal.id)}
                    >
                      <FlameIcon size={16} />
                      <span>做饭模式</span>
                    </button>
                    {chef && (
                      <button
                        type="button"
                        className="btn btn-olive"
                        style={{ flex: 1 }}
                        disabled={isCommandBusy(`complete:${meal.id}`)}
                        onClick={() => setCompleteConfirmOpen(true)}
                      >
                        完成开饭
                      </button>
                    )}
                  </>
                )}

                {meal.status === 'completed' && (
                  <button
                    type="button"
                    className={`btn ${allWrittenByMe ? 'btn-secondary' : 'btn-primary'}`}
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
                  </button>
                )}
              </div>

              {(meal.status === 'confirmed' && chef) || canCancelMeal(state, meal) ? (
                <div className="df-action-secondary-row">
                  {meal.status === 'confirmed' && chef ? (
                    <button
                      type="button"
                      className="btn btn-compact btn-secondary"
                      onClick={openAdjustPanel}
                    >
                      {hasActiveStash ? '继续调菜（有草稿）' : '调整本餐菜品'}
                    </button>
                  ) : (
                    <span />
                  )}

                  {canCancelMeal(state, meal) && (
                    <button
                      type="button"
                      className="btn btn-compact btn-danger-outline"
                      disabled={isCommandBusy(`cancel:${meal.id}`)}
                      onClick={() => setCancelConfirmOpen(true)}
                    >
                      {chef ? '取消这顿安排' : '撤回点单'}
                    </button>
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

              {/* 采购项未保存/待核对提示：独立持久展示，不被通用同步提示覆盖 */}
              {meal.status !== 'confirmed' && renderShopUnsavedNotices(meal.id)}
            </div>

            {/* 共享采购清单（confirmed 状态展开，双方可操作并可跨端回读） */}
            {meal.status === 'confirmed' && (() => {
              const needed = meal.shopping.filter(item => item.status === 'needed')
              const purchased = meal.shopping.filter(item => item.status === 'purchased')
              const have = meal.shopping.filter(item => item.status === 'have')
              const done = [...purchased, ...have]
              const total = meal.shopping.length
              const pct = total > 0 ? Math.round((done.length / total) * 100) : 100
              const allBought = total > 0 && needed.length === 0
              const doneExpanded = showDoneShop || (needed.length === 0 && done.length > 0)

              const mealDishIds = meal.dishIds.length > 0 ? meal.dishIds : meal.snapshots.map(s => s.id)
              const emptyIngredientDishes = mealDishIds
                .map(id => resolveDishDisplay(id, meal))
                .filter(info => Boolean(info.live && info.live.ingredients.length === 0))

              return (
                <div className="paper-block">
                  <div className="df-shop-head">
                    <div className="df-shop-head-main">
                      <div className="df-shop-title-row">
                        <h3 className="df-shop-title">共享采购清单</h3>
                        <span className="df-shop-serving tabular">按 2 人份</span>
                        {allBought && <span className="tag tag-olive">本顿已买齐</span>}
                      </div>
                      <div className="df-shop-stats tabular">
                        {total === 0 ? (
                          <span>本餐暂无需要额外采买的条目</span>
                        ) : (
                          <>
                            <span>待买 {needed.length} 项</span>
                            <span>已买 {purchased.length} 项</span>
                            <span>本顿家有 {have.length} 项</span>
                          </>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      className="btn btn-compact btn-secondary df-shop-pantry-btn"
                      onClick={() => setPantryOpen(true)}
                    >
                      常备清单({state.pantry.length})
                    </button>
                  </div>

                  {total > 0 && (
                    <div className="df-shop-progress" aria-hidden="true">
                      <div className="df-shop-progress-fill" style={{ width: `${pct}%` }} />
                    </div>
                  )}

                  {/* 单条流内撤销栏（不堆叠、不遮挡底部按钮） */}
                  {shopUndo && shopUndo.mealId === meal.id && (
                    <div className="df-shop-undo" role="status">
                      <span className="df-shop-undo-text">
                        「{shopUndo.name}」已标为
                        {shopUndo.nextStatus === 'have' ? '本顿家有' : '已买'}
                      </span>
                      <div className="df-shop-undo-actions">
                        <button
                          type="button"
                          className="btn btn-compact btn-secondary"
                          onClick={() =>
                            enqueueShopStatus(
                              meal.id,
                              shopUndo.itemId,
                              shopUndo.name,
                              shopUndo.prevStatus,
                              {
                                undoGuard: {
                                  expectedCurrentStatus: shopUndo.nextStatus,
                                  targetStatus: shopUndo.prevStatus,
                                  itemSnapshot: shopUndo.itemSnapshot,
                                },
                              },
                            )
                          }
                        >
                          撤销
                        </button>
                        <button
                          type="button"
                          className="btn btn-compact btn-ghost"
                          aria-label="关闭撤销提示"
                          onClick={() => setShopUndo(null)}
                        >
                          收起
                        </button>
                      </div>
                    </div>
                  )}

                  {/* 采购项未保存/待核对提示（独立持久，不被通用同步提示冲掉） */}
                  {renderShopUnsavedNotices(meal.id)}

                  {/* 跨端同步反馈 */}
                  {shopSyncNote && !hasShopConflict && (
                    <div className="df-inline-banner df-inline-banner-olive" style={{ marginBottom: 10 }}>
                      <div className="df-shop-notice-row">
                        <span className="df-shop-notice-text">{shopSyncNote}</span>
                        <button
                          type="button"
                          className="btn btn-compact btn-ghost df-shop-notice-dismiss"
                          onClick={() => setShopSyncNote(null)}
                        >
                          知道了
                        </button>
                      </div>
                    </div>
                  )}

                  {/* 调菜后的实际采购用量变化说明 */}
                  {shopDiff && shopDiff.mealId === meal.id && (
                    <div className="df-shop-diff">
                      <div className="df-shop-diff-head">
                        <span>调菜后采购清单变化</span>
                        <button
                          type="button"
                          className="btn btn-compact btn-ghost"
                          onClick={() => setShopDiff(null)}
                        >
                          知道了
                        </button>
                      </div>
                      {shopDiff.unchanged ? (
                        <div>本次调整后，需要采买的食材和用量没有变化。</div>
                      ) : (
                        <>
                          {shopDiff.added.length > 0 && (
                            <div>新增待买：{shopDiff.added.join('、')}</div>
                          )}
                          {shopDiff.changed.length > 0 && (
                            <div>用量变化：{shopDiff.changed.join('；')}</div>
                          )}
                          {shopDiff.removed.length > 0 && (
                            <div>已移出：{shopDiff.removed.join('、')}</div>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {emptyIngredientDishes.length > 0 && (
                    <div className="df-inline-banner df-inline-banner-amber" style={{ marginBottom: 12 }}>
                      <span>
                        {emptyIngredientDishes.map(d => `「${d.title}」`).join('、')}暂未录入食材表，买菜时顺手核对是否需要补买。
                      </span>
                    </div>
                  )}

                  {/* 待买列表（克制状态：空心圆 + 清晰范围操作按钮，绝不红底高亮误导为已买） */}
                  {needed.length > 0 && (
                    <div className="df-hairline-list">
                      {needed.map(item => {
                        const sourceNames = item.dishIds
                          .map(did => resolveDishDisplay(did, meal).title)
                          .join(' · ')
                        const busyItem = Boolean(pendingShopIds[item.id]) || isCommandBusy(`shop:${item.id}`)
                        const { qtyText, warnTag } = parseShoppingQtyParts(item.displayQuantity)
                        return (
                          <div key={item.id} className="df-shop-row">
                            <div className="df-shop-row-main">
                              <span className="df-shop-dot" aria-hidden="true" />
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div className="df-shop-item-title">
                                  <span className="df-shop-name">{item.name}</span>
                                  <span className="df-shop-qty tabular">{qtyText}</span>
                                  {warnTag && <span className="df-shop-qty-warn">{warnTag}</span>}
                                </div>
                                <div className="df-shop-source">
                                  {sourceNames ? `做 ${sourceNames}` : '临时加买'}
                                </div>
                              </div>
                            </div>

                            <div className="df-shop-actions">
                              <button
                                type="button"
                                className="df-shop-btn-have"
                                aria-label={`标为本顿家里已有 ${item.name}`}
                                title="仅标本顿家里已有，不改常备清单"
                                disabled={busyItem}
                                onClick={() => enqueueShopStatus(meal.id, item.id, item.name, 'have')}
                              >
                                家已有
                              </button>
                              <button
                                type="button"
                                className="df-shop-btn-buy"
                                aria-label={`标记已买到 ${item.name}`}
                                disabled={busyItem}
                                onClick={() => enqueueShopStatus(meal.id, item.id, item.name, 'purchased')}
                              >
                                <CheckIcon size={14} />
                                <span>买到了</span>
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* 临时加买一项 */}
                  <form
                    onSubmit={handleAddExtra}
                    className="df-shop-extra-form"
                  >
                    <input
                      className="input input-inline"
                      type="text"
                      maxLength={40}
                      placeholder="临时加买一项（如小葱、牛奶）"
                      value={extraName}
                      onChange={e => {
                        setExtraName(e.target.value)
                        setExtraError(null)
                      }}
                    />
                    <button
                      type="submit"
                      className="btn btn-secondary btn-sm"
                      style={{ flexShrink: 0 }}
                      disabled={isCommandBusy(`extra:${meal.id}`) || !extraName.trim()}
                    >
                      <PlusIcon size={15} />
                      <span>加项</span>
                    </button>
                  </form>
                  {extraError && (
                    <div style={{ marginTop: 6, fontSize: 13, color: 'var(--danger-ink)' }}>
                      {extraError}
                    </div>
                  )}

                  {/* 已备齐区（清晰区分 已买 vs 本顿家有，支持改回待买） */}
                  {done.length > 0 && (
                    <div style={{ marginTop: 12, borderTop: '1px solid var(--line-hairline)', paddingTop: 10 }}>
                      {needed.length > 0 ? (
                        <button
                          type="button"
                          className="btn btn-compact btn-ghost"
                          style={{ paddingLeft: 0 }}
                          onClick={() => setShowDoneShop(v => !v)}
                        >
                          <span>
                            {showDoneShop ? '▾ 收起已备齐' : '▸ 查看已备齐'}（已买 {purchased.length} · 家有 {have.length}）
                          </span>
                        </button>
                      ) : (
                        <div className="section-heading" style={{ marginBottom: 4 }}>
                          已备齐明细（已买 {purchased.length} · 家有 {have.length}）
                        </div>
                      )}

                      {doneExpanded && (
                        <div className="df-hairline-list" style={{ marginTop: 6 }}>
                          {done.map(item => {
                            const { qtyText } = parseShoppingQtyParts(item.displayQuantity)
                            const busyItem =
                              Boolean(pendingShopIds[item.id]) || isCommandBusy(`shop:${item.id}`)
                            return (
                              <div key={item.id} className="df-shop-done-item">
                                <div className="df-shop-done-meta">
                                  <span className="df-shop-done-name">{item.name}</span>
                                  <span
                                    className="tabular"
                                    style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}
                                  >
                                    {qtyText}
                                  </span>
                                </div>
                                <div className="df-shop-done-actions">
                                  <span className={`tag ${item.status === 'purchased' ? 'tag-olive' : ''}`}>
                                    {item.status === 'have' ? '本顿家有' : '已买'}
                                  </span>
                                  <button
                                    type="button"
                                    className="btn btn-compact btn-ghost"
                                    disabled={busyItem}
                                    onClick={() => enqueueShopStatus(meal.id, item.id, item.name, 'needed')}
                                  >
                                    改回待买
                                  </button>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })()}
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
              <button
                type="button"
                className="btn btn-secondary"
                disabled={adjustBusy || confirmBusy}
                onClick={() => {
                  setAdjustView('edit')
                  setReplaceTargetId(null)
                }}
              >
                <ChevronLeftIcon size={16} />
                <span>返回调菜列表</span>
              </button>
            ) : (
              <div className="df-footer-stack">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={adjustBusy || confirmBusy}
                  onClick={requestCloseAdjustDrawer}
                >
                  {adjustDirty ? '暂存 / 收起' : '收起'}
                </button>
                {meal.status === 'accepted' ? (
                  <>
                    {adjustDirty && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={adjustBusy || confirmBusy}
                        onClick={() => void handleSaveAdjust({ andConfirm: false })}
                      >
                        {adjustBusy ? '保存中…' : '只保存调整'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={adjustBusy || confirmBusy}
                      onClick={() => void handleSaveAdjust({ andConfirm: true })}
                    >
                      {adjustBusy || confirmBusy
                        ? '处理中…'
                        : adjustDirty
                          ? '保存并确认菜单'
                          : '确认菜单并生成采购'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={adjustBusy || (!adjustDirty && !adjustConflict)}
                    onClick={() => void handleSaveAdjust({ andConfirm: false })}
                  >
                    {adjustBusy
                      ? '更新中…'
                      : adjustConflict
                        ? '按最新餐单保存调整'
                        : '保存并更新采购'}
                  </button>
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
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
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
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div className="df-stack" style={{ paddingBottom: 16 }}>
              {closeGuardOpen && adjustDirty && (
                <div className="df-adjust-guard" role="alert">
                  <div style={{ fontWeight: 600, fontSize: 14 }}>
                    还有未保存的调菜修改（{describeAdjustDelta(currentAdjustDraft, meal)}）
                  </div>
                  <div style={{ fontSize: 13 }}>
                    可以先把草稿暂存下来稍后继续，或者放弃这次修改。
                  </div>
                  <div className="df-banner-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={handleStashAndClose}
                    >
                      暂存草稿收起
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-outline"
                      onClick={handleDiscardAndClose}
                    >
                      放弃未保存修改
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      onClick={() => setCloseGuardOpen(false)}
                    >
                      继续调菜
                    </button>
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
                          <button
                            type="button"
                            className="btn btn-compact btn-secondary"
                            onClick={() => {
                              setPickerSearch('')
                              setReplaceTargetId(id)
                              setAdjustView('pick')
                            }}
                          >
                            <SwapIcon size={13} />
                            <span>换一道</span>
                          </button>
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

              <button
                type="button"
                className="btn btn-secondary btn-block"
                disabled={draftDishIds.length >= 30}
                onClick={() => {
                  setPickerSearch('')
                  setReplaceTargetId('')
                  setAdjustView('pick')
                }}
              >
                <PlusIcon size={16} />
                <span>加一道菜进这顿</span>
              </button>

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
                    <button
                      type="button"
                      className="btn btn-compact btn-secondary"
                      onClick={() => {
                        clearStashedDraft(meal.id)
                        setDraftDishIds(meal.dishIds)
                        setDraftReply(meal.reply)
                        setAdjustBaseVersion(meal.version)
                        setAdjustConflict(null)
                      }}
                    >
                      放弃草稿，同步最新菜单
                    </button>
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

      <ConfirmDialog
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
        busy={meal ? isCommandBusy(`complete:${meal.id}`) : false}
        onCancel={() => setCompleteConfirmOpen(false)}
        onConfirm={() => void handleComplete()}
      />
    </div>
  )
}
