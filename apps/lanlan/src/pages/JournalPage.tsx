import { mealEnergy } from '../../shared/energy'
import type { Energy, Meal, Memory, State } from '../../contract'
import { EnergySummary } from '../components/EnergySummary'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatChinaDateLabel, formatMonthHeading } from '../lib/date'
import { getMemberName } from '../lib/domainView'
import { readSessionJson, writeSessionJson } from '../lib/storage'
import { useApp } from '../state/AppContext'
import '../styles/dinner-flow.css'
import '../styles/ux-polish.css'
import { MemberAvatar } from '../components/MemberAvatar'
import { PhotoFrame } from '../components/PhotoFrame'
import { ChevronRightIcon, SettingsIcon } from '../components/Icons'

const JOURNAL_PAGE_SIZE = 10
const JOURNAL_POS_TTL_MS = 30 * 60 * 1000

type FilterMode = 'all' | 'again' | 'photo'

type JournalViewSnapshot = {
  filterMode: FilterMode
  visibleCount: number
  scrollY: number
  anchorMealId: string | null
  savedAt: number
}

function journalPosKey(state: State, dishId: string | null): string {
  return `lanlan:journal-pos:${encodeURIComponent(state.id)}:${encodeURIComponent(state.me.id)}:${dishId ?? '__all__'}`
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
  return { filterMode, visibleCount, scrollY, anchorMealId, savedAt: raw.savedAt }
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

function snapshotDishPhoto(meal: Meal, state: State, dishId: string): string | null {
  const snap = meal.snapshots.find(s => s.id === dishId)
  const live = state.dishes.find(d => d.id === dishId)
  return snap?.photo ?? live?.photo ?? null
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
  onOpenDish: (dishId: string) => void
  onOpenSettings: () => void
  onGoMenu: () => void
}

export function JournalPage({
  initialDishId,
  onOpenDish,
  onOpenSettings,
  onGoMenu,
}: Props) {
  const { state, dishStats, setMemoryDrawer, openLightbox } = useApp()

  const [filterMode, setFilterMode] = useState<FilterMode>('all')
  const [filterDishId, setFilterDishId] = useState<string | null>(initialDishId ?? null)
  const [visibleCount, setVisibleCount] = useState<number>(JOURNAL_PAGE_SIZE)

  const pendingRestoreRef = useRef<{ scrollY: number; anchorMealId: string | null } | null>(null)
  const latestPosRef = useRef<{
    key: string | null
    filterMode: FilterMode
    visibleCount: number
  }>({ key: null, filterMode: 'all', visibleCount: JOURNAL_PAGE_SIZE })

  useEffect(() => {
    setFilterDishId(initialDishId ?? null)
  }, [initialDishId])

  const posKey = useMemo(
    () => (state ? journalPosKey(state, filterDishId) : null),
    [state?.id, state?.me.id, filterDishId],
  )

  latestPosRef.current = {
    key: posKey,
    filterMode,
    visibleCount,
  }

  useEffect(() => {
    if (!posKey) return
    const saved = readSavedJournalView(posKey)
    if (saved) {
      setFilterMode(saved.filterMode)
      setVisibleCount(saved.visibleCount)
      if (saved.scrollY > 0 || saved.anchorMealId) {
        pendingRestoreRef.current = { scrollY: saved.scrollY, anchorMealId: saved.anchorMealId }
      } else {
        pendingRestoreRef.current = null
      }
    } else {
      setFilterMode('all')
      setVisibleCount(JOURNAL_PAGE_SIZE)
      pendingRestoreRef.current = null
    }
  }, [posKey])

  const savePosition = useCallback((anchorMealId: string | null = null) => {
    const cur = latestPosRef.current
    if (!cur.key || typeof window === 'undefined') return
    writeSessionJson(cur.key, {
      filterMode: cur.filterMode,
      visibleCount: cur.visibleCount,
      scrollY: window.scrollY,
      anchorMealId,
      savedAt: Date.now(),
    } satisfies JournalViewSnapshot)
  }, [])

  useEffect(() => {
    if (!posKey || typeof window === 'undefined') return
    let timer: number | undefined
    const onScroll = () => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(() => savePosition(null), 150)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      if (timer !== undefined) window.clearTimeout(timer)
      window.removeEventListener('scroll', onScroll)
      savePosition(null)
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
    pendingRestoreRef.current = null
    if (typeof window === 'undefined') return
    let raf2 = 0
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        if (target.scrollY > 0) {
          window.scrollTo({ top: target.scrollY, behavior: 'auto' })
        }
        if (target.anchorMealId) {
          const cards = document.querySelectorAll<HTMLElement>('[data-meal-id]')
          for (const el of cards) {
            if (el.dataset.mealId === target.anchorMealId) {
              const rect = el.getBoundingClientRect()
              if (rect.bottom < 0 || rect.top > window.innerHeight) {
                el.scrollIntoView({ block: 'center', behavior: 'auto' })
              }
              break
            }
          }
        }
      })
    })
    return () => {
      window.cancelAnimationFrame(raf1)
      if (raf2) window.cancelAnimationFrame(raf2)
    }
  }, [state, posKey, visibleMeals.length])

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

  function handleClearDishFilter() {
    setFilterDishId(null)
    setFilterMode('all')
    setVisibleCount(JOURNAL_PAGE_SIZE)
    if (typeof window !== 'undefined' && window.location.pathname === '/journal' && window.location.search) {
      window.history.replaceState(null, '', '/journal')
    }
  }

  function handleOpenDishFromMeal(dishId: string, mealId: string) {
    savePosition(mealId)
    onOpenDish(dishId)
  }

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

        {/* 筛选条（所有计数基于完整历史，不受分页截断影响） */}
        {completedMealsDesc.length > 0 && (
          <div className="df-chip-row" style={{ alignItems: 'center' }}>
            {(
              [
                { key: 'all', label: '全部记录', count: filterCounts.all },
                { key: 'again', label: '下次还想吃', count: filterCounts.again },
                { key: 'photo', label: '有成品照片', count: filterCounts.photo },
              ] as const
            ).map(item => (
              <button
                key={item.key}
                type="button"
                className={`ux-journal-filter-chip ${filterMode === item.key ? 'active' : ''}`}
                onClick={() => handleSelectFilterMode(item.key)}
              >
                <span>{item.label}</span>
                <span className="ux-chip-count tabular">{item.count}</span>
              </button>
            ))}

            {filteredDishTitle && (
              <button
                type="button"
                className="ux-journal-dish-pill"
                onClick={handleClearDishFilter}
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
              当前仅展示「<strong>{filteredDishTitle}</strong>」本菜的实拍照片、热量快照与评价（完整历史共{' '}
              <strong className="tabular">{filterCounts.all}</strong> 次）。
            </span>
            <button
              type="button"
              className="btn btn-compact btn-secondary"
              onClick={handleClearDishFilter}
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
              当一顿饭点单、确认并完成后，会在这里沉淀成两人共同的餐桌记录。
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
                  {filteredDishTitle ? `看「${filteredDishTitle}」全部 ${filterCounts.all} 条` : '查看全部记录'}
                </button>
              )}
              {filteredDishTitle && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleClearDishFilter}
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
                      snapPhoto: snap?.photo ?? null,
                      livePhoto: live?.photo ?? null,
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
                  const menuAdjusted =
                    meal.requestedIds.length > 0 &&
                    (meal.requestedIds.some(id => !curSet.has(id)) ||
                      meal.dishIds.some(id => !reqSet.has(id)))

                  const myWrittenScoped = scopedMemories.some(m => m.by === state.me.id)
                  const hasAnySnapshotEnergy = meal.snapshots.some(dish => Boolean(dish.energy))
                  const displayEnergy = filterDishId
                    ? singleDishSnapshotEnergy(
                        meal,
                        filterDishId,
                        filteredDishTitle ?? snapshotDishTitle(meal, state, filterDishId),
                      )
                    : mealEnergy(meal, state.dishes)

                  return (
                    <article key={meal.id} data-meal-id={meal.id} className="paper-block">
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                          marginBottom: 12,
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div className="tabular" style={{ fontSize: 16, fontWeight: 600 }}>
                            {formatChinaDateLabel(meal.date)} · {meal.slot === 'lunch' ? '午餐' : '晚餐'}
                          </div>
                          <div style={{ fontSize: 13, color: 'var(--ink-secondary)', marginTop: 2 }}>
                            {filterDishId && dishEntries.length > 1
                              ? `${getMemberName(state, meal.by)}点单 · 同桌共 ${dishEntries.length} 道（本卡仅看此菜）`
                              : menuAdjusted
                                ? `${getMemberName(state, meal.by)}原点 ${meal.requestedIds.length} 道 · 上桌 ${dishEntries.length} 道`
                                : `${getMemberName(state, meal.by)}点单 · 共 ${dishEntries.length} 道菜`}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-compact btn-secondary"
                          onClick={() =>
                            setMemoryDrawer(
                              filterDishId
                                ? { mealId: meal.id, dishId: filterDishId }
                                : { mealId: meal.id },
                            )
                          }
                        >
                          {filterDishId
                            ? myWrittenScoped
                              ? '写 / 改这道评价'
                              : '写这道记忆'
                            : myWrittenScoped
                              ? '写 / 改评价'
                              : '写这顿记忆'}
                        </button>
                      </div>

                      {hasAnySnapshotEnergy && (
                        <EnergySummary
                          energy={displayEnergy}
                          servings={2}
                          compact
                          scopeLabel={filterDishId ? '仅此菜当时快照' : '整餐'}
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
                            ? entry.snapPhoto ?? entry.livePhoto
                            : null
                          return (
                            <div key={entry.id} className="df-journal-dish">
                              <div className="df-journal-dish-head">
                                <div className="ux-journal-dish-row">
                                  {fallbackSnapPhoto && (
                                    <div className="ux-journal-dish-thumb">
                                      <PhotoFrame
                                        photoId={fallbackSnapPhoto}
                                        alt={`${entry.title} 快照`}
                                        size="thumb"
                                        ratio="1x1"
                                        onZoom={(src, alt) => openLightbox(src, alt)}
                                      />
                                    </div>
                                  )}
                                  <div className="df-journal-dish-title-wrap">
                                    <button
                                      type="button"
                                      className={`df-journal-dish-title ${entry.live ? 'clickable' : ''}`}
                                      onClick={() => entry.live && handleOpenDishFromMeal(entry.id, meal.id)}
                                    >
                                      {entry.title}
                                    </button>
                                    <span className="df-journal-count tabular">
                                      {entry.orderIndex === 1 ? '第一次做' : `第 ${entry.orderIndex} 次做`}
                                    </span>
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  className="btn btn-compact btn-ghost"
                                  onClick={() => setMemoryDrawer({ mealId: meal.id, dishId: entry.id })}
                                >
                                  记这道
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
                {filteredDishTitle ? `「${filteredDishTitle}」` : '当前列表'}
                已展示 {visibleMeals.length} / {filteredMeals.length} 条记录
              </div>
              {remainingMeals > 0 && (
                <div className="ux-journal-more-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setVisibleCount(count => count + JOURNAL_PAGE_SIZE)}
                  >
                    再看 {nextBatchSize} 条（还有 {remainingMeals} 条）
                  </button>
                  {remainingMeals > nextBatchSize && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => setVisibleCount(filteredMeals.length)}
                    >
                      展开全部 {filteredMeals.length} 条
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
