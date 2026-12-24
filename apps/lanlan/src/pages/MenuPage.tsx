import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { IonIcon } from '@ionic/react'
import { notificationsOutline, paperPlaneOutline } from 'ionicons/icons'
import heroPicnicStageUrl from '../assets/picnic/table-guests.webp'
import type { Dish, Meal } from '../../contract'
import {
  chinaDateOffset,
  chinaToday,
  formatCountdown,
  formatMealDaySlot,
} from '../lib/date'
import { getFavoritesSet, getMemberName, isChef } from '../lib/domainView'
import {
  clampScrollTarget,
  defaultMenuViewState,
  formatHoursLabel,
  isMenuLocationPath,
  isSameMenuViewState,
  MENU_PAGE_BATCH,
  reconcileMenuViewState,
  resolveInitialMenuViewState,
  writeMenuViewState,
  type MenuFilterSegment,
  type MenuViewMode,
  type MenuViewState,
} from '../lib/menuViewState'
import { storageIdentityOf, type StorageIdentity } from '../lib/storage'
import { useApp } from '../state/AppContext'
import '../styles/menu-mobile.css'
import { DishFallbackCard } from '../components/DishFallbackCard'
import { HealthyColumn } from '../components/HealthyColumn'
import { EmptyMenuIllustration, LanlanSeal } from '../components/BrandMarks'
import {
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  FlameIcon,
  GridIcon,
  HeartIcon,
  ListIcon,
  PlusIcon,
  SearchIcon,
} from '../components/Icons'
import { PhotoFrame } from '../components/PhotoFrame'
import { PicnicButton, PicnicTabs } from '../components/PicnicUI'

type Props = {
  initialSegment?: string | null
  initialQuery?: string | null
  onOpenDish: (id: string) => void
  onOpenSettings?: () => void
  onOpenWishes: () => void
  onOpenTonight?: (to: string) => void
}

const SEGMENT_LABELS: Record<MenuFilterSegment, string> = {
  all: '全部',
  signature: '招牌',
  favorite: '收藏',
  recent: '最近上新',
  frequent: '常点',
  archived: '已归档',
}

function compareIncomingRequestedMeals(a: Meal, b: Meal, today: string): number {
  const bucket = (d: string) => (d === today ? 0 : d > today ? 1 : 2)
  const ba = bucket(a.date)
  const bb = bucket(b.date)
  if (ba !== bb) return ba - bb
  if (a.date !== b.date) {
    return ba === 1 ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)
  }
  if (a.slot !== b.slot) return a.slot === 'lunch' ? -1 : 1
  return b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt)
}

export function MenuPage({
  initialSegment,
  initialQuery,
  onOpenDish,
  onOpenSettings,
  onOpenWishes,
  onOpenTonight,
}: Props) {
  const {
    state,
    dishStats,
    tray,
    toggleTrayDish,
    setDishEditor,
    setAiRecommendOpen,
    executeCommand,
    isCommandBusy,
    pushToast,
  } = useApp()

  const chef = state ? isChef(state) : false
  const identity = useMemo<StorageIdentity | null>(
    () => (state ? storageIdentityOf(state) : null),
    [state?.id, state?.me.id],
  )
  const identityKey = identity ? `${identity.restaurantId}:${identity.memberId}` : null

  const activeDishes = useMemo(
    () => (state ? state.dishes.filter(d => !d.archived) : []),
    [state],
  )
  const archivedDishes = useMemo(
    () => (state ? state.dishes.filter(d => d.archived) : []),
    [state],
  )

  const categories = useMemo(() => {
    const set = new Set<string>()
    for (const d of activeDishes) {
      if (d.category.trim()) set.add(d.category.trim())
    }
    return ['全部', ...Array.from(set)]
  }, [activeDishes])

  const [viewState, setViewState] = useState<MenuViewState>(() => {
    if (!identity) return defaultMenuViewState()
    return resolveInitialMenuViewState(identity, {
      initialSegment,
      initialQuery,
      isChef: chef,
      activeCount: activeDishes.length,
      archivedCount: archivedDishes.length,
      categories,
    })
  })
  const [nowTick, setNowTick] = useState(() => Date.now())
  const [stapleViewOverride, setStapleViewOverride] = useState<MenuViewMode | null>(null)

  const { segment, category, query, searchOpen, viewMode, visibleLimit } = viewState
  const effectiveViewMode: MenuViewMode = category === '主食' ? (stapleViewOverride ?? 'list') : viewMode

  const searchBarRef = useRef<HTMLInputElement | null>(null)
  const shouldFocusSearchRef = useRef(false)
  const identityRef = useRef<StorageIdentity | null>(identity)
  identityRef.current = identity
  const prevIdentityKeyRef = useRef<string | null>(identityKey)
  const prevUrlHintRef = useRef(`${initialSegment ?? ''}\u0000${initialQuery ?? ''}`)
  const latestViewRef = useRef<MenuViewState>(viewState)
  latestViewRef.current = viewState
  const lastMenuScrollYRef = useRef<number>(viewState.scrollY)
  const pendingScrollYRef = useRef<number | null>(viewState.scrollY > 0 ? viewState.scrollY : null)
  const restoringScrollRef = useRef<boolean>(viewState.scrollY > 0)
  const scrollTimerRef = useRef<number | null>(null)

  const persistSnapshot = useCallback((snapshot: MenuViewState) => {
    const owner = identityRef.current
    if (!owner) return
    writeMenuViewState(owner, snapshot)
  }, [])

  const cancelPendingScrollRestore = useCallback(() => {
    pendingScrollYRef.current = null
    restoringScrollRef.current = false
  }, [])

  const applyUserViewChange = useCallback(
    (
      updater: (prev: MenuViewState) => MenuViewState,
      options: { resetScroll?: boolean; keepPendingRestore?: boolean } = {},
    ) => {
      if (options.resetScroll) {
        cancelPendingScrollRestore()
        lastMenuScrollYRef.current = 0
      } else if (!options.keepPendingRestore) {
        cancelPendingScrollRestore()
      }

      setViewState(prev => {
        const nextRaw = updater(prev)
        const next: MenuViewState = options.resetScroll
          ? { ...nextRaw, scrollY: 0 }
          : { ...nextRaw, scrollY: lastMenuScrollYRef.current }
        latestViewRef.current = next
        persistSnapshot(next)
        return isSameMenuViewState(prev, next) ? prev : next
      })
    },
    [cancelPendingScrollRestore, persistSnapshot],
  )

  useEffect(() => {
    if (!identity || !identityKey) return
    const nextUrlHint = `${initialSegment ?? ''}\u0000${initialQuery ?? ''}`
    const identityChanged = prevIdentityKeyRef.current !== identityKey
    const urlChanged = prevUrlHintRef.current !== nextUrlHint
    if (!identityChanged && !urlChanged) return

    prevIdentityKeyRef.current = identityKey
    prevUrlHintRef.current = nextUrlHint

    const resolved = resolveInitialMenuViewState(identity, {
      initialSegment,
      initialQuery,
      isChef: chef,
      activeCount: activeDishes.length,
      archivedCount: archivedDishes.length,
      categories,
    })
    latestViewRef.current = resolved
    lastMenuScrollYRef.current = resolved.scrollY
    pendingScrollYRef.current = resolved.scrollY > 0 ? resolved.scrollY : null
    restoringScrollRef.current = resolved.scrollY > 0
    setViewState(resolved)
    writeMenuViewState(identity, resolved)
  }, [
    identity,
    identityKey,
    initialSegment,
    initialQuery,
    chef,
    activeDishes.length,
    archivedDishes.length,
    categories,
  ])

  useEffect(() => {
    if (!identity) return
    const reconciled = reconcileMenuViewState(viewState, {
      isChef: chef,
      activeCount: activeDishes.length,
      archivedCount: archivedDishes.length,
      categories,
    })
    if (!isSameMenuViewState(viewState, reconciled)) {
      if (reconciled.scrollY === 0 && viewState.scrollY !== 0) {
        cancelPendingScrollRestore()
        lastMenuScrollYRef.current = 0
      }
      latestViewRef.current = reconciled
      setViewState(reconciled)
      writeMenuViewState(identity, reconciled)
    }
  }, [
    identity,
    viewState,
    chef,
    activeDishes.length,
    archivedDishes.length,
    categories,
    cancelPendingScrollRestore,
  ])

  useEffect(() => {
    if (!state?.invite) return
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [Boolean(state?.invite)])

  useEffect(() => {
    if (searchOpen && shouldFocusSearchRef.current) {
      shouldFocusSearchRef.current = false
      const id = window.requestAnimationFrame(() => searchBarRef.current?.focus())
      return () => window.cancelAnimationFrame(id)
    }
    shouldFocusSearchRef.current = false
  }, [searchOpen])

  const favSet = useMemo(() => (state ? getFavoritesSet(state) : new Set<string>()), [state])
  const selectedSet = useMemo(() => new Set(tray.dishIds), [tray.dishIds])
  const incomingRequestedMeals = useMemo(() => {
    if (!state || !chef) return []
    const today = chinaToday()
    return state.meals
      .filter(m => m.status === 'requested' && m.by !== state.me.id)
      .sort((a, b) => compareIncomingRequestedMeals(a, b, today))
  }, [state, chef])

  const dishNotesText = useMemo(() => {
    const map = new Map<string, string>()
    if (!state) return map
    for (const dish of state.dishes) {
      const stats = dishStats.get(dish.id)
      const memText =
        stats?.history
          .flatMap(h => h.memories.map(m => m.note))
          .join(' ') ?? ''
      const ingText = dish.ingredients.map(i => `${i.name} ${i.note ?? ''}`).join(' ')
      map.set(
        dish.id,
        `${dish.title} ${dish.category} ${dish.description} ${ingText} ${memText}`.toLowerCase(),
      )
    }
    return map
  }, [state, dishStats])

  const hasFrequentActivity = useCallback(
    (dish: Dish) => {
      const st = dishStats.get(dish.id)
      return (st?.cookedCount ?? 0) > 0 || (st?.orderedCount ?? 0) > 0
    },
    [dishStats],
  )

  const trimmedQuery = query.trim()
  const normalizedQuery = trimmedQuery.toLowerCase()
  const isSearching = Boolean(normalizedQuery)

  const scopedDishes = useMemo(() => {
    if (!state) return []
    const base = segment === 'archived' ? [...archivedDishes] : [...activeDishes]

    let list = base
    if (segment === 'signature') {
      list = list.filter(d => d.signature)
    } else if (segment === 'favorite') {
      list = list.filter(d => favSet.has(d.id))
    } else if (segment === 'recent') {
      list.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    } else if (segment === 'frequent') {
      list = list
        .filter(hasFrequentActivity)
        .sort((a, b) => {
          const sa = dishStats.get(a.id)
          const sb = dishStats.get(b.id)
          return (sb?.cookedCount ?? 0) - (sa?.cookedCount ?? 0) ||
            (sb?.orderedCount ?? 0) - (sa?.orderedCount ?? 0)
        })
    } else if (segment === 'all') {
      list.sort((a, b) => {
        if (a.signature !== b.signature) return a.signature ? -1 : 1
        return b.updatedAt.localeCompare(a.updatedAt)
      })
    }

    if (segment !== 'archived' && category !== '全部') {
      list = list.filter(d => d.category.trim() === category)
    }
    return list
  }, [state, segment, activeDishes, archivedDishes, favSet, dishStats, category, hasFrequentActivity])

  const filteredDishes = useMemo(() => {
    if (!isSearching) return scopedDishes
    return scopedDishes.filter(d => (dishNotesText.get(d.id) ?? '').includes(normalizedQuery))
  }, [scopedDishes, isSearching, dishNotesText, normalizedQuery])

  const queryMatchedActiveDishes = useMemo(() => {
    if (!isSearching) return activeDishes
    return activeDishes.filter(d => (dishNotesText.get(d.id) ?? '').includes(normalizedQuery))
  }, [activeDishes, isSearching, dishNotesText, normalizedQuery])

  const queryMatchedArchivedDishes = useMemo(() => {
    if (!isSearching) return archivedDishes
    return archivedDishes.filter(d => (dishNotesText.get(d.id) ?? '').includes(normalizedQuery))
  }, [archivedDishes, isSearching, dishNotesText, normalizedQuery])

  const isPureEmpty = Boolean(state) && activeDishes.length === 0 && segment !== 'archived'
  const isEarlyMenu = activeDishes.length > 0 && activeDishes.length <= 3
  const showFullSearchBar =
    !isPureEmpty &&
    (!isEarlyMenu || searchOpen || Boolean(query.trim()) || archivedDishes.length > 0)

  const flushScrollToStorage = useCallback(() => {
    if (scrollTimerRef.current !== null) {
      window.clearTimeout(scrollTimerRef.current)
      scrollTimerRef.current = null
    }
    const owner = identityRef.current
    if (!owner) return
    writeMenuViewState(owner, {
      ...latestViewRef.current,
      scrollY: lastMenuScrollYRef.current,
    })
  }, [])

  // 恢复百菜列表或筛选结果返回时的滚动位置；使用最多 3 帧 rAF 覆盖 router.ts 的同步 scrollTo(0)
  useLayoutEffect(() => {
    if (!state) return
    const targetY = pendingScrollYRef.current
    if (targetY === null || targetY <= 0) {
      restoringScrollRef.current = false
      return
    }
    if (isPureEmpty || filteredDishes.length === 0) {
      pendingScrollYRef.current = null
      restoringScrollRef.current = false
      lastMenuScrollYRef.current = 0
      return
    }

    let cancelled = false
    let rafId = 0

    const abortRestore = () => {
      cancelled = true
      restoringScrollRef.current = false
      pendingScrollYRef.current = null
      if (rafId) window.cancelAnimationFrame(rafId)
    }

    const listenerOpts: AddEventListenerOptions = { passive: true, once: true }
    window.addEventListener('wheel', abortRestore, listenerOpts)
    window.addEventListener('touchstart', abortRestore, listenerOpts)
    window.addEventListener('pointerdown', abortRestore, listenerOpts)
    window.addEventListener('keydown', abortRestore, listenerOpts)

    const applyScroll = () => {
      if (cancelled || !isMenuLocationPath(window.location.pathname)) {
        abortRestore()
        return true
      }
      const docHeight = document.documentElement.scrollHeight
      const clamped = clampScrollTarget(targetY, docHeight, window.innerHeight)
      window.scrollTo({ top: clamped, behavior: 'auto' })
      lastMenuScrollYRef.current = clamped
      return Math.abs(window.scrollY - targetY) <= 2 && docHeight - window.innerHeight >= targetY - 2
    }

    const settledNow = applyScroll()
    if (settledNow) {
      pendingScrollYRef.current = null
      restoringScrollRef.current = false
    } else {
      let attempt = 0
      const step = () => {
        if (cancelled) return
        attempt += 1
        const done = applyScroll()
        if (done || attempt >= 3) {
          pendingScrollYRef.current = null
          restoringScrollRef.current = false
          return
        }
        rafId = window.requestAnimationFrame(step)
      }
      rafId = window.requestAnimationFrame(step)
    }

    return () => {
      cancelled = true
      if (rafId) window.cancelAnimationFrame(rafId)
      window.removeEventListener('wheel', abortRestore)
      window.removeEventListener('touchstart', abortRestore)
      window.removeEventListener('pointerdown', abortRestore)
      window.removeEventListener('keydown', abortRestore)
    }
  }, [state, isPureEmpty, filteredDishes.length, visibleLimit, viewMode])

  // 仅当地址仍在 /menu 且不处于恢复期时记录滚动位置；卸载时复用 lastMenuScrollYRef 避免被 router.ts 的 scrollTo(0) 覆盖
  useEffect(() => {
    if (!state) return

    const onScroll = () => {
      if (restoringScrollRef.current || !isMenuLocationPath(window.location.pathname)) return
      const y = Math.max(0, Math.round(window.scrollY))
      lastMenuScrollYRef.current = y
      latestViewRef.current = { ...latestViewRef.current, scrollY: y }
      if (scrollTimerRef.current !== null) return
      scrollTimerRef.current = window.setTimeout(() => {
        scrollTimerRef.current = null
        if (!isMenuLocationPath(window.location.pathname)) return
        const owner = identityRef.current
        if (!owner) return
        writeMenuViewState(owner, {
          ...latestViewRef.current,
          scrollY: lastMenuScrollYRef.current,
        })
      }, 120)
    }

    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      flushScrollToStorage()
    }
  }, [state, flushScrollToStorage])

  function snapshotScrollBeforeLeave() {
    if (isMenuLocationPath(window.location.pathname) && !restoringScrollRef.current) {
      const y = Math.max(0, Math.round(window.scrollY))
      lastMenuScrollYRef.current = y
      latestViewRef.current = { ...latestViewRef.current, scrollY: y }
    }
    flushScrollToStorage()
  }

  function handleSelectSegment(nextSegment: MenuFilterSegment) {
    if (nextSegment === segment) return
    applyUserViewChange(
      prev => ({
        ...prev,
        segment: nextSegment,
        visibleLimit: MENU_PAGE_BATCH,
      }),
      { resetScroll: true },
    )
    window.scrollTo({ top: 0, behavior: 'auto' })
  }

  function handleSelectCategory(nextCategory: string) {
    if (nextCategory === category) return
    setStapleViewOverride(null)
    applyUserViewChange(
      prev => ({
        ...prev,
        category: nextCategory,
        visibleLimit: MENU_PAGE_BATCH,
      }),
      { resetScroll: true },
    )
    window.scrollTo({ top: 0, behavior: 'auto' })
  }

  function handleQueryChange(nextQuery: string) {
    applyUserViewChange(
      prev => ({
        ...prev,
        query: nextQuery,
        searchOpen: prev.searchOpen || Boolean(nextQuery.trim()),
        visibleLimit: MENU_PAGE_BATCH,
      }),
      { resetScroll: true },
    )
  }

  function handleClearSearch() {
    if (query) {
      applyUserViewChange(
        prev => ({
          ...prev,
          query: '',
          searchOpen: isEarlyMenu ? false : prev.searchOpen,
          visibleLimit: MENU_PAGE_BATCH,
        }),
        { resetScroll: true },
      )
    } else if (isEarlyMenu) {
      applyUserViewChange(prev => ({ ...prev, searchOpen: false }))
    }
  }

  function handleResetFilters() {
    applyUserViewChange(
      prev => ({
        ...prev,
        segment: 'all',
        category: '全部',
        query: '',
        searchOpen: false,
        visibleLimit: MENU_PAGE_BATCH,
      }),
      { resetScroll: true },
    )
    window.scrollTo({ top: 0, behavior: 'auto' })
  }

  function handleClearSearchKeepScope(resetCategory = false) {
    applyUserViewChange(
      prev => ({
        ...prev,
        category: resetCategory ? '全部' : prev.category,
        query: '',
        searchOpen: isEarlyMenu ? false : prev.searchOpen,
        visibleLimit: MENU_PAGE_BATCH,
      }),
      { resetScroll: true },
    )
    window.scrollTo({ top: 0, behavior: 'auto' })
  }

  function handleSearchInAll() {
    applyUserViewChange(
      prev => ({
        ...prev,
        segment: 'all',
        category: '全部',
        searchOpen: true,
        visibleLimit: MENU_PAGE_BATCH,
      }),
      { resetScroll: true },
    )
    window.scrollTo({ top: 0, behavior: 'auto' })
  }

  function handleSearchInArchived() {
    if (!chef) return
    applyUserViewChange(
      prev => ({
        ...prev,
        segment: 'archived',
        category: '全部',
        searchOpen: true,
        visibleLimit: MENU_PAGE_BATCH,
      }),
      { resetScroll: true },
    )
    window.scrollTo({ top: 0, behavior: 'auto' })
  }

  function handleClearCategoryKeepSegment() {
    applyUserViewChange(
      prev => ({
        ...prev,
        category: '全部',
        visibleLimit: MENU_PAGE_BATCH,
      }),
      { resetScroll: true },
    )
    window.scrollTo({ top: 0, behavior: 'auto' })
  }

  function handleClearSegmentKeepCategory() {
    applyUserViewChange(
      prev => ({
        ...prev,
        segment: 'all',
        visibleLimit: MENU_PAGE_BATCH,
      }),
      { resetScroll: true },
    )
    window.scrollTo({ top: 0, behavior: 'auto' })
  }

  function handleSetViewMode(nextMode: MenuViewMode) {
    if (category === '主食') {
      setStapleViewOverride(nextMode)
      return
    }
    if (nextMode === viewMode) return
    applyUserViewChange(prev => ({ ...prev, viewMode: nextMode }))
  }

  function handleLoadMore() {
    if (isMenuLocationPath(window.location.pathname) && !restoringScrollRef.current) {
      lastMenuScrollYRef.current = Math.max(0, Math.round(window.scrollY))
    }
    applyUserViewChange(
      prev => ({ ...prev, visibleLimit: prev.visibleLimit + MENU_PAGE_BATCH }),
      { keepPendingRestore: true },
    )
  }

  function handleOpenDishItem(dishId: string) {
    snapshotScrollBeforeLeave()
    onOpenDish(dishId)
  }

  function handleOpenWishesPage() {
    snapshotScrollBeforeLeave()
    onOpenWishes()
  }

  function handleOpenIncomingMeal(mealId: string) {
    snapshotScrollBeforeLeave()
    onOpenTonight?.(`/tonight?meal=${encodeURIComponent(mealId)}`)
  }

  if (!state) return null

  const displayedDishes = filteredDishes.slice(0, visibleLimit)
  const hasMore = filteredDishes.length > visibleLimit
  const hoursInfo = formatHoursLabel(state.hours)

  async function copyInviteText(code: string) {
    const text = `${state?.name ?? '兰兰餐厅'}今晚开张啦，凭邀请码 ${code} 入座点菜：${window.location.origin}/welcome`
    try {
      await navigator.clipboard.writeText(text)
      pushToast({ kind: 'success', text: '已复制微信邀请话术' })
    } catch {
      pushToast({ kind: 'info', text: `请手动复制邀请码：${code}` })
    }
  }

  async function handleQuickRestore(dish: Dish) {
    await executeCommand(
      {
        type: 'archiveDish',
        id: dish.id,
        version: dish.version,
        archived: false,
      },
      {
        lockKey: `archive:${dish.id}`,
        successText: `已恢复「${dish.title}」上架`,
      },
    )
  }

  async function handleQuickWishFromSearch(title: string) {
    const clean = title.trim().slice(0, 60)
    if (!clean) return
    const res = await executeCommand(
      { type: 'wish', title: clean },
      { lockKey: `wish:${clean}`, successText: `已把「${clean}」放进许愿池` },
    )
    if (res.ok) {
      handleResetFilters()
      handleOpenWishesPage()
    }
  }

  const signatureCount = activeDishes.filter(d => d.signature).length
  const favoriteCount = activeDishes.filter(d => favSet.has(d.id)).length
  const matchedSignatureCount = isSearching
    ? queryMatchedActiveDishes.filter(d => d.signature).length
    : signatureCount
  const matchedFavoriteCount = isSearching
    ? queryMatchedActiveDishes.filter(d => favSet.has(d.id)).length
    : favoriteCount
  const matchedFrequentCount = isSearching
    ? queryMatchedActiveDishes.filter(hasFrequentActivity).length
    : 0

  const hasSegmentFilter = segment !== 'all'
  const hasCategoryFilter = segment !== 'archived' && category !== '全部'
  const isScoped = hasSegmentFilter || hasCategoryFilter
  const scopeLabel =
    hasSegmentFilter && hasCategoryFilter
      ? `${SEGMENT_LABELS[segment]} · ${category}`
      : hasSegmentFilter
        ? SEGMENT_LABELS[segment]
        : hasCategoryFilter
          ? category
          : '全部菜单'

  const segmentTabs: { key: MenuFilterSegment; label: string; count?: number }[] = [
    { key: 'all', label: '全部', count: isSearching ? queryMatchedActiveDishes.length : activeDishes.length },
    { key: 'signature', label: '招牌', count: matchedSignatureCount },
    { key: 'favorite', label: '收藏', count: matchedFavoriteCount },
    { key: 'recent', label: '最近上新' },
    { key: 'frequent', label: '常点', count: isSearching ? matchedFrequentCount : undefined },
    ...(chef && archivedDishes.length > 0
      ? [{
          key: 'archived' as const,
          label: '已归档',
          count: isSearching ? queryMatchedArchivedDishes.length : archivedDishes.length,
        }]
      : []),
  ]

  const compactTabs: { key: MenuFilterSegment; label: string; count?: number }[] = [
    { key: 'all', label: '全部', count: isSearching ? queryMatchedActiveDishes.length : activeDishes.length },
    ...(signatureCount > 0 ? [{ key: 'signature' as const, label: '招牌', count: matchedSignatureCount }] : []),
    { key: 'favorite', label: '收藏', count: matchedFavoriteCount },
  ]

  function renderSearchStatusBanner() {
    if (isPureEmpty || !isSearching) return null
    return (
      <div className="mh-search-status tabular" role="status" aria-live="polite">
        {isScoped ? (
          <>
            <span className="mh-search-status-main">
              「{scopeLabel}」内搜「{trimmedQuery}」命中 {filteredDishes.length} 道
            </span>
            <span className="mh-search-status-note">
              全部菜单有 {queryMatchedActiveDishes.length} 道匹配 · 分组数字为当前命中数
            </span>
          </>
        ) : (
          <>
            <span className="mh-search-status-main">
              搜「{trimmedQuery}」命中 {filteredDishes.length} 道（全店 {activeDishes.length} 道）
            </span>
            <span className="mh-search-status-note">分组数字为当前命中数</span>
          </>
        )}
      </div>
    )
  }

  function renderFilteredEmptyState() {
    if (!state) return null
    const shortQuery = trimmedQuery.length > 8 ? `${trimmedQuery.slice(0, 8)}…` : trimmedQuery
    const allMatches = queryMatchedActiveDishes.length
    const archivedMatches = chef ? queryMatchedArchivedDishes.length : 0
    const scopeCount = scopedDishes.length

    if (isSearching && isScoped) {
      let segmentOnlyCount = 0
      if (hasSegmentFilter && hasCategoryFilter && scopeCount === 0) {
        if (segment === 'signature') segmentOnlyCount = signatureCount
        else if (segment === 'favorite') segmentOnlyCount = favoriteCount
        else if (segment === 'frequent') segmentOnlyCount = activeDishes.filter(hasFrequentActivity).length
        else if (segment === 'recent') segmentOnlyCount = activeDishes.length
      }

      const desc =
        allMatches > 0
          ? scopeCount > 0
            ? `全部菜单里有 ${allMatches} 道匹配「${trimmedQuery}」；「${scopeLabel}」里目前有 ${scopeCount} 道菜。`
            : `全部菜单里有 ${allMatches} 道匹配「${trimmedQuery}」，「${scopeLabel}」目前还是空的。`
          : chef && segment !== 'archived' && archivedMatches > 0
            ? `在架的 ${activeDishes.length} 道菜里还没有「${trimmedQuery}」，已归档里有 ${archivedMatches} 道。`
            : scopeCount > 0
              ? `全店 ${activeDishes.length} 道在架菜里也没有搜到「${trimmedQuery}」；「${scopeLabel}」里共有 ${scopeCount} 道菜。`
              : `全店 ${activeDishes.length} 道在架菜里也没有搜到「${trimmedQuery}」。`

      const clearScopeLabel =
        scopeCount > 0
          ? `清空搜索看${scopeLabel}（${scopeCount} 道）`
          : hasSegmentFilter && hasCategoryFilter && segmentOnlyCount > 0
            ? `清空搜索看${SEGMENT_LABELS[segment]}（${segmentOnlyCount} 道）`
            : `清空搜索看${scopeLabel}`
      const clearShouldResetCat = scopeCount === 0 && hasSegmentFilter && hasCategoryFilter && segmentOnlyCount > 0

      return (
        <div className="mh-empty-state">
          <div className="mm-empty-search-icon" aria-hidden="true">
            <SearchIcon size={20} />
          </div>
          <p className="mh-empty-title">「{scopeLabel}」里没有包含「{trimmedQuery}」的菜</p>
          <p className="mh-empty-desc tabular">{desc}</p>
          <div className="mh-empty-actions">
            {allMatches > 0 && (
              <PicnicButton
                variant="primary"
                size="sm"
                pill
                className="mh-empty-action-btn"
                onClick={handleSearchInAll}
              >
                保留「{shortQuery}」搜全部（{allMatches} 道）
              </PicnicButton>
            )}
            <PicnicButton
              size="sm"
              pill
              className="mh-empty-action-btn"
              onClick={() => handleClearSearchKeepScope(clearShouldResetCat)}
            >
              {clearScopeLabel}
            </PicnicButton>
            {chef && segment !== 'archived' && archivedMatches > 0 && (
              <PicnicButton
                size="sm"
                pill
                className="mh-empty-action-btn"
                onClick={handleSearchInArchived}
              >
                去已归档看（{archivedMatches} 道）
              </PicnicButton>
            )}
            {allMatches === 0 && scopeCount === 0 && (
              <PicnicButton
                size="sm"
                pill
                className="mh-empty-action-btn"
                onClick={handleResetFilters}
              >
                看全部菜单
              </PicnicButton>
            )}
            {allMatches === 0 && (
              <PicnicButton
                variant="primary"
                size="sm"
                pill
                className="mh-empty-action-btn"
                disabled={isCommandBusy(`wish:${trimmedQuery}`)}
                onClick={() => {
                  void handleQuickWishFromSearch(query)
                }}
              >
                把「{trimmedQuery.slice(0, 12)}」记进许愿池
              </PicnicButton>
            )}
          </div>
        </div>
      )
    }

    if (isSearching) {
      const desc =
        chef && archivedMatches > 0
          ? `已归档里有 ${archivedMatches} 道匹配，可以切换查看或重新上架。`
          : '换个菜名、食材词试试，或者先记进许愿池。'
      return (
        <div className="mh-empty-state">
          <div className="mm-empty-search-icon" aria-hidden="true">
            <SearchIcon size={20} />
          </div>
          <p className="mh-empty-title">全店 {activeDishes.length} 道在架菜里没有搜到「{trimmedQuery}」</p>
          <p className="mh-empty-desc tabular">{desc}</p>
          <div className="mh-empty-actions">
            <PicnicButton
              size="sm"
              pill
              className="mh-empty-action-btn"
              onClick={handleClearSearch}
            >
              清空搜索看全部
            </PicnicButton>
            {chef && archivedMatches > 0 && (
              <PicnicButton
                size="sm"
                pill
                className="mh-empty-action-btn"
                onClick={handleSearchInArchived}
              >
                看已归档命中（{archivedMatches} 道）
              </PicnicButton>
            )}
            <PicnicButton
              variant="primary"
              size="sm"
              pill
              className="mh-empty-action-btn"
              disabled={isCommandBusy(`wish:${trimmedQuery}`)}
              onClick={() => {
                void handleQuickWishFromSearch(query)
              }}
            >
              把「{trimmedQuery.slice(0, 12)}」记进许愿池
            </PicnicButton>
          </div>
        </div>
      )
    }

    if (hasSegmentFilter && hasCategoryFilter) {
      let segmentHasAny = activeDishes.length > 0
      if (segment === 'signature') segmentHasAny = signatureCount > 0
      else if (segment === 'favorite') segmentHasAny = favoriteCount > 0
      else if (segment === 'frequent') segmentHasAny = activeDishes.some(hasFrequentActivity)
      const categoryHasAny = activeDishes.some(d => d.category.trim() === category)

      return (
        <div className="mh-empty-state">
          <p className="mh-empty-title">「{SEGMENT_LABELS[segment]}」下的「{category}」还没有菜品</p>
          <div className="mh-empty-actions">
            {segmentHasAny && (
              <PicnicButton
                size="sm"
                pill
                className="mh-empty-action-btn"
                onClick={handleClearCategoryKeepSegment}
              >
                看全部{SEGMENT_LABELS[segment]}
              </PicnicButton>
            )}
            {categoryHasAny && (
              <PicnicButton
                size="sm"
                pill
                className="mh-empty-action-btn"
                onClick={handleClearSegmentKeepCategory}
              >
                在全部菜单看{category}
              </PicnicButton>
            )}
            {!segmentHasAny && !categoryHasAny && (
              <PicnicButton
                size="sm"
                pill
                className="mh-empty-action-btn"
                onClick={handleResetFilters}
              >
                看全部菜单
              </PicnicButton>
            )}
          </div>
        </div>
      )
    }

    return (
      <div className="mh-empty-state">
        <p className="mh-empty-title">「{scopeLabel}」里还没有菜品</p>
        <div className="mh-empty-actions">
          <PicnicButton
            size="sm"
            pill
            className="mh-empty-action-btn"
            onClick={handleResetFilters}
          >
            看全部菜单
          </PicnicButton>
        </div>
      </div>
    )
  }

  function renderIncomingRequestedBanner() {
    if (!state || incomingRequestedMeals.length === 0) return null
    const primaryMeal = incomingRequestedMeals[0]
    const today = chinaToday()
    const tomorrow = chinaDateOffset(1)
    const yesterday = chinaDateOffset(-1)
    const daySlot = formatMealDaySlot(primaryMeal, today, tomorrow, yesterday)
    const submitterName = getMemberName(state, primaryMeal.by)
    const dishCount = primaryMeal.dishIds.length || primaryMeal.requestedIds.length

    return (
      <aside className="mh-incoming-wrap" aria-label="待接点单提醒">
        <div className="mh-incoming-bar">
          <div className="mm-incoming-lead">
            <span className="mm-incoming-icon" aria-hidden="true">
              <IonIcon icon={notificationsOutline} />
            </span>
            <div className="mh-incoming-copy">
              <div className="mh-incoming-title tabular">
                <span className="mh-incoming-dot" aria-hidden="true" />
                <span>{submitterName}点了{daySlot} · {dishCount} 道</span>
              </div>
              {incomingRequestedMeals.length > 1 && (
                <div className="mh-incoming-sub tabular">
                  共 {incomingRequestedMeals.length} 笔待接单 · 优先查看{daySlot}
                </div>
              )}
            </div>
          </div>
          <PicnicButton
            variant="primary"
            size="sm"
            pill
            className="mh-incoming-cta"
            onClick={() => handleOpenIncomingMeal(primaryMeal.id)}
          >
            <span className="mm-btn-inner">
              <span>去接单</span>
              <ChevronRightIcon size={13} />
            </span>
          </PicnicButton>
        </div>
      </aside>
    )
  }

  function renderInviteStrip() {
    if (!(chef && state && state.members.length < 2 && state.invite)) return null
    return (
      <div className="menu-invite-strip">
        <div className="mm-invite-copy">
          <div className="mm-invite-head">
            <span className="tag tag-accent">限时邀请</span>
            <span className="mm-invite-title">等待第二位入座 · 私发邀请码</span>
          </div>
          <div className="mm-invite-code-row tabular">
            <span>邀请码</span>
            <strong className="mm-invite-code-pill">{state.invite.code}</strong>
            <span>· {formatCountdown(state.invite.expiresAt, nowTick)}</span>
          </div>
          <div className="mh-invite-meta">24 小时内仅用一次 · 两人入座后不再显示</div>
        </div>
        <PicnicButton
          size="sm"
          pill
          className="mm-invite-btn"
          onClick={() => {
            void copyInviteText(state.invite!.code)
          }}
        >
          <span className="mm-btn-inner">
            <IonIcon icon={paperPlaneOutline} style={{ fontSize: 14 }} aria-hidden="true" />
            <span>复制微信邀请</span>
          </span>
        </PicnicButton>
      </div>
    )
  }

  function renderViewToggle() {
    return (
      <div className="mm-view-toggle" role="group" aria-label="餐牌视图切换">
        <button
          type="button"
          className={`mm-view-btn ${effectiveViewMode === 'grid' ? 'active' : ''}`}
          aria-label="切换为画册视图"
          aria-pressed={effectiveViewMode === 'grid'}
          onClick={() => handleSetViewMode('grid')}
        >
          <GridIcon size={17} />
        </button>
        <button
          type="button"
          className={`mm-view-btn ${effectiveViewMode === 'list' ? 'active' : ''}`}
          aria-label="切换为目录视图"
          aria-pressed={effectiveViewMode === 'list'}
          onClick={() => handleSetViewMode('list')}
        >
          <ListIcon size={17} />
        </button>
      </div>
    )
  }

  function buildMetaBits(dish: Dish) {
    const stats = dishStats.get(dish.id)
    const bits: string[] = []
    bits.push(dish.category.trim() || '未分类')
    if (dish.minutes) bits.push(`${dish.minutes}分钟`)
    if (stats && stats.cookedCount > 0) bits.push(`做过${stats.cookedCount}次`)
    if (stats?.wantAgainActive) bits.push('下次还想吃')
    return bits
  }

  function buildCardMetaLines(dish: Dish): { primary: string; secondary: string | null } {
    const stats = dishStats.get(dish.id)
    const primaryParts: string[] = []
    primaryParts.push(dish.category.trim() || '未分类')
    if (dish.minutes) primaryParts.push(`${dish.minutes}分钟`)
    const primary = primaryParts.join(' · ')

    const secondaryParts: string[] = []
    if (stats && stats.cookedCount > 0) {
      secondaryParts.push(
        stats.wantAgainActive ? `${stats.cookedCount}次` : `做过${stats.cookedCount}次`,
      )
    }
    if (stats?.wantAgainActive) secondaryParts.push('下次还想吃')
    return {
      primary,
      secondary: secondaryParts.length > 0 ? secondaryParts.join(' · ') : null,
    }
  }

  function renderMediaBadge(dish: Dish) {
    if (dish.archived) {
      return (
        <span className="mm-media-badge-tl">
          <span className="mm-corner-tag is-archived">已归档</span>
        </span>
      )
    }
    if (dish.signature) {
      return (
        <span className="mm-media-badge-tl">
          <span className="mm-corner-tag is-signature">
            <span className="mm-btn-inner">
              <FlameIcon size={11} />
              <span>招牌</span>
            </span>
          </span>
        </span>
      )
    }
    return null
  }

  function renderGridCard(
    dish: Dish,
    options: { ratio?: '4x3' | '16x10'; editorialClass?: string } = {},
  ) {
    const { editorialClass = '' } = options
    const selected = selectedSet.has(dish.id)
    const fav = favSet.has(dish.id)
    const metaLines = buildCardMetaLines(dish)

    return (
      <article
        key={dish.id}
        className={`dish-card ${editorialClass} ${dish.archived ? 'archived' : ''}`}
      >
        <div className="mm-card-media-wrap">
          <button
            type="button"
            className="dish-card-main"
            style={{ width: '100%' }}
            onClick={() => handleOpenDishItem(dish.id)}
          >
            <div className="ll-plate-stage">
              <div className="ll-plate-stage-inner">
                {dish.photo ? (
                  <PhotoFrame
                    photoId={dish.photo} size="thumb"
                    alt={dish.title}
                    ratio="1x1"
                    cornerTag={null}
                  />
                ) : (
                  <DishFallbackCard dish={dish} ratio="1x1" />
                )}
              </div>
            </div>
          </button>
          {renderMediaBadge(dish)}
          {fav && (
            <span className="mm-media-fav-tr is-fav" aria-label="已收藏">
              <HeartIcon filled size={15} />
            </span>
          )}
          {!dish.archived && (
            <button
              type="button"
              className={`ll-plate-fab mm-order-fab ${selected ? 'selected' : ''}`}
              aria-label={selected ? `从今晚点单移出 ${dish.title}` : `把 ${dish.title} 点进今晚`}
              aria-pressed={selected}
              onClick={() => toggleTrayDish(dish.id)}
            >
              {selected ? <CheckIcon size={16} /> : <PlusIcon size={16} />}
            </button>
          )}
        </div>

        <button
          type="button"
          className="dish-card-main"
          onClick={() => handleOpenDishItem(dish.id)}
        >
          <div className="mm-card-body">
            <h3 className="dish-card-title">
              {fav && !dish.photo && (
                <span className="mm-title-fav" aria-label="已收藏">
                  <HeartIcon filled size={13} />
                </span>
              )}
              {dish.title}
            </h3>
          </div>
        </button>

        <div className="mm-card-body" style={{ paddingTop: 0 }}>
          <div className="dish-card-foot">
            <div className="dish-card-meta-lines tabular">
              <span>{metaLines.primary}</span>
              {metaLines.secondary && (
                <span className="dish-card-meta-secondary">{metaLines.secondary}</span>
              )}
            </div>

            {dish.archived && chef && (
              <PicnicButton
                size="xs"
                pill
                className="mm-restore-btn"
                disabled={isCommandBusy(`archive:${dish.id}`)}
                onClick={() => {
                  void handleQuickRestore(dish)
                }}
              >
                恢复
              </PicnicButton>
            )}
          </div>
        </div>
      </article>
    )
  }

  function renderSingleFeatureCard(dish: Dish) {
    const selected = selectedSet.has(dish.id)
    const fav = favSet.has(dish.id)
    const metaBits = buildMetaBits(dish)
    const ingredientLine = dish.ingredients
      .slice(0, 4)
      .map(i => i.name)
      .join(' · ')
    const noteLine = dish.description.trim() || (ingredientLine ? `主要用料：${ingredientLine}` : '')

    return (
      <article
        key={dish.id}
        className={`dish-feature-card ${dish.archived ? 'archived' : ''}`}
      >
        <button
          type="button"
          className="dish-feature-media"
          onClick={() => handleOpenDishItem(dish.id)}
        >
          <div className="mm-card-media-wrap">
            {dish.photo ? (
              <>
                <PhotoFrame
                  photoId={dish.photo} size="thumb"
                  alt={dish.title}
                  ratio="4x3"
                  cornerTag={null}
                />
                {renderMediaBadge(dish)}
                {fav && (
                  <span className="mm-media-fav-tr is-fav" aria-label="已收藏">
                    <HeartIcon filled size={15} />
                  </span>
                )}
              </>
            ) : (
              <DishFallbackCard dish={dish} ratio="16x10" />
            )}
          </div>
        </button>

        <div className="dish-feature-body">
          <div className="dish-feature-head">
            <button
              type="button"
              style={{ textAlign: 'left', flex: 1, minWidth: 0, border: 0, background: 'transparent', padding: 0, cursor: 'pointer' }}
              onClick={() => handleOpenDishItem(dish.id)}
            >
              <h2 className="dish-feature-title">
                {fav && !dish.photo && (
                  <span className="mm-title-fav" aria-label="已收藏">
                    <HeartIcon filled size={14} />
                  </span>
                )}
                <span>{dish.title}</span>
              </h2>
              <div className="dish-feature-meta tabular" style={{ marginTop: 4 }}>
                {metaBits.join(' · ') || '未分类'}
              </div>
            </button>
          </div>

          {noteLine && <p className="dish-feature-note">{noteLine}</p>}

          <div className="dish-feature-actions">
            <PicnicButton
              variant="ghost"
              size="sm"
              className="mm-feature-detail-btn"
              onClick={() => handleOpenDishItem(dish.id)}
            >
              <span className="mm-btn-inner">
                <span>{dish.steps.length > 0 ? '看做法' : '看详情'}</span>
                <ChevronRightIcon size={14} />
              </span>
            </PicnicButton>

            {dish.archived ? (
              chef && (
                <PicnicButton
                  size="sm"
                  pill
                  disabled={isCommandBusy(`archive:${dish.id}`)}
                  onClick={() => {
                    void handleQuickRestore(dish)
                  }}
                >
                  恢复上架
                </PicnicButton>
              )
            ) : (
              <PicnicButton
                variant={selected ? 'olive' : 'primary'}
                size="sm"
                pill
                className="mm-feature-order-btn"
                aria-pressed={selected}
                onClick={() => toggleTrayDish(dish.id)}
              >
                <span className="mm-btn-inner">
                  {selected ? <CheckIcon size={15} /> : <PlusIcon size={15} />}
                  <span>{selected ? '已在今晚' : '点进今晚'}</span>
                </span>
              </PicnicButton>
            )}
          </div>
        </div>
      </article>
    )
  }

  const heroDish = useMemo(() => {
    if (activeDishes.length === 0) return null
    return (
      activeDishes.find(d => d.signature && d.photo) ??
      activeDishes.find(d => d.signature) ??
      activeDishes.find(d => d.photo) ??
      activeDishes[0]
    )
  }, [activeDishes])
  const showPicnicHeroStage =
    !isPureEmpty &&
    !isSearching &&
    segment === 'all' &&
    category === '全部' &&
    displayedDishes.length >= 2 &&
    heroDish !== null

  return (
    <div className={`mm-page${showPicnicHeroStage ? ' picnic-home' : ''}${searchOpen || isEarlyMenu ? ' tools-open' : ''}`}>
      {/* 顶部餐厅门面招牌（Plan C 双人俱乐部） */}
      <header className="mm-masthead">
        <div className="mm-masthead-top">
          {onOpenSettings ? (
            <button
              type="button"
              className="mm-masthead-brand mm-brand-trigger"
              aria-label="打开小馆设置"
              onClick={() => {
                snapshotScrollBeforeLeave()
                onOpenSettings()
              }}
            >
              <LanlanSeal name={state.name} size={36} />
              <div style={{ minWidth: 0 }}>
                <h1 className="mm-brand-title">{state.name}</h1>
                <span className="mm-masthead-hours">
                  <span className={`mm-hours-dot ${hoursInfo.closed ? 'closed' : ''}`} />
                  <span>{hoursInfo.text}</span>
                </span>
              </div>
            </button>
          ) : (
            <div className="mm-masthead-brand">
              <LanlanSeal name={state.name} size={36} />
              <div style={{ minWidth: 0 }}>
                <h1 className="mm-brand-title">{state.name}</h1>
                <span className="mm-masthead-hours">
                  <span className={`mm-hours-dot ${hoursInfo.closed ? 'closed' : ''}`} />
                  <span>{hoursInfo.text}</span>
                </span>
              </div>
            </div>
          )}

          <div className="mm-masthead-primary">
            {showPicnicHeroStage && !isEarlyMenu && (
              <button
                type="button"
                className={`mm-find${searchOpen ? ' is-open' : ''}`}
                aria-label={searchOpen ? '收起搜索与筛选' : '搜索与筛选'}
                aria-expanded={searchOpen}
                onClick={() => {
                  shouldFocusSearchRef.current = !searchOpen
                  applyUserViewChange(prev => ({ ...prev, searchOpen: !prev.searchOpen }))
                }}
              >
                {searchOpen ? <CloseIcon size={18} /> : <SearchIcon size={21} />}
              </button>
            )}
            {!showPicnicHeroStage && !isPureEmpty && !isEarlyMenu && activeDishes.length > 0 && (
              <PicnicButton
                size="sm"
                pill
                className="mm-ai-pill-btn"
                onClick={() => setAiRecommendOpen(true)}
              >
                <span className="mm-btn-inner">
                  <FlameIcon size={13} />
                  <span>配一桌</span>
                </span>
              </PicnicButton>
            )}
            {chef && !isPureEmpty && (
              <PicnicButton
                variant="primary"
                size="sm"
                pill
                className="mm-add-dish-btn"
                onClick={() => setDishEditor({ mode: 'create', initialTab: 'manual' })}
              >
                <span className="mm-btn-inner">
                  <PlusIcon size={15} />
                  <span>录菜</span>
                </span>
              </PicnicButton>
            )}
          </div>
        </div>
      </header>

      {renderIncomingRequestedBanner()}

      {showPicnicHeroStage && heroDish && (
        <section className="mm-body-section picnic-table" aria-label="今日推荐主舞台">
          <div className="mm-hero-greeting">
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#bf372f" d="M12 2l2.3 7.7L22 12l-7.7 2.3L12 22l-2.3-7.7L2 12l7.7-2.3z" />
            </svg>
            <h2 className="mm-hero-greeting-title">今晚吃什么？</h2>
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#bf372f" d="M12 2l2.3 7.7L22 12l-7.7 2.3L12 22l-2.3-7.7L2 12l7.7-2.3z" />
            </svg>
          </div>

          <div className="ll-hero-stage">
            <div className="ll-hero-stage-art">
              <img src={heroPicnicStageUrl} alt="" aria-hidden="true" />
              <img
                src={heroPicnicStageUrl}
                alt=""
                aria-hidden="true"
                width={640}
                height={320}
              />
            </div>

            <div className="ll-hero-stage-center">
              <div className="ll-hero-dish-plate-wrap">
                <div
                  className="ll-hero-dish-plate"
                  role="button"
                  tabIndex={0}
                  aria-label={`查看推荐菜 ${heroDish.title}`}
                  onClick={() => handleOpenDishItem(heroDish.id)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      handleOpenDishItem(heroDish.id)
                    }
                  }}
                >
                  <div className="ll-hero-dish-plate-inner">
                    {heroDish.photo ? (
                      <PhotoFrame photoId={heroDish.photo} size="thumb" alt={heroDish.title} ratio="1x1" priority />
                    ) : (
                      <DishFallbackCard dish={heroDish} ratio="1x1" />
                    )}
                  </div>
                </div>
                {!heroDish.archived && (
                  <button
                    type="button"
                    className={`ll-plate-fab mm-order-fab ${selectedSet.has(heroDish.id) ? 'selected' : ''}`}
                    aria-label={selectedSet.has(heroDish.id) ? `从今晚点单移出 ${heroDish.title}` : `把 ${heroDish.title} 点进今晚`}
                    aria-pressed={selectedSet.has(heroDish.id)}
                    onClick={() => toggleTrayDish(heroDish.id)}
                  >
                    {selectedSet.has(heroDish.id) ? <CheckIcon size={16} /> : <PlusIcon size={16} />}
                  </button>
                )}
              </div>

              <button
                type="button"
                className="ll-hero-ribbon-banner"
                onClick={() => handleOpenDishItem(heroDish.id)}
              >
                <div className="ll-hero-ribbon-title">{heroDish.title}</div>
                <div className="ll-hero-ribbon-sub tabular">
                  {['今日推荐', heroDish.minutes ? `${heroDish.minutes}分钟` : heroDish.category.trim() || null]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </button>
            </div>

            <div className="ll-hero-quick-actions">
              <button
                type="button"
                className="ll-hero-quick-pill"
                onClick={() => setAiRecommendOpen(true)}
              >
                <FlameIcon size={15} />
                <span>配一桌</span>
              </button>
              <button
                type="button"
                className="ll-hero-quick-pill"
                onClick={handleOpenWishesPage}
              >
                <HeartIcon filled size={15} />
                <span>许愿池</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* 检索槽 + 画册/目录切换 */}
      {showFullSearchBar && (
        <div className="mm-sticky-search">
          <div
            className={`mm-search-row ${isEarlyMenu ? 'has-early-ai' : ''}`}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                handleClearSearch()
              }
            }}
          >
            <div className="ll-search-wrap">
              <span className="ll-search-icon" aria-hidden="true">
                <SearchIcon size={16} />
              </span>
              <input
                ref={searchBarRef}
                type="search"
                className="ll-search-input"
                aria-label="搜索菜名、食材或做菜心得"
                placeholder="搜菜名、食材或笔记"
                value={query}
                onChange={e => handleQueryChange(e.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="ll-search-clear"
                  aria-label="清空搜索"
                  onClick={handleClearSearch}
                >
                  <CloseIcon size={15} />
                </button>
              )}
            </div>

            {isEarlyMenu && searchOpen && !query && (
              <PicnicButton size="sm" variant="ghost" onClick={handleClearSearch}>
                收起
              </PicnicButton>
            )}

            {renderViewToggle()}
          </div>
        </div>
      )}

      {/* 非空态下：早期 1-3 道菜使用轻巧单行条，4+ 道菜使用完整分段和分类条 */}
      {state.dishes.length > 0 && !isPureEmpty && (
        isEarlyMenu && !showFullSearchBar ? (
          <div className="mm-compact-bar">
            <PicnicTabs
              items={compactTabs.map(tab => ({
                key: tab.key,
                label: tab.label,
                badge: tab.count,
                badgeClassName: isSearching
                  ? tab.count && tab.count > 0
                    ? 'mh-tab-count-search'
                    : 'mh-tab-count-zero'
                  : '',
              }))}
              activeKey={segment}
              onChange={key => handleSelectSegment(key)}
              layoutId="menu-compact-tab"
              ariaLabel="菜单分组"
            />

            <div className="mm-compact-tools">
              <button
                type="button"
                className="btn mm-compact-tool-btn"
                aria-label="帮我配一桌"
                onClick={() => setAiRecommendOpen(true)}
              >
                <FlameIcon size={16} />
              </button>
              <button
                type="button"
                className="btn mm-compact-tool-btn"
                aria-label="展开搜索"
                onClick={() => {
                  shouldFocusSearchRef.current = true
                  applyUserViewChange(prev => ({ ...prev, searchOpen: true }))
                }}
              >
                <SearchIcon size={17} />
              </button>
              <button
                type="button"
                className="btn mm-compact-tool-btn"
                aria-label={effectiveViewMode === 'grid' ? '切换为目录视图' : '切换为画册视图'}
                aria-pressed={effectiveViewMode === 'list'}
                onClick={() => handleSetViewMode(effectiveViewMode === 'grid' ? 'list' : 'grid')}
              >
                {effectiveViewMode === 'grid' ? <ListIcon size={17} /> : <GridIcon size={17} />}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="mm-tabs-shell">
              <PicnicTabs
                items={segmentTabs.map(tab => ({
                  key: tab.key,
                  label: tab.label,
                  badge: tab.count,
                  badgeClassName: isSearching
                    ? tab.count && tab.count > 0
                      ? 'mh-tab-count-search'
                      : 'mh-tab-count-zero'
                    : '',
                }))}
                activeKey={segment}
                onChange={key => handleSelectSegment(key)}
                layoutId="menu-segment-tab"
                ariaLabel="菜单分组"
              />
            </div>

            {segment !== 'archived' && categories.length > 2 && (
              <div className="mm-cat-strip" aria-label="菜品分类">
                {categories.map(cat => (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={category === cat}
                    className={`mm-cat-btn ${category === cat ? 'active' : ''}`}
                    onClick={() => handleSelectCategory(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            )}
          </>
        )
      )}

      {renderSearchStatusBanner()}

      {segment === 'all' && category === '全部' && !query.trim() && (
        <HealthyColumn key={identityKey} onOpenDish={onOpenDish} />
      )}

      {/* 邀请条：有菜时放在菜单顶部，空态时放在开张餐牌页下方 */}
      {!isPureEmpty && chef && state.members.length < 2 && state.invite && (
        <div className="mm-invite-wrap">{renderInviteStrip()}</div>
      )}

      {/* 菜品展示主体 */}
      <section className={`mm-body-section ${isPureEmpty ? 'is-empty' : ''}`}>
        {isPureEmpty ? (
          /* 真实空菜单态：开张餐牌扉页（Trip 9-1 篮子） */
          <div>
            <div className="mm-empty-hero">
              <div className="mm-empty-medallion" aria-hidden="true">
                <EmptyMenuIllustration size={156} />
              </div>
              <span className="mm-empty-eyebrow-tag">
                {archivedDishes.length ? '私人餐牌' : '今日开张 · 私人餐牌'}
              </span>

              <h2 className="mm-empty-hero-title">
                {archivedDishes.length
                  ? '今天的餐牌还是空的'
                  : chef
                    ? `${state.name}刚挂牌，写下第一道菜`
                    : `${state.name}刚刚挂牌`}
              </h2>
              <p className="mm-empty-hero-desc">
                {archivedDishes.length
                  ? chef
                    ? '可以把以前做过的菜重新上架，也可以添一道新菜。'
                    : '有想吃的菜，可以先告诉主厨。'
                  : chef
                    ? '只写菜名就能先上架，照片、用料和做法以后做饭时随时补。'
                    : '主厨正在准备第一批拿手菜。今晚嘴馋什么，先去留个愿望吧。'}
              </p>

              <div className="mm-empty-hero-actions">
                {chef ? (
                  <>
                    {archivedDishes.length > 0 && (
                      <PicnicButton
                        block
                        pill
                        onClick={() => {
                          applyUserViewChange(
                            prev => ({
                              ...prev,
                              segment: 'archived',
                              category: '全部',
                              query: '',
                              searchOpen: false,
                              visibleLimit: MENU_PAGE_BATCH,
                            }),
                            { resetScroll: true },
                          )
                          window.scrollTo({ top: 0, behavior: 'auto' })
                        }}
                      >
                        查看已归档的 {archivedDishes.length} 道菜
                      </PicnicButton>
                    )}
                    <PicnicButton
                      variant="primary"
                      block
                      pill
                      onClick={() => setDishEditor({ mode: 'create', initialTab: 'manual' })}
                    >
                      <span className="mm-btn-inner">
                        <PlusIcon size={16} />
                        <span>{archivedDishes.length ? '添一道新菜' : '录下第一道菜'}</span>
                      </span>
                    </PicnicButton>
                    <PicnicButton
                      block
                      pill
                      onClick={() => setDishEditor({ mode: 'create', initialTab: 'ai' })}
                    >
                      <span className="mm-btn-inner">
                        <FlameIcon size={15} />
                        <span>AI 整理已有菜谱</span>
                      </span>
                    </PicnicButton>
                  </>
                ) : (
                  <PicnicButton
                    variant="primary"
                    block
                    pill
                    onClick={handleOpenWishesPage}
                  >
                    先许个今晚想吃的愿
                  </PicnicButton>
                )}
              </div>

              <div className="mm-empty-hero-colophon tabular">
                <span>{hoursInfo.text}</span>
                {state.members.length > 0 && (
                  <span> · 在席：{state.members.map(m => m.name).join(' · ')}</span>
                )}
              </div>
            </div>

            {chef && state.members.length < 2 && state.invite && (
              <div style={{ marginTop: 12 }}>{renderInviteStrip()}</div>
            )}
          </div>
        ) : filteredDishes.length === 0 ? (
          renderFilteredEmptyState()
        ) : effectiveViewMode === 'grid' ? (
          displayedDishes.length === 1 && !query.trim() && segment !== 'archived' ? (
            renderSingleFeatureCard(displayedDishes[0])
          ) : displayedDishes.length === 2 && !query.trim() && segment !== 'archived' ? (
            <div className="dish-editorial-duo">
              {displayedDishes.map(dish => renderGridCard(dish, { ratio: '16x10' }))}
            </div>
          ) : displayedDishes.length === 3 && !query.trim() && segment !== 'archived' ? (
            <div className="dish-editorial-trio">
              {displayedDishes.map((dish, idx) =>
                renderGridCard(dish, {
                  ratio: idx === 0 ? '16x10' : '4x3',
                  editorialClass: idx === 0 ? 'dish-editorial-trio-lead' : '',
                }),
              )}
            </div>
          ) : (
            <div className="dish-grid">
              {/* Keep the cover dish accessible without repeating it in the first pair. */}
              {displayedDishes.filter(dish => !showPicnicHeroStage || dish !== heroDish).map(dish => renderGridCard(dish))}
              {showPicnicHeroStage && heroDish && displayedDishes.includes(heroDish) && renderGridCard(heroDish)}
            </div>
          )
        ) : (
          /* 单列目录视图（专为多道菜快速浏览点单设计，Trip 2-2） */
          <div className={category === '主食' ? 'dish-list staple-index' : 'dish-list'}>
            {category === '主食' && <h2 className="staple-title">主食分类图鉴</h2>}
            {displayedDishes.map(dish => {
              const selected = selectedSet.has(dish.id)
              const stats = dishStats.get(dish.id)
              const fav = favSet.has(dish.id)
              const subParts = [
                dish.category.trim() || '未分类',
                dish.minutes ? `${dish.minutes}分钟` : null,
                stats && stats.cookedCount > 0 ? `做过${stats.cookedCount}次` : null,
                stats?.wantAgainActive ? '下次还想吃' : null,
              ].filter(Boolean)

              return (
                <div key={dish.id} className={`dish-list-row ${dish.archived ? 'archived' : ''}`}>
                  <button
                    type="button"
                    className="mm-list-row-main"
                    onClick={() => handleOpenDishItem(dish.id)}
                  >
                    <div className="dish-list-thumb">
                      {dish.photo ? (
                        <PhotoFrame photoId={dish.photo} alt={dish.title} size="thumb" ratio="1x1" />
                      ) : (
                        <DishFallbackCard dish={dish} ratio="1x1" />
                      )}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="mm-list-title-row">
                        {fav && (
                          <span className="mm-title-fav" style={{ marginRight: 0 }} aria-label="已收藏">
                            <HeartIcon filled size={13} />
                          </span>
                        )}
                        <span className="mm-list-title-text">{dish.title}</span>
                        {dish.signature && <span className="mm-list-sig-tag">招牌</span>}
                      </div>
                      <div className="dish-list-sub tabular">
                        {subParts.join(' · ')}
                      </div>
                    </div>
                  </button>

                  {dish.archived ? (
                    chef && (
                      <PicnicButton
                        size="xs"
                        pill
                        className="mm-restore-btn"
                        disabled={isCommandBusy(`archive:${dish.id}`)}
                        onClick={() => {
                          void handleQuickRestore(dish)
                        }}
                      >
                        恢复
                      </PicnicButton>
                    )
                  ) : (
                    <button
                      type="button"
                      className={`mm-order-fab ${selected ? 'selected' : ''}`}
                      aria-label={selected ? `从今晚点单移出 ${dish.title}` : `把 ${dish.title} 点进今晚`}
                      aria-pressed={selected}
                      onClick={() => toggleTrayDish(dish.id)}
                    >
                      {selected ? <CheckIcon size={16} /> : <PlusIcon size={16} />}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {isEarlyMenu && !query.trim() && segment === 'all' && (
          <div className="mm-early-footer tabular">
            <span>共收录 {activeDishes.length} 道拿手菜</span>
            {chef ? (
              <PicnicButton
                variant="ghost"
                size="sm"
                className="mm-early-footer-btn"
                onClick={() => setDishEditor({ mode: 'create', initialTab: 'manual' })}
              >
                <span className="mm-btn-inner">
                  <PlusIcon size={14} />
                  <span>再记一道</span>
                </span>
              </PicnicButton>
            ) : (
              <PicnicButton
                variant="ghost"
                size="sm"
                className="mm-early-footer-btn"
                onClick={handleOpenWishesPage}
              >
                <span className="mm-btn-inner">
                  <span>去许愿池点新菜</span>
                  <ChevronRightIcon size={13} />
                </span>
              </PicnicButton>
            )}
          </div>
        )}

        {hasMore && (
          <div className="mm-load-more">
            <PicnicButton
              pill
              className="mm-load-more-btn"
              onClick={handleLoadMore}
            >
              继续展开更多（剩余 {filteredDishes.length - visibleLimit} 道）
            </PicnicButton>
          </div>
        )}
      </section>
    </div>
  )
}
