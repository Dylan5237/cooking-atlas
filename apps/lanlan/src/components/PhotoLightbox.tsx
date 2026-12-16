import { useEffect } from 'react'
import { CloseIcon } from './Icons'

type Props = {
  src: string | null
  alt: string
  onClose: () => void
}

export function PhotoLightbox({ src, alt, onClose }: Props) {
  useEffect(() => {
    if (!src) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [src, onClose])

  if (!src) return null

  return (
    <div
      className="lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      onClick={onClose}
    >
      <button
        type="button"
        className="icon-btn"
        aria-label="关闭大图"
        onClick={onClose}
        style={{
          position: 'fixed',
          top: 'calc(14px + env(safe-area-inset-top, 0px))',
          right: 16,
          color: '#FCFBF8',
          background: 'rgba(35, 29, 24, 0.55)',
        }}
      >
        <CloseIcon size={22} />
      </button>
      <img
        src={src}
        alt={alt}
        onClick={e => e.stopPropagation()}
        style={{
          maxWidth: '96vw',
          maxHeight: '82dvh',
          objectFit: 'contain',
          borderRadius: 'var(--radius-media)',
        }}
      />
      {alt && (
        <div
          style={{
            marginTop: 12,
            color: 'rgba(252, 251, 248, 0.85)',
            fontSize: 13,
            textAlign: 'center',
          }}
        >
          {alt}
        </div>
      )}
    </div>
  )
}
