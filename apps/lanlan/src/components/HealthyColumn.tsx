import { useEffect, useRef, useState } from 'react'
import { uploadPhoto } from '../lib/api'
import { formatIngredientAmount, isChef } from '../lib/domainView'
import { healthyRecipes } from '../lib/healthyRecipes'
import { useApp } from '../state/AppContext'
import { PicnicButton } from './PicnicUI'

export function HealthyColumn({ onOpenDish }: { onOpenDish: (id: string) => void }) {
  const { state, executeCommand, isCommandBusy, pushToast } = useApp()
  const [adding, setAdding] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  if (!state) return null

  async function add({ image, source, ...recipe }: typeof healthyRecipes[number]) {
    if (pending.current) return
    const controller = new AbortController()
    const { signal } = controller
    pending.current = controller
    setAdding(recipe.title)
    try {
      const response = await fetch(image, { signal })
      if (!response.ok) throw new Error()
      const blob = await response.blob()
      const photo = await uploadPhoto(new File([blob], 'dish.webp', { type: blob.type }), signal)
      if (signal.aborted) return
      await executeCommand({
        type: 'addDish',
        dish: { ...recipe, photo: photo.id, servings: 2, category: '健康减脂' },
      }, { lockKey: 'addDish', successText: `已将「${recipe.title}」加入菜单` })
    } catch {
      if (!signal.aborted) pushToast({ kind: 'error', text: '未能加入菜单，请检查网络后重试' })
    } finally {
      pending.current = null
      if (!signal.aborted) setAdding('')
    }
  }

  return (
    <details className="healthy-column">
      <summary>健康减脂 <span>两人份 · {healthyRecipes.length} 道菜</span></summary>
      {healthyRecipes.map(recipe => {
        const existing = state.dishes.find(d => d.title === recipe.title && d.category === '健康减脂')
        return (
          <details key={recipe.title} className="healthy-recipe">
            <summary>
              <img src={recipe.image} alt="" loading="lazy" />
              {recipe.title}
            </summary>
            <p>{recipe.ingredients.map(i => i.name + ' ' + formatIngredientAmount(i)).join('、')}</p>
            <ol>{recipe.steps.map(step => <li key={step}>{step}</li>)}</ol>
            <footer>
              <a href={recipe.source} target="_blank" rel="noreferrer">参考照片来源 ↗</a>
              {existing ? (
                <PicnicButton size="sm" onClick={() => onOpenDish(existing.id)}>
                  {existing.archived ? '查看已归档菜品' : '查看菜单菜品'}
                </PicnicButton>
              ) : isChef(state) && (
                <PicnicButton size="sm" variant="olive" disabled={!!adding || isCommandBusy('addDish')}
                  loading={adding === recipe.title} onClick={() => add(recipe)}>加入菜单</PicnicButton>
              )}
            </footer>
          </details>
        )
      })}
    </details>
  )
}
