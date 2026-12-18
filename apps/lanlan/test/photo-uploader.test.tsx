// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi, type Mock } from 'vitest'
import { PhotoUploader } from '../src/components/PhotoUploader'
import { ApiError, photoUrl, uploadPhoto } from '../src/lib/api'

vi.mock('../src/lib/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/lib/api')>()
  return { ...actual, uploadPhoto: vi.fn() }
})

const uploadPhotoMock = vi.mocked(uploadPhoto)

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeFile(name: string): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type: 'image/jpeg' })
}

const mounted: Root[] = []
let createdUrls: string[] = []
let revokedUrls: string[] = []
let urlSeq = 0
const createObjectURLMock = vi.fn((_file: Blob) => {
  const url = `blob:test-${++urlSeq}`
  createdUrls.push(url)
  return url
})
const revokeObjectURLMock = vi.fn((url: string) => {
  revokedUrls.push(url)
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  uploadPhotoMock.mockReset()
  createObjectURLMock.mockClear()
  revokeObjectURLMock.mockClear()
  createdUrls = []
  revokedUrls = []
  urlSeq = 0
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: createObjectURLMock,
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: revokeObjectURLMock,
  })
})

afterEach(() => {
  for (const root of mounted.splice(0)) {
    act(() => root.unmount())
  }
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function setup(initialValue: string | null) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  const onChangeSpy = vi.fn<(photoId: string | null) => void>()
  const onUploadingChange = vi.fn<(uploading: boolean) => void>()
  let setExternalValue: (value: string | null) => void = () => {}
  let currentValue: string | null = initialValue

  function Wrapper() {
    const [value, setValue] = useState<string | null>(initialValue)
    setExternalValue = setValue
    currentValue = value
    return (
      <PhotoUploader
        value={value}
        onChange={next => {
          onChangeSpy(next)
          setValue(next)
        }}
        onUploadingChange={onUploadingChange}
      />
    )
  }

  act(() => {
    root.render(<Wrapper />)
  })

  return {
    host,
    root,
    onChangeSpy,
    onUploadingChange,
    getValue: () => currentValue,
    setExternalValue: (value: string | null) => {
      act(() => setExternalValue(value))
    },
  }
}

function selectFile(host: HTMLElement, file: File) {
  const input = host.querySelector<HTMLInputElement>('input[type=file]')!
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: { 0: file, length: 1, item: (index: number) => (index === 0 ? file : null) },
  })
  act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find(el => el.textContent?.includes(text)) as
    | HTMLButtonElement
    | undefined
}

async function flush() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

test('键盘只停在可见的照片按钮，按钮仍能唤起文件选择', () => {
  const { host } = setup(null)
  const input = host.querySelector<HTMLInputElement>('input[type=file]')!
  expect(input.tabIndex).toBe(-1)
  expect(input.hidden).toBe(true)
  const select = vi.spyOn(input, 'click').mockImplementation(() => {})
  host.querySelector('button')!.click()
  expect(select).toHaveBeenCalledOnce()
})

test('上传失败保留旧照，不显示未上传预览，并可用原文件重试', async () => {
  const { host, onChangeSpy, getValue, onUploadingChange } = setup('ph-old')
  uploadPhotoMock
    .mockRejectedValueOnce(new ApiError(500, 'UPLOAD_FAILED', '图片上传失败，请重试'))
    .mockResolvedValueOnce({ id: 'ph-new' })

  selectFile(host, makeFile('first.jpg'))
  await act(flush)

  expect(onChangeSpy).not.toHaveBeenCalled()
  expect(getValue()).toBe('ph-old')
  const img = host.querySelector('img')
  expect(img?.getAttribute('src')).toBe(photoUrl('ph-old'))
  expect(host.textContent).toContain('图片上传失败，请重试')
  expect(host.textContent).toContain('原照片仍保留')
  expect(createdUrls).toEqual(['blob:test-1'])
  expect(revokedUrls).toEqual(['blob:test-1'])
  expect(onUploadingChange.mock.calls.at(-1)?.[0]).toBe(false)

  const retry = buttonByText(host, '重试')
  expect(retry).toBeDefined()
  await act(async () => {
    retry!.click()
    await flush()
  })

  expect(uploadPhotoMock).toHaveBeenCalledTimes(2)
  expect(uploadPhotoMock.mock.calls[1]?.[0]).toBe(uploadPhotoMock.mock.calls[0]?.[0])
  expect(onChangeSpy).toHaveBeenCalledTimes(1)
  expect(onChangeSpy).toHaveBeenCalledWith('ph-new')
  expect(getValue()).toBe('ph-new')
  expect(host.querySelector('img')?.getAttribute('src')).toBe(photoUrl('ph-new'))
  expect(host.textContent).not.toContain('图片上传失败')
  expect(buttonByText(host, '重试')).toBeUndefined()
  expect(revokedUrls).toContain('blob:test-2')
})

test('没有旧照时上传失败回到空状态，仅保留错误与原文件重试', async () => {
  const { host, onChangeSpy } = setup(null)
  uploadPhotoMock.mockRejectedValueOnce(new ApiError(413, 'PAYLOAD_TOO_LARGE', '图片体积超过 10 MiB 限制'))

  selectFile(host, makeFile('big.jpg'))
  await act(flush)

  expect(onChangeSpy).not.toHaveBeenCalled()
  expect(host.querySelector('img')).toBeNull()
  expect(host.textContent).not.toContain('原照片仍保留')
  expect(host.textContent).toContain('图片体积超过 10 MiB 限制')
  expect(buttonByText(host, '重试')).toBeDefined()
  expect(buttonByText(host, '拍照或从相册选一张图')).toBeDefined()
  expect(createdUrls).toEqual(['blob:test-1'])
  expect(revokedUrls).toEqual(['blob:test-1'])
})

test('外部值变化取消进行中的上传，迟到结果不回调并清理预览', async () => {
  const { host, onChangeSpy, onUploadingChange, setExternalValue } = setup('ph-old')
  const gate = deferred<{ id: string }>()
  let capturedSignal: AbortSignal | undefined
  uploadPhotoMock.mockImplementation((_file: File, signal?: AbortSignal) => {
    capturedSignal = signal
    return gate.promise
  })

  selectFile(host, makeFile('pending.jpg'))
  expect(onUploadingChange.mock.calls.at(-1)?.[0]).toBe(true)
  expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:test-1')
  expect(host.textContent).toContain('正在处理并上传图片')

  setExternalValue('ph-external')
  expect(capturedSignal?.aborted).toBe(true)
  expect(host.querySelector('img')?.getAttribute('src')).toBe(photoUrl('ph-external'))
  expect(host.textContent).not.toContain('正在处理并上传图片')
  expect(revokedUrls).toContain('blob:test-1')
  expect(onUploadingChange.mock.calls.at(-1)?.[0]).toBe(false)

  await act(async () => {
    gate.resolve({ id: 'ph-late' })
    await flush()
  })

  expect(onChangeSpy).not.toHaveBeenCalled()
  expect(host.querySelector('img')?.getAttribute('src')).toBe(photoUrl('ph-external'))
  expect(onUploadingChange.mock.calls.at(-1)?.[0]).toBe(false)
})

test('卸载取消上传、回收 ObjectURL、通知父层结束 uploading 且不提交迟到回调', async () => {
  const { host, root, onChangeSpy, onUploadingChange } = setup('ph-old')
  const gate = deferred<{ id: string }>()
  let capturedSignal: AbortSignal | undefined
  uploadPhotoMock.mockImplementation((_file: File, signal?: AbortSignal) => {
    capturedSignal = signal
    return gate.promise
  })

  selectFile(host, makeFile('pending.jpg'))
  expect(onUploadingChange.mock.calls.at(-1)?.[0]).toBe(true)
  expect(createdUrls).toEqual(['blob:test-1'])

  act(() => root.unmount())
  expect(capturedSignal?.aborted).toBe(true)
  expect(revokedUrls).toContain('blob:test-1')
  expect(onUploadingChange.mock.calls.at(-1)?.[0]).toBe(false)

  await act(async () => {
    gate.resolve({ id: 'ph-late' })
    await flush()
  })
  expect(onChangeSpy).not.toHaveBeenCalled()
})

test('后续选择新文件会取消前一次上传，只提交最后一次结果', async () => {
  const { host, onChangeSpy, onUploadingChange, getValue } = setup('ph-old')
  const first = deferred<{ id: string }>()
  const second = deferred<{ id: string }>()
  const signals: (AbortSignal | undefined)[] = []
  uploadPhotoMock
    .mockImplementationOnce((_file: File, signal?: AbortSignal) => {
      signals.push(signal)
      return first.promise
    })
    .mockImplementationOnce((_file: File, signal?: AbortSignal) => {
      signals.push(signal)
      return second.promise
    })

  selectFile(host, makeFile('first.jpg'))
  selectFile(host, makeFile('second.jpg'))

  expect(signals[0]?.aborted).toBe(true)
  expect(signals[1]?.aborted).toBe(false)
  expect(revokedUrls).toContain('blob:test-1')
  expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:test-2')

  await act(async () => {
    first.resolve({ id: 'ph-first-late' })
    await flush()
  })
  expect(onChangeSpy).not.toHaveBeenCalled()
  expect(getValue()).toBe('ph-old')

  await act(async () => {
    second.resolve({ id: 'ph-second' })
    await flush()
  })
  expect(onChangeSpy).toHaveBeenCalledTimes(1)
  expect(onChangeSpy).toHaveBeenCalledWith('ph-second')
  expect(getValue()).toBe('ph-second')
  expect(host.querySelector('img')?.getAttribute('src')).toBe(photoUrl('ph-second'))
  expect(revokedUrls).toContain('blob:test-2')
  expect(onUploadingChange.mock.calls.at(-1)?.[0]).toBe(false)
})

test('清空会取消上传并清理旧照、错误与重试入口', async () => {
  const { host, onChangeSpy, getValue } = setup('ph-old')
  uploadPhotoMock.mockRejectedValueOnce(new ApiError(500, 'UPLOAD_FAILED', '图片上传失败，请重试'))

  selectFile(host, makeFile('broken.jpg'))
  await act(flush)
  expect(buttonByText(host, '重试')).toBeDefined()

  const clear = buttonByText(host, '移除图片')
  expect(clear).toBeDefined()
  await act(async () => {
    clear!.click()
  })

  expect(onChangeSpy).toHaveBeenCalledWith(null)
  expect(getValue()).toBeNull()
  expect(host.querySelector('img')).toBeNull()
  expect(host.textContent).not.toContain('图片上传失败')
  expect(buttonByText(host, '重试')).toBeUndefined()
  expect(buttonByText(host, '拍照或从相册选一张图')).toBeDefined()
  expect(revokedUrls).toContain('blob:test-1')
})

test('重试上传成功后预览地址被回收，只展示已保存照片', async () => {
  const { host, onChangeSpy } = setup(null)
  uploadPhotoMock
    .mockRejectedValueOnce(new ApiError(500, 'UPLOAD_FAILED', '图片上传失败，请重试'))
    .mockResolvedValueOnce({ id: 'ph-saved' })

  selectFile(host, makeFile('retry.jpg'))
  await act(flush)
  await act(async () => {
    buttonByText(host, '重试')!.click()
    await flush()
  })

  expect(onChangeSpy).toHaveBeenCalledWith('ph-saved')
  expect(host.querySelector('img')?.getAttribute('src')).toBe(photoUrl('ph-saved'))
  expect(createdUrls).toEqual(['blob:test-1', 'blob:test-2'])
  expect([...revokedUrls].sort()).toEqual(['blob:test-1', 'blob:test-2'])
})
