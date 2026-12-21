// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { PHOTO_SLOW_LOAD_MS, PhotoFrame, ThumbnailContext } from '../src/components/PhotoFrame'

test('从菜单返回日记复用已加载缩略图，切换身份不再复用', async () => {
  const cache = new Map<string, HTMLCanvasElement>()
  const drawImage = vi.fn()
  const ctx = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
  try {
    const frame = <PhotoFrame photoId="a" alt="米饭" size="thumb" />
    const view = <ThumbnailContext.Provider value={cache}>{frame}</ThumbnailContext.Provider>
    const page = mountPhoto(view)
    await page.render()
    const img = page.host.querySelector('img')!
    Object.defineProperty(img, 'naturalWidth', { value: 120 })
    await act(async () => { img.dispatchEvent(new Event('load')) })
    await page.render(<div />)
    await page.render(view)
    expect(page.host.querySelector('img')).toBeNull()
    expect(page.host.querySelector('canvas')?.getAttribute('aria-label')).toBe('米饭')
    expect(drawImage).toHaveBeenLastCalledWith(cache.get('a'), 0, 0)
    await page.render(<ThumbnailContext.Provider value={new Map()}>{frame}</ThumbnailContext.Provider>)
    expect(page.host.querySelector('img')).not.toBeNull()
  } finally {
    ctx.mockRestore()
  }
})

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
    unmount: async () => {
      const index = mounted.findIndex(item => item.root === root)
      if (index >= 0) mounted.splice(index, 1)
      await act(async () => root.unmount())
      host.remove()
    },
  }
}

function stubIntersectionObserver() {
  const observers: {
    callback: IntersectionObserverCallback
    observe: ReturnType<typeof vi.fn>
    disconnect: ReturnType<typeof vi.fn>
  }[] = []
  class FakeIntersectionObserver {
    root = null
    rootMargin = ''
    thresholds: number[] = []
    observe: ReturnType<typeof vi.fn>
    unobserve = vi.fn()
    disconnect = vi.fn()
    takeRecords = vi.fn(() => [])
    constructor(callback: IntersectionObserverCallback) {
      this.observe = vi.fn()
      observers.push({ callback, observe: this.observe, disconnect: this.disconnect })
    }
  }
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
  return observers
}

function intersect(
  observer: { callback: IntersectionObserverCallback },
  target: Element,
) {
  return act(async () => {
    observer.callback(
      [{ isIntersecting: true, intersectionRatio: 1, target } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    )
  })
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

test('PhotoFrame 嵌在父按钮内时不渲染嵌套按钮或 role=button，父按钮可打开且提示去详情重试', async () => {
  const onParentClick = vi.fn()
  const onZoom = vi.fn()
  const { host, render } = mountPhoto(
    <button type="button" onClick={onParentClick}>
      <PhotoFrame photoId="ph_fish" alt="清蒸鲈鱼" ratio="16x10" priority onZoom={onZoom} />
    </button>,
  )
  await render()

  const box = host.querySelector<HTMLElement>('.photo-box')!
  expect(box.classList.contains('is-embedded')).toBe(true)
  expect(host.querySelectorAll('button')).toHaveLength(1)
  expect(box.querySelector('button, [role="button"]')).toBeNull()

  await act(async () => {
    box.click()
  })
  expect(onParentClick).toHaveBeenCalledTimes(1)
  onParentClick.mockClear()

  await act(async () => {
    vi.advanceTimersByTime(PHOTO_SLOW_LOAD_MS)
  })
  expect(host.textContent).toContain('网络较慢，仍在加载原图')
  expect(host.textContent).toContain('点开详情后可重试')
  expect(host.querySelectorAll('button')).toHaveLength(1)
  expect(box.querySelector('button, [role="button"]')).toBeNull()

  await act(async () => {
    host.querySelector<HTMLElement>('.photo-state-overlay')!.click()
  })
  expect(onParentClick).toHaveBeenCalledTimes(1)
  onParentClick.mockClear()

  await act(async () => {
    host.querySelector('img')!.dispatchEvent(new Event('error'))
  })
  expect(host.textContent).toContain('照片加载失败')
  expect(host.textContent).toContain('点开详情后可重试')
  expect(host.querySelectorAll('button')).toHaveLength(1)
  expect(box.querySelector('button, [role="button"]')).toBeNull()

  await act(async () => {
    host.querySelector<HTMLElement>('.photo-state-overlay')!.click()
  })
  expect(onParentClick).toHaveBeenCalledTimes(1)
  expect(onZoom).not.toHaveBeenCalled()
})

test('PhotoFrame 嵌在 role=button 卡片内的缩略图失败时只展示文字状态，不嵌套交互元素', async () => {
  const onParentClick = vi.fn()
  const { host, render } = mountPhoto(
    <div role="button" tabIndex={0} onClick={onParentClick}>
      <PhotoFrame photoId="ph_thumb" alt="宫保鸡丁" size="thumb" ratio="1x1" />
    </div>,
  )
  await render()

  await act(async () => {
    host.querySelector('img')!.dispatchEvent(new Event('error'))
  })
  const box = host.querySelector<HTMLElement>('.photo-box')!
  expect(box.classList.contains('is-embedded')).toBe(true)
  expect(box.textContent).toContain('加载失败')
  expect(box.querySelector('button, [role="button"]')).toBeNull()
  expect(host.querySelectorAll('button')).toHaveLength(0)

  await act(async () => {
    box.click()
  })
  expect(onParentClick).toHaveBeenCalledTimes(1)
})

test('懒加载图片进入视口前不报慢网，进入后才计时并在换图与卸载时清理', async () => {
  const observers = stubIntersectionObserver()
  const { host, render, unmount } = mountPhoto(
    <PhotoFrame photoId="ph_lazy_a" alt="慢炖牛腩" ratio="4x3" />,
  )
  await render()

  expect(observers).toHaveLength(1)
  expect(observers[0].observe).toHaveBeenCalledWith(host.querySelector('img'))
  expect(vi.getTimerCount()).toBe(0)

  await act(async () => {
    vi.advanceTimersByTime(PHOTO_SLOW_LOAD_MS * 2)
  })
  expect(host.textContent).toContain('照片加载中')
  expect(host.textContent).not.toContain('网络较慢')

  await intersect(observers[0], host.querySelector('img')!)
  expect(observers[0].disconnect).toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(1)
  await act(async () => {
    vi.advanceTimersByTime(PHOTO_SLOW_LOAD_MS - 1)
  })
  expect(host.textContent).not.toContain('网络较慢')
  await act(async () => {
    vi.advanceTimersByTime(1)
  })
  expect(host.textContent).toContain('网络较慢，仍在加载原图')

  // 换图后清理旧计时并重新等待新图进入视口
  await render(<PhotoFrame photoId="ph_lazy_b" alt="番茄牛腩" ratio="4x3" />)
  expect(host.textContent).toContain('照片加载中')
  expect(host.textContent).not.toContain('网络较慢')
  expect(observers).toHaveLength(2)
  expect(observers[1].disconnect).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)

  await intersect(observers[1], host.querySelector('img')!)
  expect(vi.getTimerCount()).toBe(1)
  await unmount()
  expect(observers[1].disconnect).toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

test('priority 图片即使存在 IntersectionObserver 也立即开始慢网计时', async () => {
  const observers = stubIntersectionObserver()
  const { host, render } = mountPhoto(
    <PhotoFrame photoId="ph_hero" alt="招牌红烧肉" ratio="16x10" priority />,
  )
  await render()

  expect(observers).toHaveLength(0)
  await act(async () => {
    vi.advanceTimersByTime(PHOTO_SLOW_LOAD_MS)
  })
  expect(host.textContent).toContain('网络较慢，仍在加载原图')
})
