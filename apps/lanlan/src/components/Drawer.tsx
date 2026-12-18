import { useId, useRef, type ReactNode, type SyntheticEvent } from 'react'
import { m } from 'motion/react'
import { CloseIcon } from './Icons'
import { useModalFocus } from './useModalFocus'
import { useSheetSwipeDismiss } from '../lib/ionicGestures'
import { picnicSprings } from '../lib/motion'

export interface DrawerProps {
  open: boolean
  title: string
  subtitle?: string
  bodyKey?: string
  narrow?: boolean
  busy?: boolean
  onClose: () => void
  footer?: ReactNode
  children: ReactNode
}

export function Drawer({
  open,
  title,
  subtitle,
  bodyKey,
  narrow = false,
  busy = false,
  onClose,
  footer,
  children,
}: DrawerProps) {
  const titleId = useId()
  const handleRef = useRef<HTMLDivElement>(null)
  const requestClose = () => {
    if (!busy) onClose()
  }
  const { dialogRef, panelRef } = useModalFocus(open, requestClose)

  useSheetSwipeDismiss(handleRef, panelRef, open && !busy, requestClose)

  const blockWhileBusy = (e: SyntheticEvent) => {
    if (!busy) return
    e.preventDefault()
    e.stopPropagation()
  }

  if (!open) return null

  return (
    <div
      ref={dialogRef}
      className="drawer-backdrop lanlan-picnic"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose()
      }}
    >
      <m.div
        ref={panelRef}
        className={`drawer-panel ${narrow ? 'narrow' : ''}`}
        tabIndex={-1}
        initial={{ y: 20, opacity: 0.96 }}
        animate={{ y: 0, opacity: 1 }}
        transition={picnicSprings.sheetSnap}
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
        <div ref={handleRef} className="ll-drawer-handle-wrap" aria-hidden="true">
          <span className="ll-drawer-handle" />
        </div>
        <div className="drawer-head">
          <div className="drawer-head-main">
            <h2 id={titleId} className="drawer-title">
              {title}
            </h2>
            {subtitle && <p className="drawer-subtitle">{subtitle}</p>}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={requestClose}
            disabled={busy}
            aria-label="关闭"
          >
            <CloseIcon size={18} />
          </button>
        </div>
        <div key={bodyKey} className="drawer-body">
          <fieldset
            className="drawer-fieldset"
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
        {footer && <div className="drawer-foot">{footer}</div>}
      </m.div>
    </div>
  )
}
