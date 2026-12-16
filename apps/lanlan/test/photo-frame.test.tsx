// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { PHOTO_SLOW_LOAD_MS, PhotoFrame } from '../src/components/PhotoFrame'

const mounted: { root: Root; host: HTMLElement }[] = []

function mountPhoto(node: ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  return {
    host,
    render: (el: ReactElement = node) =>
      act(async () => {
        root.render(el)
      }),
  }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
})

afterEach(async () => {
  for (const item of mounted.splice(0)) {
    await act(async () => item.root.unmount())
    item.host.remove()
  }
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('PhotoFrame 展示加载反馈，慢网超时后提示并支持重新加载（保持 no-store URL 参数重试）', async () => {
  const onParentClick = vi.fn()
  const onZoom = vi.fn()
  const { host, render } = mountPhoto(
    <div onClick={onParentClick}>
      <PhotoFrame photoId="ph_fish" alt="清蒸鲈鱼" ratio="16x10" priority onZoom={onZoom} />
    </div>,
  )

  await render()

  const box = host.querySelector<HTMLElement>('.photo-box')!
  const img = host.querySelector<HTMLImageElement>('img')!
  expect(box.getAttribute('data-photo-status')).toBe('loading')
  expect(box.getAttribute('aria-busy')).toBe('true')
  expect(host.textContent).toContain('照片加载中')
  expect(img.getAttribute('loading')).toBe('eager')
  expect(img.getAttribute('src')).toBe('/lanlan-api/photo/ph_fish')

  await act(async () => {
    box.click()
  })
  expect(onZoom).not.toHaveBeenCalled()
  onParentClick.mockClear()

  await act(async () => {
    vi.advanceTimersByTime(PHOTO_SLOW_LOAD_MS)
  })
  expect(host.textContent).toContain('网络较慢，仍在加载原图')
  const reloadBtn = Array.from(host.querySelectorAll('button')).find(btn =>
    (btn.textContent ?? '').includes('重新加载'),
  )
  expect(reloadBtn).toBeDefined()

  await act(async () => {
    reloadBtn!.click()
  })
  expect(onParentClick).not.toHaveBeenCalled()
  const retriedImg = host.querySelector<HTMLImageElement>('img')!
  expect(retriedImg.getAttribute('src')).toBe('/lanlan-api/photo/ph_fish?r=1')
  expect(host.textContent).toContain('照片加载中')
  expect(host.textContent).not.toContain('网络较慢')
})

test('PhotoFrame 失败态支持独立重试不误触父级，换图时立即重置加载态与重试计数', async () => {
  const onParentClick = vi.fn()
  const onZoom = vi.fn()
  const { host, render } = mountPhoto(
    <div onClick={onParentClick}>
      <PhotoFrame photoId="ph_a" alt="蒜蓉空心菜" ratio="4x3" onZoom={onZoom} />
    </div>,
  )

  await render()
  await act(async () => {
    host.querySelector('img')!.dispatchEvent(new Event('error'))
  })

  expect(host.querySelector('.photo-box')!.getAttribute('data-photo-status')).toBe('error')
  expect(host.textContent).toContain('照片加载失败')
  const retryBtn = Array.from(host.querySelectorAll('button')).find(btn =>
    (btn.textContent ?? '').includes('重试'),
  )!
  expect(retryBtn).toBeDefined()

  await act(async () => {
    retryBtn.click()
  })
  expect(onParentClick).not.toHaveBeenCalled()
  expect(host.querySelector('.photo-box')!.getAttribute('data-photo-status')).toBe('loading')
  expect(host.querySelector('img')!.getAttribute('src')).toBe('/lanlan-api/photo/ph_a?r=1')

  await act(async () => {
    host.querySelector('img')!.dispatchEvent(new Event('load'))
  })
  expect(host.querySelector('.photo-box')!.getAttribute('data-photo-status')).toBe('loaded')
  expect(host.querySelector('.photo-box')!.getAttribute('aria-busy')).toBeNull()

  await act(async () => {
    host.querySelector<HTMLElement>('.photo-box')!.click()
  })
  expect(onZoom).toHaveBeenCalledWith('/lanlan-api/photo/ph_a', '蒜蓉空心菜')

  // 换图时重置为 loading 且回到干净的 base URL
  await render(
    <div onClick={onParentClick}>
      <PhotoFrame photoId="ph_b" alt="洋葱炒鸡蛋" ratio="4x3" onZoom={onZoom} />
    </div>,
  )
  expect(host.querySelector('.photo-box')!.getAttribute('data-photo-status')).toBe('loading')
  expect(host.querySelector('img')!.getAttribute('src')).toBe('/lanlan-api/photo/ph_b')
  expect(host.textContent).toContain('照片加载中')
})

test('PhotoFrame 1x1 缩略图使用无障碍加载文案与紧凑重试按钮', async () => {
  const { host, render } = mountPhoto(
    <PhotoFrame photoId="ph_thumb" alt="宫保鸡丁" size="thumb" ratio="1x1" />,
  )
  await render()
  expect(host.querySelector('.photo-spinner')).not.toBeNull()
  expect(host.textContent).toContain('照片加载中')
  expect(host.querySelector('img')!.getAttribute('src')).toBe('/lanlan-api/photo/ph_thumb?size=thumb')

  await act(async () => {
    host.querySelector('img')!.dispatchEvent(new Event('error'))
  })
  const thumbRetry = host.querySelector<HTMLButtonElement>('.photo-thumb-retry')
  expect(thumbRetry).not.toBeNull()
  expect(thumbRetry!.getAttribute('aria-label')).toBe('重试加载 宫保鸡丁')
})
