// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { RenderBoundary } from '../src/components/RenderBoundary'
import { parseRoute } from '../src/lib/router'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

test('异常编码链接回退菜单或餐桌，正常编码仍定位到对应菜品', () => {
  for (const bad of ['/menu/%', '/menu/%E2%82', '/menu/%ZZ', '/menu/%C0%AF']) {
    expect(() => parseRoute(bad, '')).not.toThrow()
    expect(parseRoute(bad, '?tab=soup')).toEqual({ name: 'menu', query: new URLSearchParams('tab=soup') })
  }
  expect(parseRoute(`/menu/${encodeURIComponent('米饭')}`, '')).toEqual({ name: 'dish', id: '米饭' })

  for (const bad of ['/tonight/cook/%', '/tonight/cook/%E2%82', '/tonight/cook/%ZZ']) {
    expect(() => parseRoute(bad, '')).not.toThrow()
    expect(parseRoute(bad, '')).toEqual({ name: 'tonight', query: new URLSearchParams() })
  }
  expect(parseRoute(`/tonight/cook/${encodeURIComponent('dinner')}`, '')).toEqual({
    name: 'cook',
    mealId: 'dinner',
  })
})

test('正常页面直接渲染，意外渲染失败显示中文提示并可重新打开菜单', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  let shouldThrow = true
  function Page() {
    if (shouldThrow) throw new Error('boom')
    return <p>正常菜单内容</p>
  }
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await act(async () => root.render(<RenderBoundary><p>正常页面</p></RenderBoundary>))
    expect(host.textContent).toContain('正常页面')
    expect(host.querySelector('button')).toBeNull()

    localStorage.setItem('lanlan.probe', 'keep')
    await act(async () => root.render(<RenderBoundary><Page /></RenderBoundary>))
    expect(host.textContent).toContain('页面出了点问题')
    expect(host.textContent).toContain('请先核对')
    expect(host.textContent).not.toContain('已保存')
    const buttons = [...host.querySelectorAll('button')].map(el => el.textContent)
    expect(buttons).toEqual(['重新打开菜单', '重载当前页'])
    expect(localStorage.getItem('lanlan.probe')).toBe('keep')

    window.history.replaceState(null, '', '/menu/%')
    shouldThrow = false
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button')!.click()
    })
    expect(window.location.pathname).toBe('/menu')
    expect(host.textContent).toContain('正常菜单内容')
    expect(host.textContent).not.toContain('页面出了点问题')
  } finally {
    errorSpy.mockRestore()
    await act(async () => root.unmount())
    host.remove()
    localStorage.removeItem('lanlan.probe')
  }
})
