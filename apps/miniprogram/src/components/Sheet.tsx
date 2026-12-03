import { ReactNode, useEffect, useState } from 'react'
import { View, Text, ScrollView } from '@tarojs/components'
import Icon from './Icon'

/**
 * 半屏/长表单弹层：固定头部与底部操作栏，中间使用 ScrollView 内部滚动。
 * 兼容微信与支付宝小程序 ScrollView。
 * expandable：内容向上滚动一段后，抽屉平缓展开到近全屏，方便读完整篇。
 */
export default function Sheet({
  open,
  label,
  subtitle,
  headerExtra,
  footer,
  maxHeight = '84vh',
  expandable = false,
  onClose,
  children,
}: {
  open: boolean
  label: string
  subtitle?: string
  headerExtra?: ReactNode
  footer?: ReactNode
  maxHeight?: string
  expandable?: boolean
  onClose: () => void
  children: ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    if (!open) setExpanded(false)
  }, [open])
  if (!open) return null
  const onBodyScroll = (e: any) => {
    if (!expandable || expanded) return
    if ((e.detail?.scrollTop ?? 0) > 48) setExpanded(true)
  }
  return <View className='mask' onClick={e => { if ((e.target as any).className === 'mask') onClose() }}>
    <View className='mask-lock' catchMove onClick={onClose} />
    <View className='sheet' style={{ maxHeight: expanded ? '94vh' : maxHeight }} onClick={e => e.stopPropagation()}>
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
      <ScrollView className={`sheet-body${expanded ? ' expanded' : ''}`} scrollY onScroll={expandable ? onBodyScroll : undefined}>
        {children}
      </ScrollView>
      {footer && <View className='sheet-footer'>{footer}</View>}
    </View>
  </View>
}
