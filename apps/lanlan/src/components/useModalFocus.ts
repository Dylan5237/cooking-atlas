import { useEffect, useRef } from 'react'

type Entry = { id: number; trigger: HTMLElement | null }

const stack: Entry[] = []
let nextId = 1
let savedOverflow: string | null = null

const FOCUSABLE =
  'a[href], area[href], button, input, select, textarea, iframe, object, embed, summary, [tabindex], [contenteditable]:not([contenteditable="false"])'

function isDisabledControl(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled) return true
  return typeof el.matches === 'function' && el.matches(':disabled')
}

function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => {
    if (el.tabIndex < 0) return false
    if (isDisabledControl(el)) return false
    if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false
    if (el instanceof HTMLInputElement && el.type === 'hidden') return false
    return true
  })
}

function canRestore(el: HTMLElement): boolean {
  if (!el.isConnected) return false
  if (isDisabledControl(el)) return false
  if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false
  return true
}

export function useModalFocus(open: boolean, onEscape: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const onEscapeRef = useRef(onEscape)
  onEscapeRef.current = onEscape

  useEffect(() => {
    if (!open) return
    const dialog = dialogRef.current
    if (!dialog) return
    const active = document.activeElement
    const trigger =
      active instanceof HTMLElement && active !== document.body && active !== document.documentElement
        ? active
        : null
    const entry: Entry = { id: nextId++, trigger }
    stack.push(entry)
    if (stack.length === 1) {
      savedOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    }
    ;(panelRef.current ?? dialog).focus()

    const onKeyDown = (e: KeyboardEvent) => {
      if (stack[stack.length - 1]?.id !== entry.id || e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onEscapeRef.current()
        return
      }
      if (e.key !== 'Tab') return
      e.preventDefault()
      e.stopPropagation()
      const target = panelRef.current ?? dialog
      const focusables = focusableIn(dialog)
      if (focusables.length === 0) {
        target.focus()
        return
      }
      const current = document.activeElement instanceof HTMLElement ? focusables.indexOf(document.activeElement) : -1
      const delta = e.shiftKey ? -1 : 1
      const next =
        current === -1
          ? e.shiftKey
            ? focusables.length - 1
            : 0
          : (current + delta + focusables.length) % focusables.length
      focusables[next].focus()
    }
    window.addEventListener('keydown', onKeyDown, true)

    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      const index = stack.indexOf(entry)
      if (index !== -1) stack.splice(index, 1)
      if (stack.length === 0 && savedOverflow !== null) {
        document.body.style.overflow = savedOverflow
        savedOverflow = null
      }
      const takenOver = stack.some(item => item.id > entry.id)
      if (!takenOver && trigger && canRestore(trigger)) trigger.focus()
    }
  }, [open])

  return { dialogRef, panelRef }
}
