import {COLLECTIONS} from './collections'
import {iso, numberOr, stringOr} from './mappers'
import type {AppCtx, Doc} from '../runtime/types'

export interface ApiIngredient {
  name: string
  quantity: number | null
  unit: string
  note?: string
}

export interface ApiStep {
  content: string
}

export interface RecipeContent {
  title: string
  category: string
  servings: number
  cookingMinutes: number
  difficulty: string
  description: string
  ingredients: ApiIngredient[]
  steps: ApiStep[]
}

export interface ApiRecipe extends RecipeContent {
  id: string
  spaceId: string
  coverKey: string | null
  version: number
  status: string
  createdById: string
  createdAt: string
  updatedAt: string
}

const MAX_RECIPES = 1000

/** 输出形状与旧 REST 接口一致：camelCase、时间是 ISO 字符串、coverKey 是云存储 fileID。 */
export function toRecipeApi(doc: Doc): ApiRecipe {
  return {
    id: doc._id,
    spaceId: stringOr(doc.spaceId),
    title: stringOr(doc.title),
    category: stringOr(doc.category, '家常菜'),
    coverKey: typeof doc.coverFileId === 'string' ? doc.coverFileId : null,
    servings: numberOr(doc.servings, 2),
    cookingMinutes: numberOr(doc.cookingMinutes, 0),
    difficulty: stringOr(doc.difficulty, '待补充'),
    description: stringOr(doc.description),
    ingredients: (doc.ingredients as ApiIngredient[] | undefined) ?? [],
    steps: (doc.steps as ApiStep[] | undefined) ?? [],
    version: numberOr(doc.version, 1),
    status: stringOr(doc.status, 'active'),
    createdById: stringOr(doc.createdById),
    createdAt: iso(doc.createdAt),
    updatedAt: iso(doc.updatedAt)
  }
}

export async function listActiveRecipes(ctx: AppCtx, spaceId: string): Promise<Doc[]> {
  const result = await ctx.db
    .collection(COLLECTIONS.recipes)
    .where({spaceId, status: 'active'})
    .orderBy('createdAt', 'desc')
    .limit(MAX_RECIPES)
    .get()
  return result.data
}

export async function listFavoriteRecipeIds(ctx: AppCtx, spaceId: string, userId: string): Promise<string[]> {
  const result = await ctx.db
    .collection(COLLECTIONS.favorites)
    .where({spaceId, userId})
    .orderBy('createdAt', 'desc')
    .limit(MAX_RECIPES)
    .get()
  return result.data.map(doc => String(doc.recipeId))
}
