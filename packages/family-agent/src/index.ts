import type {MealPlan, MealPlanItem, Recipe, ShoppingList} from '@cooking-atlas/shared'
import {dishRole, mealConstraintViolation, recommendMeal} from '@cooking-atlas/meal-engine'
import type {MealConstraints} from '@cooking-atlas/meal-engine'
import {buildShoppingList} from '@cooking-atlas/shopping-engine'
import {renderMemoryBrief} from '@cooking-atlas/family-memory'
import type {MemoryBrief} from '@cooking-atlas/family-memory'
import type {WeeklyPlan} from '@cooking-atlas/weekly-planner'
import {interpretMealRequest} from './meal-request'
import {planWeeklyMenu, WEEK_DATE_PATTERN, weeklyReply} from './weekly-plan'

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
  /** 服务端编译好的家庭长期记忆简报；没有记忆时保持 undefined。 */
  memoryBrief?: MemoryBrief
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
  constraints: MealConstraints
  staplePolicy: 'auto' | 'none'
  stapleRecipeId?: string | null
}
export type AgentRunMode = 'interactive' | 'auto'
export type AgentModelUsage = {name: string; calls: number; promptTokens: number; completionTokens: number; totalTokens: number; errors: string[]}
export type FamilyAgentRun = {
  status: 'ok' | 'partial' | 'failed'
  reason?: string
  reasonCode?: 'clarification_required'
  request: string
  reply: string
  proposal: MenuProposal | null
  plan: MealPlan | null
  shoppingList: ShoppingList | null
  weeklyPlan?: WeeklyPlan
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
      name: 'get_family_memory',
      description: '读取家庭长期饮食记忆简报：已确认的过敏/忌口、软偏好、近期做过的菜和剩菜、库存、家庭节奏、待确认项。配餐前若家庭记忆可用，应先读取。硬约束只以家庭档案和已确认记忆为准。',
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
        },
        required: ['servings', 'mealType'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'plan_week',
      description: '用家庭图鉴和本地周计划引擎生成周一至周日的计划草稿。只需提供有特别安排的日期，其他日期按默认值安排。',
      parameters: {
        type: 'object',
        properties: {
          weekStart: {type: 'string', pattern: WEEK_DATE_PATTERN, description: '周一日期，YYYY-MM-DD'},
          theme: {type: 'string', description: '全周默认主题，如清淡、快手'},
          days: {
            type: 'array',
            maxItems: 7,
            items: {
              type: 'object',
              properties: {
                date: {type: 'string', pattern: WEEK_DATE_PATTERN},
                enabled: {type: 'boolean', description: 'false 表示当天不安排'},
                mealType: {type: 'string', enum: ['lunch', 'dinner']},
                servings: {type: 'integer', minimum: 1, maximum: 20},
                presentMemberNames: {type: 'array', items: {type: 'string'}, description: '只填用户明确提供的当日用餐名单，省略时按全员校验限制'},
                maxMinutes: {type: 'integer', minimum: 1, description: '当天每道菜的图鉴标注耗时上限（分钟）'},
                theme: {type: 'string', description: '覆盖该日的主题'},
                lockedRecipeIds: {type: 'array', items: {type: 'string'}, description: '用户已锁定的整餐菜谱 id'},
                requestedRecipeIds: {type: 'array', items: {type: 'string'}, description: '家人点菜的菜谱 id，合规时优先安排'},
                note: {type: 'string'},
              },
              required: ['date'],
              additionalProperties: false,
            },
          },
        },
        required: ['weekStart'],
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
    '你的任务：把用户的用餐需求变成有依据的单餐菜单或周计划草稿；单餐经用户确认后再生成采购清单。',
    '',
    '硬性规则：',
    '1. 菜单只能来自工具返回的家庭图鉴菜谱，绝不虚构菜谱、食材、营养数据或价格。',
    '2. 必须尊重家庭档案和本餐明确的过敏、忌口、素食与主食限制，并结合口味偏好、最近吃过的菜、人数与预算。',
    '3. 先调用 get_family_profile；如果提示家庭记忆可用，再调用 get_family_memory。仅在需要查图鉴菜谱时调用 search_recipes / get_recipe_detail，检索最多 2 次。单餐使用 propose_menu。「一周」「这几天怎么吃」等多日安排使用一次 plan_week，按用户时间范围和当前日期确定周一，不要逐日调用 propose_menu。',
    '4. 用户提出时间限制（如「半小时」「快手」）时，单餐在 propose_menu 中传 maxMinutes，周计划在对应的 days 中传 maxMinutes。只按每道菜的图鉴标注耗时筛选。整桌完工时间需按实际安排核对。',
    '5. 交互模式下，propose_menu 之后先向用户说明搭配理由并询问是否确认，不要调用 confirm_menu。',
    '6. 自动检测模式的单餐请求按检测指令完成「配餐 → 确认 → 采购清单」；周计划停在草稿。不得触发真实下单或支付。',
    '7. 回复用简洁中文，讲清为什么这样搭、有什么提醒；不要写长篇大论。',
    '8. 工具参数必须严格符合 schema；不要编造菜谱 id。',
    '9. 菜谱库不含价格。涉及「预算」时只能说明现有数据无法核算金额、建议按实际采购价核对；禁止给出估算金额，也禁止声称「在预算内」。',
    '10. 家庭记忆中的硬约束只来自家庭档案和用户确认；待确认项不得当作过敏/忌口使用。软偏好只能影响排序和解释，不能覆盖硬约束。',
    '11. 推荐时说明用了哪些家庭记忆；不确定的偏好要注明是推测，不要编造记忆。',
    '12. 周计划只用档案和已确认记忆中的过敏、忌口。仅在用户明确提供当日用餐名单时传 presentMemberNames；用户明确锁定的整餐传 lockedRecipeIds，家人点菜传 requestedRecipeIds。说明锁定、点菜是否纳入及工具返回的提醒，库存提示需要核对。工具报错时说明原因，避免重复提交相同参数。',
  ].join('\n')
}

type InterpretedRequest = ReturnType<typeof interpretMealRequest>

function userPrompt(request: string, mode: AgentRunMode, data: FamilyAgentData, interpreted: InterpretedRequest, now: Date): string {
  const lines = [
    `[运行模式] ${mode === 'auto' ? '自动检测（无人工交互，完成一次完整业务闭环）' : '交互模式（先给候选菜单，等用户确认）'}`,
    `[用户需求] ${request}`,
    `[当前日期] ${new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', dateStyle: 'short'}).format(now)}（北京时间）`,
    `[图鉴规模] ${data.recipes.length} 道菜；家庭默认 ${data.profile.defaultServings} 人用餐。`,
  ]
  const pending = (data.pendingRequests || []).flatMap(r => r.recipeIds.map(id => {
    const recipe = data.recipes.find(x => x.id === id)
    return recipe ? `${r.memberName}想吃${recipe.title}` : ''
  })).filter(Boolean)
  if (pending.length) lines.push(`[待处理点菜] ${pending.join('；')}`)
  lines.push(data.memoryBrief ? '[家庭记忆] 可用，请先调用 get_family_memory 读取长期记忆简报。' : '[家庭记忆] 暂无长期记忆。')
  lines.push(`[本餐限制] ${JSON.stringify(interpreted.constraints)}`)
  if (interpreted.servings !== undefined) lines.push(`[本餐人数] ${interpreted.servings} 人`)
  if (interpreted.nonCookingTime) lines.push('时刻或日程不作为烹饪耗时上限。')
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

function proposalTimeLimit(requestLimit: number | undefined, modelLimit: unknown): number | undefined {
  // 0 表示模型没有给出明确上限，仍以用户请求为准；负数/非数字同样回退。
  if (typeof modelLimit !== 'number' || !Number.isFinite(modelLimit) || modelLimit <= 0) return requestLimit
  return Math.min(requestLimit ?? Infinity, Math.floor(modelLimit))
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
    memoryAvailable: !!data.memoryBrief,
  }
}

function searchRecipes(data: FamilyAgentData, args: Record<string, unknown>, interpreted: InterpretedRequest) {
  const query = String(args.query || '').trim()
  const category = String(args.category || '').trim()
  const ingredient = String(args.ingredient || '').trim()
  const maxMinutes = proposalTimeLimit(interpreted.constraints.maxMinutes, interpreted.nonCookingTime ? undefined : args.maxMinutes)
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
    if (mealConstraintViolation(recipe, {...interpreted.constraints, maxMinutes})) return null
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
  constraints: MealConstraints
}): MenuProposal {
  return {
    title: input.mealType === 'dinner' ? '家庭晚餐' : '家庭午餐',
    mealType: input.mealType,
    servings: input.servings,
    staplePolicy: input.staplePolicy,
    stapleRecipeId: rec.items.some(item => item.recipe.id === input.stapleRecipeId && dishRole(item.recipe) === 'staple')
      ? input.stapleRecipeId : null,
    warnings: rec.warnings,
    constraints: input.constraints,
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
  interpreted: InterpretedRequest,
): ToolOutcome<{proposal: MenuProposal; warnings: string[]; newDishSuggestions: string[]}> {
  const servings = clampInt(interpreted.servings ?? args.servings, 1, 20, data.profile.defaultServings || 3)
  const mealType = interpreted.mealType ?? (args.mealType === 'lunch' ? 'lunch' : 'dinner')
  const staplePolicy = interpreted.constraints.staplePolicy === 'none' || args.staplePolicy === 'none' ? 'none' : 'auto'
  const stapleRecipeId = typeof args.stapleRecipeId === 'string' ? args.stapleRecipeId : null
  const mustInclude = stringArray(args.mustIncludeRecipeIds)
  const known = new Set(data.recipes.map(r => r.id))
  if (mustInclude.some(id => !known.has(id))) return {ok: false, error: '指定的菜谱不在图鉴中。请使用检索返回的菜谱。'}

  const maxMinutes = proposalTimeLimit(interpreted.constraints.maxMinutes, interpreted.nonCookingTime ? undefined : args.maxMinutes)
  const excludedRecipeIds = [...new Set([
    ...(interpreted.constraints.excludedRecipeIds || []),
    ...stringArray(args.excludeRecipeIds).filter(id => known.has(id)),
  ])]
  const constraints: MealConstraints = {...interpreted.constraints}
  if (maxMinutes !== undefined) constraints.maxMinutes = maxMinutes
  if (excludedRecipeIds.length) constraints.excludedRecipeIds = excludedRecipeIds
  const pending = (data.pendingRequests || []).flatMap(request => request.recipeIds).filter(id => known.has(id))
  const rec = recommendMeal({
    recipes: data.recipes,
    servings,
    mealType,
    favoriteRecipeIds: data.favoriteRecipeIds || [],
    recentRecipeIds: data.recentRecipeIds || [],
    requestedRecipeIds: [...new Set([...mustInclude, ...pending])],
    restrictions: [],
    constraints,
    allowNewSuggestions: true,
    staplePolicy,
    stapleRecipeId,
  })
  if (!rec.items.length) {
    const timeHint = maxMinutes === undefined ? '' : `（每道菜上限 ${maxMinutes} 分钟）`
    return {ok: false, error: `图鉴里没有符合本餐要求的菜谱${timeHint}。`}
  }
  if (maxMinutes !== undefined) {
    rec.warnings.unshift(`按每道菜 ${maxMinutes} 分钟上限筛选图鉴标注耗时。整桌完工时间需按实际安排核对。`)
  }
  const proposal = proposalFromRecommendation(rec, {
    servings, mealType, staplePolicy, stapleRecipeId, constraints,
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
    if (!recipe) return {ok: false, error: '指定的菜谱不在图鉴中。请从本次候选中选择。'}
    const violation = mealConstraintViolation(recipe, {...proposal.constraints, staplePolicy: proposal.staplePolicy})
    if (violation) return {ok: false, error: violation}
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
    title: proposal.title,
    mealType: proposal.mealType,
    servings: tableServings,
    status: 'confirmed',
    items,
    createdAt: now.toISOString(),
    confirmedAt: now.toISOString(),
  }
  return {ok: true, data: {plan}}
}

function executeTool(data: FamilyAgentData, state: AgentState, name: string, rawArgs: string, now: Date, interpreted: InterpretedRequest): ToolOutcome {
  if (state.mode === 'interactive' && (name === 'confirm_menu' || name === 'build_shopping_list')) {
    return {ok: false, error: '交互模式由用户确认菜单，模型仅能提供候选。'}
  }
  let args: Record<string, unknown>
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {}
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('arguments must be an object')
  } catch {
    return {ok: false, error: '工具参数必须是 JSON 对象。'}
  }
  switch (name) {
    case 'get_family_profile':
      return {ok: true, data: {...profileView(data), mealConstraints: interpreted.constraints}}
    case 'get_family_memory': {
      if (!data.memoryBrief) return {ok: true, data: {available: false, note: '暂无家庭记忆简报。'}}
      return {
        ok: true,
        data: {
          available: true,
          prompt: renderMemoryBrief(data.memoryBrief),
          tokenEstimate: data.memoryBrief.tokenEstimate,
          truncated: data.memoryBrief.truncated,
          overBudget: data.memoryBrief.overBudget,
        },
      }
    }
    case 'search_recipes':
      return {ok: true, data: searchRecipes(data, args, interpreted)}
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
      const outcome = proposeMenu(data, args, interpreted)
      if (outcome.ok) state.proposal = outcome.data.proposal
      return outcome
    }
    case 'plan_week': {
      const outcome = planWeeklyMenu(data, args)
      if (!outcome.ok) return outcome
      state.weeklyPlan = outcome.plan
      return {ok: true, data: outcome.summary}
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
  weeklyPlan?: WeeklyPlan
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
  if (!staple.length) lines.push('本餐未安排主食。')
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
  }
  const trace: AgentTraceStep[] = []
  const errors: string[] = []
  const usage: AgentModelUsage = {name: llm.model, calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, errors}
  const startedAt = now.toISOString()
  let usedFallback = false
  let proposalAttempted = false
  let weeklyPlanAttempted = false
  let weeklyFailure: string | undefined
  let criticalFailure: string | undefined
  let traceIndex = 0
  const push = (step: Omit<AgentTraceStep, 'index'>) => {
    trace.push({index: ++traceIndex, ...step})
    opts.log?.(`[${step.type}${step.name ? ':' + step.name : ''}] ${step.detail}`)
  }
  const weeklyRequested = /(?:[本这下]周(?![一二三四五六日天末1-7])|一周|整周|[七7]\s*天|(?:这|接下来)几天|\bweek\b)/i.test(request)

  const interpreted = interpretMealRequest(request, data)
  if (interpreted.clarification) {
    push({type: 'note', detail: interpreted.clarification, ms: 0})
    return {
      status: mode === 'auto' ? 'failed' : 'partial',
      reason: interpreted.clarification,
      reasonCode: 'clarification_required',
      request,
      reply: interpreted.clarification,
      proposal: null,
      plan: null,
      shoppingList: null,
      trace,
      model: usage,
      usedFallback,
      startedAt,
      finishedAt: new Date().toISOString(),
    }
  }
  const messages: LlmMessage[] = [
    {role: 'system', content: systemPrompt(mode)},
    {role: 'user', content: userPrompt(request, mode, data, interpreted, now)},
  ]
  let searchCalls = 0
  let nudged = false
  const tools = mode === 'interactive' ? INTERACTIVE_TOOLS : FAMILY_AGENT_TOOLS
  const runTool = (name: string, args: string, automaticDetail?: string): ToolOutcome => {
    const toolStarted = Date.now()
    let outcome: ToolOutcome
    try {
      outcome = executeTool(data, state, name, args, now, interpreted)
    } catch (error) {
      outcome = {ok: false, error: error instanceof Error ? error.message : String(error)}
    }
    const detail = outcome.ok ? automaticDetail ?? `${name} 完成` : `${name} 失败：${outcome.error}`
    if (name === 'propose_menu' || name === 'confirm_menu' || name === 'build_shopping_list') {
      criticalFailure = outcome.ok ? undefined : detail
    }
    if (name === 'plan_week') {
      weeklyPlanAttempted = true
      weeklyFailure = outcome.ok ? undefined : outcome.error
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
      const content = JSON.stringify(outcome.ok ? outcome.data : {error: outcome.error})
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        name: call.function.name,
        content: call.function.name === 'plan_week' ? content : content.slice(0, 12000),
      })
    }
    // 防止模型在检索里打转：检索多次仍未给菜单时，明确要求它进入 propose_menu。
    if (!weeklyRequested && !weeklyPlanAttempted && !state.proposal && !nudged && searchCalls >= 3) {
      nudged = true
      const servings = clampInt(interpreted.servings ?? data.profile.defaultServings, 1, 20, data.profile.defaultServings)
      const mealType = interpreted.mealType ?? 'dinner'
      messages.push({
        role: 'user',
        content: `你已经完成图鉴检索（共 ${searchCalls} 次）。现在必须调用 propose_menu，参数使用 servings=${servings}、mealType="${mealType}"，不要再调用 search_recipes。`,
      })
      push({type: 'note', detail: `检索 ${searchCalls} 次仍未生成菜单，已提示模型进入 propose_menu`, ms: 0})
    }
    if (mode === 'auto' && !weeklyRequested && !weeklyPlanAttempted && state.plan && state.shoppingList) break
  }

  const weeklyRun = weeklyRequested || weeklyPlanAttempted
  // 本地兜底保留为候选。模型已尝试提案时保留其约束与错误。
  if (!weeklyRun && !state.proposal && !proposalAttempted) {
    usedFallback = true
    runTool('propose_menu', JSON.stringify({
      servings: data.profile.defaultServings,
      mealType: interpreted.mealType ?? 'dinner',
    }), '模型未返回菜单，使用本地配餐引擎按本餐约束兜底')
  }

  // 保留失败的工具轨迹。已更正并确认的菜单可继续生成采购。
  if (!weeklyRun && mode === 'auto' && state.proposal && !usedFallback && !errors.length) {
    if (!state.plan && !criticalFailure) {
      runTool('confirm_menu', '{}', '检测模式自动确认菜单')
    }
    if (state.plan && !state.shoppingList) {
      runTool('build_shopping_list', '{}', '按已确认菜单生成采购清单')
    }
  }

  let reason: string | undefined
  const completed = !!state.plan?.items.length && !!state.shoppingList?.items.length
  if (weeklyRun) {
    reason = weeklyFailure
    if (!reason && !state.weeklyPlan) reason = errors.length ? `模型调用失败：${errors[0]}` : '未生成周计划草稿。'
  } else {
    if (errors.length && ((mode === 'auto' && !completed) || usage.calls === 0)) reason = `模型调用失败：${errors[0]}`
    if (mode === 'auto' && !completed) {
      reason ??= criticalFailure
      if (!reason && usedFallback) reason = '模型没有生成菜单，结果来自本地兜底。'
      if (!reason && !state.plan?.items.length) reason = '检测未生成有效的已确认菜单。'
      if (!reason && !state.shoppingList?.items.length) reason = '检测未生成有效的采购清单。'
    }
    if (!reason && !state.proposal?.items.length) reason = criticalFailure ?? '图鉴里暂时没有可用的菜谱，无法完成配餐。'
  }
  const status: FamilyAgentRun['status'] = !reason ? 'ok' : mode === 'auto' || usage.calls === 0 ? 'failed' : 'partial'

  const hasBudget = data.profile.budget !== undefined || /预算|价格|金额|多少钱|费用|花费|成本|块钱|块以内|人民币|[¥￥]|[0-9零一二两三四五六七八九十百千]\s*元/.test(request)
  const reply = reason ?? (state.weeklyPlan ? weeklyReply(state.weeklyPlan, hasBudget) : deterministicReply(state, hasBudget))
  const finishedAt = new Date().toISOString()

  return {
    status,
    reason,
    request,
    reply,
    proposal: state.proposal,
    plan: state.plan,
    shoppingList: state.shoppingList,
    ...(state.weeklyPlan && {weeklyPlan: state.weeklyPlan}),
    trace,
    model: usage,
    usedFallback,
    startedAt,
    finishedAt,
  }
}
