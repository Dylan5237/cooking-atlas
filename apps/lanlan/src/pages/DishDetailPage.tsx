import { useEffect, useMemo, useState } from 'react'
import { dishEnergy } from '../../shared/energy'
import { formatShortChinaDate } from '../lib/date'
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

  useEffect(() => {
    setServings(dish?.servings ?? 2)
    setArchiveConfirmOpen(false)
  }, [dish?.id, dish?.servings])

  const pantryLowerSet = useMemo(
    () => new Set((state?.pantry ?? []).map(p => p.trim().toLowerCase())),
    [state?.pantry],
  )

  if (!state) return null

  if (!dish) {
    return (
      <section className="page-section">
        <button type="button" className="btn btn-ghost" onClick={onBack}>
          <ChevronLeftIcon size={18} />
          <span>返回菜单</span>
        </button>
        <div className="paper-block" style={{ marginTop: 12, textAlign: 'center', padding: 28 }}>
          <p style={{ margin: '0 0 14px', color: 'var(--ink-secondary)' }}>这道菜暂时找不到了</p>
          <button type="button" className="btn btn-primary" onClick={onBack}>
            回到菜单图鉴
          </button>
        </div>
      </section>
    )
  }

  const chef = isChef(state)
  const favSet = getFavoritesSet(state)
  const isFav = favSet.has(dish.id)
  const isSelected = tray.dishIds.includes(dish.id)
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
  const rawEnergy = dishEnergy(dish, servings)
  const displayEnergy =
    dish.ingredients.length === 0 && !hasManualKcal
      ? { kcal: null, missing: [] as string[], source: 'unknown' as const }
      : rawEnergy

  const metaItems = [
    dish.category || null,
    dish.minutes ? `约 ${dish.minutes} 分钟` : null,
    stats && stats.cookedCount > 0 ? `做过 ${stats.cookedCount} 次` : '尚未开火记录',
    stats?.firstCookedMeal ? `首做 ${stats.firstCookedMeal.date}` : null,
    stats?.avgRating !== null && stats?.avgRating !== undefined ? `评分 ${stats.avgRating}` : null,
  ].filter(Boolean)

  return (
    <div>
      <header className="page-topbar">
        <div className="topbar-row">
          <button
            type="button"
            className="btn btn-ghost"
            style={{ paddingLeft: 2 }}
            onClick={onBack}
          >
            <ChevronLeftIcon size={19} />
            <span>菜单</span>
          </button>

          <div className="topbar-actions">
            {!dish.archived && (
              <button
                type="button"
                className={`icon-btn ${isFav ? 'active' : ''}`}
                aria-label={isFav ? '取消收藏' : '收藏这道菜'}
                disabled={favBusy}
                onClick={() => void handleToggleFav()}
              >
                <HeartIcon size={20} filled={isFav} />
              </button>
            )}
            {chef && (
              <button
                type="button"
                className="btn btn-compact btn-secondary"
                onClick={() => setDishEditor({ mode: 'edit', dishId: dish.id })}
              >
                <EditIcon size={15} />
                <span>编辑</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <section className="page-section" style={{ paddingTop: 12 }}>
        {/* 头图或私厨手写餐牌卡 */}
        {dish.photo ? (
          <PhotoFrame
            photoId={dish.photo}
            alt={dish.title}
            ratio="16x10"
            cornerTag={dish.archived ? '已归档' : dish.signature ? '招牌' : null}
            onZoom={(src, alt) => openLightbox(src, alt)}
          />
        ) : (
          <DishFallbackCard dish={dish} ratio="16x10" />
        )}

        {/* 标题与记忆标 */}
        <div style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
            <h1 className="serif" style={{ margin: 0, fontSize: 24, lineHeight: 1.3 }}>
              {dish.title}
            </h1>
            {stats?.wantAgainActive && (
              <span className="tag tag-accent" style={{ flexShrink: 0 }}>
                下次还想吃
              </span>
            )}
          </div>
          <div className="tabular" style={{ marginTop: 6, fontSize: 13, color: 'var(--ink-secondary)' }}>
            {metaItems.join(' · ')}
          </div>
          {dish.description && (
            <p style={{ margin: '10px 0 0', color: 'var(--ink-primary)', lineHeight: 1.65 }}>
              {dish.description}
            </p>
          )}
        </div>

        {/* 主厨最新下厨手记 */}
        {stats?.latestChefNote && (
          <div className="notice notice-accent-bar" style={{ marginTop: 16 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--accent-ink)' }}>
              主厨手记（最近一次）
            </div>
            <div style={{ fontSize: 14, color: 'var(--ink-primary)' }}>{stats.latestChefNote}</div>
          </div>
        )}

        <hr className="rule-divider" />

        {/* 食材表、热量估算与份数换算 */}
        <div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 10,
            }}
          >
            <h2 className="section-heading" style={{ margin: 0 }}>
              食材用料
            </h2>
            {(dish.ingredients.length > 0 || hasManualKcal) && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-compact btn-secondary"
                  aria-label="减少份数"
                  disabled={servings <= 1}
                  onClick={() => setServings(s => Math.max(1, s - 1))}
                >
                  −
                </button>
                <span className="tabular" style={{ fontSize: 13, fontWeight: 600, minWidth: 44, textAlign: 'center' }}>
                  {servings} 人份
                </span>
                <button
                  type="button"
                  className="btn btn-compact btn-secondary"
                  aria-label="增加份数"
                  disabled={servings >= maxServings}
                  onClick={() => setServings(s => Math.min(maxServings, s + 1))}
                >
                  +
                </button>
              </div>
            )}
          </div>

          <div style={{ marginBottom: 12 }}>
            <EnergySummary energy={displayEnergy} servings={servings} />
          </div>

          {hasManualKcal && dish.ingredients.length > 0 && (
            <div className="energy-manual-banner">
              当前以手填整份总热量（原 {dish.servings} 人份 {formatKcal(dish.manualKcal!)}）为准并按份数折算，下列食材仅作备料参考，不重复计入热量。
            </div>
          )}

          {dish.ingredients.length === 0 ? (
            <div className="notice">
              <span>暂未录入食材清单{chef ? '，点右上角「编辑」可随时补充' : ''}。</span>
            </div>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, borderTop: '1px solid var(--line-hairline)' }}>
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
                        <span style={{ fontWeight: 500 }}>{item.name}</span>
                        {item.note && (
                          <span style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginLeft: 8 }}>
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
        </div>

        <hr className="rule-divider" />

        {/* 做法步骤 */}
        <div>
          <h2 className="section-heading">做法步骤</h2>
          {dish.steps.length === 0 ? (
            <div className="notice">
              <span>暂未填写详细步骤，做完后可以在餐后日记里随手记下做法心得。</span>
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

        {/* 下厨记录 */}
        {stats && stats.history.length > 0 && (
          <>
            <hr className="rule-divider" />
            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 10,
                }}
              >
                <h2 className="section-heading" style={{ margin: 0 }}>
                  下厨记录（共 {stats.history.length} 次）
                </h2>
                <button
                  type="button"
                  className="btn btn-compact btn-ghost"
                  onClick={() => onOpenJournalForDish(dish.id)}
                >
                  <span>去日记看全部</span>
                  <ChevronRightIcon size={14} />
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {[...stats.history].reverse().map(record => (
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
                      <span className="tabular" style={{ fontSize: 13, fontWeight: 600 }}>
                        {record.meal.date} · {record.meal.slot === 'lunch' ? '午餐' : '晚餐'}
                      </span>
                      <span className={`tag ${record.orderIndex === 1 ? 'tag-accent' : ''}`}>
                        {record.orderIndex === 1 ? '第一次做' : `第 ${record.orderIndex} 次`}
                      </span>
                    </div>

                    {record.memories.length === 0 ? (
                      <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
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
                            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 12 }}>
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
            </div>
          </>
        )}

        {/* 主厨归档 / 恢复操作区 */}
        {chef && (
          <>
            <hr className="rule-divider" />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                {dish.archived
                  ? '该菜目前已归档，不会出现在日常点餐菜单中。'
                  : usedInActiveMeal
                    ? '该菜正在进行中的餐单里，完成或取消后再可归档。'
                    : '暂时不想点这道菜时，可以归档收起（历史记录与日记仍保留）。'}
              </div>
              {dish.archived ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={archiveBusy}
                  onClick={() => void handleArchiveToggle()}
                >
                  <ArchiveIcon size={15} />
                  <span>恢复上架</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={archiveBusy || usedInActiveMeal}
                  onClick={() => setArchiveConfirmOpen(true)}
                >
                  <ArchiveIcon size={15} />
                  <span>归档</span>
                </button>
              )}
            </div>
          </>
        )}

        {/* 主操作栏 */}
        {!dish.archived && (
          <div style={{ marginTop: 22, display: 'flex', gap: 10 }}>
            <button
              type="button"
              className={`btn btn-block ${isSelected ? 'btn-secondary' : 'btn-primary'}`}
              onClick={() => toggleTrayDish(dish.id)}
            >
              {isSelected ? <CheckIcon size={17} /> : <PlusIcon size={17} />}
              <span>{isSelected ? '已选进今晚待点单（点击移出）' : '点进今晚菜单'}</span>
            </button>
            {isSelected && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={onOpenTonight}
              >
                去看看
              </button>
            )}
          </div>
        )}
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
