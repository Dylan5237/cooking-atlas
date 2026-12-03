// wx-server-sdk 的最小类型声明。
//
// 本地不安装这个包：业务代码只依赖注入的运行时上下文，打包时它被标记为外部依赖，
// 由云函数运行时按 package.json 安装。这里只声明我们用到的接口，避免为了类型
// 引入整棵 @cloudbase/node-sdk 依赖树。实际行为以探针验证为准。

declare module 'wx-server-sdk' {
  export const DYNAMIC_CURRENT_ENV: unknown

  export function init(options?: {env?: unknown}): void

  export function getWXContext(): {
    OPENID?: string
    APPID?: string
    UNIONID?: string
    SOURCE?: string
  }

  export function database(): unknown

  export function downloadFile(options: {fileID: string}): Promise<{
    fileContent: Buffer
    statusCode?: number
  }>

  export function uploadFile(options: {cloudPath: string; fileContent: Buffer}): Promise<{
    fileID: string
    statusCode?: number
  }>

  export function deleteFile(options: {fileList: string[]}): Promise<{
    fileList: Array<{fileID: string; status: number; errMsg?: string}>
  }>

  export function getTempFileURL(options: {
    fileList: Array<string | {fileID: string; maxAge?: number}>
  }): Promise<{
    fileList: Array<{fileID: string; tempFileURL: string; status?: number; maxAge?: number}>
  }>

  export function ai(): {
    createModel(groupName: string): {
      generateText(input: {model: string; messages: Array<Record<string, unknown>>}): Promise<{
        text?: string
        usage?: {total_tokens?: number}
      }>
    }
  }
}
