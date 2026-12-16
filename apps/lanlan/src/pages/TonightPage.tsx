import { useEffect, useMemo, useState } from 'react'
import type { Dish, Meal, ShoppingItem } from '../../contract'
import { chinaToday, formatChinaDateLabel, formatChinaDateTime } from '../lib/date'
import {
  canCancelMeal,
  getMemberName,
  isChef,
  isMealActive,
  pickDefaultTonightMealId,
} from '../lib/domainView'
import { useApp } from '../state/AppContext'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { DishFallbackCard } from '../components/DishFallbackCard'
import { Drawer } from '../components/Drawer'
import { PhotoFrame } from '../components/PhotoFrame'
import {
  CheckIcon,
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

function getMealStatusLabel(status: Meal['status']): string {
  if (status === 'requested') return '待主厨接单'
  if (status === 'accepted') return '主厨排菜中'
  if (status === 'confirmed') return '已确认 · 采买与做饭'
  if (status === 'completed') return '已开饭'
  return '已取消'
}

export function TonightPage({ onGoMenu, onOpenDish, onOpenCook }: Props) {
  const {
    state,
    tray,
    executeCommand,
    isCommandBusy,
    setOrderSheetOpen,
    setAiRecommendOpen,
    setPantryOpen,
    setMemoryDrawer,
    pushToast,
  } = useApp()

  const [selectedMealId, setSelectedMealId] = useState<string | null>(null)
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false)
  const [completeConfirmOpen, setCompleteConfirmOpen] = useState(false)

  // 主厨调菜草稿（accepted / confirmed 均可调整）
  const [adjustOpen, setAdjustOpen] = useState(false)
  const [draftDishIds, setDraftDishIds] = useState<string[]>([])
  const [draftReply, setDraftReply] = useState('')
  const [adjustConflict, setAdjustConflict] = useState<string | null>(null)
  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null)
  const [pickerSearch, setPickerSearch] = useState('')

  // 采购清单加项与展开状态
  const [extraName, setExtraName] = useState('')
  const [extraError, setExtraError] = useState<string | null>(null)
  const [showDoneShop, setShowDoneShop] = useState(false)

  const mealsToShow = useMemo(() => {
    if (!state) return []
    const today = chinaToday()
    return state.meals
      .filter(m => m.status !== 'cancelled' && (isMealActive(m) || m.date === today || m.status === 'completed'))
      .sort((a, b) => {
        const aAct = isMealActive(a) ? 0 : 1
        const bAct = isMealActive(b) ? 0 : 1
        if (aAct !== bAct) return aAct - bAct
        if (a.date !== b.date) return b.date.localeCompare(a.date)
        return b.updatedAt.localeCompare(a.updatedAt)
      })
      .slice(0, 8)
  }, [state])

  useEffect(() => {
    if (!state) return
    if (selectedMealId && state.meals.some(m => m.id === selectedMealId && m.status !== 'cancelled')) {
      return
    }
    setSelectedMealId(pickDefaultTonightMealId(state.meals))
  }, [state, selectedMealId])

  const meal = useMemo(() => {
    if (!state || !selectedMealId) return null
    return state.meals.find(m => m.id === selectedMealId) ?? null
  }, [state, selectedMealId])

  // 当未展开调菜时保持同步当前餐单，冲突或编辑中保留草稿
  useEffect(() => {
    if (!meal || adjustOpen) return
    setDraftDishIds(meal.dishIds)
    setDraftReply(meal.reply)
    setAdjustConflict(null)
  }, [meal?.id, meal?.version, adjustOpen])

  if (!state) return null

  const chef = isChef(state)
  const activeDishes = state.dishes.filter(d => !d.archived)

  function resolveDishDisplay(dishId: string, currentMeal: Meal): { title: string; photo: string | null; live: Dish | null } {
    const live = state!.dishes.find(d => d.id === dishId) ?? null
    const snap = currentMeal.snapshots.find(s => s.id === dishId)
    return {
      title: live?.title ?? snap?.title ?? '已记录菜品',
      photo: live?.photo ?? snap?.photo ?? null,
      live,
    }
  }

  function openAdjustPanel() {
    if (!meal) return
    setDraftDishIds(meal.dishIds)
    setDraftReply(meal.reply)
    setAdjustConflict(null)
    setAdjustOpen(true)
  }

  async function handleAccept() {
    if (!meal) return
    await executeCommand(
      { type: 'accept', id: meal.id, version: meal.version },
      { lockKey: `accept:${meal.id}`, successText: '已接单，可以开始微调菜单或直接确认' },
    )
  }

  async function handleConfirm() {
    if (!meal) return
    await executeCommand(
      { type: 'confirm', id: meal.id, version: meal.version },
      { lockKey: `confirm:${meal.id}`, successText: '菜单已确认，已自动生成采购清单' },
    )
  }

  async function handleCancel() {
    if (!meal) return
    const res = await executeCommand(
      { type: 'cancel', id: meal.id, version: meal.version },
      {
        lockKey: `cancel:${meal.id}`,
        successText: chef ? '已取消这顿安排' : '已撤回刚才的点单',
      },
    )
    if (res.ok) {
      setCancelConfirmOpen(false)
      setSelectedMealId(null)
    }
  }

  async function handleComplete() {
    if (!meal) return
    const res = await executeCommand(
      { type: 'complete', id: meal.id, version: meal.version },
      { lockKey: `complete:${meal.id}`, successText: '开饭啦！快去记一笔今晚味道' },
    )
    if (res.ok) setCompleteConfirmOpen(false)
  }

  async function handleSaveAdjust(overrideMeal?: Meal) {
    const targetMeal = overrideMeal ?? meal
    if (!targetMeal) return
    if (draftDishIds.length === 0) {
      pushToast({ kind: 'error', text: '菜单至少保留一道菜' })
      return
    }
    const res = await executeCommand(
      {
        type: 'adjust',
        id: targetMeal.id,
        version: targetMeal.version,
        dishIds: draftDishIds,
        reply: draftReply.trim(),
      },
      {
        lockKey: `adjust:${targetMeal.id}`,
        silentError: true,
        successText:
          targetMeal.status === 'confirmed'
            ? '已更新菜单，采购清单已差量同步'
            : '已保存菜单调整与主厨回复',
      },
    )
    if (res.ok) {
      setAdjustConflict(null)
      setAdjustOpen(false)
      return
    }
    if (res.conflict) {
      setAdjustConflict('这份餐单刚在另一端变动过（已为你保留草稿，未丢失），可点击重新保存')
    } else {
      pushToast({ kind: 'error', text: res.error.message })
    }
  }

  async function handleShopStatus(item: ShoppingItem, nextStatus: ShoppingItem['status']) {
    if (!meal) return
    const prevStatus = item.status
    const res = await executeCommand(
      {
        type: 'shop',
        id: meal.id,
        version: meal.version,
        itemId: item.id,
        status: nextStatus,
      },
      { lockKey: `shop:${item.id}` },
    )
    if (res.ok && nextStatus !== 'needed') {
      const latestMeal = res.state.meals.find(m => m.id === meal.id)
      const label = nextStatus === 'have' ? '家里有' : '已买'
      pushToast(
        {
          kind: 'info',
          text: `「${item.name}」已标为${label}`,
          actionLabel: latestMeal ? '撤销' : undefined,
          onAction: latestMeal
            ? () => {
                void executeCommand(
                  {
                    type: 'shop',
                    id: latestMeal.id,
                    version: latestMeal.version,
                    itemId: item.id,
                    status: prevStatus,
                  },
                  { lockKey: `shop:${item.id}` },
                )
              }
            : undefined,
        },
        3600,
      )
    }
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
    const res = await executeCommand(
      {
        type: 'extra',
        id: meal.id,
        version: meal.version,
        name: clean,
      },
      { lockKey: `extra:${meal.id}`, silentError: true, successText: `已加入「${clean}」` },
    )
    if (res.ok) {
      setExtraName('')
    } else {
      setExtraError(res.error.message)
    }
  }

  // 计算点菜 vs 现菜的增减对比
  function renderMenuChanges(currentMeal: Meal) {
    const reqSet = new Set(currentMeal.requestedIds)
    const curSet = new Set(currentMeal.dishIds)
    const removed = currentMeal.requestedIds.filter(id => !curSet.has(id))
    const added = currentMeal.dishIds.filter(id => !reqSet.has(id))
    if (removed.length === 0 && added.length === 0) return null
    return (
      <div className="notice notice-amber" style={{ marginTop: 10 }}>
        <div style={{ fontWeight: 600, fontSize: 12 }}>主厨调整明细</div>
        {removed.length > 0 && (
          <div style={{ fontSize: 13 }}>
            原定撤下：
            {removed.map((id, i) => (
              <span key={id} style={{ textDecoration: 'line-through', marginRight: 6 }}>
                {i > 0 ? '、' : ''}
                {resolveDishDisplay(id, currentMeal).title}
              </span>
            ))}
          </div>
        )}
        {added.length > 0 && (
          <div style={{ fontSize: 13 }}>
            新增 / 替换：
            {added.map((id, i) => (
              <strong key={id} style={{ marginRight: 6 }}>
                {i > 0 ? '、' : ''}
                {resolveDishDisplay(id, currentMeal).title}
              </strong>
            ))}
          </div>
        )}
      </div>
    )
  }

  const pickerCandidates = activeDishes.filter(d => {
    const q = pickerSearch.trim().toLowerCase()
    const matchQ = !q || `${d.title} ${d.category}`.toLowerCase().includes(q)
    if (!matchQ) return false
    if (replaceTargetId) return !draftDishIds.includes(d.id) || d.id === replaceTargetId
    return !draftDishIds.includes(d.id)
  })

  return (
    <div>
      <header className="page-topbar">
        <div className="topbar-row">
          <h1 className="topbar-title">今晚共享餐桌</h1>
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

        {/* 多个餐期快速切换 */}
        {mealsToShow.length > 1 && (
          <div className="cat-strip" style={{ paddingLeft: 0, paddingBottom: 0, marginTop: 6 }}>
            {mealsToShow.map(item => (
              <button
                key={item.id}
                type="button"
                className={`cat-chip ${meal?.id === item.id ? 'active' : ''}`}
                onClick={() => {
                  setAdjustOpen(false)
                  setSelectedMealId(item.id)
                }}
              >
                <span>
                  {formatChinaDateLabel(item.date)} · {item.slot === 'lunch' ? '午' : '晚'}
                </span>
                <span style={{ marginLeft: 4, fontSize: 11, opacity: 0.78 }}>
                  ({item.status === 'requested'
                    ? '待接'
                    : item.status === 'accepted'
                      ? '排菜'
                      : item.status === 'confirmed'
                        ? '买菜'
                        : '已完'})
                </span>
              </button>
            ))}
          </div>
        )}
      </header>

      <section className="page-section">
        {!meal ? (
          <div className="paper-block" style={{ padding: '32px 20px', textAlign: 'center' }}>
            <h2 className="serif" style={{ margin: '0 0 8px', fontSize: 20 }}>
              {chef ? '今晚还没有收到点单' : '今天还没开点今晚菜单'}
            </h2>
            <p style={{ margin: '0 0 18px', fontSize: 14, color: 'var(--ink-secondary)' }}>
              {chef
                ? '去菜单里挑几道今晚想烧的菜，或者用智能配餐快速搭一桌。'
                : '翻翻自家菜单点几道喜欢的，主厨下班就能接单备菜。'}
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
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* 餐单头部状态卡片 */}
            <div className="paper-block">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                <div>
                  <div className="tabular" style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                    {formatChinaDateLabel(meal.date)} · {meal.slot === 'lunch' ? '午餐' : '晚餐'}
                  </div>
                  <h2 className="serif" style={{ margin: '4px 0 0', fontSize: 20 }}>
                    {getMemberName(state, meal.by)}点的 {meal.dishIds.length} 道菜
                  </h2>
                </div>
                <span
                  className={`tag ${
                    meal.status === 'confirmed'
                      ? 'tag-olive'
                      : meal.status === 'completed'
                        ? 'tag'
                        : 'tag-accent'
                  }`}
                >
                  {getMealStatusLabel(meal.status)}
                </span>
              </div>

              {meal.note && (
                <div className="notice notice-accent-bar" style={{ marginTop: 12 }}>
                  <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>点餐备注</div>
                  <div style={{ fontSize: 14 }}>{meal.note}</div>
                </div>
              )}

              {meal.reply && (
                <div className="notice" style={{ marginTop: 10, background: 'var(--bg-paper)' }}>
                  <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>主厨回复</div>
                  <div style={{ fontSize: 14 }}>{meal.reply}</div>
                </div>
              )}

              {renderMenuChanges(meal)}

              {/* 本餐菜品清单 */}
              <ul
                style={{
                  listStyle: 'none',
                  margin: '14px 0 0',
                  padding: 0,
                  borderTop: '1px solid var(--line-hairline)',
                }}
              >
                {meal.dishIds.map(id => {
                  const info = resolveDishDisplay(id, meal)
                  return (
                    <li
                      key={id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '9px 0',
                        borderBottom: '1px solid var(--line-hairline)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => info.live && onOpenDish(id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          flex: 1,
                          minWidth: 0,
                          textAlign: 'left',
                          cursor: info.live ? 'pointer' : 'default',
                        }}
                      >
                        <div style={{ width: 44, height: 44, flexShrink: 0 }}>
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
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 15, fontWeight: 500 }}>{info.title}</div>
                          {info.live?.minutes && (
                            <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                              约 {info.live.minutes} 分钟
                            </div>
                          )}
                        </div>
                      </button>

                      {info.live && <ChevronRightIcon size={16} style={{ color: 'var(--ink-tertiary)' }} />}
                    </li>
                  )
                })}
              </ul>

              {/* 主厨调菜展开台（accepted 与 confirmed 均可用） */}
              {chef && adjustOpen && (meal.status === 'accepted' || meal.status === 'confirmed') && (
                <div
                  style={{
                    marginTop: 14,
                    padding: 12,
                    borderRadius: 'var(--radius-media)',
                    background: 'var(--bg-paper)',
                    border: '1px solid var(--line-strong)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <strong style={{ fontSize: 14 }}>
                      {meal.status === 'confirmed' ? '微调已确认菜单（将差量同步采购）' : '调整本餐菜品'}
                    </strong>
                    <button
                      type="button"
                      className="btn btn-compact btn-ghost"
                      onClick={() => setAdjustOpen(false)}
                    >
                      收起
                    </button>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                    {draftDishIds.map(id => {
                      const info = resolveDishDisplay(id, meal)
                      return (
                        <div
                          key={id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '6px 8px',
                            background: 'var(--bg-surface)',
                            borderRadius: 'var(--radius-tag)',
                            border: '1px solid var(--line-hairline)',
                          }}
                        >
                          <span style={{ fontSize: 14, fontWeight: 500 }}>{info.title}</span>
                          <div style={{ display: 'flex', gap: 4 }}>
                            <button
                              type="button"
                              className="btn btn-compact btn-secondary"
                              onClick={() => {
                                setPickerSearch('')
                                setReplaceTargetId(id)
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
                              style={{ minWidth: 36, minHeight: 36 }}
                            >
                              <TrashIcon size={15} />
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  <button
                    type="button"
                    className="btn btn-secondary btn-sm btn-block"
                    style={{ marginBottom: 10 }}
                    onClick={() => {
                      setPickerSearch('')
                      setReplaceTargetId('')
                    }}
                  >
                    <PlusIcon size={15} />
                    <span>加一道菜进这顿</span>
                  </button>

                  <div className="field" style={{ marginBottom: 10 }}>
                    <label className="field-label" htmlFor="chef-reply-input">
                      <span>回复给点菜人</span>
                      <span className="field-hint">{draftReply.length}/500</span>
                    </label>
                    <textarea
                      id="chef-reply-input"
                      className="textarea"
                      rows={2}
                      maxLength={500}
                      placeholder="例如：今天买不到好鲈鱼，换清蒸黄花鱼可以吗？"
                      value={draftReply}
                      onChange={e => setDraftReply(e.target.value)}
                    />
                  </div>

                  {adjustConflict && (
                    <div className="notice notice-amber" style={{ marginBottom: 10 }}>
                      <span>{adjustConflict}</span>
                      <div>
                        <button
                          type="button"
                          className="btn btn-compact btn-secondary"
                          onClick={() => {
                            setDraftDishIds(meal.dishIds)
                            setDraftReply(meal.reply)
                            setAdjustConflict(null)
                          }}
                        >
                          放弃修改，同步最新菜单
                        </button>
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    className="btn btn-primary btn-block"
                    disabled={isCommandBusy(`adjust:${meal.id}`)}
                    onClick={() => void handleSaveAdjust()}
                  >
                    {isCommandBusy(`adjust:${meal.id}`)
                      ? '正在保存…'
                      : adjustConflict
                        ? '基于最新餐单重新保存调整'
                        : '保存菜单调整与回复'}
                  </button>
                </div>
              )}

              {/* 状态动作按钮区（严格按契约角色权限控制） */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 16 }}>
                {meal.status === 'requested' && chef && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ flex: 1 }}
                    disabled={isCommandBusy(`accept:${meal.id}`)}
                    onClick={() => void handleAccept()}
                  >
                    {isCommandBusy(`accept:${meal.id}`) ? '接单中…' : '接单，排今晚菜单'}
                  </button>
                )}

                {meal.status === 'accepted' && chef && (
                  <>
                    {!adjustOpen && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={openAdjustPanel}
                      >
                        调整菜品 / 写回复
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ flex: 1 }}
                      disabled={isCommandBusy(`confirm:${meal.id}`)}
                      onClick={() => void handleConfirm()}
                    >
                      {isCommandBusy(`confirm:${meal.id}`) ? '确认中…' : '确认菜单并生成采购'}
                    </button>
                  </>
                )}

                {meal.status === 'confirmed' && (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => onOpenCook(meal.id)}
                    >
                      <FlameIcon size={16} />
                      <span>做饭步骤视图</span>
                    </button>
                    {chef && !adjustOpen && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={openAdjustPanel}
                      >
                        调菜
                      </button>
                    )}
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
                    className="btn btn-primary"
                    style={{ flex: 1 }}
                    onClick={() => setMemoryDrawer({ mealId: meal.id })}
                  >
                    写下今晚每道菜的评分与经验
                  </button>
                )}

                {canCancelMeal(state, meal) && (
                  <button
                    type="button"
                    className="btn btn-danger-outline"
                    disabled={isCommandBusy(`cancel:${meal.id}`)}
                    onClick={() => setCancelConfirmOpen(true)}
                  >
                    {chef ? '取消安排' : '撤回点单'}
                  </button>
                )}
              </div>

              {meal.status === 'requested' && !chef && (
                <div style={{ marginTop: 10, fontSize: 12, color: 'var(--ink-tertiary)' }}>
                  点单已于 {formatChinaDateTime(meal.createdAt)} 发出，主厨接单前可随时撤回。
                </div>
              )}
              {meal.status === 'accepted' && !chef && (
                <div style={{ marginTop: 10, fontSize: 12, color: 'var(--ink-tertiary)' }}>
                  主厨已接单，正在核对冰箱食材并排今晚菜序，确认后会自动生成共享买菜清单。
                </div>
              )}
            </div>

            {/* 共享采购清单（confirmed 状态展开，双方均可操作） */}
            {meal.status === 'confirmed' && (() => {
              const needed = meal.shopping.filter(item => item.status === 'needed')
              const done = meal.shopping.filter(item => item.status !== 'needed')
              const total = meal.shopping.length
              const pct = total > 0 ? Math.round((done.length / total) * 100) : 100

              // 检查没有录入食材的菜
              const emptyIngredientDishes = meal.dishIds
                .map(id => state.dishes.find(d => d.id === id))
                .filter((d): d is Dish => Boolean(d && d.ingredients.length === 0))

              return (
                <div className="paper-block">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                    <div>
                      <h3 className="serif" style={{ margin: 0, fontSize: 18 }}>
                        共享采购清单（按 2 人份）
                      </h3>
                      <div className="tabular" style={{ fontSize: 12, color: 'var(--ink-secondary)', marginTop: 2 }}>
                        {total === 0
                          ? '本餐暂无需要额外采买的条目'
                          : `${done.length}/${total} 已备齐 · 还需买 ${needed.length} 项`}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-compact btn-secondary"
                      onClick={() => setPantryOpen(true)}
                    >
                      家里食材({state.pantry.length})
                    </button>
                  </div>

                  {/* 进度细条 */}
                  {total > 0 && (
                    <div
                      style={{
                        height: 4,
                        background: 'var(--bg-subtle)',
                        borderRadius: 2,
                        overflow: 'hidden',
                        margin: '10px 0 12px',
                      }}
                    >
                      <div
                        style={{
                          width: `${pct}%`,
                          height: '100%',
                          background: 'var(--olive)',
                          transition: 'width 240ms var(--ease-bistro)',
                        }}
                      />
                    </div>
                  )}

                  {emptyIngredientDishes.length > 0 && (
                    <div className="notice notice-amber" style={{ marginBottom: 12 }}>
                      <span>
                        {emptyIngredientDishes.map(d => `「${d.title}」`).join('、')}暂未录入食材表，买菜时顺手核对是否需要补买。
                      </span>
                    </div>
                  )}

                  {/* 待买列表 */}
                  {needed.length > 0 && (
                    <div className="shop-list">
                      {needed.map(item => {
                        const sourceNames = item.dishIds
                          .map(did => resolveDishDisplay(did, meal).title)
                          .join(' · ')
                        const busyItem = isCommandBusy(`shop:${item.id}`)
                        return (
                          <div key={item.id} className="shop-row">
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                                <span className="shop-name" style={{ fontSize: 15, fontWeight: 500 }}>
                                  {item.name}
                                </span>
                                <span className="tabular" style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                                  {item.displayQuantity}
                                </span>
                              </div>
                              <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                                {sourceNames ? `做 ${sourceNames}` : '临时手添项'}
                              </div>
                            </div>

                            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                              <button
                                type="button"
                                className="btn btn-compact btn-secondary"
                                disabled={busyItem}
                                onClick={() => void handleShopStatus(item, 'have')}
                              >
                                家有
                              </button>
                              <button
                                type="button"
                                className="btn btn-compact btn-primary"
                                disabled={busyItem}
                                onClick={() => void handleShopStatus(item, 'purchased')}
                              >
                                <CheckIcon size={14} />
                                <span>已买</span>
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
                    style={{ display: 'flex', gap: 8, marginTop: 12 }}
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
                      disabled={isCommandBusy(`extra:${meal.id}`) || !extraName.trim()}
                    >
                      <PlusIcon size={15} />
                      <span>加项</span>
                    </button>
                  </form>
                  {extraError && (
                    <div style={{ marginTop: 6, fontSize: 12, color: 'var(--danger-ink)' }}>
                      {extraError}
                    </div>
                  )}

                  {/* 已备齐折叠区 */}
                  {done.length > 0 && (
                    <div style={{ marginTop: 12, borderTop: '1px solid var(--line-hairline)', paddingTop: 10 }}>
                      <button
                        type="button"
                        className="btn btn-compact btn-ghost"
                        style={{ paddingLeft: 0 }}
                        onClick={() => setShowDoneShop(v => !v)}
                      >
                        <span>
                          {showDoneShop ? '▾ 收起已备齐' : '▸ 查看已备齐'}（{done.length} 项）
                        </span>
                      </button>

                      {showDoneShop && (
                        <div className="shop-list" style={{ marginTop: 6 }}>
                          {done.map(item => (
                            <div key={item.id} className="shop-row done">
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <span className="shop-name" style={{ fontSize: 14 }}>
                                  {item.name}
                                </span>
                                <span className="tabular" style={{ marginLeft: 8, fontSize: 12, color: 'var(--ink-tertiary)' }}>
                                  {item.displayQuantity}
                                </span>
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span className="tag tag-olive">
                                  {item.status === 'have' ? '家里有' : '已买'}
                                </span>
                                <button
                                  type="button"
                                  className="btn btn-compact btn-ghost"
                                  disabled={isCommandBusy(`shop:${item.id}`)}
                                  onClick={() => void handleShopStatus(item, 'needed')}
                                >
                                  撤回
                                </button>
                              </div>
                            </div>
                          ))}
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

      {/* 调菜选菜抽屉 */}
      <Drawer
        open={replaceTargetId !== null}
        onClose={() => setReplaceTargetId(null)}
        title={replaceTargetId ? '换一道替补菜' : '加一道菜进本餐'}
      >
        <div className="field">
          <input
            className="input input-inline"
            type="search"
            placeholder="搜菜名或分类…"
            value={pickerSearch}
            onChange={e => setPickerSearch(e.target.value)}
          />
        </div>
        {pickerCandidates.length === 0 ? (
          <div className="notice">
            <span>没有更多可选的在架菜品</span>
          </div>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, borderTop: '1px solid var(--line-hairline)' }}>
            {pickerCandidates.map(d => (
              <li
                key={d.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 0',
                  borderBottom: '1px solid var(--line-hairline)',
                }}
              >
                <div>
                  <div style={{ fontWeight: 500 }}>{d.title}</div>
                  <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                    {d.category || '家常菜'}{d.minutes ? ` · ${d.minutes}分钟` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-compact btn-primary"
                  onClick={() => {
                    if (replaceTargetId) {
                      setDraftDishIds(prev => prev.map(x => (x === replaceTargetId ? d.id : x)))
                    } else {
                      setDraftDishIds(prev => (prev.includes(d.id) ? prev : [...prev, d.id]))
                    }
                    setReplaceTargetId(null)
                  }}
                >
                  选这道
                </button>
              </li>
            ))}
          </ul>
        )}
      </Drawer>

      <ConfirmDialog
        open={cancelConfirmOpen}
        title={chef ? '取消这顿餐期安排？' : '撤回刚才的点单？'}
        message={
          chef
            ? '取消后本餐不再保留在今晚计划中，如需再吃可重新点单。'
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
        title="确认已完成并开饭？"
        message="完成后这顿菜将归档入餐厅日记，两人都可以分别按菜打分、写心得与传照片。"
        confirmLabel="上菜开饭"
        busy={meal ? isCommandBusy(`complete:${meal.id}`) : false}
        onCancel={() => setCompleteConfirmOpen(false)}
        onConfirm={() => void handleComplete()}
      />
    </div>
  )
}
