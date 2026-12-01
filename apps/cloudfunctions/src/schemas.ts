import {z} from 'zod'

// 从 server.ts 原样迁移的入参约束。数字与长度都是现有契约的一部分，
// 改动前先对照 specs/cloudbase-native/backend-map.md 第 0 节。

export const idSchema = z.string().min(1).max(64)

const ingredientSchema = z.object({
  name: z.string().min(1).max(40),
  quantity: z.number().nonnegative().nullable(),
  unit: z.string().max(20),
  note: z.string().max(120).optional()
})

const stepSchema = z.object({
  content: z.string().min(1).max(2000)
})

const recipeContentShape = {
  title: z.string().min(1).max(60),
  category: z.string().max(20).default('家常菜'),
  servings: z.number().int().positive().max(50).default(2),
  cookingMinutes: z.number().int().nonnegative().max(2880).default(0),
  difficulty: z.string().max(20).default('待补充'),
  description: z.string().max(5000).default(''),
  ingredients: z.array(ingredientSchema).min(1).max(100),
  steps: z.array(stepSchema).max(60)
}

export const createRecipeSchema = z.object({
  spaceId: idSchema,
  coverKey: z.string().max(512).optional(),
  ...recipeContentShape
})

export const updateRecipeSchema = z.object({
  id: idSchema,
  spaceId: idSchema,
  coverKey: z.string().max(512).nullable().optional(),
  ...recipeContentShape
})

export const deleteRecipeSchema = z.object({
  id: idSchema,
  spaceId: idSchema
})

export const toggleFavoriteSchema = z.object({
  spaceId: idSchema,
  recipeId: idSchema
})

export const resolveCoversSchema = z.object({
  spaceId: idSchema,
  fileIds: z.array(z.string().min(1).max(512)).min(1).max(50)
})

export const bootstrapSchema = z.object({
  spaceId: idSchema
})
