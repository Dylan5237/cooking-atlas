import { PicnicButton } from '../components/PicnicUI'
import propGarlicUrl from '../assets/picnic/prop-garlic.webp'
import propScallionUrl from '../assets/picnic/prop-scallion.webp'
import stickerPotUrl from '../assets/picnic/sticker-pot.webp'
import { useEdgeSwipeBack } from '../lib/ionicGestures'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { dishEnergy } from '../../shared/energy'
import { formatShortChinaDate } from '../lib/date'
import {
  computeSafeViewportBounds,
  computeServingsRevealScrollDelta,
  type ViewportRect,
} from '../lib/servingsViewport'
import {
  buildDishDetailMeta,
  DETAIL_HISTORY_INITIAL,
  DETAIL_HISTORY_STEP,
  findLatestChefNote,
  isLightRecordedDish,
  sliceDishHistory,
} from '../lib/dishDetailHelpers'
import {
  formatApproxKcal,
  formatIngredientAmount,
  formatKcal,
  formatRatingText,
  getFavoritesSet,
  getMemberName,
  inspectIngredientEnergy,
  isChef,
  isDishUsedInActiveMeal,
} from '../lib/domainView'
import { useApp } from '../state/AppContext'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { DishFallbackCard } from '../components/DishFallbackCard'
import { EnergySummary } from '../components/EnergySummary'
import { PhotoFrame } from '../components/PhotoFrame'
import '../styles/energy.css'
import '../styles/menu-ux.css'
import {
  ArchiveIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EditIcon,
  HeartIcon,
  PlusIcon,
} from '../components/Icons'

type Props = {
  dishId: string
  onBack: () => void
  onOpenJournalForDish: (dishId: string) => void
  onOpenTonight: () => void
}

function isActiveViewportOverlay(el: Element, viewportWidth: number): boolean {
  const style = window.getComputedStyle(el)
  if (style.display === 'none' || style.visibility === 'hidden') return false
  if (style.position === 'fixed' || style.position === 'sticky') return true
  if (style.position !== '') return false
  return viewportWidth < 960
}

function measurePrimaryEnergyBottom(container: HTMLElement | null): number | null {
  if (!container) return null
  const card = container.querySelector<HTMLElement>('.energy-card') ?? container
  const cardRect = card.getBoundingClientRect()
  if (cardRect.height <= 0) return null

  const details = card.querySelector<HTMLElement>('.energy-details')
  if (details && details.previousElementSibling) {
    const prevRect = details.previousElementSibling.getBoundingClientRect()
    if (prevRect.height > 0) {
      const paddingBottom = Number.parseFloat(window.getComputedStyle(card).paddingBottom) || 12
      return Math.min(cardRect.bottom, prevRect.bottom + paddingBottom)
    }
  }

  return cardRect.bottom
}

function formatChinaYmd(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const map: Record<string, string> = {}
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value
  }
  return map.year && map.month && map.day ? `${map.year}-${map.month}-${map.day}` : ''
}

export function DishDetailPage({
  dishId,
  onBack,
  onOpenJournalForDish,
  onOpenTonight,
}: Props) {
  const {
    state,
    dishStats,
    tray,
    toggleTrayDish,
    setDishEditor,
    executeCommand,
    isCommandBusy,
    openLightbox,
  } = useApp()

  const dish = state?.dishes.find(d => d.id === dishId) ?? null
  const [servings, setServings] = useState<number>(() => dish?.servings ?? 2)
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false)
  const [historyVisible, setHistoryVisible] = useState(DETAIL_HISTORY_INITIAL)
  const [servingsAdjustSeq, setServingsAdjustSeq] = useState(0)

  const pageRef = useRef<HTMLDivElement>(null)
  const servingsHeadRef = useRef<HTMLDivElement>(null)
  const servingsNoteRef = useRef<HTMLElement | null>(null)
  const energySummaryRef = useRef<HTMLDivElement>(null)
  const pendingServingsRevealRef = useRef(false)

  useEffect(() => {
    pendingServingsRevealRef.current = false
    setServings(dish?.servings ?? 2)
    setArchiveConfirmOpen(false)
    setHistoryVisible(DETAIL_HISTORY_INITIAL)
  }, [dish?.id, dish?.servings])

  const pantryLowerSet = useMemo(
    () => new Set((state?.pantry ?? []).map(p => p.trim().toLowerCase())),
    [state?.pantry],
  )
  const activeDishIds = useMemo(
    () => new Set((state?.dishes ?? []).filter(d => !d.archived).map(d => d.id)),
    [state?.dishes],
  )

  useLayoutEffect(() => {
    if (servingsAdjustSeq === 0 || !pendingServingsRevealRef.current) return
    pendingServingsRevealRef.current = false

    if (typeof window === 'undefined' || !servingsHeadRef.current) return
    const headRect = servingsHeadRef.current.getBoundingClientRect()
    if (headRect.height <= 0) return

    const noteRect = servingsNoteRef.current?.getBoundingClientRect() ?? null
    const energyBottom = measurePrimaryEnergyBottom(energySummaryRef.current)
    const targetBottom = Math.max(
      headRect.bottom,
      noteRect && noteRect.height > 0 ? noteRect.bottom : -Infinity,
      energyBottom ?? -Infinity,
    )

    const pageRoot = pageRef.current
    const shellRoot = pageRoot?.closest('.app-shell') ?? document
    const topObstacles: ViewportRect[] = [
      pageRoot?.querySelector('.page-topbar'),
      shellRoot.querySelector('.sync-banner'),
    ]
      .filter((el): el is Element => el != null && isActiveViewportOverlay(el, window.innerWidth))
      .map(el => el.getBoundingClientRect())

    const bottomObstacles: ViewportRect[] = [
      pageRoot?.querySelector('.dish-detail-dock'),
      shellRoot.querySelector('.bottom-nav'),
      shellRoot.querySelector('.floating-tray'),
    ]
      .filter((el): el is Element => el != null && isActiveViewportOverlay(el, window.innerWidth))
      .map(el => el.getBoundingClientRect())

    const { safeTop, safeBottom } = computeSafeViewportBounds(
      window.innerHeight,
      topObstacles,
      bottomObstacles,
    )
    const delta = computeServingsRevealScrollDelta({
      stepperTop: headRect.top,
      targetBottom,
      safeTop,
      safeBottom,
    })
    if (delta === 0) return

    const currentScrollY = window.scrollY ?? 0
    let nextScrollY = Math.max(0, currentScrollY + delta)
    const scrollHeight = document.documentElement?.scrollHeight ?? 0
    if (scrollHeight > window.innerHeight) {
      nextScrollY = Math.min(nextScrollY, scrollHeight - window.innerHeight)
    }
    if (Math.abs(nextScrollY - currentScrollY) < 1) return

    window.scrollTo({ top: nextScrollY, behavior: 'auto' })
  }, [servingsAdjustSeq])

  if (!state) return null

  if (!dish) {
    return (
      <section className="page-section">
        <PicnicButton variant="ghost" onClick={onBack}>
          <ChevronLeftIcon size={18} />
          <span>返回菜单</span>
        </PicnicButton>
        <div className="paper-block" style={{ marginTop: 12, textAlign: 'center', padding: 28 }}>
          <p style={{ margin: '0 0 14px', color: 'var(--ink-secondary)' }}>这道菜暂时找不到了</p>
          <PicnicButton variant="primary" onClick={onBack}>
            回到菜单图鉴
          </PicnicButton>
        </div>
      </section>
    )
  }

  const chef = isChef(state)
  const favSet = getFavoritesSet(state)
  const isFav = favSet.has(dish.id)
  const isSelected = tray.dishIds.includes(dish.id)
  const trayCount = tray.dishIds.filter(id => activeDishIds.has(id)).length
  const slotLabel = tray.slot === 'lunch' ? '午餐' : '晚餐'
  const stats = dishStats.get(dish.id)
  const usedInActiveMeal = isDishUsedInActiveMeal(state, dish.id)
  const archiveBusy = isCommandBusy(`archive:${dish.id}`)
  const favBusy = isCommandBusy(`fav:${dish.id}`)

  async function handleToggleFav() {
    if (!dish || dish.archived) return
    await executeCommand(
      { type: 'favorite', dishId: dish.id, on: !isFav },
      {
        lockKey: `fav:${dish.id}`,
        successText: !isFav ? `已收藏「${dish.title}」` : `已取消收藏「${dish.title}」`,
      },
    )
  }

  async function handleArchiveToggle() {
    if (!dish) return
    const nextArchived = !dish.archived
    const res = await executeCommand(
      {
        type: 'archiveDish',
        id: dish.id,
        version: dish.version,
        archived: nextArchived,
      },
      {
        lockKey: `archive:${dish.id}`,
        successText: nextArchived ? `已归档「${dish.title}」` : `已恢复「${dish.title}」上架`,
      },
    )
    if (res.ok) setArchiveConfirmOpen(false)
  }

  const hasManualKcal = typeof dish.manualKcal === 'number' && Number.isFinite(dish.manualKcal)
  const maxServings = Math.max(20, dish.servings)

  function handleAdjustServings(nextServings: number) {
    const clamped = Math.max(1, Math.min(maxServings, nextServings))
    if (clamped === servings) return
    pendingServingsRevealRef.current = true
    setServings(clamped)
    setServingsAdjustSeq(seq => seq + 1)
  }
  const rawEnergy = dishEnergy(dish, servings)
  const displayEnergy =
    dish.ingredients.length === 0 && !hasManualKcal
      ? { kcal: null, missing: [] as string[], source: 'unknown' as const }
      : rawEnergy

  const metaItems = buildDishDetailMeta(dish, stats)
  const createdChinaDate = formatChinaYmd(dish.createdAt)
  const detailMetaItems = metaItems.map(item => (item === '已上架 · 还没做过' ? '还没做过' : item))
  if (!dish.category.trim()) {
    detailMetaItems.unshift('未分类')
  }
  if (createdChinaDate) {
    const neverCookedIdx = detailMetaItems.indexOf('还没做过')
    const listedLabel = `上架 ${createdChinaDate}`
    if (neverCookedIdx >= 0) {
      detailMetaItems.splice(neverCookedIdx, 0, listedLabel)
    } else {
      detailMetaItems.push(listedLabel)
    }
  }
  const lightRecorded = isLightRecordedDish(dish)
  const chefNoteInfo = findLatestChefNote(state, stats)
  const historySlice = sliceDishHistory(stats?.history ?? [], historyVisible)

  useEdgeSwipeBack(pageRef, true, onBack)

  return (
    <div ref={pageRef} className="dish-detail-page">
      <header className="page-topbar">
        <div className="topbar-row">
          <PicnicButton
            variant="ghost"
            style={{ paddingLeft: 2 }}
            onClick={onBack}
          >
            <ChevronLeftIcon size={19} />
            <span className="recipe-back-label">返回菜单</span>
          </PicnicButton>

          <span className="topbar-title" style={{ flex: 1, textAlign: 'center' }}>
            {dish.title}
          </span>

          <div className="topbar-actions">
            {!dish.archived && (
              <button
                type="button"
                className={`icon-btn ${isFav ? 'active' : ''}`}
                aria-label={isFav ? '取消收藏' : '收藏这道菜'}
                aria-pressed={isFav}
                disabled={favBusy}
                onClick={() => void handleToggleFav()}
              >
                <HeartIcon size={20} filled={isFav} />
              </button>
            )}
            {chef && (
              <PicnicButton
                size="sm"
                onClick={() => setDishEditor({ mode: 'edit', dishId: dish.id })}
              >
                <EditIcon size={15} />
                <span className="recipe-edit-label">编辑</span>
              </PicnicButton>
            )}
          </div>
        </div>
      </header>

      <section className="page-section" style={{ paddingTop: 8 }}>
        <div className="ll-notebook-sheet has-spine-rings">
          <div className="ll-notebook-spine-rings" aria-hidden="true">
            {Array.from({ length: 9 }).map((_, idx) => (
              <span key={idx} className="ll-notebook-spine-ring" />
            ))}
          </div>
          <div className="ll-notebook-tabs" aria-hidden="true">
            <span className="ll-notebook-tab is-red" />
            <span className="ll-notebook-tab is-butter" />
            <span className="ll-notebook-tab is-forest" />
          </div>

          {/* 头图或私厨手写餐牌卡（竖照完整可见，2.png 右侧底角萌物） */}
          <div style={{ position: 'relative' }}>
            {dish.photo ? (
              <PhotoFrame
                photoId={dish.photo}
                alt={dish.title}
                ratio="16x10"
                className="dish-hero-photo"
                priority
                cornerTag={dish.archived ? '已归档' : dish.signature ? '招牌' : null}
                onZoom={(src, alt) => openLightbox(src, alt)}
              />
            ) : (
              <DishFallbackCard dish={dish} ratio="16x10" />
            )}
            <img
              src={propGarlicUrl}
              alt=""
              aria-hidden="true"
              className="ll-corner-prop"
              style={{ position: 'absolute', left: -8, bottom: -10, width: 34, height: 34, zIndex: 3 }}
            />
            <img
              src={propScallionUrl}
              alt=""
              aria-hidden="true"
              className="ll-corner-prop"
              style={{ position: 'absolute', right: -8, bottom: -10, width: 36, height: 36, zIndex: 3 }}
            />
          </div>

          {/* 标题与元信息 */}
          <div style={{ marginTop: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <h1 className="serif" style={{ margin: 0, fontSize: 23, lineHeight: 1.25, minWidth: 0, overflowWrap: 'anywhere', flex: '1 1 160px' }}>
                {dish.title}
              </h1>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <span className="tag tabular">{servings} 人份</span>
                {stats?.wantAgainActive && (
                  <span className="tag tag-accent">下次还想吃</span>
                )}
              </div>
            </div>
          <div className="dish-meta-wrap">
            <ul className="dish-meta-list tabular" aria-label="菜品信息">
              {detailMetaItems.map((item, idx) => (
                <li key={`${idx}-${item}`} className="dish-meta-item">
                  {item}
                </li>
              ))}
            </ul>
          </div>
          {dish.description && (
            <p style={{ margin: '10px 0 0', fontSize: 15, color: 'var(--ink-primary)', lineHeight: 1.65 }}>
              {dish.description}
            </p>
          )}
        </div>

        {/* 菜品详情唯一点单操作条：手机端吸底占位（与全局托盘互斥），桌面端回文档流 */}
        {!dish.archived && (
          <div
            className={`dish-detail-dock ${trayCount > 0 ? 'has-tray' : ''}`}
            role="region"
            aria-label="当前菜品点单操作"
          >
            <div className="dish-detail-dock-inner">
              <PicnicButton
                variant={isSelected ? 'olive' : trayCount > 0 ? 'default' : 'primary'}
                className="dish-detail-order-primary"
                aria-pressed={isSelected}
                aria-label={isSelected ? `已选「${dish.title}」，点击移出待点单` : `将「${dish.title}」加入待点单`}
                onClick={() => toggleTrayDish(dish.id)}
              >
                {isSelected ? <CheckIcon size={17} /> : <PlusIcon size={17} />}
                <span>
                  {isSelected
                    ? '已选 · 移出'
                    : trayCount > 0
                      ? '加入待点'
                      : '点进今晚菜单'}
                </span>
              </PicnicButton>
              {trayCount > 0 && (
                <>
                  <PicnicButton
                    variant="primary"
                    className="dish-detail-order-checkout tabular"
                    aria-label={`去点单，待点单已选 ${trayCount} 道（${slotLabel}）`}
                    onClick={onOpenTonight}
                  >
                    <span>去点单 · {trayCount} 道</span>
                    <ChevronRightIcon size={15} />
                  </PicnicButton>
                  <span className="dish-detail-desktop-tray-note tabular">
                    待点餐牌已选 {trayCount} 道（{slotLabel}）
                  </span>
                </>
              )}
            </div>
          </div>
        )}

        {/* 主厨最新下厨手记（标注实际日期与是否来自最近一次下厨） */}
        {chefNoteInfo && (
          <div className="notice notice-accent-bar" style={{ marginTop: 16 }}>
            <div className="dish-chef-note-title tabular">
              {chefNoteInfo.isFromLatestCook
                ? `主厨手记 · ${chefNoteInfo.mealDate}（第 ${chefNoteInfo.orderIndex} 次）`
                : `主厨手记 · 最近一条有笔记（${chefNoteInfo.mealDate} 第 ${chefNoteInfo.orderIndex} 次）`}
            </div>
            <div style={{ fontSize: 14, color: 'var(--ink-primary)' }}>{chefNoteInfo.note}</div>
            {!chefNoteInfo.isFromLatestCook && chefNoteInfo.latestCookDate && (
              <div className="dish-chef-note-hint tabular">
                最近一次下厨（{chefNoteInfo.latestCookDate}）暂未记手记
              </div>
            )}
          </div>
        )}

        <hr className="rule-divider" />

        {lightRecorded ? (
          <div className="dish-light-note">
            <span>
              {chef
                ? dish.photo
                  ? '这道菜先凭菜名与照片上架了，做饭时或有空随时补齐用料、步骤和热量。'
                  : '这道菜先凭菜名上架了，照片、用料、步骤和热量都可以做饭时再补齐。'
                : dish.photo
                  ? '这道菜已入菜单，可以直接点进今晚；用料和做法会随着下厨慢慢补齐。'
                  : '这道菜已入菜单，可以直接点进今晚；照片、用料和做法会随着下厨慢慢补齐。'}
            </span>
            {chef && (
              <PicnicButton
                size="sm"
                onClick={() => setDishEditor({ mode: 'edit', dishId: dish.id })}
              >
                <EditIcon size={15} />
                <span>补充用料与步骤</span>
              </PicnicButton>
            )}
          </div>
        ) : (
          <>
            {/* 食材表、热量估算与份数换算 */}
            <div>
              <div ref={servingsHeadRef} className="dish-ingredients-head">
                <h2 className="section-heading" style={{ margin: 0 }}>
                  食材清单
                </h2>
                {(dish.ingredients.length > 0 || hasManualKcal) && (
                  <div
                    role="group"
                    aria-label="份数换算预览"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '2px 4px',
                      borderRadius: 999,
                      background: 'var(--bg-subtle)',
                      border: '1px solid var(--border-subtle)',
                      flexShrink: 0,
                    }}
                  >
                    <PicnicButton
                      size="xs"
                      pill
                      aria-label="减少份数"
                      disabled={servings <= 1}
                      onClick={() => handleAdjustServings(servings - 1)}
                    >
                      −
                    </PicnicButton>
                    <span className="tabular" style={{ fontSize: 13.5, fontWeight: 700, minWidth: 48, textAlign: 'center' }}>
                      {servings}人份
                    </span>
                    <PicnicButton
                      size="xs"
                      pill
                      aria-label="增加份数"
                      disabled={servings >= maxServings}
                      onClick={() => handleAdjustServings(servings + 1)}
                    >
                      +
                    </PicnicButton>
                  </div>
                )}
              </div>

              {(dish.ingredients.length > 0 || hasManualKcal) && (
                servings !== 2 ? (
                  <div
                    ref={el => {
                      servingsNoteRef.current = el
                    }}
                    className="dish-servings-note is-preview tabular"
                    role="status"
                  >
                    <div className="dish-servings-note-copy">
                      <strong className="dish-servings-note-title">当前按 {servings} 人份预览</strong>
                      <span>点单与采购仍固定按 2 人份</span>
                    </div>
                    <PicnicButton
                      size="sm"
                      className="dish-servings-reset"
                      onClick={() => handleAdjustServings(2)}
                    >
                      切回 2 人份
                    </PicnicButton>
                  </div>
                ) : (
                  <p
                    ref={el => {
                      servingsNoteRef.current = el
                    }}
                    className="dish-servings-caption tabular"
                  >
                    仅预览换算，点单与采购固定按 2 人份
                  </p>
                )
              )}

              {(dish.ingredients.length > 0 || hasManualKcal) ? (
                <>
                  <div ref={energySummaryRef} className="dish-energy-summary-wrap">
                    <EnergySummary energy={displayEnergy} servings={servings} />
                  </div>

                  {hasManualKcal && dish.ingredients.length > 0 && (
                    <div className="energy-manual-banner">
                      按手填热量折算（原 {dish.servings} 人份 {formatKcal(dish.manualKcal!)}），下列食材仅作备料参考，不重复计算。
                    </div>
                  )}

                  {dish.ingredients.length > 0 && (
                    <ul className="recipe-ledger" style={{ listStyle: 'none', margin: 0, padding: 0, borderTop: '1px solid var(--line-hairline)' }}>
                      {dish.ingredients.map((item, idx) => {
                        const inPantry = pantryLowerSet.has(item.name.trim().toLowerCase())
                        const inspection = !hasManualKcal
                          ? inspectIngredientEnergy(item, dish.servings, servings)
                          : null
                        return (
                          <li
                            key={`${item.name}-${idx}`}
                            style={{
                              display: 'flex',
                              alignItems: 'baseline',
                              justifyContent: 'space-between',
                              gap: 12,
                              padding: '10px 0',
                              borderBottom: '1px solid var(--line-hairline)',
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div>
                                <span style={{ fontWeight: 500, fontSize: 15 }}>{item.name}</span>
                                {item.note && (
                                  <span style={{ fontSize: 13, color: 'var(--ink-tertiary)', marginLeft: 8 }}>
                                    {item.note}
                                  </span>
                                )}
                                {inPantry && (
                                  <span className="tag tag-olive" style={{ marginLeft: 8 }}>
                                    家里常备
                                  </span>
                                )}
                              </div>
                              {inspection && (
                                <div
                                  className={`energy-ing-note tabular ${
                                    inspection.status === 'counted'
                                      ? 'is-counted'
                                      : inspection.status === 'missing'
                                        ? 'is-missing'
                                        : ''
                                  }`}
                                >
                                  {inspection.status === 'counted'
                                    ? `已计入 · ${formatApproxKcal(inspection.kcal)}`
                                    : inspection.status === 'zero'
                                      ? '已计入 · 0 千卡'
                                      : `未计入 · ${inspection.reason}`}
                                </div>
                              )}
                            </div>
                            <span
                              className="tabular"
                              style={{
                                fontWeight: 500,
                                fontSize: 15,
                                color: item.quantity === null ? 'var(--ink-secondary)' : 'var(--ink-primary)',
                                flexShrink: 0,
                              }}
                            >
                              {formatIngredientAmount(item, dish.servings, servings)}
                            </span>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </>
              ) : (
                <div className="dish-subtle-hint">
                  <span>还没补食材清单，需要备料时可再记上。</span>
                  {chef && (
                    <PicnicButton
                      size="sm"
                      onClick={() => setDishEditor({ mode: 'edit', dishId: dish.id })}
                    >
                      补充用料
                    </PicnicButton>
                  )}
                </div>
              )}
            </div>

            <hr className="rule-divider" />

            {/* 做法步骤 */}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                <h2 className="section-heading" style={{ margin: 0 }}>制作步骤</h2>
                <img
                  src={stickerPotUrl}
                  alt=""
                  aria-hidden="true"
                  style={{ width: 42, height: 42, objectFit: 'contain', pointerEvents: 'none' }}
                />
              </div>
              {dish.steps.length === 0 ? (
                <div className="dish-subtle-hint">
                  <span>
                    {chef
                      ? '做法步骤还没补全，做饭时边做边完善即可。'
                      : '做法步骤还没写，做完可以在餐后日记里记下心得。'}
                  </span>
                  {chef && (
                    <PicnicButton
                      size="sm"
                      onClick={() => setDishEditor({ mode: 'edit', dishId: dish.id })}
                    >
                      补充步骤
                    </PicnicButton>
                  )}
                </div>
              ) : (
                <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {dish.steps.map((step, idx) => (
                    <li
                      key={idx}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 14,
                        padding: '12px 0',
                        borderBottom: '1px solid var(--line-hairline)',
                      }}
                    >
                      <span
                        className="serif tabular"
                        style={{
                          fontSize: 18,
                          fontWeight: 600,
                          color: 'var(--ink-tertiary)',
                          minWidth: 26,
                          lineHeight: 1.4,
                        }}
                      >
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span style={{ fontSize: 15, lineHeight: 1.65 }}>{step}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </>
        )}

        {/* 下厨记录：默认最近 5 条，分批展开并保留去日记看全部 */}
        {historySlice.total > 0 && (
          <>
            <hr className="rule-divider" />
            <div>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  marginBottom: 10,
                }}
              >
                <h2 className="section-heading" style={{ margin: 0 }}>
                  下厨记录（共 {historySlice.total} 次）
                </h2>
                <PicnicButton
                  variant="ghost"
                  size="sm"
                  onClick={() => onOpenJournalForDish(dish.id)}
                >
                  <span>去日记看全部</span>
                  <ChevronRightIcon size={14} />
                </PicnicButton>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {historySlice.items.map(record => (
                  <div key={record.meal.id} className="paper-block" style={{ padding: 12 }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        marginBottom: record.memories.length > 0 ? 8 : 0,
                      }}
                    >
                      <span className="tabular" style={{ fontSize: 14, fontWeight: 600 }}>
                        {record.meal.date} · {record.meal.slot === 'lunch' ? '午餐' : '晚餐'}
                      </span>
                      <span className={`tag ${record.orderIndex === 1 ? 'tag-accent' : ''}`}>
                        {record.orderIndex === 1 ? '第一次做' : `第 ${record.orderIndex} 次`}
                      </span>
                    </div>

                    {record.memories.length === 0 ? (
                      <div style={{ fontSize: 13, color: 'var(--ink-tertiary)' }}>
                        这顿吃完还没有写评价与心得
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {record.memories.map(mem => (
                          <div
                            key={`${mem.by}-${mem.updatedAt}`}
                            style={{
                              paddingTop: 6,
                              borderTop: '1px solid var(--line-hairline)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 4,
                            }}
                          >
                            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 13 }}>
                              <strong>{getMemberName(state, mem.by)}</strong>
                              {mem.rating !== null && (
                                <span className="tag">{formatRatingText(mem.rating)}</span>
                              )}
                              {mem.again && <span className="tag tag-accent">下次还想吃</span>}
                              <span className="tabular" style={{ color: 'var(--ink-tertiary)', marginLeft: 'auto' }}>
                                {formatShortChinaDate(mem.updatedAt)}
                              </span>
                            </div>
                            {mem.note && (
                              <div style={{ fontSize: 14, color: 'var(--ink-primary)' }}>{mem.note}</div>
                            )}
                            {mem.photo && (
                              <div style={{ width: 120, marginTop: 4 }}>
                                <PhotoFrame
                                  photoId={mem.photo}
                                  alt={`${dish.title} 实拍`}
                                  ratio="4x3"
                                  onZoom={(src, alt) => openLightbox(src, alt)}
                                />
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {(historySlice.remaining > 0 || historySlice.canCollapse) && (
                <div className="dish-history-more">
                  {historySlice.remaining > 0 && (
                    <PicnicButton
                      size="sm"
                      onClick={() => setHistoryVisible(v => v + DETAIL_HISTORY_STEP)}
                    >
                      展开更早记录（还有 {historySlice.remaining} 次）
                    </PicnicButton>
                  )}
                  {historySlice.canCollapse && (
                    <PicnicButton
                      variant="ghost"
                      size="sm"
                      onClick={() => setHistoryVisible(DETAIL_HISTORY_INITIAL)}
                    >
                      收起
                    </PicnicButton>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {/* 主厨归档 / 恢复操作区 */}
        {chef && (
          <>
            <hr className="rule-divider" />
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div style={{ fontSize: 14, color: 'var(--ink-secondary)', minWidth: 0, flex: '1 1 180px' }}>
                {dish.archived
                  ? '该菜目前已归档，不会出现在日常点餐菜单中。'
                  : usedInActiveMeal
                    ? '该菜正在进行中的餐单里，完成或取消后再可归档。'
                    : '暂时不想点这道菜时，可以归档收起（历史记录与日记仍保留）。'}
              </div>
              {dish.archived ? (
                <PicnicButton
                  size="sm"
                  disabled={archiveBusy}
                  onClick={() => void handleArchiveToggle()}
                >
                  <ArchiveIcon size={15} />
                  <span>恢复上架</span>
                </PicnicButton>
              ) : (
                <PicnicButton
                  size="sm"
                  disabled={archiveBusy || usedInActiveMeal}
                  onClick={() => setArchiveConfirmOpen(true)}
                >
                  <ArchiveIcon size={15} />
                  <span>归档</span>
                </PicnicButton>
              )}
            </div>
          </>
        )}
        </div>
      </section>

      <ConfirmDialog
        open={archiveConfirmOpen}
        title={`归档「${dish.title}」？`}
        message="归档后菜品不会从历史日记里删除，随时可以从「已归档」列表里恢复上架。"
        confirmLabel="确认归档"
        busy={archiveBusy}
        onCancel={() => setArchiveConfirmOpen(false)}
        onConfirm={() => void handleArchiveToggle()}
      />
    </div>
  )
}
