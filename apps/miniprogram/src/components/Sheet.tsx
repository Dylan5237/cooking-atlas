import { ReactNode } from 'react'
import { View, Text, ScrollView } from '@tarojs/components'
import Icon from './Icon'

/**
 * 半屏/长表单弹层：固定头部与底部操作栏，中间使用 ScrollView 内部滚动。
 * 兼容微信与支付宝小程序 ScrollView。
 */
export default function Sheet({
  open,
  label,
  subtitle,
  headerExtra,
  footer,
  maxHeight = '84vh',
  onClose,
  children,
}: {
  open: boolean
  label: string
  subtitle?: string
  headerExtra?: ReactNode
  footer?: ReactNode
  maxHeight?: string
  onClose: () => void
  children: ReactNode
}) {
  if (!open) return null
  return <View className='mask' onClick={e => { if ((e.target as any).className === 'mask') onClose() }}>
    <View className='mask-lock' catchMove onClick={onClose} />
    <View className='sheet' style={{ maxHeight }} onClick={e => e.stopPropagation()}>
      <View className='sheet-head'>
        <View className='grab' />
        <View className='close-row'>
          <Text className='sheet-title'>{label}</Text>
          <View className='iconbtn' onClick={onClose}><Icon name='close' size={18} /></View>
        </View>
        {(subtitle || headerExtra) && <View className='sheet-sub-row'>
          <Text style={{ flex: 1 }}>{subtitle || ''}</Text>
          {headerExtra}
        </View>}
      </View>
      <ScrollView className='sheet-body' scrollY>
        {children}
      </ScrollView>
      {footer && <View className='sheet-footer'>{footer}</View>}
    </View>
  </View>
}
