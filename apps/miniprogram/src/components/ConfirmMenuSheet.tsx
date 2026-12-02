import Taro from '@tarojs/taro'
import { View, Text, Button } from '@tarojs/components'
import type { Recipe } from '@cooking-atlas/shared'
import { dishRole } from '@cooking-atlas/meal-engine'
import Sheet from './Sheet'
import { Cover } from './Cover'
import Icon from './Icon'

/**
 * 「确认这桌菜单」半屏弹层：
 * - 最大高度 78vh，头部与底部确认 CTA 固定
 * - 使用 -/+ 步进器调整每道菜份量，数量为 1 时左钮变为删除图标并支持撤回
 * - 主食行支持内联 [帮我选] / [自己选] / [不吃主食] 三态切换
 */
export default function ConfirmMenuSheet({
  open,
  meal,
  people,
  chosenRecipes,
  chosenComposition,
  portions,
  sampleCoverIds,
  stapleId,
  noStaple,
  matchedFridge,
  undoDishTitle,
  busy,
  onClose,
  onAddMore,
  onChangePortion,
  onRemoveDish,
  onUndoRemove,
  onPickStapleMode,
  onOpenStaplePicker,
  onConfirmPlan,
}: {
  open: boolean
  meal: 'lunch' | 'dinner'
  people: number
  chosenRecipes: Recipe[]
  chosenComposition: string
  portions: Record<string, number>
  sampleCoverIds: string[]
  stapleId: string | null
  noStaple: boolean
  matchedFridge: string[]
  undoDishTitle: string
  busy: boolean
  onClose: () => void
  onAddMore: () => void
  onChangePortion: (recipeId: string, next: number) => void
  onRemoveDish: (recipeId: string) => void
  onUndoRemove: () => void
  onPickStapleMode: (mode: 'auto' | 'off') => void
  onOpenStaplePicker: () => void
  onConfirmPlan: () => void
}) {
  const mealLabel = meal === 'dinner' ? '晚餐' : '午餐'
  const stapleMode: 'auto' | 'custom' | 'off' = noStaple ? 'off' : stapleId ? 'custom' : 'auto'
  const hasStapleInMenu = chosenRecipes.some(r => dishRole(r) === 'staple')
  // 标签拆成多段文本：children 若是单个字符串，文字一变 React DOM（H5）会重写宿主 textContent，
  // 冲掉 Taro 按钮的内部节点，随后 loading 触发的重渲染就会报 insertBefore NotFoundError
  const ctaLabel: string[] = chosenRecipes.length > 0
    ? ['确认这 ', chosenComposition, '，生成买菜清单 →']
    : ['请先保留至少一道菜']

  const confirmDisabled = chosenRecipes.length === 0 || busy

  const footer = (
    <View>
      <View className='confirm-tip'>
        <Icon name='info' size={15} />
        <Text className='confirm-tip-text'>
          确认后，按各道菜的份量生成买菜清单
          {matchedFridge.length ? `；其中${matchedFridge.join('、')}会标注「请核对够不够」` : ''}
        </Text>
      </View>
      <Button
        className={`cta ${confirmDisabled ? 'is-disabled' : ''}`}
        loading={busy}
        {...(confirmDisabled ? { disabled: true } : {})}
        onClick={onConfirmPlan}
      >
        {ctaLabel}
      </Button>
    </View>
  )

  return <Sheet
    open={open}
    label='确认这桌菜单'
    subtitle={`${mealLabel} · 默认按 ${people} 人份准备`}
    headerExtra={<Text className='textbtn' onClick={onAddMore}>＋ 加一道</Text>}
    maxHeight='78vh'
    footer={footer}
    onClose={onClose}
  >
    {!!undoDishTitle && (
      <View className='undo-bar'>
        <Text>已移出「{undoDishTitle}」</Text>
        <Text className='undo-action' onClick={onUndoRemove}>撤回</Text>
      </View>
    )}

    {chosenRecipes.map(r => {
      const qty = portions[r.id] ?? people
      const isStaple = dishRole(r) === 'staple'
      return <View key={r.id} className='confirm-row'>
        <View className='thumb'>
          <Cover url={r.coverUrl} sample={sampleCoverIds.includes(r.id)} size='sm' category={r.category} />
        </View>
        <View className='copy'>
          <Text className='row-title'>{r.title}{isStaple ? '（主食）' : ''}</Text>
          <Text className='row-sub'>这份菜谱可做 {r.servings || 2} 人份 · 约 {r.cookingMinutes || '—'} 分钟</Text>
          {isStaple && (
            <View className='staple-inline'>
              <Text className={`staple-pill ${stapleMode === 'auto' ? 'on' : ''}`} onClick={() => onPickStapleMode('auto')}>帮我选</Text>
              <Text className={`staple-pill ${stapleMode === 'custom' ? 'on' : ''}`} onClick={onOpenStaplePicker}>自己选</Text>
              <Text className={`staple-pill ${stapleMode === 'off' ? 'on' : ''}`} onClick={() => onPickStapleMode('off')}>不吃主食</Text>
            </View>
          )}
        </View>
        <View className='stepper'>
          <View
            className={`step-btn ${qty <= 1 ? 'trash' : ''}`}
            onClick={() => (qty <= 1 ? onRemoveDish(r.id) : onChangePortion(r.id, qty - 1))}
          >
            {qty <= 1 ? <Icon name='trash' size={15} /> : <Text>−</Text>}
          </View>
          <View className='step-num-wrap'>
            <Text className='step-num'>{qty}</Text>
            <Text className='step-unit'>人份</Text>
          </View>
          <View className='step-btn' onClick={() => onChangePortion(r.id, Math.min(20, qty + 1))}>
            <Text>＋</Text>
          </View>
        </View>
      </View>
    })}

    {!hasStapleInMenu && (
      <View className='confirm-staple-off'>
        <View className='copy'>
          <Text className='row-title'>{noStaple ? '主食：这顿不吃主食' : '主食：还没选'}</Text>
          <Text className='row-sub'>可以随时切换主食安排</Text>
        </View>
        <View className='staple-inline'>
          <Text className={`staple-pill ${stapleMode === 'auto' ? 'on' : ''}`} onClick={() => onPickStapleMode('auto')}>帮我选</Text>
          <Text className={`staple-pill ${stapleMode === 'custom' ? 'on' : ''}`} onClick={onOpenStaplePicker}>自己选</Text>
          <Text className={`staple-pill ${stapleMode === 'off' ? 'on' : ''}`} onClick={() => onPickStapleMode('off')}>不吃主食</Text>
        </View>
      </View>
    )}

    {!chosenRecipes.length && (
      <View className='empty' style={{ padding: `${Taro.pxTransform(40)} ${Taro.pxTransform(12)}` }}>
        <Text className='subtitle'>菜单已经空了，可以点上方「撤回」或「＋ 加一道」。</Text>
      </View>
    )}
  </Sheet>
}
