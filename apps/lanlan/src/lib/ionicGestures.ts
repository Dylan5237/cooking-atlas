import { createGesture, type Gesture } from '@ionic/react'
import { useEffect, useRef, type RefObject } from 'react'

/** 左边缘向右轻扫返回上一页（用于详情、做饭、许愿、设置等二级页） */
export function useEdgeSwipeBack(
  elRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  onBack: () => void,
) {
  const onBackRef = useRef(onBack)
  onBackRef.current = onBack

  useEffect(() => {
    const el = elRef.current
    if (!enabled || !el || typeof window === 'undefined') return
    let gesture: Gesture | null = null
    try {
      gesture = createGesture({
        el,
        gestureName: 'picnic-edge-back',
        threshold: 12,
        canStart: detail => {
          const rect = el.getBoundingClientRect()
          return detail.startX - rect.left <= 32
        },
        onEnd: detail => {
          if (detail.deltaX > 62 && Math.abs(detail.deltaY) < 48) {
            onBackRef.current()
          }
        },
      })
      gesture.enable(true)
    } catch {
      gesture = null
    }
    return () => {
      try {
        gesture?.destroy()
      } catch {
        // ignore cleanup error
      }
    }
  }, [elRef, enabled])
}

/** 底部抽屉拉条向下拖拽关闭手势（busy 时锁定） */
export function useSheetSwipeDismiss(
  handleRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  onClose: () => void,
) {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    const handle = handleRef.current
    const panel = panelRef.current
    if (!enabled || !handle || !panel || typeof window === 'undefined') return
    let gesture: Gesture | null = null
    try {
      gesture = createGesture({
        el: handle,
        gestureName: 'picnic-sheet-dismiss',
        direction: 'y',
        threshold: 8,
        onMove: detail => {
          const offset = Math.max(0, detail.deltaY)
          panel.style.transform = `translateY(${offset}px)`
          panel.style.transition = 'none'
        },
        onEnd: detail => {
          panel.style.transition = 'transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)'
          if (detail.deltaY > 88 || detail.velocityY > 0.65) {
            panel.style.transform = ''
            onCloseRef.current()
            return
          }
          panel.style.transform = ''
        },
      })
      gesture.enable(true)
    } catch {
      gesture = null
    }
    return () => {
      panel.style.transform = ''
      panel.style.transition = ''
      try {
        gesture?.destroy()
      } catch {
        // ignore cleanup error
      }
    }
  }, [handleRef, panelRef, enabled])
}
