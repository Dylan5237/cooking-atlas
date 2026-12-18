export type ToastMessage = {
  id: string
  kind: 'info' | 'success' | 'error'
  text: string
  actionLabel?: string
  onAction?: () => void
}

type Props = {
  toasts: ToastMessage[]
  onDismiss: (id: string) => void
}

export function ToastHost({ toasts, onDismiss }: Props) {
  if (toasts.length === 0) return null

  return (
    <div className="toast-host" aria-live="polite">
      {toasts.map(item => (
        <div key={item.id} className={`toast-item ${item.kind}`}>
          <span style={{ flex: 1, lineHeight: 1.4 }}>{item.text}</span>
          {item.actionLabel && item.onAction && (
            <button
              type="button"
              onClick={() => {
                onDismiss(item.id)
                item.onAction?.()
              }}
              style={{
                padding: '6px 10px',
                minHeight: 32,
                borderRadius: 4,
                background: 'rgba(252, 251, 248, 0.18)',
                color: '#FCFBF8',
                fontSize: 12,
                fontWeight: 600,
                flexShrink: 0,
              }}
            >
              {item.actionLabel}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
