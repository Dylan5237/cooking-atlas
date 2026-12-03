import {coverUrlsFor} from '../../db/covers'
import {listActiveRecipes, listFavoriteRecipeIds, toRecipeApi} from '../../db/recipes'
import {ensureUser, requireMember} from '../../guard'
import {bootstrapSchema} from '../../schemas'
import {parseInput} from '../../validate'
import {registerAction} from '../router'

// 一次返回页面需要的全部数据，替代旧实现里并发的 5 个 GET。
// 菜单、采购、烹饪记录、点菜汇总在后续切片补进来，字段名保持稳定。
registerAction('bootstrap', async (ctx, event) => {
  const input = parseInput(bootstrapSchema, event)
  const user = await ensureUser(ctx)
  const membership = await requireMember(ctx, input.spaceId, user._id)

  const recipes = await listActiveRecipes(ctx, input.spaceId)
  const favoriteRecipeIds = await listFavoriteRecipeIds(ctx, input.spaceId, user._id)
  const coverUrls = await coverUrlsFor(ctx, recipes)

  return {
    spaceId: input.spaceId,
    role: membership.role,
    recipes: recipes.map(toRecipeApi),
    favoriteRecipeIds,
    coverUrls,
    mealPlans: [],
    shoppingLists: [],
    cookingLogs: [],
    ...(membership.role === 'owner' ? {mealRequests: []} : {})
  }
})
