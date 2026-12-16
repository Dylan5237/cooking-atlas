import { useEffect, useMemo, useRef, useState } from 'react'
import type { Dish } from '../../contract'
import { formatCountdown } from '../lib/date'
import { getFavoritesSet, isChef } from '../lib/domainView'
import { readStorageJson, writeStorageJson } from '../lib/storage'
import { useApp } from '../state/AppContext'
import '../styles/editorial.css'
import {
  EditorialDivider,
  EmptyMenuIllustration,
  LanlanSeal,
} from '../components/BrandMarks'
import { DishFallbackCard } from '../components/DishFallbackCard'
import { PhotoFrame } from '../components/PhotoFrame'
import {
  CameraIcon,
  CheckIcon,
  ChevronRightIcon,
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
  const [searchOpen, setSearchOpen] = useState(() => Boolean(initialQuery?.trim()))
  const [visibleLimit, setVisibleLimit] = useState(PAGE_BATCH)
  const [nowTick, setNowTick] = useState(() => Date.now())

  const searchInputRef = useRef<HTMLInputElement | null>(null)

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

  useEffect(() => {
    if (searchOpen) {
      const id = window.requestAnimationFrame(() => searchInputRef.current?.focus())
      return () => window.cancelAnimationFrame(id)
    }
  }, [searchOpen])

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
  const isPureEmpty = activeDishes.length === 0 && segment !== 'archived'
  const isEarlyMenu = activeDishes.length > 0 && activeDishes.length <= 3
  const showFullSearchBar =
    !isPureEmpty &&
    (!isEarlyMenu || searchOpen || Boolean(query.trim()) || archivedDishes.length > 0)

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
      setSearchOpen(false)
      onOpenWishes()
    }
  }

  const signatureCount = activeDishes.filter(d => d.signature).length
  const favoriteCount = activeDishes.filter(d => favSet.has(d.id)).length

  const segmentTabs: { key: FilterSegment; label: string; count?: number }[] = [
    { key: 'all', label: '全部', count: activeDishes.length },
    { key: 'signature', label: '招牌', count: signatureCount },
    { key: 'favorite', label: '收藏', count: favoriteCount },
    { key: 'recent', label: '最近上新' },
    { key: 'frequent', label: '常点' },
    ...(chef && archivedDishes.length > 0
      ? [{ key: 'archived' as const, label: '已归档', count: archivedDishes.length }]
      : []),
  ]

  const compactTabs: { key: FilterSegment; label: string; count?: number }[] = [
    { key: 'all', label: '全部', count: activeDishes.length },
    ...(signatureCount > 0 ? [{ key: 'signature' as const, label: '招牌', count: signatureCount }] : []),
    { key: 'favorite', label: '收藏', count: favoriteCount },
  ]

  function renderInviteStrip() {
    if (!(chef && state && state.members.length < 2 && state.invite)) return null
    return (
      <div className="menu-invite-strip">
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-primary)' }}>
            等待第二位入座 · 限时邀请码
          </div>
          <div className="tabular" style={{ fontSize: 12, color: 'var(--ink-secondary)', marginTop: 2 }}>
            邀请码{' '}
            <strong className="mono" style={{ fontSize: 14, color: 'var(--accent-ink)' }}>
              {state.invite.code}
            </strong>{' '}
            · {formatCountdown(state.invite.expiresAt, nowTick)}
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
    )
  }

  function renderViewToggle() {
    return (
      <div className="menu-view-toggle" role="group" aria-label="餐牌视图切换">
        <button
          type="button"
          className={`menu-view-btn ${viewMode === 'grid' ? 'active' : ''}`}
          aria-label="切换为画册视图"
          aria-pressed={viewMode === 'grid'}
          title="画册视图"
          onClick={() => setViewMode('grid')}
        >
          <GridIcon size={16} />
        </button>
        <button
          type="button"
          className={`menu-view-btn ${viewMode === 'list' ? 'active' : ''}`}
          aria-label="切换为目录视图"
          aria-pressed={viewMode === 'list'}
          title="目录视图"
          onClick={() => setViewMode('list')}
        >
          <ListIcon size={16} />
        </button>
      </div>
    )
  }

  function buildMetaBits(dish: Dish) {
    const stats = dishStats.get(dish.id)
    const bits: string[] = []
    if (dish.category) bits.push(dish.category)
    if (dish.minutes) bits.push(`${dish.minutes}分钟`)
    if (stats && stats.cookedCount > 0) bits.push(`做过${stats.cookedCount}次`)
    if (stats?.wantAgainActive) bits.push('下次还想吃')
    return bits
  }

  function renderGridCard(
    dish: Dish,
    options: { ratio?: '4x3' | '16x10'; editorialClass?: string } = {},
  ) {
    const { ratio = '4x3', editorialClass = '' } = options
    const selected = selectedSet.has(dish.id)
    const fav = favSet.has(dish.id)
    const metaBits = buildMetaBits(dish)

    return (
      <article
        key={dish.id}
        className={`dish-card ${editorialClass} ${dish.archived ? 'archived' : ''}`}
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
              ratio={ratio}
              cornerTag={dish.archived ? '已归档' : dish.signature ? '招牌' : null}
            />
          ) : (
            <DishFallbackCard dish={dish} ratio={ratio} />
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
                  style={{
                    color: 'var(--accent)',
                    marginRight: 4,
                    verticalAlign: '-2px',
                    display: 'inline-flex',
                  }}
                  aria-label="已收藏"
                >
                  <HeartIcon size={13} filled />
                </span>
              )}
              {dish.title}
            </h3>
            <div className="dish-card-sub tabular">
              {metaBits.join(' · ') || '点击看做法'}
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
        className={`dish-feature-card editorial-enter ${dish.archived ? 'archived' : ''}`}
      >
        <button
          type="button"
          className="dish-feature-media"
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
            <DishFallbackCard dish={dish} ratio="16x10" />
          )}
        </button>

        <div className="dish-feature-body">
          <div className="dish-feature-head">
            <button
              type="button"
              style={{ textAlign: 'left', flex: 1, minWidth: 0 }}
              onClick={() => onOpenDish(dish.id)}
            >
              <h2 className="dish-feature-title">
                {fav && (
                  <span style={{ color: 'var(--accent)', display: 'inline-flex' }} aria-label="已收藏">
                    <HeartIcon size={15} filled />
                  </span>
                )}
                <span>{dish.title}</span>
              </h2>
              <div className="dish-feature-meta tabular" style={{ marginTop: 4 }}>
                {metaBits.join(' · ') || '家常菜牌'}
              </div>
            </button>
          </div>

          {noteLine && <p className="dish-feature-note">{noteLine}</p>}

          <div className="dish-feature-actions">
            <button
              type="button"
              className="btn btn-ghost btn-compact"
              style={{ paddingLeft: 2 }}
              onClick={() => onOpenDish(dish.id)}
            >
              <span>看做法</span>
              <ChevronRightIcon size={15} />
            </button>

            {dish.archived ? (
              chef && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={isCommandBusy(`archive:${dish.id}`)}
                  onClick={() => void handleQuickRestore(dish)}
                >
                  恢复上架
                </button>
              )
            ) : (
              <button
                type="button"
                className={`btn btn-sm ${selected ? 'btn-olive' : 'btn-primary'}`}
                aria-pressed={selected}
                onClick={() => toggleTrayDish(dish.id)}
              >
                {selected ? <CheckIcon size={16} /> : <PlusIcon size={16} />}
                <span>{selected ? '已在今晚' : '点进今晚'}</span>
              </button>
            )}
          </div>
        </div>
      </article>
    )
  }

  return (
    <div>
      {/* 顶部餐厅门面招牌 */}
      <header className="page-topbar menu-masthead">
        <div className="topbar-row">
          <div className="menu-brand">
            <LanlanSeal name={state.name} size={30} />
            <div className="menu-brand-text">
              <h1 className="menu-brand-title">{state.name}</h1>
              <span className="topbar-hours">
                <span className={`hours-dot ${hasRestBanner ? 'closed' : ''}`} />
                <span>{state.hours}</span>
              </span>
            </div>
          </div>

          <div className="topbar-actions">
            {!isPureEmpty && !isEarlyMenu && activeDishes.length > 0 && (
              <button
                type="button"
                className="btn btn-compact btn-secondary"
                onClick={() => setAiRecommendOpen(true)}
              >
                <SparkleIcon size={15} />
                <span>配一桌</span>
              </button>
            )}
            {chef && !isPureEmpty && (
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

        {/* 检索槽 + 画册/目录切换（0 菜时不出现，1-3 菜时默认收进下方轻量条） */}
        {showFullSearchBar && (
          <div className="menu-search-row">
            <div className="menu-search-box">
              <span className="menu-search-icon">
                <SearchIcon size={15} />
              </span>
              <input
                ref={searchInputRef}
                type="search"
                aria-label="搜索菜名、食材或做菜心得"
                className={`menu-search-input ${query || isEarlyMenu ? 'has-value' : ''}`}
                placeholder="搜菜名、食材或笔记"
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Escape') {
                    if (query) setQuery('')
                    else if (isEarlyMenu) setSearchOpen(false)
                  }
                }}
              />
              {(query || (isEarlyMenu && searchOpen)) && (
                <button
                  type="button"
                  className="menu-search-clear"
                  aria-label={query ? '清除搜索' : '收起搜索'}
                  onClick={() => {
                    if (query) setQuery('')
                    else setSearchOpen(false)
                  }}
                >
                  <CloseIcon size={15} />
                </button>
              )}
            </div>

            {isEarlyMenu && (
              <button
                type="button"
                className="btn btn-compact btn-secondary"
                onClick={() => setAiRecommendOpen(true)}
              >
                <SparkleIcon size={14} />
                <span>配一桌</span>
              </button>
            )}

            {renderViewToggle()}
          </div>
        )}
      </header>

      {/* 非空态下：早期 1-3 道菜使用轻巧单行条，4+ 道菜使用完整分段和分类条 */}
      {state.dishes.length > 0 && !isPureEmpty && (
        isEarlyMenu && !showFullSearchBar ? (
          <div className="menu-compact-bar">
            <div className="menu-compact-tabs" role="tablist" aria-label="菜单分组">
              {compactTabs.map(tab => (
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

            <div className="menu-compact-tools">
              <button
                type="button"
                className="menu-tool-icon"
                aria-label="帮我配一桌"
                title="配一桌"
                onClick={() => setAiRecommendOpen(true)}
              >
                <SparkleIcon size={17} />
              </button>
              <button
                type="button"
                className="menu-tool-icon"
                aria-label="展开搜索"
                title="搜索菜单"
                onClick={() => setSearchOpen(true)}
              >
                <SearchIcon size={17} />
              </button>
              <button
                type="button"
                className="menu-tool-icon"
                aria-label={viewMode === 'grid' ? '切换为目录视图' : '切换为画册视图'}
                title={viewMode === 'grid' ? '目录视图' : '画册视图'}
                onClick={() => setViewMode(m => (m === 'grid' ? 'list' : 'grid'))}
              >
                {viewMode === 'grid' ? <ListIcon size={17} /> : <GridIcon size={17} />}
              </button>
            </div>
          </div>
        ) : (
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
              <div className="menu-cat-index" aria-label="菜品分类">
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
        )
      )}

      {/* 邀请条：有菜时放在菜单顶部，空态时放在开张餐牌页下方 */}
      {!isPureEmpty && chef && state.members.length < 2 && state.invite && (
        <div className="page-section" style={{ paddingBottom: 0 }}>
          {renderInviteStrip()}
        </div>
      )}

      {/* 菜品展示主体 */}
      <section className="page-section" style={{ paddingTop: isPureEmpty ? 16 : 12 }}>
        {isPureEmpty ? (
          /* 真实空菜单态：开张餐牌扉页 */
          <div className="editorial-enter">
            <div className="menu-empty-folio">
              <div className="menu-empty-frame" aria-hidden="true" />
              <div className="menu-empty-eyebrow">{archivedDishes.length ? '私人餐牌' : '今日开张 · 私人餐牌'}</div>

              <EmptyMenuIllustration role={chef ? 'chef' : 'taster'} />

              <h2 className="menu-empty-title">
                {archivedDishes.length ? '今天的餐牌还是空的' :
                  chef ? `${state.name}刚挂牌，写下第一道菜` : `${state.name}刚刚挂牌`}
              </h2>
              <p className="menu-empty-desc">
                {archivedDishes.length
                  ? chef ? '可以把以前做过的菜重新上架，也可以添一道新菜。' : '有想吃的菜，可以先告诉主厨。'
                  : chef
                  ? '先拍张照、写上菜名就能上架，用料和做法以后做饭时再慢慢补。'
                  : '主厨正在准备第一批拿手菜。今晚嘴馋什么，先去留个愿望吧。'}
              </p>

              <EditorialDivider compact />

              <div className="menu-empty-actions">
                {chef ? (
                  <>
                    {archivedDishes.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-block"
                        onClick={() => { setSegment('archived'); setQuery(''); setCategory('全部') }}
                      >
                        查看已归档的 {archivedDishes.length} 道菜
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary btn-block"
                      onClick={() => setDishEditor({ mode: 'create', initialTab: 'manual' })}
                    >
                      <CameraIcon size={17} />
                      <span>{archivedDishes.length ? '添一道新菜' : '拍下第一道菜'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-block"
                      onClick={() => setDishEditor({ mode: 'create', initialTab: 'ai' })}
                    >
                      <SparkleIcon size={16} />
                      <span>AI 整理已有菜谱</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary btn-block"
                    onClick={onOpenWishes}
                  >
                    <span>先许个今晚想吃的愿</span>
                  </button>
                )}
              </div>

              <div className="menu-empty-colophon tabular">
                <span>{state.hours}</span>
                {state.members.length > 0 && (
                  <span>在席：{state.members.map(m => m.name).join(' · ')}</span>
                )}
              </div>
            </div>

            {renderInviteStrip()}
          </div>
        ) : filteredDishes.length === 0 ? (
          /* 筛选或搜索空态 */
          <div className="paper-block" style={{ padding: '26px 18px', textAlign: 'center' }}>
            <p style={{ margin: '0 0 14px', color: 'var(--ink-secondary)' }}>
              {query.trim()
                ? `菜单里还没有搜到「${query.trim()}」`
                : '这个分组里还没有菜品'}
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
                    setSearchOpen(false)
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
          displayedDishes.length === 1 && !query.trim() && segment !== 'archived' ? (
            renderSingleFeatureCard(displayedDishes[0])
          ) : displayedDishes.length === 2 && !query.trim() && segment !== 'archived' ? (
            <div className="dish-editorial-duo editorial-enter">
              {displayedDishes.map(dish =>
                renderGridCard(dish, { ratio: '16x10', editorialClass: 'dish-editorial-card' }),
              )}
            </div>
          ) : displayedDishes.length === 3 && !query.trim() && segment !== 'archived' ? (
            <div className="dish-editorial-trio editorial-enter">
              {displayedDishes.map((dish, idx) =>
                renderGridCard(dish, {
                  ratio: idx === 0 ? '16x10' : '4x3',
                  editorialClass: idx === 0 ? 'dish-editorial-trio-lead' : '',
                }),
              )}
            </div>
          ) : (
            <div className="dish-grid">
              {displayedDishes.map(dish => renderGridCard(dish))}
            </div>
          )
        ) : (
          /* 单列目录视图（专为多道菜快速浏览点单设计） */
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

        {isEarlyMenu && !query.trim() && segment === 'all' && (
          <div className="menu-early-footer tabular">
            <span>共收录 {activeDishes.length} 道拿手菜</span>
            {chef ? (
              <button
                type="button"
                className="btn btn-compact btn-ghost"
                onClick={() => setDishEditor({ mode: 'create', initialTab: 'manual' })}
              >
                <PlusIcon size={14} />
                <span>再记一道</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-compact btn-ghost"
                onClick={onOpenWishes}
              >
                <span>去许愿池点新菜</span>
                <ChevronRightIcon size={14} />
              </button>
            )}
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
