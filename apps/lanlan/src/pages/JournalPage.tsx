import { mealEnergy } from '../../shared/energy'
import type { Energy, Meal, Memory, State } from '../../contract'
import { EnergySummary } from '../components/EnergySummary'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatChinaDateLabel, formatMonthHeading } from '../lib/date'
import { getMemberName } from '../lib/domainView'
import { readSessionJson, scopedStorageKey, storageIdentityOf, writeSessionJson } from '../lib/storage'
import { useApp } from '../state/AppContext'
import '../styles/dinner-flow.css'
import '../styles/ux-polish.css'
import { MemberAvatar } from '../components/MemberAvatar'
import { PhotoFrame } from '../components/PhotoFrame'
import { ChevronRightIcon, SettingsIcon } from '../components/Icons'

const JOURNAL_PAGE_SIZE = 10
const JOURNAL_POS_TTL_MS = 30 * 60 * 1000
const JOURNAL_FOCUS_TOP_GAP = 12
const JOURNAL_FOCUS_MAX_REALIGNS = 20

type FilterMode = 'all' | 'again' | 'photo'

function findMealCard(mealId: string): HTMLElement | null {
  const cards = document.querySelectorAll<HTMLElement>('[data-meal-id]')
  for (const el of cards) {
    if (el.dataset.mealId === mealId) return el
  }
  return null
}

function stickyTopbarBottom(): number {
  const topbar = document.querySelector<HTMLElement>('.page-topbar')
  if (!topbar) return 0
  const position = window.getComputedStyle(topbar).position
  if (position !== 'sticky' && position !== 'fixed' && position !== '-webkit-sticky') return 0
  return Math.max(0, topbar.getBoundingClientRect().bottom)
}

type JournalViewSnapshot = {
  filterMode: FilterMode
  visibleCount: number
  scrollY: number
  anchorMealId: string | null
  highlightAnchor?: boolean
  savedAt: number
}

function journalPosKey(state: State, dishId: string | null): string {
  return scopedStorageKey(storageIdentityOf(state), 'journal:' + (dishId ?? '__all__'))
}

function readSavedJournalView(key: string): JournalViewSnapshot | null {
  const raw = readSessionJson<Partial<JournalViewSnapshot> | null>(key, null)
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.savedAt !== 'number' || Date.now() - raw.savedAt > JOURNAL_POS_TTL_MS) {
    return null
  }
  const filterMode: FilterMode =
    raw.filterMode === 'again' || raw.filterMode === 'photo' ? raw.filterMode : 'all'
  const visibleCount =
    typeof raw.visibleCount === 'number' && Number.isFinite(raw.visibleCount) && raw.visibleCount >= JOURNAL_PAGE_SIZE
      ? Math.floor(raw.visibleCount)
      : JOURNAL_PAGE_SIZE
  const scrollY =
    typeof raw.scrollY === 'number' && Number.isFinite(raw.scrollY) && raw.scrollY >= 0
      ? raw.scrollY
      : 0
  const anchorMealId = typeof raw.anchorMealId === 'string' ? raw.anchorMealId : null
  const highlightAnchor = raw.highlightAnchor === true
  return { filterMode, visibleCount, scrollY, anchorMealId, highlightAnchor, savedAt: raw.savedAt }
}

function mealDishIdList(meal: Meal): string[] {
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

function scopedMemoriesOf(meal: Meal, dishId: string | null): Memory[] {
  if (!dishId) return meal.memories
  return meal.memories.filter(m => m.dishId === dishId)
}

function snapshotDishTitle(meal: Meal, state: State, dishId: string): string {
  const snap = meal.snapshots.find(s => s.id === dishId)
  const live = state.dishes.find(d => d.id === dishId)
  return snap?.title?.trim() || live?.title?.trim() || '已记录菜品'
}

function singleDishSnapshotEnergy(meal: Meal, dishId: string, fallbackTitle: string): Energy {
  const snap = meal.snapshots.find(s => s.id === dishId)
  const title = snap?.title?.trim() || fallbackTitle
  const energy = snap?.energy
  if (!energy) {
    return { kcal: null, missing: [title], source: 'unknown' }
  }
  const missing: string[] = []
  const seen = new Set<string>()
  for (const name of energy.missing) {
    if (!seen.has(name)) {
      seen.add(name)
      missing.push(name)
    }
  }
  if (energy.kcal === null && missing.length === 0) {
    missing.push(title)
  }
  return { kcal: energy.kcal, missing, source: energy.source }
}

type Props = {
  initialDishId?: string | null
  onClearDishFilter: () => void
  onOpenDish: (dishId: string) => void
  onOpenSettings: () => void
  onGoMenu: () => void
}

export function JournalPage({
  initialDishId,
  onClearDishFilter,
  onOpenDish,
  onOpenSettings,
  onGoMenu,
}: Props) {
  const { state, dishStats, setMemoryDrawer, openLightbox } = useApp()

  // App 按单菜查询重新挂载。第一次绘制就按上次的筛选和展开数量渲染，避免滚动被较短的列表截断。
  const filterDishId = initialDishId || null
  const posKey = state ? journalPosKey(state, filterDishId) : null
  const [saved] = useState(() => posKey ? readSavedJournalView(posKey) : null)
  const [filterMode, setFilterMode] = useState<FilterMode>(saved?.filterMode ?? 'all')
  const [visibleCount, setVisibleCount] = useState(saved?.visibleCount ?? JOURNAL_PAGE_SIZE)
  const [highlightedMealId, setHighlightedMealId] = useState<string | null>(
    saved?.highlightAnchor ? saved.anchorMealId : null,
  )
  const pendingRestoreRef = useRef(saved)
  const lastPosKeyRef = useRef<string | null>(posKey)
  const focusCleanupRef = useRef<(() => void) | null>(null)

  const focusMealBelowTopbar = useCallback((mealId: string) => {
    focusCleanupRef.current?.()
    let stopped = false
    let rafId = 0
    let realigns = 0
    let lastProgrammaticY: number | null = null
    let resizeObserver: ResizeObserver | null = null

    function stop() {
      if (stopped) return
      stopped = true
      if (rafId) window.cancelAnimationFrame(rafId)
      rafId = 0
      window.removeEventListener('wheel', stop)
      window.removeEventListener('touchstart', stop)
      window.removeEventListener('pointerdown', stop)
      window.removeEventListener('keydown', stop)
      window.removeEventListener('resize', scheduleAlign)
      window.removeEventListener('scroll', onScroll)
      document.removeEventListener('load', scheduleAlign, true)
      resizeObserver?.disconnect()
      resizeObserver = null
      if (focusCleanupRef.current === stop) focusCleanupRef.current = null
    }

    function align() {
      if (stopped) return
      const card = findMealCard(mealId)
      if (!card) return
      const desiredTop = stickyTopbarBottom() + JOURNAL_FOCUS_TOP_GAP
      const delta = card.getBoundingClientRect().top - desiredTop
      if (Math.abs(delta) <= 1) {
        lastProgrammaticY = window.scrollY
        return
      }
      if (realigns >= JOURNAL_FOCUS_MAX_REALIGNS) {
        stop()
        return
      }
      realigns += 1
      const nextY = Math.max(0, window.scrollY + delta)
      if (Math.abs(nextY - window.scrollY) < 0.5) return
      lastProgrammaticY = nextY
      window.scrollTo({ top: nextY, behavior: 'auto' })
    }

    function scheduleAlign() {
      if (stopped || rafId) return
      rafId = window.requestAnimationFrame(() => {
        rafId = 0
        align()
      })
    }

    function onScroll() {
      if (stopped) return
      if (lastProgrammaticY !== null && Math.abs(window.scrollY - lastProgrammaticY) <= 2) return
      stop()
    }

    align()
    if (stopped) return
    window.addEventListener('wheel', stop, { passive: true })
    window.addEventListener('touchstart', stop, { passive: true })
    window.addEventListener('pointerdown', stop, { passive: true })
    window.addEventListener('keydown', stop)
    window.addEventListener('resize', scheduleAlign)
    window.addEventListener('scroll', onScroll, { passive: true })
    document.addEventListener('load', scheduleAlign, true)
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleAlign)
      if (document.body) resizeObserver.observe(document.body)
      const card = findMealCard(mealId)
      if (card) resizeObserver.observe(card)
    }
    focusCleanupRef.current = stop
  }, [])

  useEffect(() => () => {
    focusCleanupRef.current?.()
    focusCleanupRef.current = null
  }, [])

  useEffect(() => {
    if (lastPosKeyRef.current === posKey) return
    lastPosKeyRef.current = posKey
    const nextSaved = posKey ? readSavedJournalView(posKey) : null
    pendingRestoreRef.current = nextSaved
    setFilterMode(nextSaved?.filterMode ?? 'all')
    setVisibleCount(nextSaved?.visibleCount ?? JOURNAL_PAGE_SIZE)
    setHighlightedMealId(nextSaved?.highlightAnchor ? nextSaved.anchorMealId : null)
  }, [posKey])

  const savePosition = useCallback((anchorMealId: string | null = null) => {
    if (!posKey || window.location.pathname !== '/journal') return
    if ((new URLSearchParams(window.location.search).get('dish') || null) !== filterDishId) return
    writeSessionJson(posKey, {
      filterMode, visibleCount, scrollY: window.scrollY, anchorMealId, savedAt: Date.now(),
    } satisfies JournalViewSnapshot)
  }, [posKey, filterDishId, filterMode, visibleCount])

  useEffect(() => {
    if (!posKey) return
    let timer: number | undefined
    const onScroll = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => savePosition(), 150)
    }
    const onPageHide = () => savePosition()
    if (!pendingRestoreRef.current) savePosition()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('pagehide', onPageHide)
      // 路由离开时已经滚到页首，此时不能再把 0 写回这页。
    }
  }, [posKey, savePosition])

  const completedMealsDesc = useMemo(() => {
    if (!state) return []
    return state.meals
      .filter(m => m.status === 'completed')
      .sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date)
        if (a.slot !== b.slot) return a.slot === 'dinner' ? -1 : 1
        return (b.completedAt ?? b.createdAt).localeCompare(a.completedAt ?? a.createdAt)
      })
  }, [state])

  // 计算每顿每道菜是第几次制作（中性记录次数）
  const dishMealOrderMap = useMemo(() => {
    const map = new Map<string, number>()
    for (const [dishId, stats] of dishStats.entries()) {
      for (const rec of stats.history) {
        map.set(`${rec.meal.id}:${dishId}`, rec.orderIndex)
      }
    }
    return map
  }, [dishStats])

  // 当筛选单菜时，按完整历史只保留包含该菜的用餐，后续计数与二级过滤严格限制在该菜本身
  const dishScopedMeals = useMemo(() => {
    if (!filterDishId) return completedMealsDesc
    return completedMealsDesc.filter(meal => mealDishIdList(meal).includes(filterDishId))
  }, [completedMealsDesc, filterDishId])

  const filterCounts = useMemo(() => {
    let again = 0
    let photo = 0
    for (const meal of dishScopedMeals) {
      const memories = scopedMemoriesOf(meal, filterDishId)
      if (memories.some(m => m.again)) again += 1
      if (memories.some(m => Boolean(m.photo))) photo += 1
    }
    return {
      all: dishScopedMeals.length,
      again,
      photo,
    }
  }, [dishScopedMeals, filterDishId])

  const filteredMeals = useMemo(() => {
    return dishScopedMeals.filter(meal => {
      const memories = scopedMemoriesOf(meal, filterDishId)
      if (filterMode === 'again') {
        return memories.some(m => m.again)
      }
      if (filterMode === 'photo') {
        return memories.some(m => Boolean(m.photo))
      }
      return true
    })
  }, [dishScopedMeals, filterDishId, filterMode])

  const visibleMeals = useMemo(
    () => filteredMeals.slice(0, visibleCount),
    [filteredMeals, visibleCount],
  )

  const groupedByMonth = useMemo(() => {
    const groups: { monthKey: string; label: string; meals: typeof visibleMeals }[] = []
    for (const meal of visibleMeals) {
      const monthKey = meal.date.slice(0, 7)
      const last = groups[groups.length - 1]
      if (last && last.monthKey === monthKey) {
        last.meals.push(meal)
      } else {
        groups.push({ monthKey, label: formatMonthHeading(meal.date), meals: [meal] })
      }
    }
    return groups
  }, [visibleMeals])

  // 从菜品详情返回后恢复滚动位置（在双帧后执行以排在路由重置 scrollTo(0, 0) 之后）
  useEffect(() => {
    const target = pendingRestoreRef.current
    if (!state || !target || visibleMeals.length === 0) return
    if (typeof window === 'undefined') return
    let raf2 = 0
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        pendingRestoreRef.current = null
        if (target.highlightAnchor && target.anchorMealId) {
          focusMealBelowTopbar(target.anchorMealId)
          return
        }
        if (target.scrollY > 0) {
          window.scrollTo({ top: target.scrollY, behavior: 'auto' })
        }
        if (target.anchorMealId) {
          const el = findMealCard(target.anchorMealId)
          if (el) {
            const rect = el.getBoundingClientRect()
            if (rect.bottom < 0 || rect.top > window.innerHeight) {
              if (typeof el.scrollIntoView === 'function') {
                el.scrollIntoView({ block: 'center', behavior: 'auto' })
              }
            }
          }
        }
      })
    })
    return () => {
      window.cancelAnimationFrame(raf1)
      if (raf2) window.cancelAnimationFrame(raf2)
    }
  }, [state, posKey, visibleMeals.length, focusMealBelowTopbar])

  if (!state) return null

  const activeDishCount = state.dishes.filter(d => !d.archived).length
  const unlockedCount = state.wishes.filter(w => Boolean(w.dishId)).length

  const filteredDishTitle = resolveFilterDishTitle(
    filterDishId,
    state,
    dishScopedMeals[0] ?? null,
  )

  function handleSelectFilterMode(nextMode: FilterMode) {
    setFilterMode(nextMode)
    setVisibleCount(JOURNAL_PAGE_SIZE)
  }

  function handleOpenDishFromMeal(dishId: string, mealId: string) {
    savePosition(mealId)
    onOpenDish(dishId)
  }

  function handleViewOriginalMeal(mealId: string) {
    if (state) {
      const mealIndex = completedMealsDesc.findIndex(m => m.id === mealId)
      const requiredVisible =
        mealIndex >= 0
          ? Math.max(JOURNAL_PAGE_SIZE, Math.ceil((mealIndex + 1) / JOURNAL_PAGE_SIZE) * JOURNAL_PAGE_SIZE)
          : JOURNAL_PAGE_SIZE
      writeSessionJson(journalPosKey(state, null), {
        filterMode: 'all',
        visibleCount: requiredVisible,
        scrollY: 0,
        anchorMealId: mealId,
        highlightAnchor: true,
        savedAt: Date.now(),
      } satisfies JournalViewSnapshot)
    }
    onClearDishFilter()
  }

  const countUnit = filterDishId ? '次' : '顿'
  const remainingMeals = Math.max(0, filteredMeals.length - visibleMeals.length)
  const nextBatchSize = Math.min(JOURNAL_PAGE_SIZE, remainingMeals)

  return (
    <div>
      <header className="page-topbar">
        <div className="topbar-row">
          <h1 className="topbar-title">餐厅日记</h1>
          <button
            type="button"
            className="btn btn-compact btn-secondary"
            onClick={onOpenSettings}
          >
            <SettingsIcon size={15} />
            <span>小馆设置</span>
          </button>
        </div>
      </header>

      <section className="page-section df-stack" style={{ gap: 16 }}>
        {/* 页首餐厅铭牌 */}
        <div className="paper-block">
          <div className="df-journal-plaque-head">
            <div style={{ minWidth: 0 }}>
              <h2 className="df-journal-name">{state.name}</h2>
              <div className="df-journal-sub">一家只为你营业的餐厅。</div>
              {state.hours && <div className="df-journal-hours">{state.hours}</div>}
            </div>
            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="进入小馆档案设置"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 44, flexShrink: 0 }}
            >
              {state.members.map(member => (
                <MemberAvatar key={member.id} person={member} size={30} />
              ))}
              <ChevronRightIcon size={16} style={{ color: 'var(--ink-tertiary)' }} />
            </button>
          </div>

          <div className="df-journal-metrics tabular">
            <span>在架菜牌 {activeDishCount} 道</span>
            <span>共开火 {completedMealsDesc.length} 顿</span>
            <span>已解锁 {unlockedCount} 个愿望</span>
          </div>
        </div>

        {/* 筛选条（区分全餐按顿 / 单菜按次，所有计数基于完整历史） */}
        {completedMealsDesc.length > 0 && (
          <div className="df-chip-row" style={{ alignItems: 'center' }}>
            {(
              filterDishId
                ? ([
                    { key: 'all', label: '本菜全部', count: filterCounts.all },
                    { key: 'again', label: '下次还想吃', count: filterCounts.again },
                    { key: 'photo', label: '本菜实拍', count: filterCounts.photo },
                  ] as const)
                : ([
                    { key: 'all', label: '全部餐次', count: filterCounts.all },
                    { key: 'again', label: '下次还想吃', count: filterCounts.again },
                    { key: 'photo', label: '有成品照片', count: filterCounts.photo },
                  ] as const)
            ).map(item => (
              <button
                key={item.key}
                type="button"
                className={`ux-journal-filter-chip df-journal-chip ${filterMode === item.key ? 'active' : ''}`}
                aria-pressed={filterMode === item.key}
                onClick={() => handleSelectFilterMode(item.key)}
              >
                <span>{item.label}</span>
                <span className="ux-chip-count tabular">
                  {item.count} {countUnit}
                </span>
              </button>
            ))}

            {filteredDishTitle && (
              <button
                type="button"
                className="ux-journal-dish-pill df-journal-chip"
                onClick={onClearDishFilter}
              >
                <span>仅看：{filteredDishTitle}</span>
                <span aria-hidden="true">×</span>
              </button>
            )}
          </div>
        )}

        {/* 单菜筛选范围说明条 */}
        {filteredDishTitle && (
          <div className="ux-journal-scope-bar">
            <span>
              「<strong>{filteredDishTitle}</strong>」共做过 <strong className="tabular">{filterCounts.all}</strong> 次（以下按次计数，仅展示这道菜的照片、热量和评价）
            </span>
            <button
              type="button"
              className="btn btn-compact btn-secondary"
              onClick={onClearDishFilter}
            >
              返回全餐日记
            </button>
          </div>
        )}

        {/* 时间轴内容 */}
        {completedMealsDesc.length === 0 ? (
          <div className="paper-block" style={{ padding: '28px 18px', textAlign: 'center' }}>
            <h3 className="serif" style={{ margin: '0 0 8px', fontSize: 19 }}>
              第一篇餐厅日记还在等你们开火
            </h3>
            <p style={{ margin: '0 0 16px', fontSize: 14, color: 'var(--ink-secondary)' }}>
              开饭后，就能在这里写下味道、做法和下次想试的变化。
            </p>
            <button type="button" className="btn btn-primary" onClick={onGoMenu}>
              去菜单看看
            </button>
          </div>
        ) : groupedByMonth.length === 0 ? (
          <div className="paper-block" style={{ padding: 24, textAlign: 'center' }}>
            <p style={{ margin: '0 0 12px', color: 'var(--ink-secondary)' }}>
              {filteredDishTitle
                ? `「${filteredDishTitle}」在当前筛选下还没有对应的记录`
                : '当前筛选下还没有对应的用餐记录'}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
              {filterMode !== 'all' && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleSelectFilterMode('all')}
                >
                  {filterDishId
                    ? `看「${filteredDishTitle}」全部 ${filterCounts.all} 次`
                    : `查看全部 ${filterCounts.all} 顿`}
                </button>
              )}
              {filteredDishTitle && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={onClearDishFilter}
                >
                  查看全餐日记
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {groupedByMonth.map(group => (
              <div key={group.monthKey} className="df-stack">
                <h3
                  className="serif tabular"
                  style={{
                    margin: '4px 0 0',
                    fontSize: 16,
                    color: 'var(--ink-secondary)',
                    borderBottom: '1px solid var(--line-hairline)',
                    paddingBottom: 6,
                  }}
                >
                  {group.label}
                </h3>

                {group.meals.map(meal => {
                  const allIds = mealDishIdList(meal)
                  const dishEntries = allIds.map(id => {
                    const live = state.dishes.find(d => d.id === id)
                    const snap = meal.snapshots.find(s => s.id === id)
                    return {
                      id,
                      // 标题与菜品照片优先使用当时快照，避免历史日记随日后改名/换图漂移
                      title: snapshotDishTitle(meal, state, id),
                      photo: snap ? snap.photo : live?.photo ?? null,
                      live: Boolean(live),
                      orderIndex: dishMealOrderMap.get(`${meal.id}:${id}`) ?? 1,
                      memories: meal.memories.filter(m => m.dishId === id),
                    }
                  })

                  const scopedMemories = scopedMemoriesOf(meal, filterDishId)
                  const mealPhotos = scopedMemories
                    .filter(m => Boolean(m.photo))
                    .map(m => ({
                      dishId: m.dishId,
                      photoId: m.photo!,
                      label:
                        dishEntries.find(d => d.id === m.dishId)?.title ??
                        snapshotDishTitle(meal, state, m.dishId),
                    }))

                  const photoDishSet = new Set(mealPhotos.map(p => p.dishId))

                  const reqSet = new Set(meal.requestedIds)
                  const curSet = new Set(meal.dishIds)
                  const addedCount = meal.dishIds.filter(id => !reqSet.has(id)).length
                  const removedCount = meal.requestedIds.filter(id => !curSet.has(id)).length
                  const menuAdjusted =
                    meal.requestedIds.length > 0 && (addedCount > 0 || removedCount > 0)
                  const ordererName = getMemberName(state, meal.by)

                  const myWrittenScoped = scopedMemories.some(m => m.by === state.me.id)
                  const myWrittenDishCount = dishEntries.filter(d =>
                    d.memories.some(m => m.by === state.me.id),
                  ).length
                  const firstUnwrittenEntry = dishEntries.find(
                    d => !d.memories.some(m => m.by === state.me.id),
                  )
                  const tablemateEntries = filterDishId
                    ? dishEntries.filter(d => d.id !== filterDishId)
                    : []
                  const isHighlighted = !filterDishId && highlightedMealId === meal.id

                  const hasAnySnapshotEnergy = meal.snapshots.some(dish => Boolean(dish.energy))
                  const displayEnergy = filterDishId
                    ? singleDishSnapshotEnergy(
                        meal,
                        filterDishId,
                        filteredDishTitle ?? snapshotDishTitle(meal, state, filterDishId),
                      )
                    : mealEnergy(meal, state.dishes)

                  return (
                    <article
                      key={meal.id}
                      data-meal-id={meal.id}
                      className={`paper-block ${isHighlighted ? 'df-journal-meal-focused' : ''}`}
                    >
                      <div className="df-journal-card-head">
                        <div style={{ minWidth: 0, flex: '1 1 180px' }}>
                          <div className="tabular" style={{ fontSize: 16, fontWeight: 600 }}>
                            {formatChinaDateLabel(meal.date)} · {meal.slot === 'lunch' ? '午餐' : '晚餐'}
                          </div>
                          {meal.scheduledDate && (
                            <div style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>原定 {meal.scheduledDate}</div>
                          )}
                          <div style={{ fontSize: 13, color: 'var(--ink-secondary)', marginTop: 2 }}>
                            {filterDishId && dishEntries.length > 1
                              ? `${ordererName}点单 · 同桌共 ${dishEntries.length} 道（本卡仅看此菜）`
                              : menuAdjusted
                                ? addedCount > 0 && removedCount === 0
                                  ? `${ordererName}点了 ${meal.requestedIds.length} 道，主厨加了 ${addedCount} 道，实际上了 ${dishEntries.length} 道`
                                  : removedCount > 0 && addedCount === 0
                                    ? `${ordererName}点了 ${meal.requestedIds.length} 道，主厨撤了 ${removedCount} 道，实际上了 ${dishEntries.length} 道`
                                    : `${ordererName}点了 ${meal.requestedIds.length} 道，调整后实际上了 ${dishEntries.length} 道`
                                : `${ordererName}点了 ${dishEntries.length} 道菜`}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-compact btn-secondary"
                          style={{ flexShrink: 0 }}
                          onClick={() =>
                            setMemoryDrawer(
                              filterDishId
                                ? { mealId: meal.id, dishId: filterDishId }
                                : myWrittenDishCount > 0 && myWrittenDishCount < dishEntries.length && firstUnwrittenEntry
                                  ? { mealId: meal.id, dishId: firstUnwrittenEntry.id }
                                  : { mealId: meal.id },
                            )
                          }
                        >
                          {filterDishId
                            ? myWrittenScoped
                              ? '改我的记录'
                              : '写这道记忆'
                            : myWrittenDishCount === 0
                              ? '写这顿记忆'
                              : myWrittenDishCount < dishEntries.length
                                ? '继续写记忆'
                                : '改我的评价'}
                        </button>
                      </div>

                      {filterDishId && (
                        <div className="df-journal-tablemates">
                          <span className="df-journal-tablemates-text">
                            {tablemateEntries.length > 0
                              ? `同桌还有：${tablemateEntries.map(d => d.title).join('、')}`
                              : '这顿只做了这一道菜'}
                          </span>
                          <button
                            type="button"
                            className="btn btn-compact btn-ghost df-journal-orig-btn"
                            aria-label={`查看 ${formatChinaDateLabel(meal.date)} 原餐全部菜品`}
                            onClick={() => handleViewOriginalMeal(meal.id)}
                          >
                            查看原餐
                          </button>
                        </div>
                      )}

                      {hasAnySnapshotEnergy && (
                        <EnergySummary
                          energy={displayEnergy}
                          servings={2}
                          compact
                          scopeLabel={filterDishId ? '仅这道菜' : '整餐'}
                        />
                      )}

                      {/* 照片拼图：单菜筛选时仅显示该菜实拍，绝不混入同餐其他菜照片 */}
                      {mealPhotos.length > 0 && (
                        <div
                          className={`df-journal-gallery ${mealPhotos.length === 1 ? 'single' : 'multi'}`}
                          style={{ marginTop: hasAnySnapshotEnergy ? 10 : 0 }}
                        >
                          {mealPhotos.slice(0, 4).map((pic, idx) => (
                            <PhotoFrame
                              key={`${pic.photoId}-${idx}`}
                              photoId={pic.photoId}
                              alt={`${pic.label} 实拍`}
                              ratio={mealPhotos.length === 1 ? '16x10' : '4x3'}
                              cornerTag={!filterDishId && dishEntries.length > 1 ? pic.label : null}
                              onZoom={(src, alt) => openLightbox(src, alt)}
                            />
                          ))}
                        </div>
                      )}

                      {/* 菜品与双人餐后记事 */}
                      <div className="df-stack-sm" style={{ marginTop: hasAnySnapshotEnergy && mealPhotos.length === 0 ? 10 : 0 }}>
                        {dishEntries.map(entry => {
                          if (filterDishId && entry.id !== filterDishId) return null
                          const fallbackSnapPhoto = !photoDishSet.has(entry.id)
                            ? entry.photo
                            : null
                          const myWrittenEntry = entry.memories.some(m => m.by === state.me.id)
                          return (
                            <div key={entry.id} className="df-journal-dish">
                              <div className="df-journal-dish-head">
                                <div className="ux-journal-dish-row">
                                  {fallbackSnapPhoto && (
                                    <div className="ux-journal-dish-thumb">
                                      <PhotoFrame
                                        photoId={fallbackSnapPhoto}
                                        alt={`${entry.title} 当时的封面`}
                                        size="thumb"
                                        ratio="1x1"
                                        onZoom={(src, alt) => openLightbox(src, alt)}
                                      />
                                    </div>
                                  )}
                                  <div className="df-journal-dish-title-wrap">
                                    {entry.live ? (
                                      <button
                                        type="button"
                                        className="df-journal-dish-title clickable"
                                        onClick={() => handleOpenDishFromMeal(entry.id, meal.id)}
                                      >
                                        {entry.title}
                                      </button>
                                    ) : (
                                      <span className="df-journal-dish-title">{entry.title}</span>
                                    )}
                                    <span className="df-journal-count tabular">
                                      {entry.orderIndex === 1 ? '第一次做' : `第 ${entry.orderIndex} 次做`}
                                    </span>
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  className="btn btn-compact btn-ghost"
                                  style={{ flexShrink: 0 }}
                                  aria-label={
                                    myWrittenEntry
                                      ? `修改「${entry.title}」的我的记录`
                                      : `记一道「${entry.title}」`
                                  }
                                  onClick={() => setMemoryDrawer({ mealId: meal.id, dishId: entry.id })}
                                >
                                  {myWrittenEntry ? '改记录' : '记这道'}
                                </button>
                              </div>

                              {entry.memories.length > 0 ? (
                                <div className="df-journal-mem-list">
                                  {entry.memories.map(mem => (
                                    <div
                                      key={`${mem.by}-${mem.updatedAt}`}
                                      className="df-journal-mem"
                                    >
                                      <div className="df-journal-mem-meta">
                                        <strong style={{ color: 'var(--ink-primary)' }}>
                                          {getMemberName(state, mem.by)}
                                        </strong>
                                        {mem.rating !== null && (
                                          <span className="tabular">· {mem.rating} 分</span>
                                        )}
                                        {mem.again && (
                                          <span style={{ color: 'var(--accent-ink)', fontWeight: 500 }}>
                                            · 下次还想吃
                                          </span>
                                        )}
                                      </div>
                                      {mem.note && (
                                        <div className="df-journal-mem-note">{mem.note}</div>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              ) : filterDishId ? (
                                <div className="ux-journal-empty-dish">
                                  这顿暂未给这道菜写评价或实拍
                                </div>
                              ) : null}
                            </div>
                          )
                        })}
                      </div>
                    </article>
                  )
                })}
              </div>
            ))}

            {/* 渐进加载更多（长列表防过长） */}
            <div className="ux-journal-more">
              <div className="ux-journal-more-meta tabular">
                {filteredDishTitle ? `「${filteredDishTitle}」` : '全餐日记'}
                已展示 {visibleMeals.length} / {filteredMeals.length} {countUnit}
              </div>
              {remainingMeals > 0 && (
                <div className="ux-journal-more-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setVisibleCount(count => count + JOURNAL_PAGE_SIZE)}
                  >
                    再看 {nextBatchSize} {countUnit}（还有 {remainingMeals} {countUnit}）
                  </button>
                  {remainingMeals > nextBatchSize && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => setVisibleCount(filteredMeals.length)}
                    >
                      展开全部 {filteredMeals.length} {countUnit}
                    </button>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  )
}

function resolveFilterDishTitle(dishId: string | null, state: State, sampleMeal: Meal | null): string | null {
  if (!dishId) return null
  if (sampleMeal) {
    const snap = sampleMeal.snapshots.find(s => s.id === dishId)
    if (snap?.title?.trim()) return snap.title.trim()
  }
  return state.dishes.find(d => d.id === dishId)?.title ?? '指定菜品'
}
