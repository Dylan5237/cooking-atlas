/** 单一来源。ISO 8601 瞬时，餐期 date 使用中国当地 YYYY-MM-DD。图片只保存私有 ID。 */
export type Role = 'chef' | 'taster'
export type Person = { id: string; role: Role; name: string; avatar: string | null }
export type Ingredient = { name: string; quantity: number | null; unit: string; note?: string }
/** kcal 是所选份数合计。缺数为 null，部分可算时 missing 标明尚未计入的食材或菜。 */
export type Energy = {
  kcal: number | null
  missing: string[]
  source: 'manual' | 'ingredients' | 'unknown' | 'mixed'
}
export type DishInput = {
  title: string
  category?: string
  photo?: string | null
  description?: string
  minutes?: number | null
  servings?: number
  /** 可选。原菜谱全部份数合计的千卡，null 表示恢复食材估算。 */
  manualKcal?: number | null
  ingredients?: Ingredient[]
  steps?: string[]
  signature?: boolean
}
export type Dish = Required<Omit<DishInput, 'manualKcal'>> & Pick<DishInput, 'manualKcal'> & {
  id: string; createdAt: string; updatedAt: string; version: number; archived: boolean
}
export type Feedback = {
  id: string; by: string; createdAt: string; resolved: boolean
  page: string; viewport: string; text: string
}

export type Wish = {
  id: string; title: string; note: string; by: string; createdAt: string
  dishId: string | null; unlockedAt: string | null
}
export type ShoppingItem = {
  id: string; name: string; displayQuantity: string; status: 'needed' | 'have' | 'purchased'
  dishIds: string[]
  /** 手添项与旧版记录可能仅有展示文字。 */
  unit?: string; quantity?: number | null; uncertain?: boolean; note?: string; unknownCount?: number
}
export type Memory = {
  dishId: string; by: string; note: string; rating: number | null; again: boolean
  photo: string | null; updatedAt: string
}
export type CookSnapshot = {
  servings: number
  minutes: number | null
  ingredients: Ingredient[]
  steps: string[]
}
export type Meal = {
  id: string; date: string; slot: 'lunch' | 'dinner'; by: string; note: string
  /** 提前开饭时保留原计划。date 始终用于日记与首做日期。 */
  scheduledDate?: string
  requestedIds: string[]; dishIds: string[]; reply: string
  status: 'requested' | 'accepted' | 'confirmed' | 'completed' | 'cancelled'
  version: number; createdAt: string; updatedAt: string; completedAt: string | null
  snapshots: { id: string; title: string; photo: string | null; energy?: Energy; cook?: CookSnapshot }[]
  shopping: ShoppingItem[]; memories: Memory[]
}
export type Restaurant = {
  id: string; name: string; hours: string; pantry: string[]
  members: Person[]; dishes: Dish[]; meals: Meal[]; wishes: Wish[]
  feedback?: Feedback[]
  favorites: Record<string, string[]> // personId -> dishIds
}
export type State = Restaurant & {
  me: Person; revision: number
  invite: { code: string; expiresAt: string } | null
  ai: { text: boolean; vision: boolean }
}
export type AuthInput =
  | { action: 'create'; username: string; password: string; name?: string; restaurant?: string; setupCode?: string }
  | { action: 'join'; username: string; password: string; name?: string; code: string }
  | { action: 'login'; username: string; password: string }
export type Command =
  | { type: 'profile'; name: string; avatar: string | null }
  | { type: 'avatar'; avatar: string | null }
  | { type: 'restaurant'; name: string; hours: string }
  | { type: 'pantry'; items: string[] }
  | { type: 'invite' }
  | { type: 'addDish'; dish: DishInput; wishId?: string }
  | { type: 'editDish'; id: string; version: number; dish: DishInput }
  | { type: 'archiveDish'; id: string; version: number; archived: boolean }
  | { type: 'favorite'; dishId: string; on: boolean }
  | { type: 'wish'; title: string; note?: string }
  | { type: 'feedback'; page: string; viewport: string; text: string }
  | { type: 'resolveFeedback'; id: string; resolved: boolean }
  | { type: 'order'; date: string; slot: Meal['slot']; dishIds: string[]; note?: string }
  | { type: 'accept' | 'cancel' | 'confirm' | 'complete'; id: string; version: number }
  | { type: 'adjust'; id: string; version: number; dishIds: string[]; reply?: string }
  | { type: 'shop'; id: string; version: number; itemId: string; status: ShoppingItem['status'] }
  | { type: 'extra'; id: string; version: number; name: string }
  | { type: 'memory'; id: string; version: number; dishId: string; note?: string;
      rating?: number | null; again?: boolean; photo?: string | null }
export type Mutation = { requestId: string; revision: number; command: Command }
export type AiInput =
  | { task: 'draft'; text?: string; photo?: string; consent: boolean }
  | { task: 'recommend'; text: string; maxMinutes?: number; excludeIds?: string[];
      keepIds?: string[]; consent: boolean; useHistory?: boolean; swapOne?: boolean }
export type AiResult = {
  source: 'ai' | 'local'
  message: string
  draft?: DishInput
  dishIds?: string[]
  suggestion?: string // 外部灵感，仅供学习，永远不自动变成一道菜
}
export type ApiFailure = { error: string; message: string; config?: PublicConfig }
export type PublicConfig = { setupRequired: boolean; registrationClosed?: boolean }
