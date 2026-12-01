import type {Ingredient, MealPlan, MealPlanItem, Recipe, ShoppingList} from '@cooking-atlas/shared'
import {dishRole, recommendMeal, stapleKind} from '@cooking-atlas/meal-engine'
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
          maxMinutes: {type: 'number', description: '本餐时间上限（分钟）。用户说「半小时」「快手」时必须传，超时的菜会被排除'},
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
          recipeIds: {type: 'array', items: {type: 'string'}, description: '要确认的菜谱 id；缺省使用刚生成的菜单候选'},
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
    '4. 用户提出时间限制（如「半小时」「快手」）时，propose_menu 必须传 maxMinutes；不要把明显超时的菜放进菜单。',
    '5. 交互模式下，propose_menu 之后先向用户说明搭配理由并询问是否确认，不要调用 confirm_menu。',
    '6. 自动检测模式下，按检测指令完成「配餐 → 确认 → 采购清单」全流程，不要等待用户输入，也不得触发真实下单或支付。',
    '7. 回复用简洁中文，讲清为什么这样搭、有什么提醒；不要写长篇大论。',
    '8. 工具参数必须严格符合 schema；不要编造菜谱 id。',
    '9. 菜谱库不含价格。涉及「预算」时只能说明现有数据无法核算金额、建议按实际采购价核对；禁止给出估算金额，也禁止声称「在预算内」。',
  ].join('\n')
}

function userPrompt(request: string, mode: AgentRunMode, data: FamilyAgentData): string {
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
  const timeLimit = detectMaxMinutes(request)
  if (timeLimit) lines.push(`[时间约束] 希望 ${timeLimit} 分钟内完成；propose_menu 必须传 maxMinutes=${timeLimit}。`)
  lines.push('请开始处理。')
  return lines.join('\n')
}

/* ------------------------------------------------------------------ */
/* 工具执行                                                           */
/* ------------------------------------------------------------------ */

type ToolOutcome = {ok: true; data: unknown} | {ok: false; error: string}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.floor(n)))
}

/** 从一句话里识别时间约束：半小时 / 30 分钟 / 1 小时 / 快手。 */
function detectMaxMinutes(text: string): number | undefined {
  if (/半小时|半个小时|30\s*(?:分钟|分)/.test(text)) return 30
  const hour = text.match(/(\d+)\s*(?:个)?小时/)
  if (hour) return clampInt(hour[1], 1, 6, 1) * 60
  const minute = text.match(/(\d+)\s*(?:分钟|分)/)
  if (minute) return clampInt(minute[1], 5, 240, 30)
  if (/快手|快点|简单快/.test(text)) return 35
  return undefined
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

function proposalFromRecommendation(data: FamilyAgentData, rec: ReturnType<typeof recommendMeal>, input: {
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
    stapleRecipeId: input.stapleRecipeId ?? null,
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

function proposeMenu(data: FamilyAgentData, args: Record<string, unknown>, timeLimit?: number): ToolOutcome {
  const servings = clampInt(args.servings, 1, 20, data.profile.defaultServings || 3)
  const mealType = args.mealType === 'lunch' ? 'lunch' : 'dinner'
  const staplePolicy = args.staplePolicy === 'none' ? 'none' : 'auto'
  const stapleRecipeId = typeof args.stapleRecipeId === 'string' ? args.stapleRecipeId : null
  const mustInclude = stringArray(args.mustIncludeRecipeIds)
  const exclude = stringArray(args.excludeRecipeIds)
  const known = new Set(data.recipes.map(r => r.id))
  const unknown = mustInclude.filter(id => !known.has(id))
  if (unknown.length) return {ok: false, error: `图鉴中没有这些菜谱 id：${unknown.join(', ')}。请改用 search_recipes 返回的真实 id。`}

  const requestedMax = args.maxMinutes !== undefined ? clampInt(args.maxMinutes, 5, 240, 0) : 0
  const maxMinutes = requestedMax || timeLimit || 0
  const timedPool = maxMinutes > 0 ? data.recipes.filter(r => r.cookingMinutes <= maxMinutes) : data.recipes
  const effective = timedPool.length ? timedPool : data.recipes
  const timeBlockedMust = mustInclude.filter(id => !effective.some(r => r.id === id))
  const effectiveMust = mustInclude.filter(id => effective.some(r => r.id === id))
  const restrictions = data.profile.restrictions.map(r => r.ingredient).filter(Boolean)
  const rec = recommendMeal({
    recipes: effective,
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
  if (maxMinutes > 0 && timedPool.length && timedPool.length < data.recipes.length) {
    rec.warnings.unshift(`已按 ${maxMinutes} 分钟上限过滤掉 ${data.recipes.length - timedPool.length} 道耗时较长的菜。`)
  }
  if (maxMinutes > 0 && !timedPool.length) {
    rec.warnings.unshift(`图鉴里没有能在 ${maxMinutes} 分钟内完成的菜，本次取消时间过滤。`)
  }
  if (timeBlockedMust.length) {
    const titles = timeBlockedMust.map(id => data.recipes.find(r => r.id === id)?.title || id)
    rec.warnings.unshift(`家人点菜中的 ${titles.join('、')} 因耗时超过 ${maxMinutes} 分钟未纳入。`)
  }
  const proposal = proposalFromRecommendation(data, rec, {
    servings, mealType, staplePolicy, stapleRecipeId,
    title: typeof args.title === 'string' ? args.title.slice(0, 40) : undefined,
  })
  return {ok: true, data: {proposal, warnings: rec.warnings, newDishSuggestions: rec.newDishSuggestions}}
}

function confirmMenu(data: FamilyAgentData, proposal: MenuProposal | null, args: Record<string, unknown>, now: Date): ToolOutcome {
  const recipeIds = stringArray(args.recipeIds).length ? stringArray(args.recipeIds) : (proposal?.items.map(i => i.recipeId) || [])
  if (!recipeIds.length) return {ok: false, error: '没有可确认的菜单：请先调用 propose_menu。'}
  const unique = [...new Set(recipeIds)]
  const missing = unique.filter(id => !data.recipes.some(r => r.id === id))
  if (missing.length) return {ok: false, error: `这些菜谱不在图鉴中：${missing.join(', ')}`}
  const portionsRaw = args.portions && typeof args.portions === 'object' ? args.portions as Record<string, unknown> : {}
  const tableServings = proposal?.servings || data.profile.defaultServings || 3
  const items = unique.map(id => {
    const recipe = data.recipes.find(r => r.id === id) as Recipe
    const portion = clampInt(portionsRaw[id], 1, 20, tableServings)
    const item: MealPlanItem & {recipeVersion: number} = {
      recipeId: recipe.id,
      recipeTitle: recipe.title,
      servings: recipe.servings,
      plannedServings: portion,
      source: 'library',
      snapshotIngredients: recipe.ingredients as Ingredient[],
      recipeVersion: recipe.version || 1,
    }
    return item
  })
  const plan: MealPlan = {
    id: 'plan_' + now.getTime().toString(36),
    spaceId: data.profile.spaceId || 'family-demo',
    title: typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 40) : (proposal?.title || '家庭菜单'),
    mealType: proposal?.mealType || 'dinner',
    servings: tableServings,
    status: 'confirmed',
    items,
    createdAt: now.toISOString(),
    confirmedAt: now.toISOString(),
  }
  return {ok: true, data: {plan}}
}

function executeTool(data: FamilyAgentData, state: AgentState, name: string, rawArgs: string, now: Date, timeLimit?: number): ToolOutcome {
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
      const outcome = proposeMenu(data, args, timeLimit)
      if (outcome.ok) state.proposal = (outcome.data as {proposal: MenuProposal}).proposal
      return outcome
    }
    case 'confirm_menu': {
      if (state.plan) return {ok: true, data: {plan: state.plan, alreadyConfirmed: true}}
      const outcome = confirmMenu(data, state.proposal, args, now)
      if (outcome.ok) state.plan = (outcome.data as {plan: MealPlan}).plan
      return outcome
    }
    case 'build_shopping_list': {
      if (!state.plan) return {ok: false, error: '尚未确认菜单，不能生成采购清单。请先调用 confirm_menu。'}
      if (state.shoppingList) return {ok: true, data: {shoppingList: state.shoppingList, alreadyBuilt: true}}
      const shoppingList = buildShoppingList(state.plan)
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

type AgentState = {proposal: MenuProposal | null; plan: MealPlan | null; shoppingList: ShoppingList | null}

function deterministicReply(state: AgentState, mode: AgentRunMode, warnings: string[]): string {
  const proposal = state.proposal
  if (!proposal) return '图鉴里暂时没有可用的菜谱，无法完成配餐。'
  const staple = proposal.items.filter(i => i.role === 'staple').map(i => i.title)
  const dishes = proposal.items.filter(i => i.role !== 'staple').map(i => i.title)
  const lines = [
    `为 ${proposal.servings} 人搭好${proposal.mealType === 'dinner' ? '晚餐' : '午餐'}：${dishes.join('、')}${staple.length ? `，主食${staple.join('、')}` : ''}。`,
  ]
  if (state.plan && state.shoppingList) {
    const needed = state.shoppingList.items.filter(i => i.status === 'needed')
    lines.push(`已确认菜单并生成采购清单，共 ${state.shoppingList.items.length} 项，其中 ${needed.length} 项待采购。`)
  } else if (mode === 'interactive') {
    lines.push('菜单还没确认；确认后我会按已确认菜单生成采购清单。')
  }
  if (warnings.length) lines.push('提醒：' + warnings.join('；'))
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
  const state: AgentState = {proposal: null, plan: null, shoppingList: null}
  const trace: AgentTraceStep[] = []
  const errors: string[] = []
  const usage: AgentModelUsage = {name: llm.model, calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, errors}
  const startedAt = now.toISOString()
  let usedFallback = false
  let lastContent = ''
  let traceIndex = 0
  const push = (step: Omit<AgentTraceStep, 'index'>) => {
    trace.push({index: ++traceIndex, ...step})
    opts.log?.(`[${step.type}${step.name ? ':' + step.name : ''}] ${step.detail}`)
  }

  const messages: LlmMessage[] = [
    {role: 'system', content: systemPrompt(mode)},
    {role: 'user', content: userPrompt(request, mode, data)},
  ]
  let searchCalls = 0
  let nudged = false
  const timeLimit = detectMaxMinutes(request)

  for (let step = 0; step < maxSteps; step++) {
    const callStarted = Date.now()
    let response: LlmChatResponse
    try {
      response = await llm.chat({model: llm.model, messages, tools: FAMILY_AGENT_TOOLS, temperature: 0.2, maxTokens: opts.maxTokensPerCall})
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
      const toolStarted = Date.now()
      if (call.function.name === 'search_recipes') searchCalls += 1
      const outcome = executeTool(data, state, call.function.name, call.function.arguments, now, timeLimit)
      const detail = outcome.ok
        ? `${call.function.name} 完成`
        : `${call.function.name} 失败：${outcome.error}`
      push({type: 'tool', name: call.function.name, detail, ms: Date.now() - toolStarted})
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        name: call.function.name,
        content: JSON.stringify(outcome.ok ? outcome.data : {error: outcome.error}).slice(0, 12000),
      })
      if (mode === 'auto' && state.plan && state.shoppingList) break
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

  // 模型未按预期生成菜单时，用同一套本地配餐引擎兜底，保证业务闭环可复现；
  // 兜底只补业务结果，不伪造模型调用，trace 中明确标注。
  if (!state.proposal) {
    usedFallback = true
    const fallback = proposeMenu(data, {
      servings: data.profile.defaultServings,
      mealType: /午餐/.test(request) ? 'lunch' : 'dinner',
    }, timeLimit)
    if (fallback.ok) {
      state.proposal = (fallback.data as {proposal: MenuProposal}).proposal
      push({type: 'note', detail: '模型未返回菜单，使用本地配餐引擎按默认约束兜底（非模型结果）', ms: 0})
    }
  }

  // 自动检测：无人工交互，按检测指令完成确认与采购清单。
  if (mode === 'auto' && state.proposal && !state.plan) {
    const confirmed = confirmMenu(data, state.proposal, {}, now)
    if (confirmed.ok) {
      state.plan = (confirmed.data as {plan: MealPlan}).plan
      push({type: 'note', detail: '检测模式自动确认菜单（按 --prompt 指示，无人工交互）', ms: 0})
    }
  }
  if (state.plan && !state.shoppingList) {
    state.shoppingList = buildShoppingList(state.plan)
    push({type: 'note', detail: `按已确认菜单生成采购清单 ${state.shoppingList.items.length} 项`, ms: 0})
  }

  const warnings = state.proposal?.warnings || []
  const reply = lastContent || deterministicReply(state, mode, warnings)
  const finishedAt = new Date().toISOString()
  const status: FamilyAgentRun['status'] =
    usage.calls === 0 ? 'failed'
      : state.proposal && (mode === 'interactive' || (state.plan && state.shoppingList)) ? 'ok'
        : 'partial'

  return {
    status,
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
