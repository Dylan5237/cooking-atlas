import { View, Text } from '@tarojs/components'

/** 顶部吸顶轻提示条：不遮挡屏幕中心，支持可选撤回按钮。 */
export default function TopToast({
  message,
  tone = 'default',
  actionLabel,
  onAction,
}: {
  message: string
  tone?: 'default' | 'success' | 'warn'
  actionLabel?: string
  onAction?: () => void
}) {
  if (!message) return null
  return <View className={`top-toast ${tone}`}>
    <Text className='top-toast-text'>{message}</Text>
    {actionLabel && onAction && (
      <Text className='top-toast-action' onClick={onAction}>{actionLabel}</Text>
    )}
  </View>
}
