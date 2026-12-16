import type { ReactNode } from 'react'
import { CloseIcon } from './Icons'
import { useModalFocus } from './useModalFocus'

type Props = {
  open: boolean
  title: string
  subtitle?: string
  onClose: () => void
  footer?: ReactNode
  children: ReactNode
}

export function Drawer({ open, title, subtitle, onClose, footer, children }: Props) {
  const { dialogRef, panelRef } = useModalFocus(open, onClose)

  if (!open) return null

  return (
    <div
      ref={dialogRef}
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={e => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div ref={panelRef} tabIndex={-1} className="drawer-panel">
        <div className="drawer-header">
          <div style={{ minWidth: 0 }}>
            <h2 className="drawer-title">{title}</h2>
            {subtitle && (
              <div style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginTop: 2 }}>
                {subtitle}
              </div>
            )}
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭"
            onClick={onClose}
          >
            <CloseIcon size={20} />
          </button>
        </div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-footer">{footer}</div>}
      </div>
    </div>
  )
}
