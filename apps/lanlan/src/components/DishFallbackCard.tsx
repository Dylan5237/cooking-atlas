import type { Dish } from '../../contract'

type Props = {
  dish: Pick<Dish, 'title' | 'category' | 'ingredients' | 'signature'>
  ratio?: '4x3' | '16x10' | '1x1'
}

export function DishFallbackCard({ dish, ratio = '4x3' }: Props) {
  const ratioClass = ratio === '16x10' ? 'ratio-16x10' : ratio === '1x1' ? 'ratio-1x1' : 'ratio-4x3'
  if (ratio === '1x1') {
    const label = (dish.category || dish.title).slice(0, 2)
    return (
      <div className={`fallback-plaque ${ratioClass}`} aria-label={dish.title}>
        <span
          className="serif"
          style={{ fontSize: 14, fontWeight: 600, color: 'var(--ink-secondary)' }}
        >
          {label}
        </span>
      </div>
    )
  }

  const ingredientSummary = dish.ingredients
    .slice(0, 3)
    .map(item => item.name)
    .join(' · ')

  return (
    <div className={`fallback-plaque ${ratioClass}`} aria-label={dish.title}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
        <span className="fallback-plaque-cat">{dish.category || '私房菜牌'}</span>
        {dish.signature && <span className="tag tag-accent">招牌</span>}
      </div>
      <div className="fallback-plaque-title">{dish.title}</div>
      <div className="fallback-plaque-sub">
        {ingredientSummary || '待补食材与成品照'}
      </div>
    </div>
  )
}
