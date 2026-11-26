// 运行时抽象：业务代码只依赖这些接口，不直接引入 wx-server-sdk。
// 测试里注入内存实现；线上由 runtime/sdk.ts 组装。

export type DocData = Record<string, unknown>
export type Doc = DocData & {_id: string}

export interface DbDocRef {
  get(): Promise<{data: Doc}>
  set(options: {data: DocData}): Promise<{_id?: string}>
  update(options: {data: DocData}): Promise<{stats?: {updated?: number}}>
  remove(): Promise<unknown>
}

export interface DbQuery {
  where(condition: DocData): DbQuery
  orderBy(field: string, direction: 'asc' | 'desc'): DbQuery
  limit(count: number): DbQuery
  get(): Promise<{data: Doc[]}>
  count(): Promise<{total: number}>
}

export interface DbCollection extends DbQuery {
  doc(id: string): DbDocRef
  add(options: {data: DocData}): Promise<{_id: string}>
}

export interface DbTransaction {
  collection(name: string): {doc(id: string): DbDocRef}
}

export interface DbApi {
  collection(name: string): DbCollection
  command: {
    inc(value: number): unknown
    in(values: unknown[]): unknown
  }
  serverDate(): Date
  /** 事务里只支持 doc() 操作；add / where 不可用。 */
  runTransaction<T>(work: (transaction: DbTransaction) => Promise<T>): Promise<T>
}

export interface StorageApi {
  download(fileID: string): Promise<Buffer>
  upload(cloudPath: string, content: Buffer): Promise<string>
  remove(fileIDs: string[]): Promise<void>
  /** 一次最多 50 个 fileID，实现里负责分批。 */
  tempUrls(fileIDs: string[]): Promise<Record<string, {url: string; maxAge?: number}>>
}

export interface AiApi {
  generateText(input: {model: string; messages: Array<Record<string, unknown>>}): Promise<{
    text: string
    usage?: {total_tokens?: number}
  }>
}

export interface AppCtx {
  openid: string
  db: DbApi
  storage: StorageApi
  ai: AiApi
  now: () => Date
}
