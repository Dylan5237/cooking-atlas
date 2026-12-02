import { useState } from 'react'
import Taro from '@tarojs/taro'
import { View, Text, Button } from '@tarojs/components'
import type { MealPlan, Recipe, ShoppingItem, ShoppingList } from '@cooking-atlas/shared'
import { classifyShoppingItem, formatShoppingQuantity } from '@cooking-atlas/shopping-engine'
import Icon from './Icon'

/**
 * 「采购清单」页重构：
 * - 聚焦「还要买 N 项」与全宽进度条
 * - 拆分显性动作：点左侧/行切换 待购 ↔ 已购买，点右侧 [家有] 标为家中已有
 * - 区分「生鲜与主菜（置顶）」「常备调料核对（默认折叠）」「家中已有 & 已购买（沉底可撤销）」
 * - 应用 formatShoppingQuantity 向上取整/步进规则并透出共用菜品来源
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
  // 已备齐区默认折叠：首屏留给待购项与底部操作，需要撤销时再展开
  const [showReady, setShowReady] = useState(false)

  if (!plan || !shopping) {
    return <View className='empty'>
      <Text className='h3'>还没有采购清单</Text>
      {plan?.status === 'confirmed' && isOwner ? (
        <Button className='cta' onClick={() => onGenerateShopping(plan.id)} loading={busy}>
          生成采购清单
        </Button>
      ) : (
        <View>
          {/* 家人没有确认权限：只说明清单由掌勺者生成，入口指向点菜 */}
          <Text className='subtitle'>
            {isOwner ? '只有掌勺者确认过的菜单，' : '掌勺者确认菜单后，'}{'\n'}{isOwner ? '才会生成采购清单。' : '这里会出现采购清单。'}
          </Text>
          <Button className='cta' onClick={onGoMenu}>{isOwner ? '去确认菜单 →' : '去点菜 →'}</Button>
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
    if (names.length === 1) return `用于 ${names[0]}`
    return `${names.slice(0, 2).join('、')}${names.length > 2 ? `等${names.length}道` : '共用'}`
  }

  const condimentPreview = condimentNeeded
    .slice(0, 3)
    .map(i => `${i.name}(${formatShoppingQuantity(i.quantity, i.unit)})`)
    .join('、') + (condimentNeeded.length > 3 ? '…' : '')

  const renderNeededRow = (item: ShoppingItem) => {
    const qtyText = formatShoppingQuantity(item.quantity, item.unit)
    const srcText = sourceLabel(item)
    const needVerify = item.quantity === null && /待补充|待核对/.test(qtyText)
    return <View key={item.id} className='shop-row'>
      <View className='check-hit' onClick={() => onTogglePurchased(item)}>
        <View className='check' />
      </View>
      <View className='name' onClick={() => onTogglePurchased(item)}>
        <Text className='shop-item-title'>{item.name}</Text>
        {(srcText || needVerify) && (
          <Text className='shop-item-sub'>
            {[srcText, needVerify ? '需按实际用量核对' : ''].filter(Boolean).join(' · ')}
          </Text>
        )}
      </View>
      <Text className='qty'>{qtyText}</Text>
      {isOwner && (
        <View className='have-pill' onClick={() => onMarkHave(item)}>
          <Text>家有</Text>
        </View>
      )}
    </View>
  }

  return <View>
    <View className='head-row' style={{ marginTop: Taro.pxTransform(12) }}>
      <Text className='h2'>采购清单</Text>
      <Text className='pill'>{plan.servings}人{mealLabel}</Text>
    </View>
    <Text className='subtitle'>{plan.title} · {planComposition}</Text>

    {/* 全宽采购进度卡：聚焦还要买几项 */}
    <View className='shop-hero'>
      <View className='shop-hero-inner'>
        <View className='shop-hero-top'>
          <Text className='shop-hero-main'>
            {neededAll.length > 0 ? `还要买 ${neededAll.length} 项` : '全部已备齐'}
          </Text>
          <Text className='shop-hero-pct'>{percent}%</Text>
        </View>
        <View className='meter'>
          <View className='meter-fill' style={{ width: `${percent}%` }} />
        </View>
        <Text className='shop-hero-sub'>
          共 {total} 项 · 已购 {purchasedCount} · 家中已有 {haveCount}
        </Text>
      </View>
    </View>

    {/* 1. 生鲜与主菜（置顶） */}
    <View className='shop-head'>
      <Text className='shop-head-title'>生鲜与主菜（待购 {freshNeeded.length} 项）</Text>
      <Text>{isOwner ? '勾选即已买' : '只读清单'}</Text>
    </View>
    <View className='shop-group'>
      {freshNeeded.length > 0
        ? freshNeeded.map(renderNeededRow)
        : <View className='shop-done-empty'><Text>生鲜与主菜已全部备齐</Text></View>}
    </View>

    {/* 2. 常备调料核对（默认折叠） */}
    {condimentNeeded.length > 0 && (
      <View className='shop-fold-card'>
        <View className='shop-fold-head' onClick={() => setShowCondiments(v => !v)}>
          <Text className='shop-fold-title'>
            {showCondiments ? '▾' : '▸'} 常备调料核对（待核对 {condimentNeeded.length} 项）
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

    {/* 3. 家中已有 & 已购买（沉底归类，可一键撤销） */}
    {readyItems.length > 0 && (
      <View className='shop-ready-wrap'>
        <View className='shop-head' onClick={() => setShowReady(v => !v)}>
          <Text className='shop-head-title'>
            {showReady ? '▾' : '▸'} 家中已有 & 已购买（{readyItems.length} 项）
          </Text>
          <Text className='textbtn'>{showReady ? '收起' : '展开'}</Text>
        </View>
        {showReady && (
          <View className='shop-group ready'>
            {readyItems.map(item => {
              const qtyText = formatShoppingQuantity(item.quantity, item.unit)
              const tag = item.status === 'purchased' ? '已购买' : item.note === '冰箱已有' ? '冰箱已有' : '家中已有'
              return <View key={item.id} className={`shop-row done ${item.status === 'purchased' ? 'bought' : ''}`}>
                <View className='check-hit' onClick={() => isOwner && onUndoReady(item)}>
                  <View className='check done'>
                    {item.status === 'have' ? <Icon name='home' size={15} tone='light' /> : <Icon name='check' size={15} tone='light' />}
                  </View>
                </View>
                <View className='name'>
                  <Text className='shop-item-title'>{item.name}</Text>
                  <Text className={`ready-tag ${item.note === '冰箱已有' ? 'fridge' : ''}`}>{tag}</Text>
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

    {/* 底部操作：复制待购 + 制作记录闭环 */}
    <View className='shop-actions'>
      {neededAll.length > 0 && (
        <Button className='cta ghost' onClick={onCopyShopping}>
          复制待购清单（{neededAll.length} 项）
        </Button>
      )}
      {isOwner ? (
        <Button
          className={neededAll.length === 0 ? 'cta' : 'linkline'}
          onClick={onOpenLog}
        >
          做完这顿了？去写制作记录 →
        </Button>
      ) : (
        <View className='tip'>这份清单由掌勺者维护；你可以复制待购项帮忙买菜。</View>
      )}
    </View>
  </View>
}
