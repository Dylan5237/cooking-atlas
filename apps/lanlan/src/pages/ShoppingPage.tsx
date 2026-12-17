import { useEffect, useState } from 'react'
import picnicBasketSoloUrl from '../assets/picnic/picnic-basket-solo.webp'
import picnicBasketStageUrl from '../assets/picnic/picnic-basket-stage.webp'
import { ChevronRightIcon, SettingsIcon } from '../components/Icons'
import { PicnicButton, PicnicProgressBar } from '../components/PicnicUI'
import { ShoppingBoard } from '../components/ShoppingBoard'
import { chinaDateOffset, chinaToday, formatMealDaySlot } from '../lib/date'
import { isMealActive } from '../lib/domainView'
import { useApp } from '../state/AppContext'
import '../styles/dinner-flow.css'

export function ShoppingPage({
  initialMealId,
  onGoMenu,
  onOpenTonight,
}: {
  initialMealId?: string | null
  onGoMenu: () => void
  onOpenTonight: (mealId?: string) => void
}) {
  const { state, setPantryOpen } = useApp()
  const [selectedMealId, setSelectedMealId] = useState<string | null>(initialMealId ?? null)

  useEffect(() => {
    if (initialMealId) setSelectedMealId(initialMealId)
  }, [initialMealId])

  if (!state) return null

  const confirmedMeals = state.meals.filter(m => m.status === 'confirmed')
  const pendingActiveMeals = state.meals.filter(
    m => isMealActive(m) && m.status !== 'confirmed',
  )
  const meal =
    (selectedMealId ? confirmedMeals.find(m => m.id === selectedMealId) : null) ??
    confirmedMeals[0] ??
    null

  const today = chinaToday()
  const tomorrow = chinaDateOffset(1)
  const yesterday = chinaDateOffset(-1)

  if (!meal) {
    return (
      <div className="page-section stack-md">
        <header className="page-topbar">
          <div className="topbar-row">
            <h1 className="topbar-title">采购清单</h1>
            <div className="topbar-actions">
              <PicnicButton size="sm" pill onClick={() => setPantryOpen(true)}>
                <SettingsIcon size={14} />
                <span>常备({state.pantry.length})</span>
              </PicnicButton>
            </div>
          </div>
        </header>

        <div className="empty-state">
          <img
            src={picnicBasketSoloUrl}
            alt="空采购篮"
            className="ll-solo-basket-img"
            width={168}
            height={168}
          />
          <h2 className="empty-title">菜篮子还是空的</h2>
          <p className="empty-desc">
            {pendingActiveMeals.length > 0
              ? '餐单已点好但尚未确认采购清单。确认菜单后，两人共享的买菜清单会自动汇总到这里。'
              : '先回菜单挑几道菜并确认这桌餐单，采购清单会按 2 人份自动汇总到这里。'}
          </p>
          <div className="row-wrap" style={{ justifyContent: 'center' }}>
            {pendingActiveMeals.length > 0 ? (
              <PicnicButton
                variant="primary"
                pill
                onClick={() => onOpenTonight(pendingActiveMeals[0].id)}
              >
                去餐单确认并生成清单
              </PicnicButton>
            ) : (
              <PicnicButton variant="primary" pill onClick={onGoMenu}>
                去菜单点一桌
              </PicnicButton>
            )}
          </div>
        </div>
      </div>
    )
  }

  const doneCount = meal.shopping.filter(item => item.status !== 'needed').length
  const totalCount = meal.shopping.length
  const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 100
  const daySlot = formatMealDaySlot(meal, today, tomorrow, yesterday)

  return (
    <div className="page-section stack-md picnic-shopping">
      <header className="page-topbar">
        <div className="topbar-row">
          <div style={{ minWidth: 0 }}>
            <h1 className="topbar-title">采购清单</h1>
            <div className="muted-copy tabular" style={{ fontSize: 12 }}>
              {daySlot} · 2 人份 · {meal.dishIds.length} 道菜
            </div>
          </div>
          <div className="topbar-actions">
            <span className="ll-hero-ribbon tabular" style={{ fontSize: 12.5, padding: '4px 12px' }}>
              已备 {doneCount}/{totalCount}
            </span>
            <PicnicButton size="sm" pill onClick={() => onOpenTonight(meal.id)}>
              <span>看餐单</span>
              <ChevronRightIcon size={14} />
            </PicnicButton>
          </div>
        </div>
      </header>

      {confirmedMeals.length > 1 && (
        <div className="mm-cat-strip" style={{ padding: '0 0 2px' }} aria-label="切换采购餐单">
          {confirmedMeals.map(candidate => {
            const label = formatMealDaySlot(candidate, today, tomorrow, yesterday)
            const active = candidate.id === meal.id
            return (
              <button
                key={candidate.id}
                type="button"
                aria-pressed={active}
                className={`mm-cat-btn ${active ? 'active' : ''}`}
                onClick={() => setSelectedMealId(candidate.id)}
              >
                {label}（{candidate.shopping.filter(i => i.status === 'needed').length}待买）
              </button>
            )
          })}
        </div>
      )}

      <div className="ll-shopping-stage">
        <div className="ll-shopping-basket-hero">
          <img
            src={picnicBasketStageUrl}
            alt="共同采购篮"
            className="ll-shopping-basket-img"
            width={480}
            height={210}
          />
        </div>

        <div className="ll-shopping-checklist-wrap ll-gingham-cherry-strong">
          <div className="ll-shopping-checklist-card">
            {totalCount > 0 && (
              <div style={{ marginBottom: 10 }}>
                <PicnicProgressBar percent={pct} label="采购完成进度" />
              </div>
            )}
            <ShoppingBoard meal={meal} hideSummaryBar />
          </div>
        </div>
      </div>
    </div>
  )
}

export default ShoppingPage
