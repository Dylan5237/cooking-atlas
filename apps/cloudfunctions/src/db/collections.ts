// 集合名集中在两处：这里的常量，和 design.md 第 6 节的表。
// 一律加 atlas_ 前缀：环境里已经有一套别的应用，它的集合名不能碰。
export const COLLECTIONS = {
  users: 'atlas_users',
  spaces: 'atlas_spaces',
  memberships: 'atlas_memberships',
  recipes: 'atlas_recipes',
  favorites: 'atlas_favorites',
  mealRequests: 'atlas_meal_requests',
  mealPlans: 'atlas_meal_plans',
  shoppingLists: 'atlas_shopping_lists',
  cookingLogs: 'atlas_cooking_logs',
  rateLimits: 'atlas_rate_limits'
} as const
