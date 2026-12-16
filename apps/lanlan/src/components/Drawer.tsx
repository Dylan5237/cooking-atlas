import type { ReactNode } from 'react'
import { CloseIcon } from './Icons'
import { useModalFocus } from './useModalFocus'

type Props = {
  open: boolean
  title: string
  subtitle?: string
  bodyKey?: string
  onClose: () => void
  busy?: boolean
  footer?: ReactNode
  children: ReactNode
}

export function Drawer({ open, title, subtitle, bodyKey, onClose, busy = false, footer, children }: Props) {
  const requestClose = () => {
    if (!busy) onClose()
  }
  const { dialogRef, panelRef } = useModalFocus(open, requestClose)
  const blockWhileBusy = (e: React.SyntheticEvent) => {
    if (!busy) return
    e.preventDefault()
    e.stopPropagation()
  }

  if (!open) return null

  return (
    <div
      ref={dialogRef}
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={e => {
        if (e.target === e.currentTarget) requestClose()
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="drawer-panel"
        onClickCapture={blockWhileBusy}
        onKeyDownCapture={blockWhileBusy}
        onBeforeInputCapture={blockWhileBusy}
        onInputCapture={blockWhileBusy}
        onChangeCapture={blockWhileBusy}
        onSubmitCapture={blockWhileBusy}
        onPasteCapture={blockWhileBusy}
        onDropCapture={blockWhileBusy}
        onCompositionStartCapture={blockWhileBusy}
        onCompositionEndCapture={blockWhileBusy}
      >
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
            disabled={busy}
            onClick={requestClose}
          >
            <CloseIcon size={20} />
          </button>
        </div>
        <div key={bodyKey} className="drawer-body">
          {/* 原生禁用容器常驻，busy 切换不重挂载子树；display: contents 不改变普通编辑布局 */}
          <fieldset
            disabled={busy}
            style={{
              display: 'contents',
              border: 0,
              padding: 0,
              margin: 0,
              minWidth: 0,
            }}
          >
            {children}
          </fieldset>
        </div>
        {footer && <div className="drawer-footer">{footer}</div>}
      </div>
    </div>
  )
}
