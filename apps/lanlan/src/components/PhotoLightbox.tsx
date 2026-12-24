import { CloseIcon } from './Icons'
import { useModalFocus } from './useModalFocus'

export function PhotoLightbox({
  src,
  alt,
  onClose,
}: {
  src: string | null
  alt: string
  onClose: () => void
}) {
  const { dialogRef } = useModalFocus(Boolean(src), onClose)

  if (!src) return null

  return (
    <div
      ref={dialogRef}
      className="lightbox-backdrop lanlan-picnic"
      role="dialog"
      aria-modal="true"
      aria-label={alt || '查看菜品大图'}
      tabIndex={-1}
      onClick={onClose}
    >
      <button
        type="button"
        className="lightbox-close"
        onClick={(e) => {
          e.stopPropagation()
          onClose()
        }}
        aria-label="关闭大图"
      >
        <CloseIcon size={20} />
      </button>
      <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
        <img className="lightbox-img" src={src} alt={alt || '菜品照片'} />
        {alt && <div className="lightbox-caption">{alt}</div>}
      </div>
    </div>
  )
}
