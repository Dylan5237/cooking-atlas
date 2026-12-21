import 'fake-indexeddb/auto'
import { expect, test, vi } from 'vitest'
import { clearThumbnails, readThumbnail, writeThumbnail, THUMBNAIL_LIMIT } from '../src/lib/thumbnailStore'

const photo = new Blob(['pixels'], { type: 'image/webp' })

test('重新打开后复用缩略图，按餐厅、成员和照片隔离，退出后迟到下载无法写回', async () => {
  const owner = '["one","a"]'
  const { generation } = await readThumbnail(owner, 'pic')
  await writeThumbnail(owner, 'pic', generation, photo)
  await writeThumbnail('["one","b"]', 'pic', 0, photo)
  vi.resetModules()
  const reopened = await import('../src/lib/thumbnailStore')
  expect(await (await reopened.readThumbnail(owner, 'pic')).blob?.text()).toBe('pixels')
  expect((await reopened.readThumbnail(owner, 'changed')).blob).toBeUndefined()
  expect((await reopened.readThumbnail('["two","a"]', 'pic')).blob).toBeUndefined()
  await reopened.clearThumbnails(owner)
  await writeThumbnail(owner, 'late', generation, photo)
  expect((await readThumbnail(owner, 'late')).blob).toBeUndefined()
  expect((await readThumbnail(owner, 'pic')).blob).toBeUndefined()
  expect((await readThumbnail('["one","b"]', 'pic')).blob).toBeDefined()
  await clearThumbnails('["one","b"]')
})

test('100 MB 全局上限按最久未访问淘汰，重复写入只计一次', async () => {
  const stamp = vi.spyOn(Date, 'now')
  let time = 1000
  stamp.mockImplementation(() => ++time)
  try {
    const large = new Blob(['data'], { type: 'image/jpeg' })
    Object.defineProperty(large, 'size', { value: THUMBNAIL_LIMIT / 2 })
    await writeThumbnail('a', '1', 0, large)
    await writeThumbnail('a', '1', 0, large)
    await writeThumbnail('b', '2', 0, large)
    expect((await readThumbnail('a', '1')).blob).toBeDefined()
    await writeThumbnail('a', '3', 0, photo)
    expect((await readThumbnail('b', '2')).blob).toBeUndefined()
    expect((await readThumbnail('a', '1')).blob).toBeDefined()
    expect((await readThumbnail('a', '3')).blob).toBeDefined()
  } finally {
    stamp.mockRestore()
    await clearThumbnails('a')
  }
})
