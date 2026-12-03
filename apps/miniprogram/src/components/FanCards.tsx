import { View, Text } from '@tarojs/components'
import type { Recipe } from '@cooking-atlas/shared'
import { dishRole } from '@cooking-atlas/meal-engine'
import { Cover } from './Cover'

/** 扇形卡组（通用预览组件）：缩窄卡宽与倾角防裁切。 */
export default function FanCards({ items, wishIds, sampleIds = [], onDetail }: {
  items: Recipe[]
  wishIds: string[]
  sampleIds?: string[]
  onDetail: (r: Recipe) => void
}) {
  if (!items.length) return null
  const shown = items.slice(0, 3)
  return <View className='hand'>
    {shown.map((r, i) => {
      const tag = wishIds.includes(r.id) ? '家人点菜' : dishRole(r) === 'staple' ? '主食' : r.category
      return <View
        key={r.id}
        className={`fan-card fc-${i}`}
        onClick={() => onDetail(r)}
      >
        <Text className='serial'>NO.{String(i + 1).padStart(3, '0')}</Text>
        <Text className='tag'>{tag}</Text>
        <View className='fan-img'>
          <Cover url={r.coverUrl} label='未传成品照' sample={sampleIds.includes(r.id)} size='md' category={r.category} />
        </View>
        <Text className='fan-title'>{r.title}</Text>
      </View>
    })}
  </View>
}
