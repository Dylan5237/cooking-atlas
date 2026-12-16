import { useMemo, useState } from 'react'
import { chinaDateOffset, chinaToday, formatChinaDateLabel } from '../lib/date'
import { getChefMember, isChef, isMealActive } from '../lib/domainView'
import { useApp } from '../state/AppContext'
import { Drawer } from './Drawer'
import { DishFallbackCard } from './DishFallbackCard'
import { PhotoFrame } from './PhotoFrame'
import { TrashIcon } from './Icons'

type Props = {
  open: boolean
  onClose: () => void
  onOrdered: () => void
}

export function OrderSheet({ open, onClose, onOrdered }: Props) {
  const {
    state,
    tray,
    toggleTrayDish,
    updateTrayMeta,
    clearTray,
    executeCommand,
    isCommandBusy,
  } = useApp()

  const [conflictNotice, setConflictNotice] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  const today = chinaToday()
  const tomorrow = chinaDateOffset(1)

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

  async function handleSubmit() {
    setFormError(null)
    setConflictNotice(null)
    if (selectedDishes.length === 0) {
      setFormError('至少需要选择一道未归档的菜')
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
        successText: chef ? '今晚菜单已排好，去看看' : `已递给主厨${chefMember?.name ?? ''}`,
      },
    )
    if (res.ok) {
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
      title="核对餐单并递交"
      subtitle="同一天同餐期同时只安排一桌"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            继续挑菜
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || selectedDishes.length === 0 || Boolean(existingActiveMeal)}
            onClick={() => void handleSubmit()}
          >
            {busy
              ? '正在递单…'
              : chef
                ? '提交并进入排菜'
                : `递给主厨${chefMember?.name ? ` ${chefMember.name}` : ''}`}
          </button>
        </>
      }
    >
      <div className="field">
        <span className="field-label">
          <span>用餐日期（北京时间）</span>
          <span className="field-hint">{formatChinaDateLabel(tray.date)}</span>
        </span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button
            type="button"
            className={`btn btn-compact ${tray.date === today ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => updateTrayMeta({ date: today })}
          >
            今天
          </button>
          <button
            type="button"
            className={`btn btn-compact ${tray.date === tomorrow ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => updateTrayMeta({ date: tomorrow })}
          >
            明天
          </button>
          <input
            type="date"
            aria-label="选择用餐日期"
            className="input input-inline tabular"
            style={{ width: 'auto', flex: 1, minWidth: 150 }}
            value={tray.date}
            onChange={e => {
              if (e.target.value) updateTrayMeta({ date: e.target.value })
            }}
          />
        </div>
      </div>

      <div className="field">
        <span className="field-label">餐期</span>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          {(['dinner', 'lunch'] as const).map(slot => (
            <button
              key={slot}
              type="button"
              className={`btn btn-sm ${tray.slot === slot ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => updateTrayMeta({ slot })}
            >
              {slot === 'dinner' ? '晚餐' : '午餐'}
            </button>
          ))}
        </div>
      </div>

      {existingActiveMeal && (
        <div className="notice notice-amber" style={{ marginBottom: 14 }}>
          <span>
            {formatChinaDateLabel(tray.date)}
            {tray.slot === 'lunch' ? '午餐' : '晚餐'}已有进行中的安排，请换个餐期或先去「今晚」查看。
          </span>
          <div>
            <button
              type="button"
              className="btn btn-compact btn-secondary"
              onClick={() => {
                onClose()
                onOrdered()
              }}
            >
              去看看当前安排
            </button>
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
        <div className="section-heading" style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span>已选菜品（{selectedDishes.length}/30）</span>
          {selectedDishes.length > 0 && (
            <button
              type="button"
              className="btn btn-compact btn-ghost"
              onClick={clearTray}
            >
              全部清空
            </button>
          )}
        </div>

        {selectedDishes.length === 0 ? (
          <div className="notice">
            <span>餐单里还没有菜，先回菜单挑几道吧。</span>
          </div>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, borderTop: '1px solid var(--line-hairline)' }}>
            {selectedDishes.map(dish => (
              <li
                key={dish.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 0',
                  borderBottom: '1px solid var(--line-hairline)',
                }}
              >
                <div style={{ width: 44, height: 44, flexShrink: 0 }}>
                  {dish.photo ? (
                    <PhotoFrame photoId={dish.photo} alt={dish.title} size="thumb" ratio="1x1" />
                  ) : (
                    <DishFallbackCard dish={dish} ratio="1x1" />
                  )}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 500 }}>{dish.title}</div>
                  <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                    {dish.category || '家常菜'}
                    {dish.minutes ? ` · 约 ${dish.minutes} 分钟` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`从待点单移出 ${dish.title}`}
                  onClick={() => toggleTrayDish(dish.id)}
                >
                  <TrashIcon size={17} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {conflictNotice && (
        <div className="notice notice-amber" style={{ marginTop: 14 }}>
          <span>{conflictNotice}（已保留你刚才选的菜和备注，未清空）</span>
        </div>
      )}

      {formError && (
        <div className="notice notice-danger" style={{ marginTop: 14 }}>
          <span>{formError}</span>
        </div>
      )}
    </Drawer>
  )
}
