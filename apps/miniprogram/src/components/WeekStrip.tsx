import {Button, View, Text} from '@tarojs/components'
import {weekCells} from '../services/weeklyUi'
import type {TableWeek} from '../services/weeklyUi'

export default function WeekStrip({weekStart, plan, loading, onOpen}: {
  weekStart: string; plan: TableWeek | null; loading: boolean; onOpen: () => void
}) {
  const days = weekCells(weekStart, plan?.days)
  return <Button className='panel week-strip' onClick={onOpen}>
    <View className='panel-top'>
      <Text>本周怎么吃</Text>
      <Text className='mini'>{loading ? '读取中…' : '本周安排 ›'}</Text>
    </View>
    <View className='week-strip-days'>
      {days.map(({date, label, day, status, statusLabel}) => (
        <View key={date} className={`week-strip-day ${status}`}>
          <Text>{label}</Text>
          <Text className='week-strip-status'>{loading ? '…' : `${day?.confirmedMealPlanId ? '✓ ' : ''}${statusLabel}`}</Text>
        </View>
      ))}
    </View>
  </Button>
}
