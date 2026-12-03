import { useEffect, useRef, useState } from 'react'
import { View, Text } from '@tarojs/components'

interface ToastPayload {
  message: string
  tone: 'default' | 'success' | 'warn'
  actionLabel?: string
  onAction?: () => void
}

/** 顶部吸顶轻提示条：不遮挡屏幕中心，支持可选撤回按钮与柔滑出入。 */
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
  const [mounted, setMounted] = useState(Boolean(message))
  const [visible, setVisible] = useState(false)
  const [payload, setPayload] = useState<ToastPayload>({
    message,
    tone,
    actionLabel,
    onAction,
  })

  const mountedRef = useRef(mounted)
  mountedRef.current = mounted
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const enterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (enterTimerRef.current) {
      clearTimeout(enterTimerRef.current)
      enterTimerRef.current = null
    }
    if (exitTimerRef.current) {
      clearTimeout(exitTimerRef.current)
      exitTimerRef.current = null
    }
    if (message) {
      setPayload({ message, tone, actionLabel, onAction })
      setMounted(true)
      if (!visibleRef.current) {
        enterTimerRef.current = setTimeout(() => {
          enterTimerRef.current = null
          setVisible(true)
        }, 20)
      }
    } else {
      setVisible(false)
      if (mountedRef.current) {
        exitTimerRef.current = setTimeout(() => {
          exitTimerRef.current = null
          setMounted(false)
        }, 220)
      }
    }
    return () => {
      if (enterTimerRef.current) {
        clearTimeout(enterTimerRef.current)
        enterTimerRef.current = null
      }
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current)
        exitTimerRef.current = null
      }
    }
  }, [message, tone, actionLabel, onAction])

  if (!mounted || !payload.message) return null
  return <View className={`top-toast ${payload.tone}${visible ? ' is-visible' : ''}`}>
    <Text className='top-toast-text'>{payload.message}</Text>
    {payload.actionLabel && payload.onAction && (
      <Text className='top-toast-action' onClick={payload.onAction}>{payload.actionLabel}</Text>
    )}
  </View>
}
