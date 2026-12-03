import { View, Text, Image } from '@tarojs/components'
import Icon from './Icon'

const CATEGORY_VISUAL: Record<string, { icon: string; tone: string }> = {
  荤菜: { icon: 'cat-meat', tone: 'meat' },
  素菜: { icon: 'cat-veg', tone: 'veg' },
  汤羹: { icon: 'cat-soup', tone: 'soup' },
  主食: { icon: 'cat-staple', tone: 'staple' },
  甜品: { icon: 'cat-sweet', tone: 'sweet' },
  家常菜: { icon: 'cat-home', tone: 'home' },
}

/**
 * 菜品照片渲染：
 * - 有图时优先显示真实成品照；sm 小缩略图（40×40）保持画面干净不叠字。
 * - 无图时按分类定制暖色线描插画：lg/md 带轻量自然印章（如实说明缺图），sm 仅居中图标，严禁放入任何文字。
 */
export function Cover({
  url,
  label,
  sample = false,
  size = 'md',
  category = '家常菜',
}: {
  url?: string
  label?: string
  sample?: boolean
  size?: 'lg' | 'md' | 'sm'
  category?: string
}) {
  if (url) {
    return <View className='cover-wrap'>
      <Image className='real-photo' src={url} mode='aspectFill' />
      {sample && size !== 'sm' && <Text className='sample-badge'>示例照片</Text>}
    </View>
  }
  const visual = CATEGORY_VISUAL[category] || CATEGORY_VISUAL['家常菜']
  if (size === 'sm') {
    return <View className={`no-photo sm tone-${visual.tone}`} aria-label={category}>
      <Icon name={visual.icon} size={22} />
    </View>
  }
  const displayLabel = label || (size === 'lg' ? '还没拍成品照' : '暂无照片')
  return <View className={`no-photo ${size} tone-${visual.tone}`} aria-label={displayLabel}>
    <Icon name={visual.icon} size={size === 'lg' ? 48 : 30} />
    <Text className='no-photo-stamp'>{displayLabel}</Text>
  </View>
}
