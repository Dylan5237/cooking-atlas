import {COLLECTIONS} from '../../db/collections'
import {tryGetDoc} from '../../db/read'
import {listActiveRecipes, toRecipeApi, type RecipeContent} from '../../db/recipes'
import {BizError} from '../../envelope'
import {belongsToSpace} from '../../files'
import {ensureUser, requireMember, requireOwner} from '../../guard'
import {
  createRecipeSchema,
  deleteRecipeSchema,
  resolveCoversSchema,
  toggleFavoriteSchema,
  updateRecipeSchema
} from '../../schemas'
import {parseInput} from '../../validate'
import {registerAction} from '../router'

function contentOf(input: RecipeContent): RecipeContent {
  return {
    title: input.title,
    category: input.category,
    servings: input.servings,
    cookingMinutes: input.cookingMinutes,
    difficulty: input.difficulty,
    description: input.description,
    ingredients: input.ingredients,
    steps: input.steps
  }
}

function assertCoverInSpace(coverKey: string | null | undefined, spaceId: string) {
  if (typeof coverKey === 'string' && !belongsToSpace(coverKey, spaceId)) {
    throw new BizError('IMAGE_FORBIDDEN', '照片不属于这个空间')
  }
}

registerAction('createRecipe', async (ctx, event) => {
  const input = parseInput(createRecipeSchema, event)
  const user = await ensureUser(ctx)
  await requireOwner(ctx, input.spaceId, user._id)
  assertCoverInSpace(input.coverKey, input.spaceId)

  const now = ctx.now()
  const created = await ctx.db.collection(COLLECTIONS.recipes).add({
    data: {
      spaceId: input.spaceId,
      ...contentOf(input),
      coverFileId: input.coverKey ?? null,
      version: 1,
      status: 'active',
      createdById: user._id,
      createdAt: now,
      updatedAt: now
    }
  })
  const doc = await tryGetDoc(ctx, COLLECTIONS.recipes, created._id)
  if (!doc) throw new BizError('NOT_FOUND', '菜谱创建失败')
  return toRecipeApi(doc)
})

registerAction('updateRecipe', async (ctx, event) => {
  const input = parseInput(updateRecipeSchema, event)
  const user = await ensureUser(ctx)
  await requireOwner(ctx, input.spaceId, user._id)
  assertCoverInSpace(input.coverKey, input.spaceId)

  const existing = await tryGetDoc(ctx, COLLECTIONS.recipes, input.id)
  if (!existing || existing.spaceId !== input.spaceId || existing.status !== 'active') {
    throw new BizError('NOT_FOUND', '菜谱不存在')
  }

  const data: Record<string, unknown> = {
    ...contentOf(input),
    version: Number(existing.version ?? 1) + 1,
    updatedAt: ctx.now()
  }
  // coverKey 三态：不传保持原样，传 null 清除，传字符串替换。原创建者与创建时间不变。
  if (input.coverKey !== undefined) data.coverFileId = input.coverKey

  await ctx.db.collection(COLLECTIONS.recipes).doc(input.id).update({data})
  const updated = await tryGetDoc(ctx, COLLECTIONS.recipes, input.id)
  if (!updated) throw new BizError('NOT_FOUND', '菜谱不存在')
  return toRecipeApi(updated)
})

registerAction('deleteRecipe', async (ctx, event) => {
  const input = parseInput(deleteRecipeSchema, event)
  const user = await ensureUser(ctx)
  await requireOwner(ctx, input.spaceId, user._id)

  const existing = await tryGetDoc(ctx, COLLECTIONS.recipes, input.id)
  // 与旧实现一致：匹配不到也返回成功，跨空间 ID 不会命中。
  if (existing && existing.spaceId === input.spaceId) {
    await ctx.db
      .collection(COLLECTIONS.recipes)
      .doc(input.id)
      .update({data: {status: 'deleted', updatedAt: ctx.now()}})
  }
  return {deleted: true}
})

registerAction('toggleFavorite', async (ctx, event) => {
  const input = parseInput(toggleFavoriteSchema, event)
  const user = await ensureUser(ctx)
  await requireMember(ctx, input.spaceId, user._id)

  // 补上旧实现的缺口：收藏的菜谱必须属于本空间且有效。
  const recipe = await tryGetDoc(ctx, COLLECTIONS.recipes, input.recipeId)
  if (!recipe || recipe.spaceId !== input.spaceId || recipe.status !== 'active') {
    throw new BizError('RECIPE_NOT_FOUND', '菜谱不存在')
  }

  const favoriteId = `${input.spaceId}_${user._id}_${input.recipeId}`
  const existing = await tryGetDoc(ctx, COLLECTIONS.favorites, favoriteId)
  if (existing) {
    await ctx.db.collection(COLLECTIONS.favorites).doc(favoriteId).remove()
    return {favorite: false}
  }
  await ctx.db
    .collection(COLLECTIONS.favorites)
    .doc(favoriteId)
    .set({data: {spaceId: input.spaceId, userId: user._id, recipeId: input.recipeId, createdAt: ctx.now()}})
  return {favorite: true}
})

registerAction('resolveCovers', async (ctx, event) => {
  const input = parseInput(resolveCoversSchema, event)
  const user = await ensureUser(ctx)
  await requireMember(ctx, input.spaceId, user._id)
  for (const fileID of input.fileIds) {
    if (!belongsToSpace(fileID, input.spaceId)) throw new BizError('IMAGE_FORBIDDEN', '照片不属于这个空间')
  }
  const urls = await ctx.storage.tempUrls(input.fileIds)
  const out: Record<string, string> = {}
  for (const [fileID, value] of Object.entries(urls)) out[fileID] = value.url
  return out
})

// 供别处复用的列表查询，避免 bootstrap 与后续动作各写一份。
export async function recipesForBootstrap(ctx: Parameters<typeof listActiveRecipes>[0], spaceId: string) {
  return (await listActiveRecipes(ctx, spaceId)).map(toRecipeApi)
}
