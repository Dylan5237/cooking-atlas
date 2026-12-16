import { mealEnergy } from '../../shared/energy'
import { EnergySummary } from '../components/EnergySummary'
import { useEffect, useMemo, useState } from 'react'
import { formatChinaDateLabel, formatMonthHeading } from '../lib/date'
import { getMemberName } from '../lib/domainView'
import { useApp } from '../state/AppContext'
import '../styles/dinner-flow.css'
import { MemberAvatar } from '../components/MemberAvatar'
import { PhotoFrame } from '../components/PhotoFrame'
import { ChevronRightIcon, SettingsIcon } from '../components/Icons'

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

  const [filterMode, setFilterMode] = useState<'all' | 'again' | 'photo'>('all')
  const [filterDishId, setFilterDishId] = useState<string | null>(initialDishId ?? null)

  useEffect(() => {
    setFilterDishId(initialDishId ?? null)
  }, [initialDishId])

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

  const filteredMeals = useMemo(() => {
    return completedMealsDesc.filter(meal => {
      if (filterDishId) {
        const hasDish =
          meal.dishIds.includes(filterDishId) || meal.snapshots.some(s => s.id === filterDishId)
        if (!hasDish) return false
      }
      if (filterMode === 'again') {
        return meal.memories.some(m => m.again)
      }
      if (filterMode === 'photo') {
        return meal.memories.some(m => Boolean(m.photo))
      }
      return true
    })
  }, [completedMealsDesc, filterDishId, filterMode])

  const groupedByMonth = useMemo(() => {
    const groups: { monthKey: string; label: string; meals: typeof filteredMeals }[] = []
    for (const meal of filteredMeals) {
      const monthKey = meal.date.slice(0, 7)
      const last = groups[groups.length - 1]
      if (last && last.monthKey === monthKey) {
        last.meals.push(meal)
      } else {
        groups.push({ monthKey, label: formatMonthHeading(meal.date), meals: [meal] })
      }
    }
    return groups
  }, [filteredMeals])

  if (!state) return null

  const activeDishCount = state.dishes.filter(d => !d.archived).length
  const unlockedCount = state.wishes.filter(w => Boolean(w.dishId)).length
  const filteredDishTitle = filterDishId
    ? state.dishes.find(d => d.id === filterDishId)?.title ?? '指定菜品'
    : null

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
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 40, flexShrink: 0 }}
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

        {/* 筛选条 */}
        {completedMealsDesc.length > 0 && (
          <div className="df-chip-row" style={{ alignItems: 'center' }}>
            {(
              [
                { key: 'all', label: '全部记录' },
                { key: 'again', label: '下次还想吃' },
                { key: 'photo', label: '有成品照片' },
              ] as const
            ).map(item => (
              <button
                key={item.key}
                type="button"
                className={`cat-chip ${filterMode === item.key ? 'active' : ''}`}
                style={{ border: '1px solid var(--line-hairline)' }}
                onClick={() => setFilterMode(item.key)}
              >
                {item.label}
              </button>
            ))}

            {filteredDishTitle && (
              <button
                type="button"
                className="tag tag-accent"
                style={{ minHeight: 34, padding: '0 10px' }}
                onClick={() => setFilterDishId(null)}
              >
                仅看：{filteredDishTitle} ×
              </button>
            )}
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
              当前筛选下还没有对应的用餐记录
            </p>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setFilterMode('all')
                setFilterDishId(null)
              }}
            >
              查看全部日记
            </button>
          </div>
        ) : (
          groupedByMonth.map(group => (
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
                const dishEntries = (meal.dishIds.length > 0 ? meal.dishIds : meal.snapshots.map(s => s.id)).map(
                  id => {
                    const live = state.dishes.find(d => d.id === id)
                    const snap = meal.snapshots.find(s => s.id === id)
                    return {
                      id,
                      title: live?.title ?? snap?.title ?? '已记录菜品',
                      live: Boolean(live),
                      orderIndex: dishMealOrderMap.get(`${meal.id}:${id}`) ?? 1,
                      memories: meal.memories.filter(m => m.dishId === id),
                    }
                  },
                )

                const mealPhotos = meal.memories
                  .filter(m => Boolean(m.photo))
                  .map(m => ({
                    photoId: m.photo!,
                    label: dishEntries.find(d => d.id === m.dishId)?.title ?? '餐桌实拍',
                  }))

                const reqSet = new Set(meal.requestedIds)
                const curSet = new Set(meal.dishIds)
                const menuAdjusted =
                  meal.requestedIds.length > 0 &&
                  (meal.requestedIds.some(id => !curSet.has(id)) ||
                    meal.dishIds.some(id => !reqSet.has(id)))

                const myWrittenAny = meal.memories.some(m => m.by === state.me.id)

                return (
                  <article key={meal.id} className="paper-block">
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
                          {menuAdjusted
                            ? `${getMemberName(state, meal.by)}原点 ${meal.requestedIds.length} 道 · 上桌 ${dishEntries.length} 道`
                            : `${getMemberName(state, meal.by)}点单 · 共 ${dishEntries.length} 道菜`}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-compact btn-secondary"
                        onClick={() => setMemoryDrawer({ mealId: meal.id })}
                      >
                        {myWrittenAny ? '写 / 改评价' : '写这顿记忆'}
                      </button>
                    </div>

                    {meal.snapshots.some(dish => dish.energy) && (
                      <EnergySummary energy={mealEnergy(meal, state.dishes)} servings={2} compact />
                    )}
                    {/* 照片拼图 */}
                    {mealPhotos.length > 0 && (
                      <div
                        className={`df-journal-gallery ${mealPhotos.length === 1 ? 'single' : 'multi'}`}
                      >
                        {mealPhotos.slice(0, 4).map((pic, idx) => (
                          <PhotoFrame
                            key={`${pic.photoId}-${idx}`}
                            photoId={pic.photoId}
                            alt={pic.label}
                            ratio={mealPhotos.length === 1 ? '16x10' : '4x3'}
                            onZoom={(src, alt) => openLightbox(src, alt)}
                          />
                        ))}
                      </div>
                    )}

                    {/* 当晚菜品与双人餐后记事（细线竖排，去卡片套娃） */}
                    <div className="df-stack-sm">
                      {dishEntries.map(entry => {
                        if (filterDishId && entry.id !== filterDishId) return null
                        return (
                          <div key={entry.id} className="df-journal-dish">
                            <div className="df-journal-dish-head">
                              <div className="df-journal-dish-title-wrap">
                                <button
                                  type="button"
                                  className={`df-journal-dish-title ${entry.live ? 'clickable' : ''}`}
                                  onClick={() => entry.live && onOpenDish(entry.id)}
                                >
                                  {entry.title}
                                </button>
                                <span className="df-journal-count tabular">
                                  {entry.orderIndex === 1 ? '第一次做' : `第 ${entry.orderIndex} 次做`}
                                </span>
                              </div>

                              <button
                                type="button"
                                className="btn btn-compact btn-ghost"
                                onClick={() => setMemoryDrawer({ mealId: meal.id, dishId: entry.id })}
                              >
                                记这道
                              </button>
                            </div>

                            {entry.memories.length > 0 && (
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
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </article>
                )
              })}
            </div>
          ))
        )}
      </section>
    </div>
  )
}
