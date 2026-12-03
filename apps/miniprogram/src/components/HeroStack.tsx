import { useEffect, useRef, useState } from 'react'
import { View, Text } from '@tarojs/components'
import type { Recipe } from '@cooking-atlas/shared'
import { Cover } from './Cover'
import Icon from './Icon'

const amount = (q: number | null | undefined, u: string) =>
  q == null ? (u === '适量' ? '适量' : '待核对') : `${Number(q.toFixed(2))} ${u}`

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))

function wheelCardStyle(p: number, slot: number) {
  const angleDeg = p * 13
  const rad = (angleDeg * Math.PI) / 180
  const txPct = Math.sin(rad) * 235
  const tyPct = (1 - Math.cos(rad)) * 270
  const scale = Math.max(0.74, 1 - Math.abs(p) * 0.12)
  const absP = Math.abs(p)
  const opacity = absP <= 1 ? 1 - absP * 0.1 : Math.max(0, 0.9 * (1 - (absP - 1) / 0.85))
  const zIndex = Math.round(30 - absP * 10)
  return {
    transform: `translate3d(${txPct.toFixed(2)}%, ${tyPct.toFixed(2)}%, 0) rotate(${angleDeg.toFixed(2)}deg) scale(${scale.toFixed(3)})`,
    opacity: Number(opacity.toFixed(3)),
    zIndex,
    pointerEvents: Math.abs(slot) <= 1 ? ('auto' as const) : ('none' as const),
  }
}

/**
 * 图鉴轮盘叠卡组：
 * - 以圆弧轮盘展示当前卡与左右相邻真实菜谱（key 绑定无界 absIdx，转动时平滑沿弧过渡，不消失）
 * - 支持横向跟手转动（带 x/y 轴锁，不阻断页面纵向滚动）、点两侧卡或点「下一张」同源转动
 * - 转动时离中卡片一边退去一边翻回正面，点中央卡片正面可翻转看摘要，点收藏心形直接收藏
 */
export default function HeroStack({
  recipes,
  wheelIndex,
  favoriteIds,
  sampleCoverIds,
  cookedCountMap,
  onDetail,
  onNext,
  onPrev,
  onToggleFavorite,
}: {
  recipes: Recipe[]
  wheelIndex: number
  favoriteIds: string[]
  sampleCoverIds: string[]
  cookedCountMap: Record<string, number>
  onDetail: (recipe: Recipe) => void
  onNext: () => void
  onPrev: () => void
  onToggleFavorite?: (recipeId: string) => void
}) {
  const total = recipes.length
  const [flippedAbsIdx, setFlippedAbsIdx] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dragX, setDragX] = useState(0)

  const draggingRef = useRef(false)
  draggingRef.current = dragging
  const startPosRef = useRef<{ x: number; y: number } | null>(null)
  const lockAxisRef = useRef<null | 'x' | 'y'>(null)
  const lastDragXRef = useRef(0)
  const didSwipeRef = useRef(false)
  const swipeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (swipeTimerRef.current) clearTimeout(swipeTimerRef.current)
  }, [])

  // 轮盘转动后清空翻面状态：旧卡在转向侧位时顺带翻回正面，新中心卡正面朝上
  useEffect(() => {
    setFlippedAbsIdx(null)
  }, [wheelIndex])

  if (!total) return null

  const slots = total === 1 ? [0] : [-2, -1, 0, 1, 2]
  const centerNorm = ((wheelIndex % total) + total) % total
  const centerRecipe = recipes[centerNorm]
  const dragProgress = dragging ? dragX / 190 : 0

  const scheduleClearSwipe = () => {
    if (swipeTimerRef.current) clearTimeout(swipeTimerRef.current)
    swipeTimerRef.current = setTimeout(() => {
      swipeTimerRef.current = null
      didSwipeRef.current = false
    }, 240)
  }

  const finishDrag = () => {
    const finalDx = lastDragXRef.current
    const swiped = draggingRef.current || didSwipeRef.current
    startPosRef.current = null
    lockAxisRef.current = null
    lastDragXRef.current = 0
    setDragging(false)
    setDragX(0)
    if (!swiped) return

    if (total > 1 && finalDx <= -42) {
      onNext()
    } else if (total > 1 && finalDx >= 42) {
      onPrev()
    }
    scheduleClearSwipe()
  }

  return <View>
    <View
      className='stack'
      onTouchStart={e => {
        if (swipeTimerRef.current) {
          clearTimeout(swipeTimerRef.current)
          swipeTimerRef.current = null
        }
        didSwipeRef.current = false
        lockAxisRef.current = null
        lastDragXRef.current = 0
        const touch = (e as any).touches?.[0]
        const x = touch?.clientX ?? touch?.pageX
        const y = touch?.clientY ?? touch?.pageY
        startPosRef.current = typeof x === 'number' && typeof y === 'number' ? { x, y } : null
      }}
      onTouchMove={e => {
        const start = startPosRef.current
        if (!start) return
        const touch = (e as any).touches?.[0]
        const curX = touch?.clientX ?? touch?.pageX
        const curY = touch?.clientY ?? touch?.pageY
        if (typeof curX !== 'number' || typeof curY !== 'number') return
        const dx = curX - start.x
        const dy = curY - start.y
        if (lockAxisRef.current === null) {
          if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
          lockAxisRef.current = Math.abs(dx) > Math.abs(dy) * 1.15 ? 'x' : 'y'
        }
        if (lockAxisRef.current !== 'x') return
        didSwipeRef.current = true
        if (typeof (e as any).preventDefault === 'function') (e as any).preventDefault()
        const limit = total > 1 ? 200 : 60
        const clamped = clamp(dx, -limit, limit)
        if (Math.abs(clamped - lastDragXRef.current) >= 4) {
          lastDragXRef.current = clamped
          setDragX(clamped)
          if (!draggingRef.current) setDragging(true)
        }
      }}
      onTouchEnd={finishDrag}
      onTouchCancel={finishDrag}
    >
      {slots.map(slot => {
        const absIdx = wheelIndex + slot
        const norm = ((absIdx % total) + total) % total
        const r = recipes[norm]
        const serial = String(norm + 1).padStart(3, '0')
        const isCenter = slot === 0
        const isFlipped = flippedAbsIdx === absIdx
        const favorite = favoriteIds.includes(r.id)
        const sample = sampleCoverIds.includes(r.id)
        const cooked = cookedCountMap[r.id] || 0
        const p = slot + dragProgress
        const sideCls = slot < 0 ? ' is-left' : slot > 0 ? ' is-right' : ' is-center'

        return <View
          key={absIdx}
          className={`wheel-card${sideCls}${dragging ? ' is-dragging' : ''}${isFlipped ? ' flipped' : ''}`}
          style={wheelCardStyle(p, slot)}
          onClick={() => {
            if (didSwipeRef.current) {
              didSwipeRef.current = false
              return
            }
            if (slot < 0) {
              onPrev()
            } else if (slot > 0) {
              onNext()
            } else {
              setFlippedAbsIdx(prev => (prev === absIdx ? null : absIdx))
            }
          }}
        >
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
                        if (!isCenter) return
                        e.stopPropagation()
                        onToggleFavorite(r.id)
                      }}
                    >
                      <Icon name={favorite ? 'heart-on' : 'heart'} size={18} />
                    </View>
                  )}
                </View>
              </View>
              <View className='card-food'>
                <Cover url={r.coverUrl} sample={sample} size='lg' category={r.category} />
              </View>
              <Text className='card-title'>{r.title}</Text>
              <View className='card-foot'>
                <Text>{r.category} · {r.cookingMinutes || '—'} 分钟</Text>
                <Text>{cooked ? `已记录 ${cooked} 次` : '还没记录过'}</Text>
              </View>
            </View>
            {/* 背面：仅中心卡/翻转过渡卡渲染详细背面 */}
            <View className='face back'>
              {(isCenter || isFlipped) && (
                <>
                  <Text className='back-label'>食材与做法 · 可做 {r.servings || 2} 人份</Text>
                  <Text className='back-title'>{r.title}</Text>
                  <View className='back-ingredients'>
                    {(r.ingredients || []).slice(0, 3).map((i, idx) => (
                      <Text key={idx}>{i.name} {amount(i.quantity, i.unit)}</Text>
                    ))}
                  </View>
                  <Text className='back-step'>{r.steps?.[0]?.content || '还没写做法，点下方可以补充'}</Text>
                  <View
                    className='back-detail-btn'
                    onClick={e => {
                      e.stopPropagation()
                      onDetail(r)
                    }}
                  >
                    <Text>查看完整做法 ›</Text>
                  </View>
                </>
              )}
            </View>
          </View>
        </View>
      })}
    </View>
    <View className='flip-hint' onClick={() => onDetail(centerRecipe)}>
      <Text>轻点卡片看做法 · 左右滑或点两侧转动（{centerNorm + 1}/{total}）</Text>
    </View>
  </View>
}
