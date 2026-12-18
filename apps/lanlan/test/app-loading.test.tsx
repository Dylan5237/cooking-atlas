// @vitest-environment jsdom
import type { ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { useApp } from '../src/state/AppContext'

const mounted: Array<{ root: Root; host: HTMLElement }> = []

type AppContextValue = ReturnType<typeof useApp>

function makeAppValue(overrides: Record<string, unknown>): AppContextValue {
  return {
    bootStatus: 'loading',
    bootError: null,
    state: null,
    reloadAll: vi.fn(async () => {}),
    setNavigator: vi.fn(),
    setupRequired: false,
    registrationClosed: false,
    authNotice: null,
    loginOrJoin: vi.fn(),
    pushToast: vi.fn(),
    toasts: [],
    dismissToast: vi.fn(),
    ...overrides,
  } as unknown as AppContextValue
}

function flushTasks(React: typeof import('react')) {
  return React.act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

afterEach(async () => {
  const React = await import('react')
  for (const item of mounted.splice(0)) {
    await React.act(async () => item.root.unmount())
    item.host.remove()
  }
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.doUnmock('../src/DiningRoom')
  vi.doUnmock('../src/state/AppContext')
  vi.resetModules()
  window.history.replaceState(null, '', '/')
})

test('先读登录状态再预热餐牌，加载中能读到入店提示，加载完成后仅显示一次', async () => {
  vi.resetModules()
  const React = await import('react')
  const { createRoot } = await import('react-dom/client')
  const loads = { count: 0 }
  const useAppMock = vi.fn()
  const AppProvider = ({ children }: { children: ReactNode }) =>
    React.createElement(React.Fragment, null, children)
  vi.doMock('../src/state/AppContext', () => ({ AppProvider, useApp: useAppMock }))
  let ready = false
  let finishLoad!: () => void
  const pending = new Promise<void>(resolve => { finishLoad = resolve })
  vi.doMock('../src/DiningRoom', () => {
    loads.count += 1
    return {
      default: () => {
        if (!ready) throw pending
        return React.createElement('div', null, 'DINING_ROOM_READY')
      },
    }
  })

  const { App } = await import('../src/App')
  const { RenderBoundary } = await import('../src/components/RenderBoundary')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  const render = () =>
    React.act(async () => {
      root.render(React.createElement(RenderBoundary, null, React.createElement(App)))
    })

  useAppMock.mockReturnValue(makeAppValue({ bootStatus: 'loading' }))
  await render()
  expect(host.textContent).toContain('正在打开今日餐牌')
  await flushTasks(React)
  expect(loads.count).toBe(0)

  useAppMock.mockReturnValue(makeAppValue({ bootStatus: 'unauthenticated' }))
  await render()
  expect(host.textContent).toContain('开一家餐厅')
  expect(host.textContent).not.toContain('DINING_ROOM_READY')
  expect(host.textContent).not.toContain('正在打开今日餐牌')
  await flushTasks(React)
  expect(loads.count).toBe(1)

  useAppMock.mockReturnValue(
    makeAppValue({
      bootStatus: 'ready',
      state: { me: { id: 'chef_test' } },
      toasts: [{ id: 'guest-arrived', kind: 'success', text: '欢迎入座' }],
    }),
  )
  await render()
  expect(host.textContent).toContain('正在打开今日餐牌')
  expect(host.querySelector('[aria-live="polite"]')?.textContent).toContain('欢迎入座')
  await React.act(async () => {
    ready = true
    finishLoad()
    await pending
  })
  await flushTasks(React)
  expect(host.textContent).toContain('DINING_ROOM_READY')
  expect(host.querySelectorAll('.toast-item')).toHaveLength(1)
  expect(loads.count).toBe(1)
})

test('预热失败不影响登录页且无未处理拒绝，切到已登录后由 RenderBoundary 承接', async () => {
  vi.resetModules()
  const React = await import('react')
  const { createRoot } = await import('react-dom/client')
  const rejections: unknown[] = []
  const onRejection = (reason: unknown) => {
    rejections.push(reason)
  }
  process.on('unhandledRejection', onRejection)
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const useAppMock = vi.fn()
    const AppProvider = ({ children }: { children: ReactNode }) =>
      React.createElement(React.Fragment, null, children)
    vi.doMock('../src/state/AppContext', () => ({ AppProvider, useApp: useAppMock }))
    vi.doMock('../src/DiningRoom', () => {
      throw new Error('DiningRoom chunk failed')
    })

    const { App } = await import('../src/App')
    const { RenderBoundary } = await import('../src/components/RenderBoundary')
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    mounted.push({ root, host })
    const render = () =>
      React.act(async () => {
        root.render(React.createElement(RenderBoundary, null, React.createElement(App)))
      })

    useAppMock.mockReturnValue(makeAppValue({ bootStatus: 'loading' }))
    await render()
    await flushTasks(React)
    expect(rejections).toEqual([])

    useAppMock.mockReturnValue(makeAppValue({ bootStatus: 'unauthenticated' }))
    await render()
    expect(host.textContent).toContain('开一家餐厅')
    expect(rejections).toEqual([])

    useAppMock.mockReturnValue(
      makeAppValue({ bootStatus: 'ready', state: { me: { id: 'chef_test' } } }),
    )
    await render()
    await flushTasks(React)
    expect(host.textContent).toContain('页面出了点问题')
    expect(host.textContent).not.toContain('开一家餐厅')
    expect(rejections).toEqual([])
  } finally {
    process.off('unhandledRejection', onRejection)
    errorSpy.mockRestore()
  }
})
