import type { Dish } from '../../contract'
import '../styles/editorial.css'

type Props = {
  dish: Pick<Dish, 'title' | 'category' | 'ingredients' | 'signature'>
  ratio?: '4x3' | '16x10' | '1x1'
}

export function DishFallbackCard({ dish, ratio = '4x3' }: Props) {
  const ratioClass = ratio === '16x10' ? 'ratio-16x10' : ratio === '1x1' ? 'ratio-1x1' : 'ratio-4x3'
  if (ratio === '1x1') {
    const label = (dish.category || dish.title).trim().slice(0, 2) || '菜'
    return (
      <div className={`fallback-plaque ${ratioClass}`} aria-label={dish.title}>
        {dish.signature && <span className="fallback-plaque-mini-dot" aria-hidden="true" />}
        <span className="fallback-plaque-mini">{label}</span>
      </div>
    )
  }

  const ingredientSummary = dish.ingredients
    .slice(0, 3)
    .map(item => item.name)
    .join(' · ')

  return (
    <div className={`fallback-plaque ${ratioClass}`} aria-label={dish.title}>
      <div className="fallback-plaque-head">
        <span className="fallback-plaque-cat">{dish.category || '私房菜牌'}</span>
        {dish.signature && <span className="tag tag-accent">招牌</span>}
      </div>

      <div className="fallback-plaque-center">
        <div className="fallback-plaque-title">{dish.title}</div>
        <span className="fallback-plaque-rule" aria-hidden="true" />
      </div>

      <div className="fallback-plaque-sub">
        {ingredientSummary || (ratio === '16x10' ? '做完顺手拍一张，添上成品照' : '留白待拍')}
      </div>
    </div>
  )
}
