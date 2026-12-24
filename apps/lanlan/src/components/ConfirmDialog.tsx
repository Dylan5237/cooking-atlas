import { useId, type ReactNode } from 'react'
import { useModalFocus } from './useModalFocus'
import { PicnicButton } from './PicnicUI'

export interface ConfirmDialogProps {
  open: boolean
  title: string
  message: ReactNode
  confirmText?: string
  confirmLabel?: string
  cancelText?: string
  cancelLabel?: string
  danger?: boolean
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmText,
  confirmLabel,
  cancelText,
  cancelLabel,
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId()
  const { dialogRef, panelRef } = useModalFocus(open, () => {
    if (!busy) onCancel()
  })

  if (!open) return null

  const resolvedConfirm = confirmLabel ?? confirmText ?? '确认'
  const resolvedCancel = cancelLabel ?? cancelText ?? '再想想'

  return (
    <div
      ref={dialogRef}
      className="dialog-backdrop lanlan-picnic"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel()
      }}
    >
      <div
        ref={panelRef}
        className="dialog-panel"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <h3 id={titleId} className="dialog-title">
          {title}
        </h3>
        <div className="dialog-body">{message}</div>
        <div className="dialog-actions">
          <PicnicButton onClick={onCancel} disabled={busy}>
            {resolvedCancel}
          </PicnicButton>
          <PicnicButton
            variant={danger ? 'danger' : 'primary'}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? '处理中…' : resolvedConfirm}
          </PicnicButton>
        </div>
      </div>
    </div>
  )
}
