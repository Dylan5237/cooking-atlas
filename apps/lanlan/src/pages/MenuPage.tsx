import { useEffect, useMemo, useState } from 'react'
import type { Dish } from '../../contract'
import { formatCountdown } from '../lib/date'
import { getFavoritesSet, isChef } from '../lib/domainView'
import { readStorageJson, writeStorageJson } from '../lib/storage'
import { useApp } from '../state/AppContext'
import { DishFallbackCard } from '../components/DishFallbackCard'
import { PhotoFrame } from '../components/PhotoFrame'
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  GridIcon,
  HeartIcon,
  ListIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SparkleIcon,
} from '../components/Icons'

type FilterSegment = 'all' | 'signature' | 'favorite' | 'recent' | 'frequent' | 'archived'
type ViewMode = 'grid' | 'list'

type Props = {
  initialSegment?: string | null
  initialQuery?: string | null
  onOpenDish: (id: string) => void
  onOpenSettings: () => void
  onOpenWishes: () => void
}

const VIEW_MODE_KEY = 'lanlan:menu:viewMode:v1'
const PAGE_BATCH = 40

export function MenuPage({
  initialSegment,
  initialQuery,
  onOpenDish,
  onOpenSettings,
  onOpenWishes,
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

  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    readStorageJson<ViewMode>(VIEW_MODE_KEY, 'grid'),
  )
  const [segment, setSegment] = useState<FilterSegment>(() => {
    if (
      initialSegment === 'signature' ||
      initialSegment === 'favorite' ||
      initialSegment === 'recent' ||
      initialSegment === 'frequent' ||
      initialSegment === 'archived'
    ) {
      return initialSegment
    }
    return 'all'
  })
  const [category, setCategory] = useState<string>('全部')
  const [query, setQuery] = useState(initialQuery ?? '')
  const [visibleLimit, setVisibleLimit] = useState(PAGE_BATCH)
  const [nowTick, setNowTick] = useState(() => Date.now())

  useEffect(() => {
    writeStorageJson(VIEW_MODE_KEY, viewMode)
  }, [viewMode])

  useEffect(() => {
    setVisibleLimit(PAGE_BATCH)
  }, [segment, category, query])

  useEffect(() => {
    if (!state?.invite) return
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [Boolean(state?.invite)])

  const chef = state ? isChef(state) : false
  const favSet = useMemo(() => (state ? getFavoritesSet(state) : new Set<string>()), [state])
  const selectedSet = useMemo(() => new Set(tray.dishIds), [tray.dishIds])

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

  // 当分类被筛选掉导致不存在时回退全部
  useEffect(() => {
    if (category !== '全部' && !categories.includes(category)) {
      setCategory('全部')
    }
  }, [categories, category])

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

  const filteredDishes = useMemo(() => {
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
        .filter(d => {
          const st = dishStats.get(d.id)
          return (st?.cookedCount ?? 0) > 0 || (st?.orderedCount ?? 0) > 0
        })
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

    const q = query.trim().toLowerCase()
    if (q) {
      list = list.filter(d => (dishNotesText.get(d.id) ?? '').includes(q))
    }
    return list
  }, [state, segment, activeDishes, archivedDishes, favSet, dishStats, category, query, dishNotesText])

  if (!state) return null

  const displayedDishes = filteredDishes.slice(0, visibleLimit)
  const hasMore = filteredDishes.length > visibleLimit
  const hasRestBanner = /休|停|关/.test(state.hours)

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
      setQuery('')
      onOpenWishes()
    }
  }

  const segmentTabs: { key: FilterSegment; label: string; count?: number }[] = [
    { key: 'all', label: '全部', count: activeDishes.length },
    { key: 'signature', label: '招牌', count: activeDishes.filter(d => d.signature).length },
    { key: 'favorite', label: '收藏', count: activeDishes.filter(d => favSet.has(d.id)).length },
    { key: 'recent', label: '最近上新' },
    { key: 'frequent', label: '常点' },
    ...(chef && archivedDishes.length > 0
      ? [{ key: 'archived' as const, label: '已归档', count: archivedDishes.length }]
      : []),
  ]

  return (
    <div>
      {/* 顶部招牌栏 */}
      <header className="page-topbar">
        <div className="topbar-row">
          <div className="topbar-brand">
            <h1 className="topbar-title">{state.name}</h1>
            <span className="topbar-hours">
              <span className={`hours-dot ${hasRestBanner ? 'closed' : ''}`} />
              <span>{state.hours}</span>
            </span>
          </div>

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
            {chef && (
              <button
                type="button"
                className="btn btn-compact btn-primary"
                onClick={() => setDishEditor({ mode: 'create', initialTab: 'manual' })}
              >
                <PlusIcon size={15} />
                <span>录菜</span>
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-label="小馆设置"
              onClick={onOpenSettings}
            >
              <SettingsIcon size={19} />
            </button>
          </div>
        </div>

        {/* 检索条 + 画册/目录切换 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            marginTop: 10,
          }}
        >
          <div style={{ position: 'relative', flex: 1 }}>
            <span
              style={{
                position: 'absolute',
                left: 11,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--ink-tertiary)',
                pointerEvents: 'none',
                display: 'inline-flex',
              }}
            >
              <SearchIcon size={16} />
            </span>
            <input
              type="search"
              aria-label="搜索菜名、食材或做菜心得"
              className="input input-inline"
              style={{ paddingLeft: 34, paddingRight: query ? 36 : 12 }}
              placeholder="搜菜名、食材（如排骨/豆腐）或笔记…"
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                aria-label="清除搜索"
                onClick={() => setQuery('')}
                style={{
                  position: 'absolute',
                  right: 2,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  width: 36,
                  height: 36,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--ink-tertiary)',
                }}
              >
                <CloseIcon size={15} />
              </button>
            )}
          </div>

          <button
            type="button"
            className="icon-btn"
            aria-label={viewMode === 'grid' ? '切换为高密度目录视图' : '切换为实拍画册视图'}
            title={viewMode === 'grid' ? '目录视图' : '画册视图'}
            style={{
              border: '1px solid var(--line-strong)',
              background: 'var(--bg-surface)',
            }}
            onClick={() => setViewMode(m => (m === 'grid' ? 'list' : 'grid'))}
          >
            {viewMode === 'grid' ? <ListIcon size={18} /> : <GridIcon size={18} />}
          </button>
        </div>
      </header>

      {/* 主厨新开店待邀请伙伴提示条 */}
      {chef && state.members.length < 2 && state.invite && (
        <div className="page-section" style={{ paddingBottom: 4 }}>
          <div className="notice notice-accent-bar">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontWeight: 600 }}>等待第二位入座 · 限时邀请码</div>
                <div className="tabular" style={{ fontSize: 12, color: 'var(--ink-secondary)', marginTop: 2 }}>
                  邀请码 <strong className="mono" style={{ fontSize: 14, color: 'var(--accent-ink)' }}>{state.invite.code}</strong> · {formatCountdown(state.invite.expiresAt, nowTick)}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-compact btn-secondary"
                onClick={() => void copyInviteText(state.invite!.code)}
              >
                <CopyIcon size={14} />
                <span>复制微信邀请</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 分段导航与分类条（空菜单时不堆无效筛选） */}
      {state.dishes.length > 0 && (
        <>
          <div className="tab-underline-bar" role="tablist" aria-label="菜单分组">
            {segmentTabs.map(tab => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={segment === tab.key}
                className={`tab-underline-item ${segment === tab.key ? 'active' : ''}`}
                onClick={() => setSegment(tab.key)}
              >
                <span>{tab.label}</span>
                {tab.count !== undefined && <span className="tab-count">{tab.count}</span>}
              </button>
            ))}
          </div>

          {segment !== 'archived' && categories.length > 2 && (
            <div className="cat-strip" aria-label="菜品分类">
              {categories.map(cat => (
                <button
                  key={cat}
                  type="button"
                  className={`cat-chip ${category === cat ? 'active' : ''}`}
                  onClick={() => setCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {/* 菜品展示主体 */}
      <section className="page-section" style={{ paddingTop: 12 }}>
        {activeDishes.length === 0 && segment !== 'archived' ? (
          /* 真实空菜单态（零假菜） */
          <div
            className="paper-block"
            style={{
              padding: '32px 20px',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <div
              style={{
                width: 68,
                height: 48,
                borderRadius: 'var(--radius-media)',
                border: '1px solid var(--line-strong)',
                background: 'var(--bg-card-fallback)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontFamily: 'var(--font-serif)',
                fontSize: 16,
                color: 'var(--ink-secondary)',
              }}
            >
              餐牌
            </div>
            <h2 className="serif" style={{ margin: 0, fontSize: 20 }}>
              {chef ? '兰兰餐厅刚挂牌，来写第一道菜' : `${state.name}刚挂牌开张`}
            </h2>
            <p
              style={{
                margin: 0,
                maxWidth: 320,
                fontSize: 14,
                color: 'var(--ink-secondary)',
              }}
            >
              {chef
                ? '不塞任何预设假菜。只需填个菜名（建议顺手拍张照），就能点单开火。'
                : '主厨正在准备第一批私房菜牌，你可以先去许个今晚最想吃的愿。'}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center', marginTop: 6 }}>
              {chef ? (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setDishEditor({ mode: 'create', initialTab: 'manual' })}
                  >
                    <PlusIcon size={16} />
                    <span>拍下第一道菜上架</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setDishEditor({ mode: 'create', initialTab: 'ai' })}
                  >
                    <SparkleIcon size={16} />
                    <span>AI 整理已有菜谱</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={onOpenWishes}
                >
                  <span>先许个今晚想吃的愿</span>
                </button>
              )}
            </div>
          </div>
        ) : filteredDishes.length === 0 ? (
          /* 筛选或搜索空态 */
          <div className="paper-block" style={{ padding: '26px 18px', textAlign: 'center' }}>
            <p style={{ margin: '0 0 14px', color: 'var(--ink-secondary)' }}>
              {query.trim()
                ? `菜单里还没有搜到「${query.trim()}」`
                : '当前分组里还没有菜品'}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center' }}>
              {(category !== '全部' || segment !== 'all' || query.trim()) && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setCategory('全部')
                    setSegment('all')
                    setQuery('')
                  }}
                >
                  看全部菜单
                </button>
              )}
              {query.trim() && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={isCommandBusy(`wish:${query.trim()}`)}
                  onClick={() => void handleQuickWishFromSearch(query)}
                >
                  把「{query.trim().slice(0, 12)}」记进许愿池
                </button>
              )}
            </div>
          </div>
        ) : viewMode === 'grid' ? (
          /* 双列/三列实拍画册 */
          <div className="dish-grid">
            {displayedDishes.map(dish => {
              const selected = selectedSet.has(dish.id)
              const stats = dishStats.get(dish.id)
              const fav = favSet.has(dish.id)
              const metaBits: string[] = []
              if (dish.minutes) metaBits.push(`${dish.minutes}分钟`)
              if (stats && stats.cookedCount > 0) metaBits.push(`做过${stats.cookedCount}次`)
              else if (dish.category) metaBits.push(dish.category)
              if (stats?.wantAgainActive) metaBits.push('下次还想吃')

              return (
                <article
                  key={dish.id}
                  className={`dish-card ${dish.archived ? 'archived' : ''}`}
                >
                  <button
                    type="button"
                    className="dish-card-thumb"
                    onClick={() => onOpenDish(dish.id)}
                  >
                    {dish.photo ? (
                      <PhotoFrame
                        photoId={dish.photo}
                        alt={dish.title}
                        ratio="4x3"
                        cornerTag={dish.archived ? '已归档' : dish.signature ? '招牌' : null}
                      />
                    ) : (
                      <DishFallbackCard dish={dish} ratio="4x3" />
                    )}
                  </button>

                  <div className="dish-card-meta">
                    <button
                      type="button"
                      className="dish-card-info"
                      style={{ textAlign: 'left', minHeight: 40 }}
                      onClick={() => onOpenDish(dish.id)}
                    >
                      <h3 className="dish-card-title">
                        {fav && (
                          <span
                            style={{ color: 'var(--accent)', marginRight: 4, verticalAlign: '-2px', display: 'inline-flex' }}
                            aria-label="已收藏"
                          >
                            <HeartIcon size={13} filled />
                          </span>
                        )}
                        {dish.title}
                      </h3>
                      <div className="dish-card-sub tabular">
                        {metaBits.join(' · ') || '点击看详情'}
                      </div>
                    </button>

                    {dish.archived ? (
                      chef && (
                        <button
                          type="button"
                          className="btn btn-compact btn-secondary"
                          disabled={isCommandBusy(`archive:${dish.id}`)}
                          onClick={() => void handleQuickRestore(dish)}
                        >
                          恢复
                        </button>
                      )
                    ) : (
                      <button
                        type="button"
                        className={`order-pill-btn ${selected ? 'selected' : ''}`}
                        aria-label={selected ? `从今晚点单移出 ${dish.title}` : `把 ${dish.title} 点进今晚`}
                        aria-pressed={selected}
                        onClick={() => toggleTrayDish(dish.id)}
                      >
                        {selected ? <CheckIcon size={17} /> : <PlusIcon size={17} />}
                      </button>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        ) : (
          /* 高密度单列目录视图（专为 100+ 菜快速点单设计） */
          <div className="dish-list">
            {displayedDishes.map(dish => {
              const selected = selectedSet.has(dish.id)
              const stats = dishStats.get(dish.id)
              const fav = favSet.has(dish.id)
              const subParts = [
                dish.category || '家常',
                dish.minutes ? `${dish.minutes}分钟` : null,
                stats && stats.cookedCount > 0 ? `做过${stats.cookedCount}次` : null,
                stats?.wantAgainActive ? '下次还想吃' : null,
                dish.signature ? '招牌' : null,
              ].filter(Boolean)

              return (
                <div key={dish.id} className="dish-list-row">
                  <button
                    type="button"
                    onClick={() => onOpenDish(dish.id)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 12,
                      flex: 1,
                      minWidth: 0,
                      textAlign: 'left',
                    }}
                  >
                    <div className="dish-list-thumb">
                      {dish.photo ? (
                        <PhotoFrame photoId={dish.photo} alt={dish.title} size="thumb" ratio="1x1" />
                      ) : (
                        <DishFallbackCard dish={dish} ratio="1x1" />
                      )}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 15,
                          fontWeight: 600,
                          color: 'var(--ink-primary)',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5,
                        }}
                      >
                        {fav && (
                          <span style={{ color: 'var(--accent)', display: 'inline-flex' }}>
                            <HeartIcon size={13} filled />
                          </span>
                        )}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {dish.title}
                        </span>
                      </div>
                      <div
                        className="tabular"
                        style={{
                          fontSize: 12,
                          color: 'var(--ink-tertiary)',
                          marginTop: 2,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {subParts.join(' · ')}
                      </div>
                    </div>
                  </button>

                  {dish.archived ? (
                    chef && (
                      <button
                        type="button"
                        className="btn btn-compact btn-secondary"
                        disabled={isCommandBusy(`archive:${dish.id}`)}
                        onClick={() => void handleQuickRestore(dish)}
                      >
                        恢复
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      className={`order-pill-btn ${selected ? 'selected' : ''}`}
                      aria-label={selected ? `移出 ${dish.title}` : `点选 ${dish.title}`}
                      aria-pressed={selected}
                      onClick={() => toggleTrayDish(dish.id)}
                    >
                      {selected ? <CheckIcon size={17} /> : <PlusIcon size={17} />}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {hasMore && (
          <div style={{ marginTop: 18, textAlign: 'center' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setVisibleLimit(v => v + PAGE_BATCH)}
            >
              继续展开更多（剩余 {filteredDishes.length - visibleLimit} 道）
            </button>
          </div>
        )}
      </section>
    </div>
  )
}
