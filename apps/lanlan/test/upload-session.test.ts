import { afterEach, expect, test, vi } from 'vitest'
import { ApiError, UPLOAD_TIMEOUT_MS, setExpectedMemberId, uploadPhoto } from '../src/lib/api'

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

function makeFile(name = 'a.jpg', type = 'image/jpeg'): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type })
}

function makeBitmap() {
  return { width: 100, height: 100, close: vi.fn() }
}

function stubDelayedCompression() {
  const bitmap = makeBitmap()
  const gate = deferred<typeof bitmap>()
  const createImageBitmap = vi.fn(() => gate.promise)
  vi.stubGlobal('document', {})
  vi.stubGlobal('createImageBitmap', createImageBitmap)
  return { bitmap, gate, createImageBitmap }
}

function hangingFetch() {
  const fetchMock = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal
      const abort = () => reject(new DOMException('Aborted', 'AbortError'))
      if (signal?.aborted) {
        abort()
        return
      }
      signal?.addEventListener('abort', abort, { once: true })
    })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setExpectedMemberId(null)
})

test('压缩开始就绑定期望成员：压缩期间换号后拒绝且不发起上传', async () => {
  setExpectedMemberId('m1')
  const { bitmap, gate, createImageBitmap } = stubDelayedCompression()
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)

  const pending = uploadPhoto(makeFile())
  expect(createImageBitmap).toHaveBeenCalledTimes(1)
  setExpectedMemberId('m2')
  gate.resolve(bitmap)

  await expect(pending).rejects.toMatchObject({
    status: 401,
    code: 'SESSION_CHANGED',
  })
  expect(fetchMock).not.toHaveBeenCalled()
})

test('压缩期间外部取消立即拒绝，压缩迟到完成也不会上传', async () => {
  setExpectedMemberId('m1')
  const { bitmap, gate } = stubDelayedCompression()
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  const controller = new AbortController()

  const pending = uploadPhoto(makeFile(), controller.signal)
  const assertion = expect(pending).rejects.toMatchObject({
    status: 0,
    code: 'ABORTED',
    message: '已取消上传',
  })
  controller.abort()
  await assertion

  gate.resolve(bitmap)
  await Promise.resolve()
  expect(fetchMock).not.toHaveBeenCalled()
})

test('已取消的 signal 直接拒绝且不读取图片或上传', async () => {
  const createImageBitmap = vi.fn()
  vi.stubGlobal('createImageBitmap', createImageBitmap)
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  const controller = new AbortController()
  controller.abort()

  await expect(uploadPhoto(makeFile(), controller.signal)).rejects.toMatchObject({
    status: 0,
    code: 'ABORTED',
  })
  expect(createImageBitmap).not.toHaveBeenCalled()
  expect(fetchMock).not.toHaveBeenCalled()
})

test('上传中取消 signal 会中止请求并映射为已取消', async () => {
  setExpectedMemberId('m1')
  const fetchMock = hangingFetch()
  const controller = new AbortController()
  const pending = uploadPhoto(makeFile(), controller.signal)
  const assertion = expect(pending).rejects.toMatchObject({
    status: 0,
    code: 'ABORTED',
    message: '已取消上传',
  })
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  expect(fetchMock).toHaveBeenCalledTimes(1)
  controller.abort()
  await assertion
})

test('保留已有上传超时语义并清理计时器', async () => {
  setExpectedMemberId('m1')
  vi.useFakeTimers()
  const fetchMock = hangingFetch()
  const pending = uploadPhoto(makeFile())
  const assertion = expect(pending).rejects.toMatchObject({
    status: 0,
    code: 'TIMEOUT',
    message: '照片上传超时，请检查网络后重试',
  })
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  expect(fetchMock).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(UPLOAD_TIMEOUT_MS)
  await assertion
})

test('正常上传携带发起时成员头并返回新照片 ID', async () => {
  setExpectedMemberId('m1')
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ id: 'ph-new' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  )
  vi.stubGlobal('fetch', fetchMock)

  await expect(uploadPhoto(makeFile())).resolves.toEqual({ id: 'ph-new' })
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
  expect(url).toBe('/lanlan-api/photo')
  expect(init.method).toBe('POST')
  expect(new Headers(init.headers).get('X-Lanlan-Member')).toBe('m1')
})

test('请求发出后换号，迟到响应不会作为当前身份的已保存照片返回', async () => {
  setExpectedMemberId('m1')
  const gate = deferred<Response>()
  const fetchMock = vi.fn((_url: RequestInfo | URL, _init?: RequestInit) => gate.promise)
  vi.stubGlobal('fetch', fetchMock)

  const pending = uploadPhoto(makeFile())
  const assertion = expect(pending).rejects.toMatchObject({
    status: 401,
    code: 'SESSION_CHANGED',
  })
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const init = fetchMock.mock.calls[0]?.[1] as RequestInit
  expect(new Headers(init.headers).get('X-Lanlan-Member')).toBe('m1')

  setExpectedMemberId('m2')
  gate.resolve(
    new Response(JSON.stringify({ id: 'ph-old-session' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  )
  await assertion
})

test('会话错误保持 ApiError 类型，便于组件展示服务端提示', async () => {
  setExpectedMemberId('m1')
  const { bitmap, gate } = stubDelayedCompression()
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  const pending = uploadPhoto(makeFile())
  setExpectedMemberId('m2')
  gate.resolve(bitmap)
  const err = await pending.catch((reason: unknown) => reason)
  expect(err).toBeInstanceOf(ApiError)
  expect((err as ApiError).message).toBe('登录身份已变化，请重新登录')
})
