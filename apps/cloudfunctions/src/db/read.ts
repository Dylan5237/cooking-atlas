import type {AppCtx, Doc} from '../runtime/types'

/** 读取可能不存在的文档。文档型数据库在文档缺失时 get() 会抛错，这里统一成 null。 */
export async function tryGetDoc(ctx: AppCtx, collection: string, id: string): Promise<Doc | null> {
  try {
    const result = await ctx.db.collection(collection).doc(id).get()
    return result.data ?? null
  } catch {
    return null
  }
}
