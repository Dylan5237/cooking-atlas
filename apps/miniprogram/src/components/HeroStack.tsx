import { useEffect, useRef, useState } from 'react'
import { View, Text } from '@tarojs/components'
import type { Recipe } from '@cooking-atlas/shared'
import { Cover } from './Cover'
import Icon from './Icon'

const amount = (q: number | null | undefined, u: string) =>
  q == null ? (u === '适量' ? '适量' : '待核对') : `${Number(q.toFixed(2))} ${u}`

/**
 * 图鉴主卡叠卡组：
 * - 切卡时自动重置回正面（修复翻面残留）
 * - 支持左右滑切卡、正面直接点心形收藏、背面显式进详情
 */
export default function HeroStack({
  recipe,
  serial,
  index,
  total,
  cooked,
  favorite = false,
  sample = false,
  onDetail,
  onNext,
  onPrev,
  onToggleFavorite,
}: {
  recipe: Recipe
  serial: string
  index: number
  total: number
  cooked: number
  favorite?: boolean
  sample?: boolean
  onDetail: () => void
  onNext?: () => void
  onPrev?: () => void
  onToggleFavorite?: () => void
}) {
  const [flipped, setFlipped] = useState(false)
  const startX = useRef<number | null>(null)

  useEffect(() => {
    setFlipped(false)
  }, [recipe.id])

  return <View>
    <View
      className='stack'
      onTouchStart={e => {
        const touch = (e as any).touches?.[0]
        startX.current = touch?.clientX ?? touch?.pageX ?? null
      }}
      onTouchEnd={e => {
        if (startX.current === null) return
        const touch = (e as any).changedTouches?.[0]
        const endX = touch?.clientX ?? touch?.pageX
        if (typeof endX === 'number') {
          const dx = endX - startX.current
          if (dx <= -45) onNext?.()
          else if (dx >= 45) onPrev?.()
        }
        startX.current = null
      }}
    >
      <View className='stack-base' />
      <View className='stack-base second' />
      <View className={`hero-card ${flipped ? 'flipped' : ''}`} onClick={() => setFlipped(f => !f)}>
        <View className='card-rotor'>
          {/* 正面 */}
          <View className='face front'>
            <View className='card-top'>
              <Text className='ct-label'>我的菜谱</Text>
              <View className='card-top-right'>
                <Text className='ct-no'>NO. {serial}</Text>
                {onToggleFavorite && (
                  <View
                    className='card-fav'
                    onClick={e => {
                      e.stopPropagation()
                      onToggleFavorite()
                    }}
                  >
                    <Icon name={favorite ? 'heart-on' : 'heart'} size={18} />
                  </View>
                )}
              </View>
            </View>
            <View className='card-food'>
              <Cover url={recipe.coverUrl} sample={sample} size='lg' category={recipe.category} />
            </View>
            <Text className='card-title'>{recipe.title}</Text>
            <View className='card-foot'>
              <Text>{recipe.category} · {recipe.cookingMinutes || '—'} 分钟</Text>
              <Text>{cooked ? `记录 ${cooked} 次` : '暂无制作记录'}</Text>
            </View>
          </View>
          {/* 背面：配方摘要 + 显式详情入口 */}
          <View className='face back'>
            <Text className='back-label'>配方摘要 · {recipe.servings || 2} 人份</Text>
            <Text className='back-title'>{recipe.title}</Text>
            <View className='back-ingredients'>
              {(recipe.ingredients || []).slice(0, 3).map((i, idx) => (
                <Text key={idx}>{i.name} {amount(i.quantity, i.unit)}</Text>
              ))}
            </View>
            <Text className='back-step'>{recipe.steps?.[0]?.content || '做法待补充'}</Text>
            <View
              className='back-detail-btn'
              onClick={e => {
                e.stopPropagation()
                onDetail()
              }}
            >
              <Text>查看完整步骤 ›</Text>
            </View>
          </View>
        </View>
      </View>
    </View>
    <View className='flip-hint' onClick={onDetail}>
      <Text>轻点翻面看摘要 · 左右滑切换（{index + 1}/{total}）</Text>
    </View>
  </View>
}
