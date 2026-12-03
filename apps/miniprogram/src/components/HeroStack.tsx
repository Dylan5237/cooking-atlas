import { useEffect, useRef, useState } from 'react'
import { View, Text } from '@tarojs/components'
import type { Recipe } from '@cooking-atlas/shared'
import { Cover } from './Cover'
import Icon from './Icon'

const amount = (q: number | null | undefined, u: string) =>
  q == null ? (u === '适量' ? '适量' : '待核对') : `${Number(q.toFixed(2))} ${u}`

type CardPhase = 'idle' | 'dragging' | 'leaving-next' | 'leaving-prev' | 'entering' | 'settling'

/**
 * 图鉴主卡叠卡组：
 * - 支持横向跟手拖曳（带方向锁定，不干扰纵向页面滚动）
 * - 切卡时先滑出视野再无闪回切到下一张正面并轻弹落位，按钮切卡复用同一套动效
 * - 防止滑卡松手误触翻面，支持正面直接点心形收藏、背面显式进详情
 */
export default function HeroStack({
  recipe,
  serial,
  index,
  total,
  cooked,
  favorite = false,
  sample = false,
  switchTrigger,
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
  switchTrigger?: { seq: number; dir: 'next' | 'prev' }
  onDetail: () => void
  onNext?: () => void
  onPrev?: () => void
  onToggleFavorite?: () => void
}) {
  const [flipped, setFlipped] = useState(false)
  const [suppressFlipAnim, setSuppressFlipAnim] = useState(false)
  const [phase, setPhase] = useState<CardPhase>('idle')
  const [dragX, setDragX] = useState(0)

  const phaseRef = useRef<CardPhase>('idle')
  phaseRef.current = phase
  const onNextRef = useRef(onNext)
  onNextRef.current = onNext
  const onPrevRef = useRef(onPrev)
  onPrevRef.current = onPrev

  const startPosRef = useRef<{ x: number; y: number } | null>(null)
  const lockAxisRef = useRef<null | 'x' | 'y'>(null)
  const lastDragXRef = useRef(0)
  const didSwipeRef = useRef(false)
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([])
  const lastSeqRef = useRef(0)

  const clearTimers = () => {
    for (const t of timersRef.current) clearTimeout(t)
    timersRef.current = []
  }

  const schedule = (fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timersRef.current = timersRef.current.filter(x => x !== id)
      fn()
    }, ms)
    timersRef.current.push(id)
  }

  useEffect(() => () => clearTimers(), [])

  const triggerSwitch = (dir: 'next' | 'prev') => {
    const cur = phaseRef.current
    if (cur === 'leaving-next' || cur === 'leaving-prev' || cur === 'entering' || total <= 1) return
    clearTimers()
    didSwipeRef.current = true
    setPhase(dir === 'next' ? 'leaving-next' : 'leaving-prev')
    schedule(() => {
      setSuppressFlipAnim(true)
      setFlipped(false)
      setDragX(0)
      lastDragXRef.current = 0
      if (dir === 'next') onNextRef.current?.()
      else onPrevRef.current?.()
      setPhase('entering')
      schedule(() => {
        setPhase('settling')
        schedule(() => {
          setPhase('idle')
          setSuppressFlipAnim(false)
          didSwipeRef.current = false
        }, 230)
      }, 30)
    }, 170)
  }

  useEffect(() => {
    if (!switchTrigger || switchTrigger.seq === lastSeqRef.current) return
    lastSeqRef.current = switchTrigger.seq
    triggerSwitch(switchTrigger.dir)
  }, [switchTrigger])

  // 外部直接变更菜谱（如新增/删除复位第 0 张）时重置回正面
  useEffect(() => {
    if (phaseRef.current === 'idle') {
      setFlipped(false)
    }
  }, [recipe.id])

  const finishDrag = () => {
    const finalDx = lastDragXRef.current
    const wasDragging = phaseRef.current === 'dragging' || didSwipeRef.current
    startPosRef.current = null
    lockAxisRef.current = null
    if (!wasDragging) return

    if (finalDx <= -52 && total > 1) {
      triggerSwitch('next')
      return
    }
    if (finalDx >= 52 && total > 1) {
      triggerSwitch('prev')
      return
    }
    setDragX(0)
    lastDragXRef.current = 0
    setPhase('settling')
    schedule(() => setPhase('idle'), 230)
    schedule(() => {
      didSwipeRef.current = false
    }, 260)
  }

  const dragStyle = phase === 'dragging'
    ? {
        transform: `translate3d(${dragX}px, ${Math.round(Math.abs(dragX) * 0.06)}px, 0) rotate(${((flipped ? -0.5 : -2.5) + dragX * 0.045).toFixed(2)}deg)`,
        opacity: Number(Math.max(0.76, 1 - Math.abs(dragX) / 420).toFixed(2)),
      }
    : undefined

  const stackActive =
    (phase === 'dragging' && Math.abs(dragX) > 10) ||
    phase === 'leaving-next' ||
    phase === 'leaving-prev'

  return <View>
    <View
      className={`stack${stackActive ? ' is-active' : ''}`}
      onTouchStart={e => {
        const cur = phaseRef.current
        if (cur === 'leaving-next' || cur === 'leaving-prev' || cur === 'entering') return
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
        const clamped = Math.max(-180, Math.min(180, dx))
        if (Math.abs(clamped - lastDragXRef.current) >= 3) {
          lastDragXRef.current = clamped
          setDragX(clamped)
          if (phaseRef.current !== 'dragging') setPhase('dragging')
        }
      }}
      onTouchEnd={finishDrag}
      onTouchCancel={finishDrag}
    >
      <View className='stack-base' />
      <View className='stack-base second' />
      <View
        className={`hero-card${flipped ? ' flipped' : ''}${suppressFlipAnim ? ' no-flip-anim' : ''}${phase !== 'idle' ? ` is-${phase}` : ''}`}
        style={dragStyle}
        onClick={() => {
          if (didSwipeRef.current || phaseRef.current !== 'idle') {
            didSwipeRef.current = false
            return
          }
          setFlipped(f => !f)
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
              <Text>{cooked ? `已记录 ${cooked} 次` : '还没记录过'}</Text>
            </View>
          </View>
          {/* 背面：食材与做法摘要 + 显式详情入口 */}
          <View className='face back'>
            <Text className='back-label'>食材与做法 · 可做 {recipe.servings || 2} 人份</Text>
            <Text className='back-title'>{recipe.title}</Text>
            <View className='back-ingredients'>
              {(recipe.ingredients || []).slice(0, 3).map((i, idx) => (
                <Text key={idx}>{i.name} {amount(i.quantity, i.unit)}</Text>
              ))}
            </View>
            <Text className='back-step'>{recipe.steps?.[0]?.content || '还没写做法，点下方可以补充'}</Text>
            <View
              className='back-detail-btn'
              onClick={e => {
                e.stopPropagation()
                onDetail()
              }}
            >
              <Text>查看完整做法 ›</Text>
            </View>
          </View>
        </View>
      </View>
    </View>
    <View className='flip-hint' onClick={onDetail}>
      <Text>轻点卡片看做法 · 左右滑切换（{index + 1}/{total}）</Text>
    </View>
  </View>
}
