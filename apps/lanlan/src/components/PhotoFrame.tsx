import { PicnicButton } from './PicnicUI'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { photoUrl } from '../lib/api'
import { useThumbnail } from '../lib/useThumbnail'
import '../styles/photo-frame.css'

export const PHOTO_SLOW_LOAD_MS = 2500

const INTERACTIVE_ANCESTOR_SELECTOR = 'button, [role="button"], a[href]'

// Decoded canvases stay in memory. Only compressed thumbnails go to IndexedDB.
export const ThumbnailContext = createContext<Map<string, HTMLCanvasElement> | null>(null)

type Props = {
  photoId: string
  alt: string
  size?: 'thumb' | 'full'
  ratio?: '4x3' | '16x10' | '1x1'
  cornerTag?: string | null
  className?: string
  priority?: boolean
  onZoom?: (url: string, alt: string) => void
}

export function PhotoFrame({
  photoId,
  alt,
  size = 'full',
  ratio = '4x3',
  cornerTag,
  className = '',
  priority = false,
  onZoom,
}: Props) {
  const thumbnails = useContext(ThumbnailContext)
  // Reuse the decoded image when returning to a page, without a second authenticated GET.
  const cached = useMemo(() => size === 'thumb' ? thumbnails?.get(photoId) : undefined,
    [size, thumbnails, photoId])
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    if (cached) canvasRef.current?.getContext('2d')?.drawImage(cached, 0, 0)
  }, [cached])
  const preview = priority && size === 'full' ? thumbnails?.get(photoId) : undefined
  const baseSrc = photoUrl(photoId, size === 'thumb' ? 'thumb' : undefined)
  const [retryState, setRetryState] = useState<{ baseSrc: string; tick: number }>({
    baseSrc,
    tick: 0,
  })
  const retryTick = retryState.baseSrc === baseSrc ? retryState.tick : 0
  const src = retryTick > 0 ? `${baseSrc}${baseSrc.includes('?') ? '&' : '?'}r=${retryTick}` : baseSrc

  const [loadResult, setLoadResult] = useState<{ src: string; status: 'loaded' | 'error' } | null>(
    null,
  )
  const [slowSrc, setSlowSrc] = useState<string | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const thumbnail = useThumbnail(size === 'thumb' && !cached && !retryTick ? photoId : null, imgRef, priority)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [embedded, setEmbedded] = useState(false)

  useLayoutEffect(() => {
    setEmbedded(Boolean(rootRef.current?.closest(INTERACTIVE_ANCESTOR_SELECTOR)))
  })

  const status: 'loading' | 'loaded' | 'error' =
    cached ? 'loaded' : loadResult && loadResult.src === src ? loadResult.status : 'loading'
  const isSlow = status === 'loading' && slowSrc === src

  useEffect(() => {
    if (status !== 'loading') return
    const img = imgRef.current
    if (img && img.complete && img.naturalWidth > 0) {
      setLoadResult({ src, status: 'loaded' })
      return
    }
    let timer: number | undefined
    const startSlowTimer = () => {
      timer = window.setTimeout(() => {
        setSlowSrc(src)
      }, PHOTO_SLOW_LOAD_MS)
    }
    // 懒加载图片尚未进入视口时浏览器不会发起请求，不能提前判定慢网
    if (priority || !img || typeof IntersectionObserver === 'undefined') {
      startSlowTimer()
      return () => {
        if (timer !== undefined) window.clearTimeout(timer)
      }
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting || entry.intersectionRatio > 0)) {
        observer.disconnect()
        startSlowTimer()
      }
    })
    observer.observe(img)
    return () => {
      observer.disconnect()
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [src, status, priority])

  function handleRetry(e: MouseEvent<HTMLButtonElement>) {
    e.stopPropagation()
    e.preventDefault()
    setSlowSrc(null)
    setRetryState({ baseSrc, tick: retryTick + 1 })
  }

  const ratioClass = ratio === '16x10' ? 'ratio-16x10' : ratio === '1x1' ? 'ratio-1x1' : 'ratio-4x3'
  const isThumbBox = ratio === '1x1'
  const zoomUrl = photoUrl(photoId)
  const canZoom = Boolean(onZoom) && !embedded && status === 'loaded'

  return (
    <div
      ref={rootRef}
      className={`photo-box ${ratioClass} ${embedded ? 'is-embedded' : ''} ${className}`}
      data-photo-status={status}
      aria-busy={status === 'loading' ? 'true' : undefined}
      onClick={canZoom ? () => onZoom!(zoomUrl, alt) : undefined}
      style={canZoom ? { cursor: 'zoom-in' } : undefined}
    >
      {preview && status === 'loading' && (
        <canvas
          aria-hidden="true"
          width={preview.width}
          height={preview.height}
          style={{ width: '100%', height: 'auto', objectFit: 'contain' }}
          ref={node => node?.getContext('2d')?.drawImage(preview, 0, 0)}
        />
      )}
      {status === 'loading' && (!preview || isSlow) && (
        <>
          <div
            hidden={Boolean(preview)}
            className="skeleton"
            style={{ position: 'absolute', inset: 0, borderRadius: 0 }}
            aria-hidden="true"
          />
          <div className={`photo-state-overlay is-loading ${isSlow ? 'is-slow' : ''}`}>
            {isThumbBox ? (
              <>
                <span className="photo-spinner" aria-hidden="true" />
                <span className="sr-only">照片加载中</span>
              </>
            ) : (
              <>
                <div className="photo-loading-pill">
                  <span className="photo-spinner" aria-hidden="true" />
                  <span>
                    {isSlow
                      ? size === 'full'
                        ? '网络较慢，仍在加载原图…'
                        : '网络较慢，仍在加载…'
                      : '照片加载中…'}
                  </span>
                </div>
                {isSlow &&
                  (embedded ? (
                    <span className="photo-state-hint">点开详情后可重试</span>
                  ) : (
                    <PicnicButton
                      size="sm"
                      className="photo-state-retry"
                      onClick={handleRetry}
                    >
                      重新加载
                    </PicnicButton>
                  ))}
              </>
            )}
          </div>
        </>
      )}

      {status === 'error' ? (
        <div className="photo-state-overlay is-error" role="status">
          {isThumbBox ? (
            embedded ? (
              <span className="photo-state-text">加载失败</span>
            ) : (
              <button
                type="button"
                className="photo-thumb-retry"
                aria-label={`重试加载 ${alt}`}
                title="照片加载失败，点击重试"
                onClick={handleRetry}
              >
                重试
              </button>
            )
          ) : (
            <>
              <span className="photo-state-text">照片加载失败</span>
              {embedded ? (
                <span className="photo-state-hint">点开详情后可重试</span>
              ) : (
                <PicnicButton
                  size="sm"
                  className="photo-state-retry"
                  onClick={handleRetry}
                >
                  重试
                </PicnicButton>
              )}
            </>
          )}
        </div>
      ) : cached ? (
        <canvas ref={canvasRef} role="img" aria-label={alt} width={cached.width} height={cached.height} />
      ) : (
        <img
          key={src}
          ref={imgRef}
          src={size === 'thumb' && !retryTick ? thumbnail : src}
          alt={alt}
          fetchPriority={priority ? 'high' : 'auto'}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          style={{ opacity: status === 'loaded' ? 1 : 0, position: preview && status === 'loading' ? 'absolute' : undefined }}
          onLoad={event => {
            const image = event.currentTarget
            if (size === 'thumb' && thumbnails && image.naturalWidth) {
              thumbnails.delete(photoId)
              const buffer = document.createElement('canvas')
              buffer.width = image.naturalWidth
              buffer.height = image.naturalHeight
              const context = buffer.getContext('2d')
              if (context) {
                context.drawImage(image, 0, 0)
                thumbnails.set(photoId, buffer)
              }
              if (thumbnails.size > 24) thumbnails.delete(thumbnails.keys().next().value!)
            }
            setLoadResult({ src, status: 'loaded' })
          }}
          onError={() => setLoadResult({ src, status: 'error' })}
        />
      )}
      {cornerTag && status !== 'error' && (
        <span className="photo-corner-tag">{cornerTag}</span>
      )}
    </div>
  )
}
