import { useEffect, useState } from 'react'
import { photoUrl } from '../lib/api'

type Props = {
  photoId: string
  alt: string
  size?: 'thumb' | 'full'
  ratio?: '4x3' | '16x10' | '1x1'
  cornerTag?: string | null
  className?: string
  onZoom?: (url: string, alt: string) => void
}

export function PhotoFrame({
  photoId,
  alt,
  size = 'full',
  ratio = '4x3',
  cornerTag,
  className = '',
  onZoom,
}: Props) {
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>('loading')
  const [retryTick, setRetryTick] = useState(0)

  const baseSrc = photoUrl(photoId, size === 'thumb' ? 'thumb' : undefined)
  const src = retryTick > 0 ? `${baseSrc}${baseSrc.includes('?') ? '&' : '?'}r=${retryTick}` : baseSrc

  useEffect(() => {
    setStatus('loading')
  }, [photoId, size])

  const ratioClass = ratio === '16x10' ? 'ratio-16x10' : ratio === '1x1' ? 'ratio-1x1' : 'ratio-4x3'
  const zoomUrl = photoUrl(photoId)

  return (
    <div
      className={`photo-box ${ratioClass} ${className}`}
      onClick={
        onZoom && status === 'loaded'
          ? () => onZoom(zoomUrl, alt)
          : undefined
      }
      style={onZoom && status === 'loaded' ? { cursor: 'zoom-in' } : undefined}
    >
      {status === 'loading' && (
        <div
          className="skeleton"
          style={{ position: 'absolute', inset: 0, borderRadius: 0 }}
          aria-hidden="true"
        />
      )}
      {status === 'error' ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: 8,
            background: 'var(--bg-subtle)',
            color: 'var(--ink-tertiary)',
            fontSize: 12,
            textAlign: 'center',
          }}
        >
          <span>图片暂未加载</span>
          <button
            type="button"
            className="btn btn-compact btn-secondary"
            onClick={e => {
              e.stopPropagation()
              setStatus('loading')
              setRetryTick(v => v + 1)
            }}
          >
            重试
          </button>
        </div>
      ) : (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          style={{ opacity: status === 'loaded' ? 1 : 0 }}
          onLoad={() => setStatus('loaded')}
          onError={() => setStatus('error')}
        />
      )}
      {cornerTag && status !== 'error' && (
        <span className="photo-corner-tag">{cornerTag}</span>
      )}
    </div>
  )
}
