import { useEffect, useRef, useState } from 'react'
import Taro from '@tarojs/taro'
import { View, Text, Button } from '@tarojs/components'
import type { MealPlan, Recipe, ShoppingItem, ShoppingList } from '@cooking-atlas/shared'
import { classifyShoppingItem, formatShoppingQuantity, isPossibleStockNote } from '@cooking-atlas/shopping-engine'
import {displayShoppingHint} from '../services/weeklyUi'
import Icon from './Icon'

/**
 * 「买菜清单」页：
 * - 聚焦「还要买 N 项」与全宽进度条
 * - 显性动作：点行/勾选盒切换 待买 ↔ 已买；点右侧 [家里有] 确认家里够用后标为已备齐
 * - 冰箱或常备命中的未知用量食材留在待买列表，明确标注「家里可能有 · 请核对够不够」，不擅自排除
 * - 区分「需要购买的食材（置顶）」「看看家里还有没有（调料默认折叠）」「已备齐（沉底可撤销）」
 */
export default function ShoppingTab({
  plan,
  shopping,
  recipes,
  planComposition,
  isOwner,
  busy,
  onGoMenu,
  onGenerateShopping,
  onTogglePurchased,
  onMarkHave,
  onUndoReady,
  onCopyShopping,
  onOpenLog,
}: {
  plan: MealPlan | null
  shopping: ShoppingList | null
  recipes: Recipe[]
  planComposition: string
  isOwner: boolean
  busy: boolean
  onGoMenu: () => void
  onGenerateShopping: (planId: string) => void
  onTogglePurchased: (item: ShoppingItem) => void
  onMarkHave: (item: ShoppingItem) => void
  onUndoReady: (item: ShoppingItem) => void
  onCopyShopping: () => void
  onOpenLog: () => void
}) {
  const [showCondiments, setShowCondiments] = useState(false)
  const [showReady, setShowReady] = useState(false)
  const [leavingMap, setLeavingMap] = useState<Record<string, 'purchased' | 'have'>>({})
  const [readyBump, setReadyBump] = useState(false)

  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const bumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevReadyCountRef = useRef<number | null>(null)
  const onToggleRef = useRef(onTogglePurchased)
  onToggleRef.current = onTogglePurchased
  const onMarkHaveRef = useRef(onMarkHave)
  onMarkHaveRef.current = onMarkHave

  const readyCountNow = shopping ? shopping.items.filter(i => i.status !== 'needed').length : 0

  useEffect(() => () => {
    for (const t of timersRef.current.values()) clearTimeout(t)
    timersRef.current.clear()
    if (bumpTimerRef.current) clearTimeout(bumpTimerRef.current)
  }, [])

  useEffect(() => {
    for (const t of timersRef.current.values()) clearTimeout(t)
    timersRef.current.clear()
    setLeavingMap({})
    prevReadyCountRef.current = null
  }, [shopping?.id])

  useEffect(() => {
    const prev = prevReadyCountRef.current
    prevReadyCountRef.current = readyCountNow
    if (prev !== null && readyCountNow > prev) {
      if (bumpTimerRef.current) clearTimeout(bumpTimerRef.current)
      setReadyBump(true)
      bumpTimerRef.current = setTimeout(() => {
        bumpTimerRef.current = null
        setReadyBump(false)
      }, 360)
    }
  }, [readyCountNow])

  const triggerRowLeave = (item: ShoppingItem, kind: 'purchased' | 'have') => {
    if (!isOwner) {
      if (kind === 'have') onMarkHaveRef.current(item)
      else onToggleRef.current(item)
      return
    }
    if (leavingMap[item.id] || timersRef.current.has(item.id)) return
    setLeavingMap(m => ({ ...m, [item.id]: kind }))
    const timer = setTimeout(() => {
      timersRef.current.delete(item.id)
      setLeavingMap(m => {
        const next = { ...m }
        delete next[item.id]
        return next
      })
      if (kind === 'have') onMarkHaveRef.current(item)
      else onToggleRef.current(item)
    }, 220)
    timersRef.current.set(item.id, timer)
  }

  if (!plan || !shopping) {
    return <View className='empty'>
      <Text className='h3'>还没有买菜清单</Text>
      {plan?.status === 'confirmed' && isOwner ? (
        <Button className='cta' onClick={() => onGenerateShopping(plan.id)} loading={busy}>
          生成买菜清单
        </Button>
      ) : (
        <View>
          <Text className='subtitle'>
            {isOwner ? '掌勺者确认要做的菜单后，' : '掌勺者确认菜单后，'}{'\n'}{isOwner ? '这里就会自动生成买菜清单。' : '这里就会出现买菜清单。'}
          </Text>
          <Button className='cta' onClick={onGoMenu}>{isOwner ? '去选菜搭配 →' : '去点菜 →'}</Button>
        </View>
      )}
    </View>
  }

  const total = shopping.items.length
  const neededAll = shopping.items.filter(i => i.status === 'needed')
  const freshNeeded = neededAll.filter(i => classifyShoppingItem(i.name) === 'fresh')
  const condimentNeeded = neededAll.filter(i => classifyShoppingItem(i.name) === 'condiment')
  const readyItems = shopping.items.filter(i => i.status !== 'needed')
  const purchasedCount = shopping.items.filter(i => i.status === 'purchased').length
  const haveCount = shopping.items.filter(i => i.status === 'have').length
  const readyCount = readyItems.length
  const percent = total ? Math.round((readyCount / total) * 100) : 0
  const mealLabel = plan.mealType === 'lunch' ? '午餐' : '晚餐'

  const sourceLabel = (item: ShoppingItem) => {
    const names = (item.sourceRecipeIds || [])
      .map(id => recipes.find(r => r.id === id)?.title)
      .filter(Boolean) as string[]
    if (!names.length) return ''
    if (names.length === 1) return `做 ${names[0]}`
    return `${names.slice(0, 2).join('、')}${names.length > 2 ? `等${names.length}道` : '共用'}`
  }

  const condimentPreview = condimentNeeded
    .slice(0, 3)
    .map(i => `${i.name}(${formatShoppingQuantity(i.quantity, i.unit)})`)
    .join('、') + (condimentNeeded.length > 3 ? '…' : '')

  const renderNeededRow = (item: ShoppingItem) => {
    const qtyText = formatShoppingQuantity(item.quantity, item.unit)
    const srcText = sourceLabel(item)
    const needVerifyQty = item.quantity === null && /待补充|待核对/.test(qtyText)
    const possibleStock = isPossibleStockNote(item.note)
    const leaving = leavingMap[item.id]
    return <View key={item.id} className={`shop-row${leaving ? ' is-leaving' : ''}${leaving === 'purchased' ? ' bought' : ''}`}>
      <View className='check-hit' onClick={() => triggerRowLeave(item, 'purchased')}>
        <View className={`check${leaving ? ' done' : ''}`}>
          {leaving ? <Icon name={leaving === 'have' ? 'home' : 'check'} size={15} tone='light' /> : null}
        </View>
      </View>
      <View className='name' onClick={() => triggerRowLeave(item, 'purchased')}>
        <Text className='shop-item-title'>{item.name}</Text>
        {(srcText || needVerifyQty) && (
          <Text className='shop-item-sub'>
            {[srcText, needVerifyQty ? '用量需按实际核对' : ''].filter(Boolean).join(' · ')}
          </Text>
        )}
        {possibleStock && (
          <View className='stock-hint-pill'>
            <Text>{displayShoppingHint(item.note)}</Text>
          </View>
        )}
      </View>
      <Text className='qty'>{qtyText}</Text>
      {isOwner && (
        <View className='have-pill' onClick={() => triggerRowLeave(item, 'have')}>
          <Text>家里有</Text>
        </View>
      )}
    </View>
  }

  return <View>
    <View className='head-row' style={{ marginTop: Taro.pxTransform(12) }}>
      <Text className='h2'>买菜清单</Text>
      <Text className='pill'>{plan.servings}人{mealLabel}</Text>
    </View>
    <Text className='subtitle'>{plan.title} · {planComposition}</Text>

    {/* 全宽采购进度卡：聚焦还需准备几项 */}
    <View className='shop-hero'>
      <View className='shop-hero-inner'>
        <View className='shop-hero-top'>
          <Text className='shop-hero-main'>
            {neededAll.length > 0 ? `还需准备 ${neededAll.length} 项` : '食材都备齐了'}
          </Text>
          <Text className='shop-hero-pct'>{percent}%</Text>
        </View>
        <View className='meter'>
          <View className='meter-fill' style={{ width: `${percent}%` }} />
        </View>
        <Text className='shop-hero-sub'>
          共 {total} 项 · 已买 {purchasedCount} · 家里有 {haveCount}
        </Text>
      </View>
    </View>

    {/* 1. 需要准备的食材（置顶） */}
    <View className='shop-head'>
      <Text className='shop-head-title'>需要准备的食材（{freshNeeded.length} 项）</Text>
      <Text>{isOwner ? '点一下标为已买' : '可以查看和复制清单'}</Text>
    </View>
    <View className='shop-group'>
      {freshNeeded.length > 0
        ? freshNeeded.map(renderNeededRow)
        : <View className='shop-done-empty'><Text>主要食材都齐了</Text></View>}
    </View>

    {/* 2. 看看家里还有没有（调料默认折叠） */}
    {condimentNeeded.length > 0 && (
      <View className='shop-fold-card'>
        <View className='shop-fold-head' onClick={() => setShowCondiments(v => !v)}>
          <Text className='shop-fold-title'>
            {showCondiments ? '▾' : '▸'} 看看家里还有没有（{condimentNeeded.length} 项调料）
          </Text>
          <Text className='textbtn'>{showCondiments ? '收起' : '展开'}</Text>
        </View>
        {!showCondiments && (
          <Text className='shop-fold-preview'>{condimentPreview}</Text>
        )}
        {showCondiments && (
          <View className='shop-fold-list'>
            {condimentNeeded.map(renderNeededRow)}
          </View>
        )}
      </View>
    )}

    {/* 3. 已备齐（沉底归类，可一键撤销） */}
    {readyItems.length > 0 && (
      <View className='shop-ready-wrap'>
        <View className='shop-head' onClick={() => setShowReady(v => !v)}>
          <Text className={`shop-head-title${readyBump ? ' is-bumped' : ''}`}>
            {showReady ? '▾' : '▸'} 已备齐（{readyItems.length} 项）
          </Text>
          <Text className='textbtn'>{showReady ? '收起' : '展开'}</Text>
        </View>
        {showReady && (
          <View className='shop-group ready'>
            {readyItems.map(item => {
              const qtyText = formatShoppingQuantity(item.quantity, item.unit)
              const tag = item.status === 'purchased' ? '已买' : '家里有'
              return <View key={item.id} className={`shop-row done ${item.status === 'purchased' ? 'bought' : ''}`}>
                <View className='check-hit' onClick={() => isOwner && onUndoReady(item)}>
                  <View className='check done'>
                    {item.status === 'have' ? <Icon name='home' size={15} tone='light' /> : <Icon name='check' size={15} tone='light' />}
                  </View>
                </View>
                <View className='name'>
                  <Text className='shop-item-title'>{item.name}</Text>
                  <Text className='ready-tag'>{tag}</Text>
                </View>
                <Text className='qty'>{qtyText}</Text>
                {isOwner && (
                  <Text className='undo-link' onClick={() => onUndoReady(item)}>撤销</Text>
                )}
              </View>
            })}
          </View>
        )}
      </View>
    )}

    {/* 底部操作：复制清单 + 做菜记录闭环 */}
    <View className='shop-actions'>
      {neededAll.length > 0 && (
        <Button className='cta ghost' onClick={onCopyShopping}>
          复制买菜清单（{neededAll.length} 项）
        </Button>
      )}
      {isOwner ? (
        <Button
          className={neededAll.length === 0 ? 'cta' : 'linkline'}
          onClick={onOpenLog}
        >
          做完这顿了？记一下心得 →
        </Button>
      ) : (
        <View className='tip'>可以查看和复制清单；买齐或确认库存由掌勺者来勾选。</View>
      )}
    </View>
  </View>
}
