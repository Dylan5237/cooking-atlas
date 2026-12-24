import { useEffect, useRef, useState } from 'react'
import type { Dish, Meal, ShoppingItem } from '../../contract'
import {
  runShopStatusChange,
  snapshotShoppingItem,
  type ShoppingItemSnapshot,
  type ShopUndoGuard,
} from '../lib/shoppingSync'
import { useApp } from '../state/AppContext'
import { CheckIcon, PlusIcon, RefreshIcon } from './Icons'
import { PicnicButton, PicnicProgressBar } from './PicnicUI'

export type ShopDiffReport = {
  mealId: string
  added: string[]
  changed: string[]
  removed: string[]
  unchanged: boolean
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

export function parseShoppingQtyParts(displayQuantity: string): {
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

export function buildShopDiffReport(
  mealId: string,
  prevItems: ShoppingItem[],
  nextItems: ShoppingItem[],
): ShopDiffReport {
  const prevByName = new Map<string, ShoppingItem>()
  const nextByName = new Map<string, ShoppingItem>()
  for (const item of prevItems) prevByName.set(item.name.trim().toLowerCase(), item)
  for (const item of nextItems) nextByName.set(item.name.trim().toLowerCase(), item)

  const added: string[] = []
  const changed: string[] = []
  const removed: string[] = []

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
    changed,
    removed,
    unchanged: added.length === 0 && changed.length === 0 && removed.length === 0,
  }
}

export function ShoppingBoard({
  meal,
  shopDiff,
  onDismissShopDiff,
  onOpenFullShopping,
  hideSummaryBar = false,
}: {
  meal: Meal
  shopDiff?: ShopDiffReport | null
  onDismissShopDiff?: () => void
  onOpenFullShopping?: () => void
  hideSummaryBar?: boolean
}) {
  const {
    state,
    isCommandBusy,
    executeCommand,
    syncNow,
    setPantryOpen,
    pushToast,
  } = useApp()

  const [extraName, setExtraName] = useState('')
  const [extraError, setExtraError] = useState<string | null>(null)
  const [showDoneShop, setShowDoneShop] = useState(false)
  const [pendingShopIds, setPendingShopIds] = useState<Record<string, boolean>>({})
  const [shopUndo, setShopUndo] = useState<ShopUndoState | null>(null)
  const [shopSyncNote, setShopSyncNote] = useState<string | null>(null)
  const [shopUnsaved, setShopUnsaved] = useState<Record<string, ShopUnsavedNotice>>({})

  const latestStateRef = useRef(state)
  latestStateRef.current = state
  const shopQueueRef = useRef<Promise<void>>(Promise.resolve())
  const shopUndoTimerRef = useRef<number | null>(null)
  const prevMealShopRef = useRef<{ mealId: string; revision: number; sig: string } | null>(null)
  const selfMutatingShopMealRef = useRef<string | null>(null)

  useEffect(() => {
    setShopSyncNote(null)
    setExtraError(null)
  }, [meal.id])

  useEffect(() => {
    return () => {
      if (shopUndoTimerRef.current !== null) {
        window.clearTimeout(shopUndoTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!state || meal.status !== 'confirmed') {
      prevMealShopRef.current = null
      selfMutatingShopMealRef.current = null
      return
    }
    const sig = meal.shopping
      .map(item => `${item.id}:${item.status}:${item.displayQuantity}`)
      .join('|')
    const prev = prevMealShopRef.current
    if (!prev || prev.mealId !== meal.id) {
      prevMealShopRef.current = { mealId: meal.id, revision: state.revision, sig }
      return
    }
    if (prev.sig !== sig && state.revision !== prev.revision) {
      if (selfMutatingShopMealRef.current === meal.id) {
        selfMutatingShopMealRef.current = null
      } else {
        setShopSyncNote('已同步另一端更新的采购清单与用量。')
      }
    }
    prevMealShopRef.current = { mealId: meal.id, revision: state.revision, sig }
  }, [state, meal])

  if (!state) return null

  const hasShopConflict = Object.values(shopUnsaved).some(notice => notice.mealId === meal.id)

  function resolveDishTitle(dishId: string): { title: string; live: Dish | null } {
    const snap = meal.snapshots.find(s => s.id === dishId)
    const live = state!.dishes.find(d => d.id === dishId) ?? null
    const title = snap?.title.trim() ? snap.title : (live?.title ?? '已记录菜品')
    return { title, live }
  }

  function showShopUndoBar(entry: ShopUndoState) {
    if (shopUndoTimerRef.current !== null) {
      window.clearTimeout(shopUndoTimerRef.current)
    }
    setShopUndo(entry)
    shopUndoTimerRef.current = window.setTimeout(() => {
      setShopUndo(current =>
        current && current.mealId === entry.mealId && current.itemId === entry.itemId
          ? null
          : current,
      )
      shopUndoTimerRef.current = null
    }, 5000)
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

  function enqueueShopStatus(
    itemId: string,
    itemName: string,
    nextStatus: ShoppingItem['status'],
    opts: { undoGuard?: ShopUndoGuard } = {},
  ) {
    const targetMealId = meal.id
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
    .map(id => resolveDishTitle(id))
    .filter(info => Boolean(info.live && info.live.ingredients.length === 0))

  const unsavedEntries = Object.entries(shopUnsaved).filter(
    ([, notice]) => notice.mealId === meal.id,
  )

  return (
    <div className="stack-sm">
      {!hideSummaryBar && (
        <>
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
                    <span>已备 {done.length}/{total}</span>
                    <span>待买 {needed.length} 项</span>
                    <span>已买 {purchased.length} 项</span>
                    <span>本顿家有 {have.length} 项</span>
                  </>
                )}
              </div>
            </div>

            <div className="row-wrap" style={{ gap: 6 }}>
              {onOpenFullShopping && (
                <PicnicButton size="sm" pill onClick={onOpenFullShopping}>
                  展开采购页
                </PicnicButton>
              )}
              <PicnicButton
                size="sm"
                className="df-shop-pantry-btn"
                onClick={() => setPantryOpen(true)}
              >
                常备清单({state.pantry.length})
              </PicnicButton>
            </div>
          </div>

          {total > 0 && (
            <PicnicProgressBar
              className="df-shop-progress"
              label="采购完成进度"
              percent={pct}
            />
          )}
        </>
      )}

      {hideSummaryBar && (
        <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
          <div className="df-shop-stats tabular" style={{ margin: 0 }}>
            {total === 0 ? (
              <span>本餐暂无需要额外采买的条目</span>
            ) : (
              <>
                <span>待买 {needed.length}</span>
                <span>已买 {purchased.length}</span>
                <span>家有 {have.length}</span>
              </>
            )}
          </div>
          <PicnicButton
            size="xs"
            pill
            className="df-shop-pantry-btn"
            onClick={() => setPantryOpen(true)}
          >
            常备清单({state.pantry.length})
          </PicnicButton>
        </div>
      )}

      {/* 冲突阻断/未保存持久告警（Trip 9-3 红色虚线框，绝不静默覆盖） */}
      {unsavedEntries.map(([noticeKey, notice]) => (
        <div key={noticeKey} className="ll-dashed-alert" role="alert">
          <div style={{ fontWeight: 700, fontSize: 13.5 }}>清单已在另一端更新</div>
          <div style={{ fontSize: 13, lineHeight: 1.5 }}>{notice.text}</div>
          <div className="row-wrap" style={{ justifyContent: 'flex-end' }}>
            <PicnicButton
              size="xs"
              pill
              onClick={() => void syncNow()}
            >
              <RefreshIcon size={13} />
              <span>同步最新清单</span>
            </PicnicButton>
            <PicnicButton
              variant="ghost"
              size="xs"
              onClick={() => dismissShopUnsavedNotice(noticeKey)}
            >
              知道了
            </PicnicButton>
          </div>
        </div>
      ))}

      {/* 单条流内撤销栏 */}
      {shopUndo && shopUndo.mealId === meal.id && (
        <div className="df-shop-undo" role="status">
          <span className="df-shop-undo-text">
            「{shopUndo.name}」已标为
            {shopUndo.nextStatus === 'have' ? '本顿家有' : '已买'}
          </span>
          <div className="df-shop-undo-actions">
            <PicnicButton
              size="sm"
              onClick={() =>
                enqueueShopStatus(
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
            </PicnicButton>
            <PicnicButton
              variant="ghost"
              size="sm"
              aria-label="关闭撤销提示"
              onClick={() => setShopUndo(null)}
            >
              收起
            </PicnicButton>
          </div>
        </div>
      )}

      {/* 跨端同步反馈 */}
      {shopSyncNote && !hasShopConflict && !(shopDiff && shopDiff.mealId === meal.id) && (
        <div className="df-inline-banner df-inline-banner-olive">
          <div className="df-shop-notice-row">
            <span className="df-shop-notice-text">{shopSyncNote}</span>
            <PicnicButton
              variant="ghost"
              size="sm"
              className="df-shop-notice-dismiss"
              onClick={() => setShopSyncNote(null)}
            >
              知道了
            </PicnicButton>
          </div>
        </div>
      )}

      {/* 调菜后采购变化说明 */}
      {shopDiff && shopDiff.mealId === meal.id && (
        <div className="df-shop-diff">
          <div className="df-shop-diff-head">
            <span>调菜后采购清单变化</span>
            {onDismissShopDiff && (
              <PicnicButton variant="ghost" size="sm" onClick={onDismissShopDiff}>
                知道了
              </PicnicButton>
            )}
          </div>
          {shopDiff.unchanged ? (
            <div>本次调整后，需要采买的食材和用量没有变化。</div>
          ) : (
            <>
              {shopDiff.added.length > 0 && <div>新增待买：{shopDiff.added.join('、')}</div>}
              {shopDiff.changed.length > 0 && <div>用量变化：{shopDiff.changed.join('；')}</div>}
              {shopDiff.removed.length > 0 && <div>已移出：{shopDiff.removed.join('、')}</div>}
            </>
          )}
        </div>
      )}

      {emptyIngredientDishes.length > 0 && (
        <div className="df-inline-banner df-inline-banner-amber">
          <span>
            {emptyIngredientDishes.map(d => `「${d.title}」`).join('、')}
            暂未录入食材表，买菜时顺手核对是否需要补买。
          </span>
        </div>
      )}

      {/* 待买列表 */}
      {needed.length > 0 && (
        <div className="df-hairline-list">
          {needed.map(item => {
            const sourceNames = item.dishIds.map(did => resolveDishTitle(did).title).join(' · ')
            const busyItem = Boolean(pendingShopIds[item.id]) || isCommandBusy(`shop:${item.id}`)
            const { qtyText, warnTag } = parseShoppingQtyParts(item.displayQuantity)
            return (
              <div key={item.id} className="df-shop-row">
                <div className="df-shop-row-main">
                  <button
                    type="button"
                    className="df-shop-checkbox"
                    aria-label={`勾选 ${item.name}`}
                    disabled={busyItem}
                    onClick={() => enqueueShopStatus(item.id, item.name, 'purchased')}
                  />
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
                    onClick={() => enqueueShopStatus(item.id, item.name, 'have')}
                  >
                    家已有
                  </button>
                  <button
                    type="button"
                    className="df-shop-btn-buy"
                    aria-label={`标记已买到 ${item.name}`}
                    disabled={busyItem}
                    onClick={() => enqueueShopStatus(item.id, item.name, 'purchased')}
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
      <form onSubmit={handleAddExtra} className="df-shop-extra-form">
        <input
          className="input-inline"
          type="text"
          maxLength={40}
          placeholder="+ 手动加项（如小葱、牛奶）"
          aria-label="临时加买一项"
          value={extraName}
          onChange={e => {
            setExtraName(e.target.value)
            setExtraError(null)
          }}
        />
        <PicnicButton
          type="submit"
          size="sm"
          style={{ flexShrink: 0 }}
          disabled={isCommandBusy(`extra:${meal.id}`) || !extraName.trim()}
        >
          <PlusIcon size={15} />
          <span>加项</span>
        </PicnicButton>
      </form>
      {extraError && (
        <div style={{ fontSize: 13, color: 'var(--danger-ink)' }}>{extraError}</div>
      )}

      {/* 已备齐区 */}
      {done.length > 0 && (
        <div style={{ marginTop: 6, borderTop: '1px solid var(--line-hairline)', paddingTop: 10 }}>
          {needed.length > 0 ? (
            <PicnicButton
              variant="ghost"
              size="sm"
              style={{ paddingLeft: 0 }}
              onClick={() => setShowDoneShop(v => !v)}
            >
              <span>
                {showDoneShop ? '▾ 收起已备齐' : '▸ 查看已备齐'}（已买 {purchased.length} · 家有 {have.length}）
              </span>
            </PicnicButton>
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
                      <span className="tabular" style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                        {qtyText}
                      </span>
                    </div>
                    <div className="df-shop-done-actions">
                      <span className={`tag ${item.status === 'purchased' ? 'tag-olive' : ''}`}>
                        {item.status === 'have' ? '本顿家有' : '已买'}
                      </span>
                      <PicnicButton
                        variant="ghost"
                        size="sm"
                        disabled={busyItem}
                        onClick={() => enqueueShopStatus(item.id, item.name, 'needed')}
                      >
                        改回待买
                      </PicnicButton>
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
}
