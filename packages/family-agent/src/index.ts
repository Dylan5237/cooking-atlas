import type {MealPlan, MealPlanItem, Recipe, ShoppingList} from '@cooking-atlas/shared'
import {dishRole, recommendMeal} from '@cooking-atlas/meal-engine'
import {buildShoppingList} from '@cooking-atlas/shopping-engine'

export {createOpenAiCompatibleClient} from './llm'
export type {OpenAiCompatibleOptions} from './llm'

/* ------------------------------------------------------------------ */
/* 领域数据：由小程序/服务端传入，智能体只读写这份内存数据，不访问网络仓库 */
/* ------------------------------------------------------------------ */

export type FamilyMember = {id: string; name: string; role?: string; ageGroup?: string}
export type FoodRestriction = {memberName: string; ingredient: string; type: 'allergy' | 'avoid'; severity?: 'mild' | 'strict'}
export type FamilyProfile = {
  spaceId?: string
  spaceName: string
  members: FamilyMember[]
  tastes: string[]
  restrictions: FoodRestriction[]
  pantry: string[]
  budget?: number
  defaultServings: number
  notes?: string
}
export type PendingRequest = {memberName: string; recipeIds: string[]; note?: string}
export type FamilyAgentData = {
  recipes: Recipe[]
  profile: FamilyProfile
  favoriteRecipeIds?: string[]
  recentRecipeIds?: string[]
  pendingRequests?: PendingRequest[]
}

/* ------------------------------------------------------------------ */
/* 模型客户端契约：Node 侧用 fetch 实现，测试可注入假模型              */
/* ------------------------------------------------------------------ */

export type LlmToolCall = {id: string; type?: 'function'; function: {name: string; arguments: string}}
export type LlmMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  tool_calls?: LlmToolCall[]
  tool_call_id?: string
  name?: string
}
export type ToolSchema = {type: 'function'; function: {name: string; description: string; parameters: Record<string, unknown>}}
export type LlmUsage = {prompt_tokens?: number; completion_tokens?: number; total_tokens?: number}
export type LlmChatRequest = {model: string; messages: LlmMessage[]; tools?: ToolSchema[]; temperature?: number; maxTokens?: number}
export type LlmChatResponse = {message: LlmMessage; usage?: LlmUsage; model?: string; finishReason?: string}
export interface LlmClient {
  readonly model: string
  chat(req: LlmChatRequest): Promise<LlmChatResponse>
}

/* ------------------------------------------------------------------ */
/* 运行结果                                                           */
/* ------------------------------------------------------------------ */

export type AgentTraceStep = {
  index: number
  type: 'model' | 'tool' | 'note'
  name?: string
  detail: string
  ms: number
}
export type MenuProposalItem = {
  recipeId: string
  title: string
  category: string
  role: 'main' | 'veg' | 'soup' | 'staple'
  reason: string
  servings: number
  cookingMinutes: number
  keyIngredients: string[]
}
export type MenuProposal = {
  title: string
  mealType: 'lunch' | 'dinner'
  servings: number
  items: MenuProposalItem[]
  warnings: string[]
  staplePolicy: 'auto' | 'none'
  stapleRecipeId?: string | null
}
export type AgentRunMode = 'interactive' | 'auto'
export type AgentModelUsage = {name: string; calls: number; promptTokens: number; completionTokens: number; totalTokens: number; errors: string[]}
export type FamilyAgentRun = {
  status: 'ok' | 'partial' | 'failed'
  reason?: string
  request: string
  reply: string
  proposal: MenuProposal | null
  plan: MealPlan | null
  shoppingList: ShoppingList | null
  trace: AgentTraceStep[]
  model: AgentModelUsage
  usedFallback: boolean
  startedAt: string
  finishedAt: string
}

/* ------------------------------------------------------------------ */
/* 工具定义                                                           */
/* ------------------------------------------------------------------ */

const MAX_STEPS = 10

export const FAMILY_AGENT_TOOLS: ToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'get_family_profile',
      description: '读取当前家庭档案：成员、口味偏好、过敏/忌口、常备食材、预算和默认人数。配餐前必须先了解这些约束。',
      parameters: {type: 'object', properties: {}, additionalProperties: false},
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_recipes',
      description: '在家庭料理图鉴中检索菜谱。只返回图鉴里真实存在的菜，不会虚构菜谱。',
      parameters: {
        type: 'object',
        properties: {
          query: {type: 'string', description: '关键词，如「清淡」「番茄」「鱼」'},
          category: {type: 'string', description: '分类，如 荤菜/素菜/汤羹/主食/家常菜/甜品'},
          ingredient: {type: 'string', description: '必须包含的食材名'},
          maxMinutes: {type: 'number', description: '最长烹饪分钟数'},
          limit: {type: 'number', description: '返回条数，默认 8，最大 12'},
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_recipe_detail',
      description: '读取一道菜谱的完整食材与步骤。需要核对过敏原或做法时使用。',
      parameters: {
        type: 'object',
        properties: {recipeId: {type: 'string', description: '菜谱 id'}},
        required: ['recipeId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_menu',
      description: '按人数、餐次和约束生成一桌菜单候选。菜单只能来自家庭图鉴，规则由本地配餐引擎执行。生成后先交给用户确认，不要擅自确认。',
      parameters: {
        type: 'object',
        properties: {
          servings: {type: 'number', description: '用餐人数'},
          mealType: {type: 'string', enum: ['lunch', 'dinner'], description: '午餐或晚餐'},
          mustIncludeRecipeIds: {type: 'array', items: {type: 'string'}, description: '必须保留的菜谱 id，例如家人点菜'},
          excludeRecipeIds: {type: 'array', items: {type: 'string'}, description: '本餐明确排除的菜谱 id'},
          staplePolicy: {type: 'string', enum: ['auto', 'none'], description: '主食策略：auto 自动搭配；none 本餐不安排主食'},
          stapleRecipeId: {type: 'string', description: '明确指定的主食菜谱 id'},
          maxMinutes: {type: 'number', minimum: 0, description: '每道菜的图鉴标注耗时上限（分钟）。用户说「半小时」「快手」时必须传'},
          title: {type: 'string', description: '菜单标题，如「清爽晚餐」'},
        },
        required: ['servings', 'mealType'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'confirm_menu',
      description: '确认菜单并生成菜单快照。只有用户明确确认，或独立检测指令要求自动完成流程时才可调用。',
      parameters: {
        type: 'object',
        properties: {
          recipeIds: {type: 'array', items: {type: 'string'}, minItems: 1, description: '从刚生成的菜单候选中选择菜谱 id；缺省确认完整候选菜单'},
          portions: {type: 'object', additionalProperties: {type: 'number'}, description: '逐项计划份数，键为菜谱 id'},
          title: {type: 'string', description: '菜单标题'},
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'build_shopping_list',
      description: '根据已确认菜单的食材快照生成采购清单。未确认菜单时无法生成。',
      parameters: {type: 'object', properties: {}, additionalProperties: false},
    },
  },
]

const INTERACTIVE_TOOLS = FAMILY_AGENT_TOOLS.filter(tool =>
  tool.function.name !== 'confirm_menu' && tool.function.name !== 'build_shopping_list',
)

/* ------------------------------------------------------------------ */
/* 提示词                                                             */
/* ------------------------------------------------------------------ */

function systemPrompt(mode: AgentRunMode): string {
  return [
    '你是「料理图鉴」家庭料理智能体，服务一个中国家庭的日常三餐。',
    '你的任务：把用户的一句话用餐需求，变成一桌有依据的菜单；用户确认后再生成采购清单。',
    '',
    '硬性规则：',
    '1. 菜单只能来自工具返回的家庭图鉴菜谱，绝不虚构菜谱、食材、营养数据或价格。',
    '2. 必须尊重家庭档案中的过敏与忌口（严格排除），并结合口味偏好、最近吃过的菜、人数与预算。',
    '3. 先调用 get_family_profile 了解约束；需要找菜时调用 search_recipes / get_recipe_detail，检索最多 2 次，不要对同一关键词重复检索；完成检索后必须调用 propose_menu，生成菜单只能通过 propose_menu。',
    '4. 用户提出时间限制（如「半小时」「快手」）时，propose_menu 必须传 maxMinutes。只按每道菜的图鉴标注耗时筛选。整桌完工时间需按实际安排核对。',
    '5. 交互模式下，propose_menu 之后先向用户说明搭配理由并询问是否确认，不要调用 confirm_menu。',
    '6. 自动检测模式下，按检测指令完成「配餐 → 确认 → 采购清单」全流程，不要等待用户输入，也不得触发真实下单或支付。',
    '7. 回复用简洁中文，讲清为什么这样搭、有什么提醒；不要写长篇大论。',
    '8. 工具参数必须严格符合 schema；不要编造菜谱 id。',
    '9. 菜谱库不含价格。涉及「预算」时只能说明现有数据无法核算金额、建议按实际采购价核对；禁止给出估算金额，也禁止声称「在预算内」。',
  ].join('\n')
}

function userPrompt(request: string, mode: AgentRunMode, data: FamilyAgentData, timeLimit?: number): string {
  const lines = [
    `[运行模式] ${mode === 'auto' ? '自动检测（无人工交互，完成一次完整业务闭环）' : '交互模式（先给候选菜单，等用户确认）'}`,
    `[用户需求] ${request}`,
    `[图鉴规模] ${data.recipes.length} 道菜；家庭默认 ${data.profile.defaultServings} 人用餐。`,
  ]
  const pending = (data.pendingRequests || []).flatMap(r => r.recipeIds.map(id => {
    const recipe = data.recipes.find(x => x.id === id)
    return recipe ? `${r.memberName}想吃${recipe.title}` : ''
  })).filter(Boolean)
  if (pending.length) lines.push(`[待处理点菜] ${pending.join('；')}`)
  if (timeLimit !== undefined) {
    lines.push(`[时间约束] 按每道菜的图鉴标注耗时筛选，propose_menu 必须传 maxMinutes=${timeLimit}。整桌完工时间需按实际安排核对。`)
  }
  lines.push('请开始处理。')
  return lines.join('\n')
}

/* ------------------------------------------------------------------ */
/* 工具执行                                                           */
/* ------------------------------------------------------------------ */

type ToolOutcome<T = unknown> = {ok: true; data: T} | {ok: false; error: string}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.floor(n)))
}

/** 从一句话里识别时间约束：半小时 / 30 分钟 / 1 小时 / 快手。 */
function detectMaxMinutes(text: string): number | undefined {
  const time = /(\d+(?:\.\d+)?)\s*个?(半)?小时(?:\s*(\d+(?:\.\d+)?)\s*分(?:钟)?)?|(\d+(?:\.\d+)?)\s*分(?:钟)?|半个?小时/g
  const limits = Array.from(text.normalize('NFKC').matchAll(time), ([, hours, half, extraMinutes, minutes]) => {
    if (hours !== undefined) return Number(hours) * 60 + (half ? 30 : 0) + Number(extraMinutes ?? 0)
    return Number(minutes ?? 30)
  }).filter(Number.isFinite)
  if (limits.length) return Math.floor(Math.min(...limits))
  if (/快手|快点|简单快/.test(text)) return 35
  return undefined
}

function proposalTimeLimit(requestLimit: number | undefined, modelLimit: unknown): number | undefined {
  // 0 表示模型没有给出明确上限，仍以用户请求为准；负数/非数字同样回退。
  if (typeof modelLimit !== 'number' || !Number.isFinite(modelLimit) || modelLimit <= 0) return requestLimit
  return Math.min(requestLimit ?? Infinity, Math.floor(modelLimit))
}

function fitsTimeLimit(recipe: Recipe, maxMinutes: number | undefined): boolean {
  return maxMinutes === undefined || (
    Number.isFinite(recipe.cookingMinutes) && recipe.cookingMinutes >= 0 && recipe.cookingMinutes <= maxMinutes
  )
}

function stringArray(value: unknown, max = 50): string[] {
  if (!Array.isArray(value)) return []
  return value.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()).slice(0, max)
}

function ingredientNames(recipe: Recipe): string[] {
  return (recipe.ingredients || []).map(i => i.name)
}

function recipeSummary(recipe: Recipe) {
  return {
    id: recipe.id,
    title: recipe.title,
    category: recipe.category,
    minutes: recipe.cookingMinutes,
    servings: recipe.servings,
    role: dishRole(recipe),
    keyIngredients: ingredientNames(recipe).slice(0, 6),
  }
}

function profileView(data: FamilyAgentData) {
  const p = data.profile
  return {
    spaceName: p.spaceName,
    members: p.members.map(m => ({name: m.name, role: m.role, ageGroup: m.ageGroup})),
    tastes: p.tastes,
    restrictions: p.restrictions.map(r => ({member: r.memberName, ingredient: r.ingredient, type: r.type, severity: r.severity})),
    pantry: p.pantry,
    budget: p.budget ?? null,
    budgetNote: '菜谱库不含价格，不能据此估算金额或判断是否在预算内；只能建议按实际采购价核对。',
    defaultServings: p.defaultServings,
    favoriteRecipeIds: data.favoriteRecipeIds || [],
    recentRecipeIds: data.recentRecipeIds || [],
    pendingRequests: data.pendingRequests || [],
  }
}

function searchRecipes(data: FamilyAgentData, args: Record<string, unknown>) {
  const query = String(args.query || '').trim()
  const category = String(args.category || '').trim()
  const ingredient = String(args.ingredient || '').trim()
  const maxMinutes = args.maxMinutes === undefined ? null : clampInt(args.maxMinutes, 0, 24 * 60, 0)
  const limit = clampInt(args.limit, 1, 12, 8)
  const lower = query.toLowerCase()
  const scored = data.recipes.map(recipe => {
    let score = 0
    if (query) {
      const hay = [recipe.title, recipe.category, recipe.description, ...ingredientNames(recipe)].join(' ').toLowerCase()
      if (!hay.includes(lower)) return null
      if (recipe.title.toLowerCase().includes(lower)) score += 6
      if (dishRole(recipe).includes(lower) || recipe.category.includes(query)) score += 3
      score += 1
    }
    if (category && recipe.category !== category) return null
    if (ingredient && !ingredientNames(recipe).some(n => n.includes(ingredient))) return null
    if (maxMinutes !== null && recipe.cookingMinutes > maxMinutes) return null
    if ((data.favoriteRecipeIds || []).includes(recipe.id)) score += 4
    if ((data.recentRecipeIds || []).includes(recipe.id)) score -= 3
    return {recipe, score}
  }).filter((x): x is {recipe: Recipe; score: number} => !!x)
  scored.sort((a, b) => b.score - a.score || a.recipe.cookingMinutes - b.recipe.cookingMinutes)
  const results = scored.slice(0, limit).map(x => recipeSummary(x.recipe))
  return {total: scored.length, results}
}

function proposalFromRecommendation(rec: ReturnType<typeof recommendMeal>, input: {
  servings: number
  mealType: 'lunch' | 'dinner'
  staplePolicy: 'auto' | 'none'
  stapleRecipeId?: string | null
  title?: string
}): MenuProposal {
  return {
    title: input.title || (input.mealType === 'dinner' ? '家庭晚餐' : '家庭午餐'),
    mealType: input.mealType,
    servings: input.servings,
    staplePolicy: input.staplePolicy,
    stapleRecipeId: rec.items.some(item => item.recipe.id === input.stapleRecipeId && dishRole(item.recipe) === 'staple')
      ? input.stapleRecipeId : null,
    warnings: rec.warnings,
    items: rec.items.map(item => ({
      recipeId: item.recipe.id,
      title: item.recipe.title,
      category: item.recipe.category,
      role: dishRole(item.recipe),
      reason: item.reason,
      servings: input.servings,
      cookingMinutes: item.recipe.cookingMinutes,
      keyIngredients: ingredientNames(item.recipe).slice(0, 8),
    })),
  }
}

function proposeMenu(
  data: FamilyAgentData,
  args: Record<string, unknown>,
  maxMinutes: number | undefined,
  restrictions: string[],
): ToolOutcome<{proposal: MenuProposal; warnings: string[]; newDishSuggestions: string[]}> {
  const servings = clampInt(args.servings, 1, 20, data.profile.defaultServings || 3)
  const mealType = args.mealType === 'lunch' ? 'lunch' : 'dinner'
  const staplePolicy = args.staplePolicy === 'none' ? 'none' : 'auto'
  const stapleRecipeId = typeof args.stapleRecipeId === 'string' ? args.stapleRecipeId : null
  const mustInclude = stringArray(args.mustIncludeRecipeIds)
  const exclude = stringArray(args.excludeRecipeIds)
  const known = new Set(data.recipes.map(r => r.id))
  const unknown = mustInclude.filter(id => !known.has(id))
  if (unknown.length) return {ok: false, error: `图鉴中没有这些菜谱 id：${unknown.join(', ')}。请改用 search_recipes 返回的真实 id。`}

  const timedPool = data.recipes.filter(recipe => fitsTimeLimit(recipe, maxMinutes))
  const effectiveMust = mustInclude.filter(id => timedPool.some(r => r.id === id))
  const timeBlockedMust = mustInclude.filter(id => !effectiveMust.includes(id))
  const rec = recommendMeal({
    recipes: timedPool,
    servings,
    mealType,
    favoriteRecipeIds: data.favoriteRecipeIds || [],
    recentRecipeIds: data.recentRecipeIds || [],
    requestedRecipeIds: effectiveMust,
    restrictions,
    allowNewSuggestions: true,
    staplePolicy,
    stapleRecipeId,
    excludedRecipeIds: exclude,
  })
  if (!rec.items.length) {
    const timeHint = maxMinutes === undefined ? '' : `、每道菜 ${maxMinutes} 分钟的上限`
    return {ok: false, error: `图鉴里没有符合本餐忌口${timeHint}和选菜要求的菜谱。`}
  }
  if (maxMinutes !== undefined) {
    rec.warnings.unshift(`按每道菜 ${maxMinutes} 分钟上限筛选图鉴标注耗时。整桌完工时间需按实际安排核对。`)
  }
  if (timeBlockedMust.length) {
    const titles = timeBlockedMust.map(id => data.recipes.find(r => r.id === id)?.title || id)
    rec.warnings.unshift(`家人点菜中的 ${titles.join('、')} 因耗时超过 ${maxMinutes} 分钟未纳入。`)
  }
  const proposal = proposalFromRecommendation(rec, {
    servings, mealType, staplePolicy, stapleRecipeId,
    title: typeof args.title === 'string' ? args.title.slice(0, 40) : undefined,
  })
  return {ok: true, data: {proposal, warnings: rec.warnings, newDishSuggestions: rec.newDishSuggestions}}
}

function confirmMenu(data: FamilyAgentData, state: AgentState, args: Record<string, unknown>, now: Date): ToolOutcome<{plan: MealPlan; alreadyConfirmed?: boolean}> {
  const {proposal} = state
  if (!proposal?.items.length) return {ok: false, error: '没有可确认的菜单：请先调用 propose_menu。'}
  if (args.recipeIds !== undefined && (
    !Array.isArray(args.recipeIds) || !args.recipeIds.length ||
    args.recipeIds.some(id => typeof id !== 'string' || !id.trim())
  )) {
    return {ok: false, error: '请选择至少一道有效的候选菜谱。'}
  }
  if (state.plan && args.recipeIds === undefined) return {ok: true, data: {plan: state.plan, alreadyConfirmed: true}}
  const proposedIds = new Set(proposal.items.map(item => item.recipeId))
  const recipeIds = Array.isArray(args.recipeIds) ? args.recipeIds.map((id: string) => id.trim()) : [...proposedIds]
  const unique = [...new Set(recipeIds)]
  const chosen: Recipe[] = []
  for (const id of unique) {
    const recipe = data.recipes.find(r => r.id === id)
    if (!recipe) return {ok: false, error: `图鉴中没有菜谱 id=${id}。`}
    if (recipe.ingredients.some(ingredient => state.restrictions.some(restriction => ingredient.name.includes(restriction)))) {
      return {ok: false, error: `${recipe.title}与家庭过敏或忌口限制冲突。`}
    }
    if (!fitsTimeLimit(recipe, state.maxMinutes)) {
      return {ok: false, error: `${recipe.title}不符合每道菜 ${state.maxMinutes} 分钟的上限。`}
    }
    if (!proposedIds.has(id)) return {ok: false, error: `${recipe.title}不在本次菜单候选中。`}
    chosen.push(recipe)
  }
  if (state.plan) {
    if (unique.length !== state.plan.items.length || state.plan.items.some(item => !unique.includes(item.recipeId ?? ''))) {
      return {ok: false, error: '本次菜单已确认，无法改换菜谱。'}
    }
    return {ok: true, data: {plan: state.plan, alreadyConfirmed: true}}
  }
  const portionsRaw = args.portions && typeof args.portions === 'object' ? args.portions as Record<string, unknown> : {}
  const tableServings = proposal.servings
  const items = chosen.map(recipe => {
    const portion = clampInt(portionsRaw[recipe.id], 1, 20, tableServings)
    const item: MealPlanItem & {recipeVersion: number} = {
      recipeId: recipe.id,
      recipeTitle: recipe.title,
      servings: recipe.servings,
      plannedServings: portion,
      source: 'library',
      snapshotIngredients: recipe.ingredients.map(ingredient => ({...ingredient})),
      recipeVersion: recipe.version || 1,
    }
    return item
  })
  const plan: MealPlan = {
    id: 'plan_' + now.getTime().toString(36),
    spaceId: data.profile.spaceId || 'family-demo',
    title: typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 40) : proposal.title,
    mealType: proposal.mealType,
    servings: tableServings,
    status: 'confirmed',
    items,
    createdAt: now.toISOString(),
    confirmedAt: now.toISOString(),
  }
  return {ok: true, data: {plan}}
}

function executeTool(data: FamilyAgentData, state: AgentState, name: string, rawArgs: string, now: Date, timeLimit?: number): ToolOutcome {
  if (state.mode === 'interactive' && (name === 'confirm_menu' || name === 'build_shopping_list')) {
    return {ok: false, error: '交互模式由用户确认菜单，模型仅能提供候选。'}
  }
  let args: Record<string, unknown>
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {}
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('arguments must be an object')
  } catch {
    return {ok: false, error: `工具参数不是合法 JSON：${String(rawArgs).slice(0, 200)}`}
  }
  switch (name) {
    case 'get_family_profile':
      return {ok: true, data: profileView(data)}
    case 'search_recipes':
      return {ok: true, data: searchRecipes(data, args)}
    case 'get_recipe_detail': {
      const id = String(args.recipeId || '')
      const recipe = data.recipes.find(r => r.id === id)
      if (!recipe) return {ok: false, error: `图鉴中没有菜谱 id=${id}`}
      return {
        ok: true,
        data: {
          ...recipeSummary(recipe),
          description: recipe.description,
          ingredients: recipe.ingredients,
          steps: (recipe.steps || []).map((s, i) => ({index: i + 1, content: s.content})),
        },
      }
    }
    case 'propose_menu': {
      if (state.plan) return {ok: false, error: '本次菜单已确认，无法重新提案。'}
      const maxMinutes = proposalTimeLimit(timeLimit, args.maxMinutes)
      const outcome = proposeMenu(data, args, maxMinutes, state.restrictions)
      if (outcome.ok) {
        state.proposal = outcome.data.proposal
        state.maxMinutes = maxMinutes
      }
      return outcome
    }
    case 'confirm_menu': {
      const outcome = confirmMenu(data, state, args, now)
      if (outcome.ok) state.plan = outcome.data.plan
      return outcome
    }
    case 'build_shopping_list': {
      if (!state.plan?.items.length) return {ok: false, error: '尚未确认有效菜单，不能生成采购清单。请先调用 confirm_menu。'}
      if (state.shoppingList) return {ok: true, data: {shoppingList: state.shoppingList, alreadyBuilt: true}}
      const shoppingList = buildShoppingList(state.plan)
      if (!shoppingList.items.length) return {ok: false, error: '已确认菜单没有食材，无法生成有效的采购清单。'}
      state.shoppingList = shoppingList
      return {ok: true, data: {shoppingList}}
    }
    default:
      return {ok: false, error: `未知工具：${name}`}
  }
}

/* ------------------------------------------------------------------ */
/* 编排                                                               */
/* ------------------------------------------------------------------ */

type AgentState = {
  mode: AgentRunMode
  proposal: MenuProposal | null
  plan: MealPlan | null
  shoppingList: ShoppingList | null
  restrictions: string[]
  maxMinutes?: number
}

function deterministicReply(state: AgentState, hasBudget: boolean): string {
  const proposal = state.proposal
  if (!proposal) return '图鉴里暂时没有可用的菜谱，无法完成配餐。'
  const confirmedIds = state.plan && new Set(state.plan.items.map(item => item.recipeId))
  const items = confirmedIds ? proposal.items.filter(item => confirmedIds.has(item.recipeId)) : proposal.items
  const staple = items.filter(i => i.role === 'staple').map(i => i.title)
  const dishes = items.filter(i => i.role !== 'staple').map(i => i.title)
  if (staple.length) dishes.push(`主食${staple.join('、')}`)
  const lines = [
    `为 ${proposal.servings} 人搭好${proposal.mealType === 'dinner' ? '晚餐' : '午餐'}：${dishes.join('、')}。`,
  ]
  if (state.plan && state.shoppingList) {
    const needed = state.shoppingList.items.filter(i => i.status === 'needed')
    lines.push(`已确认菜单并生成采购清单，共 ${state.shoppingList.items.length} 项，其中 ${needed.length} 项待采购。`)
  } else if (state.mode === 'interactive') {
    lines.push('菜单还没确认；确认后我会按已确认菜单生成采购清单。')
  }
  if (proposal.warnings.length) lines.push('提醒：' + proposal.warnings.join('；'))
  if (hasBudget) lines.push('菜谱没有价格，金额需按实际采购价核对。')
  return lines.join('\n')
}

export async function runFamilyAgent(opts: {
  llm: LlmClient
  data: FamilyAgentData
  request: string
  mode: AgentRunMode
  now?: Date
  maxSteps?: number
  maxTokensPerCall?: number
  log?: (message: string) => void
}): Promise<FamilyAgentRun> {
  const {llm, data, request, mode} = opts
  const now = opts.now || new Date()
  const maxSteps = Math.max(1, Math.min(MAX_STEPS, opts.maxSteps || MAX_STEPS))
  const state: AgentState = {
    mode,
    proposal: null,
    plan: null,
    shoppingList: null,
    restrictions: data.profile.restrictions.map(restriction => restriction.ingredient.trim()).filter(Boolean),
  }
  const trace: AgentTraceStep[] = []
  const errors: string[] = []
  const usage: AgentModelUsage = {name: llm.model, calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, errors}
  const startedAt = now.toISOString()
  let usedFallback = false
  let proposalAttempted = false
  let criticalFailure: string | undefined
  let lastContent = ''
  let traceIndex = 0
  const push = (step: Omit<AgentTraceStep, 'index'>) => {
    trace.push({index: ++traceIndex, ...step})
    opts.log?.(`[${step.type}${step.name ? ':' + step.name : ''}] ${step.detail}`)
  }

  const timeLimit = detectMaxMinutes(request)
  const messages: LlmMessage[] = [
    {role: 'system', content: systemPrompt(mode)},
    {role: 'user', content: userPrompt(request, mode, data, timeLimit)},
  ]
  let searchCalls = 0
  let nudged = false
  const tools = mode === 'interactive' ? INTERACTIVE_TOOLS : FAMILY_AGENT_TOOLS
  const runTool = (name: string, args: string, automaticDetail?: string): ToolOutcome => {
    const toolStarted = Date.now()
    let outcome: ToolOutcome
    try {
      outcome = executeTool(data, state, name, args, now, timeLimit)
    } catch (error) {
      outcome = {ok: false, error: error instanceof Error ? error.message : String(error)}
    }
    const detail = outcome.ok ? automaticDetail ?? `${name} 完成` : `${name} 失败：${outcome.error}`
    // 一次成功的重新提案意味着拿到了新的有效候选，之前确认/采购失败不再阻断自动收口。
    if (outcome.ok && name === 'propose_menu') criticalFailure = undefined
    if (!outcome.ok && (name === 'propose_menu' || name === 'confirm_menu' || name === 'build_shopping_list')) {
      criticalFailure ??= detail
    }
    push({type: automaticDetail ? 'note' : 'tool', name, detail, ms: Date.now() - toolStarted})
    return outcome
  }

  for (let step = 0; step < maxSteps; step++) {
    const callStarted = Date.now()
    let response: LlmChatResponse
    try {
      response = await llm.chat({model: llm.model, messages, tools, temperature: 0.2, maxTokens: opts.maxTokensPerCall})
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      errors.push(message)
      push({type: 'note', detail: `模型调用失败：${message}`, ms: Date.now() - callStarted})
      break
    }
    usage.calls += 1
    if (response.usage) {
      usage.promptTokens += response.usage.prompt_tokens || 0
      usage.completionTokens += response.usage.completion_tokens || 0
      usage.totalTokens += response.usage.total_tokens || 0
    }
    const message = response.message
    lastContent = typeof message.content === 'string' ? message.content.trim() : ''
    const toolCalls = message.tool_calls || []
    push({
      type: 'model',
      detail: `第 ${usage.calls} 次模型调用：${toolCalls.length ? '请求工具 ' + toolCalls.map(t => t.function.name).join('、') : '直接回复'}`,
      ms: Date.now() - callStarted,
    })
    messages.push({role: 'assistant', content: message.content ?? '', tool_calls: toolCalls.length ? toolCalls : undefined})
    if (!toolCalls.length) break
    for (const call of toolCalls) {
      if (call.function.name === 'search_recipes') searchCalls += 1
      if (call.function.name === 'propose_menu') proposalAttempted = true
      const outcome = runTool(call.function.name, call.function.arguments)
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        name: call.function.name,
        content: JSON.stringify(outcome.ok ? outcome.data : {error: outcome.error}).slice(0, 12000),
      })
    }
    // 防止模型在检索里打转：检索多次仍未给菜单时，明确要求它进入 propose_menu。
    if (!state.proposal && !nudged && searchCalls >= 3) {
      nudged = true
      const peopleMatch = request.match(/(\d+)\s*(?:个)?人/)
      const servings = peopleMatch ? clampInt(peopleMatch[1], 1, 20, data.profile.defaultServings) : data.profile.defaultServings
      const mealType = /午餐|中午/.test(request) ? 'lunch' : 'dinner'
      messages.push({
        role: 'user',
        content: `你已经完成图鉴检索（共 ${searchCalls} 次）。现在必须调用 propose_menu，参数使用 servings=${servings}、mealType="${mealType}"，不要再调用 search_recipes。`,
      })
      push({type: 'note', detail: `检索 ${searchCalls} 次仍未生成菜单，已提示模型进入 propose_menu`, ms: 0})
    }
    if (mode === 'auto' && state.plan && state.shoppingList) break
  }

  // 本地兜底保留为候选。模型已尝试提案时保留其约束与错误。
  if (!state.proposal && !proposalAttempted) {
    usedFallback = true
    runTool('propose_menu', JSON.stringify({
      servings: data.profile.defaultServings,
      mealType: /午餐/.test(request) ? 'lunch' : 'dinner',
    }), '模型未返回菜单，使用本地配餐引擎按本餐约束兜底')
  }

  // 自动检测可从有效提案继续完成确认和采购。
  // 模型可能先确认失败、再重新提案；只要当前存在有效提案，就应继续收口，
  // 不能被更早一次确认失败（criticalFailure）永久阻断。
  let automaticSteps = false
  if (mode === 'auto' && state.proposal && !usedFallback && !criticalFailure && !errors.length) {
    if (!state.plan) {
      automaticSteps = true
      runTool('confirm_menu', '{}', '检测模式自动确认菜单')
    }
    if (state.plan && !state.shoppingList) {
      automaticSteps = true
      runTool('build_shopping_list', '{}', '按已确认菜单生成采购清单')
    }
  }

  let reason: string | undefined
  if (errors.length && (mode === 'auto' || usage.calls === 0)) reason = `模型调用失败：${errors[0]}`
  if (mode === 'auto') {
    reason ??= criticalFailure
    if (!reason && usedFallback) reason = '模型没有生成菜单，结果来自本地兜底。'
    if (!reason && !state.plan?.items.length) reason = '检测未生成有效的已确认菜单。'
    if (!reason && !state.shoppingList?.items.length) reason = '检测未生成有效的采购清单。'
  }
  if (!reason && !state.proposal?.items.length) reason = criticalFailure ?? '图鉴里暂时没有可用的菜谱，无法完成配餐。'
  const status: FamilyAgentRun['status'] = !reason ? 'ok' : mode === 'auto' || usage.calls === 0 ? 'failed' : 'partial'

  const useModelReply = !usedFallback && !criticalFailure && !automaticSteps && state.maxMinutes === undefined
  const hasBudget = data.profile.budget !== undefined || request.includes('预算')
  const reply = reason ?? (useModelReply && lastContent ? lastContent : deterministicReply(state, hasBudget))
  const finishedAt = new Date().toISOString()

  return {
    status,
    reason,
    request,
    reply,
    proposal: state.proposal,
    plan: state.plan,
    shoppingList: state.shoppingList,
    trace,
    model: usage,
    usedFallback,
    startedAt,
    finishedAt,
  }
}
