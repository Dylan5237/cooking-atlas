import { ReactNode } from 'react'
import { View, Text, ScrollView } from '@tarojs/components'

/** 轻量底部弹层：详情 / 录入 / 菜单确认共用。点遮罩关闭。 */
export default function Sheet({ open, label, onClose, children }: {
  open: boolean
  label: string
  onClose: () => void
  children: ReactNode
}) {
  if (!open) return null
  // 小程序适配：catchMove 只挂在遮罩本身（阻止背景滚动），弹层内容用 ScrollView
  // 承接滚动——原先 catchMove 挂外层会把 sheet 内部的滚动也一并拦截（真机长表单滚不动）。
  return <View className='mask' onClick={e => { if ((e.target as any).className === 'mask') onClose() }}>
    <View className='mask-lock' catchMove onClick={onClose} />
    <ScrollView className='sheet' scrollY enhanced showScrollbar={false} onClick={e => e.stopPropagation()}>
      <View className='grab' />
      <View className='close-row'>
        <Text>{label}</Text>
        <View className='iconbtn' onClick={onClose}><Text>✕</Text></View>
      </View>
      {children}
    </ScrollView>
  </View>
}
