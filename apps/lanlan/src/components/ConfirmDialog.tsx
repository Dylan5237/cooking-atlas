import { useModalFocus } from './useModalFocus'

type Props = {
  open: boolean
  title: string
  message: string
  confirmLabel?: string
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
  confirmLabel = '确认',
  cancelLabel = '再想想',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: Props) {
  const { dialogRef, panelRef } = useModalFocus(open, () => {
    if (!busy) onCancel()
  })

  if (!open) return null

  return (
    <div
      ref={dialogRef}
      className="dialog-backdrop"
      role="alertdialog"
      aria-modal="true"
      aria-label={title}
      onClick={e => {
        if (e.target === e.currentTarget && !busy) onCancel()
      }}
    >
      <div ref={panelRef} tabIndex={-1} className="dialog-panel">
        <h3 className="serif" style={{ margin: '0 0 8px', fontSize: 18 }}>
          {title}
        </h3>
        <p style={{ margin: '0 0 18px', fontSize: 14, color: 'var(--ink-secondary)', lineHeight: 1.55 }}>
          {message}
        </p>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger-outline' : 'btn-primary'}`}
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
