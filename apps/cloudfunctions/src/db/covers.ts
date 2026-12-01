import type {AppCtx, Doc} from '../runtime/types'

/**
 * 为列表里的封面签发临时链接。一次最多 50 个，实现里负责分批。
 * 只有成员校验通过的动作才会走到这里。
 */
export async function coverUrlsFor(ctx: AppCtx, recipes: Array<Pick<Doc, 'coverFileId'>>): Promise<Record<string, string>> {
  const fileIds = [
    ...new Set(recipes.map(recipe => (typeof recipe.coverFileId === 'string' && recipe.coverFileId ? recipe.coverFileId : '')).filter(Boolean))
  ]
  if (!fileIds.length) return {}
  const urls = await ctx.storage.tempUrls(fileIds)
  const out: Record<string, string> = {}
  for (const [fileId, value] of Object.entries(urls)) out[fileId] = value.url
  return out
}
