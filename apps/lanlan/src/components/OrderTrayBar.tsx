import { isChef, isMealActive } from '../lib/domainView'
import { useApp } from '../state/AppContext'
import { PhotoFrame } from './PhotoFrame'
import { ChevronRightIcon, PlusIcon, SparkleIcon, TrashIcon } from './Icons'

type Props = {
  onOpenOrderSheet: () => void
  onOpenAiRecommend: () => void
  onNavigateDish: (id: string) => void
  onNavigateTonight: () => void
}

/** 手机端吸底悬浮点单托盘 */
export function MobileOrderTray({ onOpenOrderSheet }: { onOpenOrderSheet: () => void }) {
  const { state, tray } = useApp()
  if (!state || tray.dishIds.length === 0) return null

  const dishes = tray.dishIds
    .map(id => state.dishes.find(d => d.id === id))
    .filter((d): d is NonNullable<typeof d> => Boolean(d && !d.archived))

  if (dishes.length === 0) return null

  const first = dishes[0]
  const restLabel = dishes.length > 1 ? ` 等 ${dishes.length} 道` : ''

  return (
    <div className="floating-tray" role="region" aria-label="今晚餐单托盘">
      <button
        type="button"
        onClick={onOpenOrderSheet}
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          textAlign: 'left',
          minHeight: 44,
        }}
      >
        <div
          style={{
            width: 38,
            height: 38,
            borderRadius: 'var(--radius-media)',
            overflow: 'hidden',
            flexShrink: 0,
            background: 'var(--bg-card-fallback)',
            border: '1px solid var(--line-hairline)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {first.photo ? (
            <PhotoFrame photoId={first.photo} alt={first.title} size="thumb" ratio="1x1" />
          ) : (
            <span className="serif" style={{ fontSize: 14, fontWeight: 600, color: 'var(--accent)' }}>
              {dishes.length}
            </span>
          )}
        </div>
        <div style={{ minWidth: 0 }}>
          <div
            className="tabular"
            style={{
              fontSize: 14,
              fontWeight: 600,
              color: 'var(--ink-primary)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            已选 {dishes.length} 道 · {first.title}
            {restLabel}
          </div>
          <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
            {tray.slot === 'lunch' ? '午餐' : '晚餐'} · 点开核对并递单
          </div>
        </div>
      </button>

      <button
        type="button"
        className="btn btn-primary btn-compact"
        onClick={onOpenOrderSheet}
      >
        <span>去点单</span>
        <ChevronRightIcon size={15} />
      </button>
    </div>
  )
}

/** 桌面端右侧常驻今晚餐牌副栏 */
export function DesktopOrderAside({
  onOpenOrderSheet,
  onOpenAiRecommend,
  onNavigateDish,
  onNavigateTonight,
}: Props) {
  const { state, tray, toggleTrayDish, clearTray } = useApp()
  if (!state) return null

  const selectedDishes = tray.dishIds
    .map(id => state.dishes.find(d => d.id === id))
    .filter((d): d is NonNullable<typeof d> => Boolean(d && !d.archived))

  const activeMeals = state.meals.filter(isMealActive)
  const chef = isChef(state)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div>
          <h2 className="serif" style={{ margin: 0, fontSize: 17 }}>
            待点餐牌
          </h2>
          <div className="tabular" style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginTop: 2 }}>
            {selectedDishes.length > 0 ? `已挑 ${selectedDishes.length} 道菜` : '从左侧菜牌点 + 加入'}
          </div>
        </div>
        {selectedDishes.length > 0 && (
          <button
            type="button"
            className="btn btn-compact btn-ghost"
            onClick={clearTray}
          >
            清空
          </button>
        )}
      </div>

      {selectedDishes.length === 0 ? (
        <div
          style={{
            padding: '18px 14px',
            borderRadius: 'var(--radius-media)',
            background: 'var(--bg-paper)',
            border: '1px dashed var(--line-strong)',
            textAlign: 'center',
          }}
        >
          <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--ink-secondary)' }}>
            {chef ? '可先搭一桌菜谱，或等品鉴官点单。' : '挑几道今晚想吃的，一并递给主厨。'}
          </p>
          <button
            type="button"
            className="btn btn-secondary btn-sm btn-block"
            onClick={onOpenAiRecommend}
          >
            <SparkleIcon size={16} />
            <span>帮我配一桌</span>
          </button>
        </div>
      ) : (
        <>
          <ul
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              borderTop: '1px solid var(--line-hairline)',
            }}
          >
            {selectedDishes.map(dish => (
              <li
                key={dish.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '8px 0',
                  borderBottom: '1px solid var(--line-hairline)',
                }}
              >
                <button
                  type="button"
                  onClick={() => onNavigateDish(dish.id)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    textAlign: 'left',
                    fontSize: 14,
                    fontWeight: 500,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {dish.title}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`移出 ${dish.title}`}
                  onClick={() => toggleTrayDish(dish.id)}
                  style={{ minWidth: 36, minHeight: 36 }}
                >
                  <TrashIcon size={15} />
                </button>
              </li>
            ))}
          </ul>

          <button
            type="button"
            className="btn btn-primary btn-block"
            onClick={onOpenOrderSheet}
          >
            <PlusIcon size={16} />
            <span>核对并递交点单</span>
          </button>
        </>
      )}

      {activeMeals.length > 0 && (
        <div
          style={{
            paddingTop: 12,
            borderTop: '1px solid var(--line-hairline)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>进行中的餐期</div>
          {activeMeals.slice(0, 2).map(meal => (
            <button
              key={meal.id}
              type="button"
              onClick={onNavigateTonight}
              className="paper-block"
              style={{
                padding: '10px 12px',
                textAlign: 'left',
                background: 'var(--bg-paper)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div className="tabular" style={{ fontSize: 13, fontWeight: 600 }}>
                  {meal.date} · {meal.slot === 'lunch' ? '午餐' : '晚餐'}
                </div>
                <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                  {meal.dishIds.length} 道菜 ·{' '}
                  {meal.status === 'requested'
                    ? '待接单'
                    : meal.status === 'accepted'
                      ? '调整中'
                      : '已确认买菜'}
                </div>
              </div>
              <ChevronRightIcon size={16} />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
