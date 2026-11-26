import {createFakeDb, type FakeDb} from './fakeDb'
import type {AiApi, AppCtx, StorageApi} from '../src/runtime/types'

export interface TestStorage extends StorageApi {
  removed: string[]
  uploads: Array<{cloudPath: string; size: number}>
}

export interface CtxHandle {
  ctx: AppCtx & {db: FakeDb; storage: TestStorage}
  setOpenid(openid: string): void
  setNow(date: Date): void
}

export function makeStorage(): TestStorage {
  const removed: string[] = []
  const uploads: Array<{cloudPath: string; size: number}> = []
  return {
    removed,
    uploads,
    async download(fileID) {
      return Buffer.from(`bytes:${fileID}`)
    },
    async upload(cloudPath, content) {
      uploads.push({cloudPath, size: content.length})
      return `cloud://test-env.test-bucket/${cloudPath}`
    },
    async remove(fileIDs) {
      removed.push(...fileIDs)
    },
    async tempUrls(fileIDs) {
      const out: Record<string, {url: string; maxAge?: number}> = {}
      for (const fileID of fileIDs) {
        out[fileID] = {url: `https://cdn.test/${encodeURIComponent(fileID)}?sign=test`, maxAge: 600}
      }
      return out
    }
  }
}

export function makeAi(responder?: (input: {model: string; messages: Array<Record<string, unknown>>}) => Promise<string>): AiApi {
  return {
    async generateText(input) {
      const text = responder ? await responder(input) : '{"title":"测试菜"}'
      return {text, usage: {total_tokens: 42}}
    }
  }
}

export function makeCtx(
  openid = 'openid-owner',
  options: {db?: FakeDb; storage?: TestStorage} = {}
): CtxHandle {
  let currentOpenid = openid
  let currentNow = new Date('2026-11-26T08:00:00.000Z')
  const db =
    options.db ??
    createFakeDb({
      unique: {'atlas_users': ['openid'], 'atlas_spaces': ['inviteCode']}
    })
  const storage = options.storage ?? makeStorage()

  const ctx = {
    get openid() {
      return currentOpenid
    },
    db,
    storage,
    ai: makeAi(),
    now: () => currentNow
  }

  return {
    ctx: ctx as CtxHandle['ctx'],
    setOpenid(next: string) {
      currentOpenid = next
    },
    setNow(next: Date) {
      currentNow = next
    }
  }
}
