import * as wx from 'wx-server-sdk'
import type {AiApi, AppCtx, DbApi, StorageApi} from './types'

// 唯一的 SDK 接触点。业务代码不 import 这个模块以外的东西。
// 取身份只认 getWXContext().OPENID；event 里的任何身份字段都不读。

let initialized = false
function initSdk() {
  if (initialized) return
  wx.init({env: wx.DYNAMIC_CURRENT_ENV})
  initialized = true
}

const TEMP_URL_MAX_AGE_SECONDS = 600

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

export function createRuntimeContext(): AppCtx {
  initSdk()
  const {OPENID} = wx.getWXContext()

  const storage: StorageApi = {
    async download(fileID) {
      const result = await wx.downloadFile({fileID})
      return result.fileContent
    },
    async upload(cloudPath, content) {
      const result = await wx.uploadFile({cloudPath, fileContent: content})
      return result.fileID
    },
    async remove(fileIDs) {
      for (const part of chunk(fileIDs, 50)) {
        if (part.length) await wx.deleteFile({fileList: part})
      }
    },
    async tempUrls(fileIDs) {
      const out: Record<string, {url: string; maxAge?: number}> = {}
      for (const part of chunk([...new Set(fileIDs)], 50)) {
        if (!part.length) continue
        const result = await wx.getTempFileURL({
          fileList: part.map(fileID => ({fileID, maxAge: TEMP_URL_MAX_AGE_SECONDS}))
        })
        for (const item of result.fileList) {
          if (item.tempFileURL) out[item.fileID] = {url: item.tempFileURL, maxAge: item.maxAge}
        }
      }
      return out
    }
  }

  const ai: AiApi = {
    async generateText({model, messages}) {
      const instance = wx.ai().createModel('cloudbase')
      const result = await instance.generateText({model, messages})
      return {text: typeof result.text === 'string' ? result.text : '', usage: result.usage}
    }
  }

  return {
    openid: OPENID || '',
    db: wx.database() as unknown as DbApi,
    storage,
    ai,
    now: () => new Date()
  }
}
