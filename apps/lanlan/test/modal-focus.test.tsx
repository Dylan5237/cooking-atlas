// @vitest-environment jsdom
import { StrictMode, useState, type Dispatch, type ReactElement, type SetStateAction } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ConfirmDialog } from '../src/components/ConfirmDialog'
import { Drawer } from '../src/components/Drawer'
import { PhotoLightbox } from '../src/components/PhotoLightbox'

const mounted: { root: Root; host: HTMLElement }[] = []

function mount(ui: ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(ui)
  })
  mounted.push({ root, host })
  return { host, root }
}

function byLabel(root: ParentNode, label: string): HTMLButtonElement {
  const el = Array.from(root.querySelectorAll('button')).find(
    b => (b.textContent ?? '').trim() === label || b.getAttribute('aria-label') === label,
  )
  if (!el) throw new Error(`未找到按钮：${label}`)
  return el
}

function active(): HTMLElement {
  return document.activeElement as HTMLElement
}

function focus(el: HTMLElement) {
  act(() => el.focus())
}

function click(el: HTMLElement) {
  act(() => el.click())
}

function pressKey(key: string, options: { shiftKey?: boolean; isComposing?: boolean } = {}) {
  const target = active() ?? document.body
  const event = new KeyboardEvent('keydown', {
    key,
    shiftKey: options.shiftKey ?? false,
    isComposing: options.isComposing ?? false,
    bubbles: true,
    cancelable: true,
  })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

function inside(element: Element | null, selector: string) {
  return Boolean(element?.closest(selector))
}

function renderApp(options: { initialDrawer?: boolean; initialConfirm?: boolean; initialBusy?: boolean; strict?: boolean; conditional?: boolean } = {}) {
  const calls = {
    drawerClose: 0,
    closedVersion: -1,
    drawerFooter: 0,
    confirmCancel: 0,
    confirmConfirm: 0,
    lightboxClose: 0,
  }
  let set!: {
    drawerOpen: (value: boolean) => void
    drawerBusy: (value: boolean) => void
    confirmOpen: (value: boolean) => void
    busy: (value: boolean) => void
    lightboxSrc: (value: string | null) => void
    version: Dispatch<SetStateAction<number>>
    showTrigger: (value: boolean) => void
    drawerMounted: (value: boolean) => void
  }

  function App() {
    const [drawerOpen, setDrawerOpen] = useState(options.initialDrawer ?? false)
    const [drawerBusy, setDrawerBusy] = useState(false)
    const [confirmOpen, setConfirmOpen] = useState(options.initialConfirm ?? false)
    const [busy, setBusy] = useState(options.initialBusy ?? false)
    const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
    const [version, setVersion] = useState(0)
    const [showTrigger, setShowTrigger] = useState(true)
    const [drawerMounted, setDrawerMounted] = useState(true)

    set = {
      drawerOpen: setDrawerOpen,
      drawerBusy: setDrawerBusy,
      confirmOpen: setConfirmOpen,
      busy: setBusy,
      lightboxSrc: setLightboxSrc,
      version: setVersion,
      showTrigger: setShowTrigger,
      drawerMounted: setDrawerMounted,
    }

    return (
      <>
        {showTrigger && (
          <button type="button" onClick={() => setDrawerOpen(true)}>
            帮我配一桌
          </button>
        )}
        <button type="button">录菜</button>
        <button type="button">小馆设置</button>
        <button type="button" onClick={() => setLightboxSrc('/dish.jpg')}>
          打开大图
        </button>
        {drawerMounted && (!options.conditional || drawerOpen) && (
          <Drawer
            open={drawerOpen}
            title="帮我配一桌"
            onClose={() => {
              calls.drawerClose += 1
              calls.closedVersion = version
              setDrawerOpen(false)
            }}
            busy={drawerBusy}
            footer={
              <button
                type="button"
                onClick={() => {
                  calls.drawerFooter += 1
                }}
              >
                保存菜单
              </button>
            }
          >
            <input aria-label="搜索菜名" />
            <button type="button">选这道</button>
            <button type="button" onClick={() => setConfirmOpen(true)}>
              生成采购单
            </button>
            <button type="button" onClick={() => setLightboxSrc('/dish.jpg')}>
              看大图
            </button>
          </Drawer>
        )}
        {(!options.conditional || confirmOpen) && (
          <ConfirmDialog
            open={confirmOpen}
            title="确认吗"
            message="确认后继续"
            busy={busy}
            onCancel={() => {
              calls.confirmCancel += 1
              setConfirmOpen(false)
            }}
            onConfirm={() => {
              calls.confirmConfirm += 1
            }}
          />
        )}
        {(!options.conditional || lightboxSrc) && (
          <PhotoLightbox
            src={lightboxSrc}
            alt="菜品大图"
            onClose={() => {
              calls.lightboxClose += 1
              setLightboxSrc(null)
            }}
          />
        )}
      </>
    )
  }

  const tree = options.strict ? (
    <StrictMode>
      <App />
    </StrictMode>
  ) : (
    <App />
  )
  mount(tree)

  const run = <A extends unknown[]>(fn: (...args: A) => void) => (...args: A) => {
    act(() => fn(...args))
  }

  return {
    calls,
    setDrawerOpen: run((value: boolean) => set.drawerOpen(value)),
    setDrawerBusy: run((value: boolean) => set.drawerBusy(value)),
    setConfirmOpen: run((value: boolean) => set.confirmOpen(value)),
    setBusy: run((value: boolean) => set.busy(value)),
    setLightboxSrc: run((value: string | null) => set.lightboxSrc(value)),
    bump: run(() => set.version(v => v + 1)),
    setShowTrigger: run((value: boolean) => set.showTrigger(value)),
    setDrawerMounted: run((value: boolean) => set.drawerMounted(value)),
  }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

afterEach(async () => {
  for (const item of mounted.splice(0)) {
    await act(async () => item.root.unmount())
    item.host.remove()
  }
  document.body.style.overflow = ''
  vi.unstubAllGlobals()
})

test('Drawer 打开后焦点落在面板，Tab/Shift+Tab 困在当前对话框内，Esc 关闭并还原触发控件', () => {
  document.body.style.overflow = 'auto'
  const app = renderApp()
  const trigger = byLabel(document, '帮我配一桌')
  const backgroundDish = byLabel(document, '录菜')
  const backgroundSettings = byLabel(document, '小馆设置')

  focus(trigger)
  click(trigger)

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
  const panel = document.querySelector<HTMLElement>('.drawer-panel')
  expect(dialog).not.toBeNull()
  expect(panel).not.toBeNull()
  expect(active()).toBe(panel)
  expect(active()).not.toBe(trigger)
  expect(document.body.style.overflow).toBe('hidden')

  const order: string[] = []
  for (let i = 0; i < 6; i++) {
    pressKey('Tab')
    order.push(active().getAttribute('aria-label') ?? active().textContent?.trim() ?? '')
    expect(inside(active(), '[role="dialog"]')).toBe(true)
  }
  expect(order).toEqual(['关闭', '搜索菜名', '选这道', '生成采购单', '看大图', '保存菜单'])

  pressKey('Tab')
  expect(active().getAttribute('aria-label')).toBe('关闭')
  pressKey('Tab', { shiftKey: true })
  expect(active().textContent?.trim()).toBe('保存菜单')

  focus(backgroundDish)
  expect(active()).toBe(backgroundDish)
  pressKey('Tab')
  expect(active().getAttribute('aria-label')).toBe('关闭')
  focus(backgroundDish)
  pressKey('Tab', { shiftKey: true })
  expect(active().textContent?.trim()).toBe('保存菜单')
  expect(active()).not.toBe(backgroundSettings)

  pressKey('Escape')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(app.calls.drawerClose).toBe(1)
  expect(document.body.style.overflow).toBe('auto')
  expect(active()).toBe(trigger)
})

test('中文输入法选词时 Escape 留给输入法，保留打开的表单', () => {
  const app = renderApp()
  click(byLabel(document, '帮我配一桌'))
  const input = document.querySelector<HTMLInputElement>('[aria-label="搜索菜名"]')!
  focus(input)
  expect(pressKey('Escape', { isComposing: true }).defaultPrevented).toBe(false)
  expect(active()).toBe(input)
  expect(app.calls.drawerClose).toBe(0)
  pressKey('Escape')
  expect(app.calls.drawerClose).toBe(1)
})

test('重渲染更新内联回调或输入文字时不重置焦点与光标，也不反复切换滚动锁', async () => {
  const app = renderApp()
  const trigger = byLabel(document, '帮我配一桌')
  focus(trigger)
  click(trigger)

  const input = document.querySelector<HTMLInputElement>('input[aria-label="搜索菜名"]')!
  focus(input)
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, '番茄')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.setSelectionRange(1, 1)
  })
  expect(input.value).toBe('番茄')
  expect(input.selectionStart).toBe(1)

  const mutations: MutationRecord[] = []
  const observer = new MutationObserver(records => mutations.push(...records))
  observer.observe(document.body, { attributes: true, attributeFilter: ['style'] })

  app.bump()
  app.bump()
  await act(async () => {
    await Promise.resolve()
  })

  expect(active()).toBe(input)
  expect(input.selectionStart).toBe(1)
  expect(document.body.style.overflow).toBe('hidden')
  expect(mutations).toHaveLength(0)
  observer.disconnect()

  app.bump()
  pressKey('Escape')
  expect(app.calls.drawerClose).toBe(1)
  expect(app.calls.closedVersion).toBe(3)
  expect(active()).toBe(trigger)
})

test('嵌套对话框仅最上层获得 Tab 与 Esc，忙碌确认框不绕过保护', () => {
  const app = renderApp()
  const trigger = byLabel(document, '帮我配一桌')
  focus(trigger)
  click(trigger)

  const openConfirm = byLabel(document, '生成采购单')
  focus(openConfirm)
  click(openConfirm)

  const confirmPanel = document.querySelector<HTMLElement>('.dialog-panel')
  expect(confirmPanel).not.toBeNull()
  expect(active()).toBe(confirmPanel)

  pressKey('Tab')
  expect(active().textContent?.trim()).toBe('再想想')
  pressKey('Tab')
  expect(active().textContent?.trim()).toBe('确认')
  pressKey('Tab')
  expect(active().textContent?.trim()).toBe('再想想')
  pressKey('Tab', { shiftKey: true })
  expect(active().textContent?.trim()).toBe('确认')
  expect(inside(active(), '[role="alertdialog"]')).toBe(true)

  app.setBusy(true)
  pressKey('Tab')
  expect(inside(active(), '[role="alertdialog"]')).toBe(true)
  pressKey('Tab', { shiftKey: true })
  expect(inside(active(), '[role="alertdialog"]')).toBe(true)

  pressKey('Escape')
  expect(app.calls.confirmCancel).toBe(0)
  expect(app.calls.drawerClose).toBe(0)
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  click(document.querySelector<HTMLElement>('.dialog-backdrop')!)
  expect(app.calls.confirmCancel).toBe(0)

  app.setBusy(false)
  const cancel = byLabel(document, '再想想')
  focus(cancel)
  app.bump()
  expect(active()).toBe(cancel)
  expect(document.body.style.overflow).toBe('hidden')

  pressKey('Escape')
  expect(app.calls.confirmCancel).toBe(1)
  expect(app.calls.drawerClose).toBe(0)
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(active()).toBe(openConfirm)
  expect(document.body.style.overflow).toBe('hidden')

  pressKey('Escape')
  expect(app.calls.drawerClose).toBe(1)
  expect(app.calls.confirmCancel).toBe(1)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(document.body.style.overflow).toBe('')
  expect(active()).toBe(trigger)
})

test('下层对话框收起时焦点留在已接管的新模态，不误还原到页面触发控件', () => {
  const app = renderApp()
  const trigger = byLabel(document, '帮我配一桌')
  focus(trigger)
  click(trigger)
  expect(inside(active(), '[role="dialog"]')).toBe(true)

  app.setConfirmOpen(true)
  expect(inside(active(), '[role="alertdialog"]')).toBe(true)

  app.setDrawerOpen(false)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(inside(active(), '[role="alertdialog"]')).toBe(true)
  expect(active()).not.toBe(trigger)
  expect(document.body.style.overflow).toBe('hidden')

  pressKey('Escape')
  expect(app.calls.confirmCancel).toBe(1)
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(active()).not.toBe(trigger)
  expect(active()).not.toBe(byLabel(document, '录菜'))
  expect(active()).not.toBe(byLabel(document, '小馆设置'))
  expect(active()).toBe(document.body)
  expect(document.body.style.overflow).toBe('')
})

test('触发控件已被移除时关闭对话框不误聚焦其他页面控件', () => {
  const app = renderApp()
  const trigger = byLabel(document, '帮我配一桌')
  focus(trigger)
  click(trigger)
  app.setShowTrigger(false)
  pressKey('Escape')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(active()).toBe(document.body)
  expect(document.body.style.overflow).toBe('')
})

test('对话框卸载时仍会还原仍在场的触发控件', () => {
  const app = renderApp()
  const trigger = byLabel(document, '帮我配一桌')
  focus(trigger)
  click(trigger)
  app.setDrawerMounted(false)
  expect(active()).toBe(trigger)
  expect(document.body.style.overflow).toBe('')
})

test('PhotoLightbox 与 Drawer 共存：关闭按钮只回调一次，焦点归还原触发控件', () => {
  const app = renderApp()
  const trigger = byLabel(document, '帮我配一桌')
  focus(trigger)
  click(trigger)

  const openLightbox = byLabel(document, '看大图')
  focus(openLightbox)
  click(openLightbox)

  const lightbox = document.querySelector<HTMLElement>('.lightbox-backdrop')
  expect(lightbox).not.toBeNull()
  expect(active()).toBe(lightbox)
  expect(document.body.style.overflow).toBe('hidden')

  pressKey('Tab')
  expect(active().getAttribute('aria-label')).toBe('关闭大图')
  pressKey('Tab')
  expect(active().getAttribute('aria-label')).toBe('关闭大图')
  pressKey('Tab', { shiftKey: true })
  expect(active().getAttribute('aria-label')).toBe('关闭大图')
  expect(inside(active(), '.lightbox-backdrop')).toBe(true)

  click(byLabel(document, '关闭大图'))
  expect(app.calls.lightboxClose).toBe(1)
  expect(app.calls.drawerClose).toBe(0)
  expect(document.querySelector('.lightbox-backdrop')).toBeNull()
  expect(active()).toBe(openLightbox)
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(document.body.style.overflow).toBe('hidden')

  click(openLightbox)
  pressKey('Escape')
  expect(app.calls.lightboxClose).toBe(2)
  expect(app.calls.drawerClose).toBe(0)
  expect(active()).toBe(openLightbox)
  expect(document.body.style.overflow).toBe('hidden')

  pressKey('Escape')
  expect(app.calls.drawerClose).toBe(1)
  expect(active()).toBe(trigger)
  expect(document.body.style.overflow).toBe('')

  const openPageLightbox = byLabel(document, '打开大图')
  focus(openPageLightbox)
  click(openPageLightbox)
  click(document.querySelector<HTMLElement>('.lightbox-backdrop')!)
  expect(app.calls.lightboxClose).toBe(3)
  expect(active()).toBe(openPageLightbox)
  expect(document.body.style.overflow).toBe('')
})

test('React StrictMode 下焦点陷阱、滚动锁与焦点还原保持正确', () => {
  const app = renderApp({ strict: true, conditional: true })
  const trigger = byLabel(document, '帮我配一桌')
  focus(trigger)
  click(trigger)

  expect(active()).toBe(document.querySelector('.drawer-panel'))
  expect(document.body.style.overflow).toBe('hidden')

  pressKey('Tab')
  expect(active().getAttribute('aria-label')).toBe('关闭')
  pressKey('Tab', { shiftKey: true })
  expect(active().textContent?.trim()).toBe('保存菜单')

  const openConfirm = byLabel(document, '生成采购单')
  focus(openConfirm)
  click(openConfirm)
  expect(active()).toBe(document.querySelector('.dialog-panel'))
  pressKey('Tab')
  expect(active().textContent?.trim()).toBe('再想想')

  pressKey('Escape')
  expect(app.calls.confirmCancel).toBe(1)
  expect(app.calls.drawerClose).toBe(0)
  expect(active()).toBe(openConfirm)
  expect(document.body.style.overflow).toBe('hidden')

  pressKey('Escape')
  expect(app.calls.drawerClose).toBe(1)
  expect(active()).toBe(trigger)
  expect(document.body.style.overflow).toBe('')

  click(trigger)
  expect(active()).toBe(document.querySelector('.drawer-panel'))
  expect(document.body.style.overflow).toBe('hidden')
  pressKey('Escape')
  expect(active()).toBe(trigger)
  expect(document.body.style.overflow).toBe('')
})

test('Drawer 忙碌时阻止内容交互、遮罩/Esc/关闭与重复提交，Tab 跳过禁用控件，解除后焦点仍正常还原', () => {
  document.body.style.overflow = 'auto'
  const app = renderApp()
  const trigger = byLabel(document, '帮我配一桌')
  focus(trigger)
  click(trigger)
  const input = document.querySelector<HTMLInputElement>('[aria-label="搜索菜名"]')!
  focus(input)

  app.setDrawerBusy(true)
  const lock = document.querySelector<HTMLFieldSetElement>('.drawer-body > fieldset')!
  expect(lock.disabled).toBe(true)
  expect(input.matches(':disabled')).toBe(true)
  expect(byLabel(document, '关闭').disabled).toBe(true)

  click(byLabel(document, '关闭'))
  click(document.querySelector<HTMLElement>('.drawer-backdrop')!)
  click(byLabel(document, '保存菜单'))
  pressKey('Escape')
  expect(app.calls.drawerClose).toBe(0)
  expect(app.calls.drawerFooter).toBe(0)
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(document.body.style.overflow).toBe('hidden')

  const keyEvent = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })
  const inputEvent = new Event('input', { bubbles: true, cancelable: true })
  act(() => {
    input.dispatchEvent(keyEvent)
    input.dispatchEvent(inputEvent)
  })
  expect(keyEvent.defaultPrevented).toBe(true)
  expect(inputEvent.defaultPrevented).toBe(true)

  pressKey('Tab')
  expect(inside(active(), '[role="dialog"]')).toBe(true)

  app.setDrawerBusy(false)
  expect(lock.disabled).toBe(false)
  expect(input.matches(':disabled')).toBe(false)
  focus(input)
  pressKey('Escape')
  expect(app.calls.drawerClose).toBe(1)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(document.body.style.overflow).toBe('auto')
  expect(active()).toBe(trigger)
})
