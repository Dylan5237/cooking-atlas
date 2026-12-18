import ginghamPeekUrl from '../assets/picnic/gingham-peek-strip.webp'
import { PicnicButton } from './PicnicUI'
import { useEffect, useMemo, useState } from 'react'
import type { Dish } from '../../contract'
import { dishEnergy, sumEnergy } from '../../shared/energy'
import { EnergySummary } from './EnergySummary'
import { chinaDateOffset, chinaToday, formatChinaDateLabel } from '../lib/date'
import { getChefMember, isChef, isMealActive } from '../lib/domainView'
import { useApp } from '../state/AppContext'
import '../styles/dinner-flow.css'
import '../styles/menu-ux.css'
import { Drawer } from './Drawer'
import { DishFallbackCard } from './DishFallbackCard'
import { PhotoFrame } from './PhotoFrame'
import { CheckIcon, TrashIcon } from './Icons'

type Props = {
  open: boolean
  onClose: () => void
  onOrdered: () => void
}

function formatTotalDuration(dishes: Dish[]): string {
  if (dishes.length === 0) return ''
  let total = 0
  let missing = 0
  for (const dish of dishes) {
    if (typeof dish.minutes === 'number' && Number.isFinite(dish.minutes) && dish.minutes > 0) {
      total += dish.minutes
    } else {
      missing += 1
    }
  }
  if (total === 0) return ''
  if (missing > 0) return `预计已知约 ${total} 分钟（另有 ${missing} 道未填耗时）`
  return `整桌预计约 ${total} 分钟`
}

export function OrderSheet({ open, onClose, onOrdered }: Props) {
  const {
    state,
    tray,
    toggleTrayDish,
    setTrayDishes,
    updateTrayMeta,
    clearTray,
    executeCommand,
    isCommandBusy,
  } = useApp()

  const [conflictNotice, setConflictNotice] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [clearedSnapshot, setClearedSnapshot] = useState<{ dishIds: string[]; note: string } | null>(null)

  const today = chinaToday()
  const tomorrow = chinaDateOffset(1)

  useEffect(() => {
    if (!open) {
      setConflictNotice(null)
      setFormError(null)
      setClearedSnapshot(null)
    }
  }, [open])

  const selectedDishes = useMemo(() => {
    if (!state) return []
    return tray.dishIds
      .map(id => state.dishes.find(d => d.id === id))
      .filter((d): d is NonNullable<typeof d> => Boolean(d && !d.archived))
  }, [state, tray.dishIds])

  if (!state) return null

  const existingActiveMeal = state.meals.find(
    m => m.date === tray.date && m.slot === tray.slot && isMealActive(m),
  )

  const chefMember = getChefMember(state)
  const chef = isChef(state)
  const busy = isCommandBusy('order')
  const durationLabel = formatTotalDuration(selectedDishes)
  const slotLabel = tray.slot === 'lunch' ? '午餐' : '晚餐'
  const dateLabel = formatChinaDateLabel(tray.date)

  function handleClearWithUndo() {
    if (selectedDishes.length === 0 && !tray.note.trim()) return
    setClearedSnapshot({
      dishIds: selectedDishes.map(d => d.id),
      note: tray.note,
    })
    clearTray()
  }

  function handleUndoClear() {
    if (!clearedSnapshot) return
    setTrayDishes(clearedSnapshot.dishIds)
    updateTrayMeta({ note: clearedSnapshot.note })
    setClearedSnapshot(null)
  }

  async function handleSubmit() {
    if (busy) return
    setFormError(null)
    setConflictNotice(null)
    if (selectedDishes.length === 0) {
      setFormError('至少需要选择一道在架菜品')
      return
    }
    const res = await executeCommand(
      {
        type: 'order',
        date: tray.date,
        slot: tray.slot,
        dishIds: selectedDishes.map(d => d.id),
        ...(tray.note.trim() ? { note: tray.note.trim() } : {}),
      },
      {
        lockKey: 'order',
        silentError: true,
        successText: chef ? '这顿菜单已排好' : `已递给主厨${chefMember?.name ? ` ${chefMember.name}` : ''}`,
      },
    )
    if (res.ok) {
      setClearedSnapshot(null)
      clearTray()
      onClose()
      onOrdered()
      return
    }
    if (res.conflict) {
      setConflictNotice(res.error.message)
    } else {
      setFormError(res.error.message)
    }
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      busy={busy}
      title="核对这桌点单"
      subtitle="同一天同餐期同时只安排一桌"
      footer={
        <>
          <PicnicButton disabled={busy} onClick={onClose}>
            继续挑菜
          </PicnicButton>
          <PicnicButton
            variant="primary"
            disabled={busy || selectedDishes.length === 0 || Boolean(existingActiveMeal)}
            onClick={() => void handleSubmit()}
          >
            {busy
              ? '正在递单…'
              : chef
                ? '提交并开始排菜'
                : `递给主厨${chefMember?.name ? ` ${chefMember.name}` : ''}`}
          </PicnicButton>
        </>
      }
    >
      <div className="order-sheet-content">
        <div className="ll-peek-strip" style={{ marginBottom: 12 }}>
          <img src={ginghamPeekUrl} alt="" aria-hidden="true" width={460} height={76} />
        </div>
        <div className="order-sheet-summary" role="status">
          <div className="order-sheet-summary-head">
            <span className="order-sheet-summary-label">本次核对</span>
            <span className="tag order-sheet-summary-servings tabular">固定 2 人份</span>
          </div>
          <div className="order-sheet-summary-meta tabular">
            <span className="order-sheet-meta-item">{dateLabel}</span>
            <span className="order-sheet-meta-dot" aria-hidden="true">·</span>
            <span className="order-sheet-meta-item">{slotLabel}</span>
            <span className="order-sheet-meta-dot" aria-hidden="true">·</span>
            <span className="order-sheet-meta-item">{selectedDishes.length} 道菜</span>
          </div>
          <span className="order-sheet-summary-hint">
            采购与整桌热量同按 2 人份，详情页份数仅作预览
          </span>
        </div>

        <div className="field">
          <span className="field-label">
            <span>用餐日期</span>
            <span className="field-hint">已选：{dateLabel}</span>
          </span>
          <div className="df-date-row" role="group" aria-label="快捷选择用餐日期">
            <button
              type="button"
              aria-pressed={tray.date === today}
              className={`df-pill-btn ${tray.date === today ? 'active' : ''}`}
              onClick={() => {
                setConflictNotice(null)
                updateTrayMeta({ date: today })
              }}
            >
              {tray.date === today && <CheckIcon size={15} />}
              <span>今天</span>
            </button>
            <button
              type="button"
              aria-pressed={tray.date === tomorrow}
              className={`df-pill-btn ${tray.date === tomorrow ? 'active' : ''}`}
              onClick={() => {
                setConflictNotice(null)
                updateTrayMeta({ date: tomorrow })
              }}
            >
              {tray.date === tomorrow && <CheckIcon size={15} />}
              <span>明天</span>
            </button>
            <input
              type="date"
              aria-label="选择用餐日期"
              className="input input-inline tabular df-date-input"
              value={tray.date}
              onChange={e => {
                if (e.target.value) {
                  setConflictNotice(null)
                  updateTrayMeta({ date: e.target.value })
                }
              }}
            />
          </div>
        </div>

        <div className="field">
          <span className="field-label">
            <span>餐期</span>
            <span className="field-hint">已选：{slotLabel}</span>
          </span>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }} role="group" aria-label="选择餐期">
            {(['dinner', 'lunch'] as const).map(slot => {
              const active = tray.slot === slot
              return (
                <button
                  key={slot}
                  type="button"
                  aria-pressed={active}
                  className={`df-pill-btn ${active ? 'active' : ''}`}
                  onClick={() => {
                    setConflictNotice(null)
                    updateTrayMeta({ slot })
                  }}
                >
                  {active && <CheckIcon size={15} />}
                  <span>{slot === 'dinner' ? '晚餐' : '午餐'}</span>
                </button>
              )
            })}
          </div>
        </div>

      {existingActiveMeal && (
        <div className="df-inline-banner df-inline-banner-amber" style={{ marginBottom: 14 }}>
          <span>
            {formatChinaDateLabel(tray.date)}
            {tray.slot === 'lunch' ? '午餐' : '晚餐'}已有进行中的安排，请换个餐期或先去「今晚」查看。
          </span>
          <div className="df-banner-actions">
            <PicnicButton
              size="sm"
              onClick={() => {
                onClose()
                onOrdered()
              }}
            >
              去看看当前安排
            </PicnicButton>
          </div>
        </div>
      )}

      <div className="field">
        <span className="field-label">
          <span>点餐备注</span>
          <span className="field-hint tabular">{tray.note.length}/500</span>
        </span>
        <textarea
          className="textarea"
          rows={2}
          maxLength={500}
          placeholder="例如：少盐微辣、晚点开饭、想喝热汤…"
          value={tray.note}
          onChange={e => updateTrayMeta({ note: e.target.value })}
        />
      </div>

      <div style={{ marginTop: 14 }}>
        <div className="df-order-head">
          <div>
            <div className="section-heading" style={{ margin: 0 }}>
              已选菜品（{selectedDishes.length}/30）
            </div>
            {durationLabel && (
              <div className="df-order-summary tabular" style={{ marginTop: 2 }}>
                {durationLabel}
              </div>
            )}
          </div>
          {selectedDishes.length > 0 && (
            <PicnicButton
              variant="ghost"
              size="sm"
              onClick={handleClearWithUndo}
            >
              全部清空
            </PicnicButton>
          )}
        </div>

        {selectedDishes.length > 0 && (
          <EnergySummary energy={sumEnergy(selectedDishes.map(dish => dishEnergy(dish, 2)))} servings={2} compact />
        )}

        {clearedSnapshot && selectedDishes.length === 0 && (
          <div className="df-undo-strip" style={{ marginBottom: 10 }}>
            <span>已清空刚才选的 {clearedSnapshot.dishIds.length} 道菜</span>
            <PicnicButton
              size="sm"
              onClick={handleUndoClear}
            >
              撤销清空
            </PicnicButton>
          </div>
        )}

        {selectedDishes.length === 0 ? (
          <div className="df-inline-banner">
            <span>餐单里还没有菜，先回菜单挑几道，或者让「配一桌」帮你搭好。</span>
          </div>
        ) : (
          <ul className="df-hairline-list">
            {selectedDishes.map(dish => (
              <li key={dish.id} className="df-dish-row" style={{ padding: '9px 0' }}>
                <div className="df-dish-link" style={{ minHeight: 48 }}>
                  <div className="df-dish-thumb-sm">
                    {dish.photo ? (
                      <PhotoFrame photoId={dish.photo} alt={dish.title} size="thumb" ratio="1x1" />
                    ) : (
                      <DishFallbackCard dish={dish} ratio="1x1" />
                    )}
                  </div>
                  <div className="df-dish-meta">
                    <div className="df-dish-title" style={{ fontSize: 15 }}>{dish.title}</div>
                    <div className="df-dish-sub tabular">
                      {dish.category.trim() || '未分类'}
                      {dish.minutes ? ` · 约 ${dish.minutes} 分钟` : ''}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`移出 ${dish.title}`}
                  onClick={() => {
                    setClearedSnapshot(null)
                    toggleTrayDish(dish.id)
                  }}
                >
                  <TrashIcon size={17} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {conflictNotice && (
        <div className="df-inline-banner df-inline-banner-amber" style={{ marginTop: 14 }}>
          <span>{conflictNotice}（已保留你刚才选的菜和备注）</span>
        </div>
      )}

      {formError && (
        <div className="df-inline-banner df-inline-banner-danger" style={{ marginTop: 14 }}>
          <span>{formError}</span>
        </div>
      )}
      </div>
    </Drawer>
  )
}
