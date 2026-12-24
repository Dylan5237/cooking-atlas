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
        <div
          key={item.id}
          className={`toast-item ${item.kind} is-${item.kind}`}
          role={item.kind === 'error' ? 'alert' : undefined}
          onClick={() => onDismiss(item.id)}
        >
          <span style={{ flex: 1, lineHeight: 1.4 }}>{item.text}</span>
          {item.actionLabel && item.onAction && (
            <button
              type="button"
              className="toast-action-btn"
              onClick={e => {
                e.stopPropagation()
                onDismiss(item.id)
                item.onAction?.()
              }}
            >
              {item.actionLabel}
            </button>
          )}
          <button
            type="button"
            className="toast-close-btn"
            aria-label="关闭提示"
            onClick={e => {
              e.stopPropagation()
              onDismiss(item.id)
            }}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  )
}
