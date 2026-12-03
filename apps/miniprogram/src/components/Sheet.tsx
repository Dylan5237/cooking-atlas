import { ReactNode, useEffect, useRef, useState } from 'react'
import { View, Text, ScrollView } from '@tarojs/components'
import Icon from './Icon'

const isH5 = process.env.TARO_ENV === 'h5'
let activeSheetLocks = 0

function syncH5PageLock(locked: boolean) {
  if (!isH5 || typeof document === 'undefined') return
  const page =
    document.querySelector<HTMLElement>('.taro_page_active') ||
    document.querySelector<HTMLElement>('.taro_page')
  if (page) {
    page.style.overflowY = locked ? 'hidden' : ''
  }
}

/**
 * 半屏/长表单弹层：固定头部与底部操作栏，中间使用 ScrollView 内部滚动。
 * 兼容微信与支付宝小程序 ScrollView：
 * - ScrollView 开启 trapScroll，防止滚动穿透到底层页面
 * - mask-lock / sheet-head / sheet-footer 拦截滑动，不包裹 ScrollView 避免锁死滚动
 * - expandable：内容向上滚动或上拉头部后展开到近全屏，下拉/点握把可收起
 */
export default function Sheet({
  open,
  label,
  subtitle,
  headerExtra,
  footer,
  maxHeight = '84vh',
  expandable = false,
  resetKey,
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
  resetKey?: string | number
  onClose: () => void
  children: ReactNode
}) {
  // 有 footer 的弹层不能展开：头部 + 正文 + footer 会超过 94vh 上限。
  const canExpand = expandable && !footer
  const [expanded, setExpanded] = useState(false)
  const [mounted, setMounted] = useState(open)
  const [visible, setVisible] = useState(false)
  const [scrollTop, setScrollTop] = useState<number | undefined>(undefined)

  const mountedRef = useRef(mounted)
  mountedRef.current = mounted
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const prevOpenRef = useRef(open)
  const prevResetKeyRef = useRef(resetKey)
  const enterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const headTouchYRef = useRef<number | null>(null)

  const isExpanded = canExpand && expanded

  const setExpandState = (next: boolean) => {
    expandedRef.current = next
    setExpanded(next)
  }

  const resetBodyScroll = () => {
    if (scrollTimerRef.current) {
      clearTimeout(scrollTimerRef.current)
      scrollTimerRef.current = null
    }
    setScrollTop(1)
    scrollTimerRef.current = setTimeout(() => {
      scrollTimerRef.current = null
      setScrollTop(0)
    }, 16)
  }

  useEffect(() => () => {
    if (scrollTimerRef.current) {
      clearTimeout(scrollTimerRef.current)
      scrollTimerRef.current = null
    }
  }, [])

  // H5 背景页滚动锁定：引用计数避免连续切换弹层时闪烁解锁
  useEffect(() => {
    if (!open) return
    activeSheetLocks += 1
    syncH5PageLock(true)
    return () => {
      activeSheetLocks = Math.max(0, activeSheetLocks - 1)
      if (activeSheetLocks === 0) syncH5PageLock(false)
    }
  }, [open])

  // 平滑开关动画状态机
  useEffect(() => {
    if (enterTimerRef.current) {
      clearTimeout(enterTimerRef.current)
      enterTimerRef.current = null
    }
    if (exitTimerRef.current) {
      clearTimeout(exitTimerRef.current)
      exitTimerRef.current = null
    }
    if (open) {
      setMounted(true)
      enterTimerRef.current = setTimeout(() => {
        enterTimerRef.current = null
        setVisible(true)
      }, 20)
    } else {
      setVisible(false)
      if (mountedRef.current) {
        exitTimerRef.current = setTimeout(() => {
          exitTimerRef.current = null
          setMounted(false)
          setExpandState(false)
        }, 260)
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
  }, [open])

  // 已挂载态重开弹层或切换对象时复位展开态与滚动位置；全新挂载不触发无意义 setScrollTop
  useEffect(() => {
    const wasOpen = prevOpenRef.current
    const resetChanged = prevResetKeyRef.current !== resetKey
    prevOpenRef.current = open
    prevResetKeyRef.current = resetKey

    if (!canExpand) setExpandState(false)
    if (!open) return
    setExpandState(false)
    if (mountedRef.current && (!wasOpen || resetChanged)) {
      resetBodyScroll()
    }
  }, [open, resetKey, canExpand])

  if (!mounted) return null

  const onBodyScroll = (e: any) => {
    if (!expandedRef.current && (e.detail?.scrollTop ?? 0) > 24) {
      setExpandState(true)
    }
  }

  return <View
    className={`mask${visible ? ' is-open' : ''}`}
    onClick={e => {
      const cls = String((e.target as any)?.className || '').split(/\s+/)
      if (open && cls.includes('mask')) onClose()
    }}
  >
    <View
      className='mask-lock'
      catchMove
      {...({ disableScroll: true } as any)}
      onClick={() => { if (open) onClose() }}
    />
    <View
      className={`sheet${canExpand ? ' expandable' : ''}${isExpanded ? ' expanded' : ''}`}
      style={!canExpand ? { maxHeight } : undefined}
      onClick={e => e.stopPropagation()}
    >
      <View
        className='sheet-head'
        catchMove
        {...({ disableScroll: true } as any)}
        onTouchStart={e => {
          const t = (e as any).touches?.[0]
          headTouchYRef.current = t?.clientY ?? t?.pageY ?? null
        }}
        onTouchEnd={e => {
          if (headTouchYRef.current === null) return
          const t = (e as any).changedTouches?.[0]
          const endY = t?.clientY ?? t?.pageY
          const startY = headTouchYRef.current
          headTouchYRef.current = null
          if (typeof endY !== 'number') return
          const dy = endY - startY
          if (dy > 40) {
            if (expandedRef.current) {
              setExpandState(false)
              resetBodyScroll()
            } else if (open) {
              onClose()
            }
          } else if (dy < -36 && canExpand && !expandedRef.current) {
            setExpandState(true)
          }
        }}
        onTouchCancel={() => { headTouchYRef.current = null }}
      >
        <View
          className='grab'
          onClick={() => {
            if (!canExpand) return
            if (expandedRef.current) {
              setExpandState(false)
              resetBodyScroll()
            } else {
              setExpandState(true)
            }
          }}
        />
        <View className='close-row'>
          <Text className='sheet-title'>{label}</Text>
          <View className='iconbtn' onClick={() => { if (open) onClose() }}><Icon name='close' size={18} /></View>
        </View>
        {(subtitle || headerExtra) && <View className='sheet-sub-row'>
          <Text style={{ flex: 1 }}>{subtitle || ''}</Text>
          {headerExtra}
        </View>}
      </View>
      <ScrollView
        className={`sheet-body${canExpand ? ' expandable' : ''}${isExpanded ? ' expanded' : ''}`}
        scrollY
        scrollTop={scrollTop}
        {...({ trapScroll: true, enableBackToTop: false } as any)}
        onScroll={canExpand && !isExpanded ? onBodyScroll : undefined}
      >
        <View className='sheet-body-inner'>
          {children}
        </View>
      </ScrollView>
      {footer && <View className='sheet-footer' catchMove {...({ disableScroll: true } as any)}>{footer}</View>}
    </View>
  </View>
}
