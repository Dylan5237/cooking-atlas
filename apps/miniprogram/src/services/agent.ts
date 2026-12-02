import Taro from '@tarojs/taro'
import type {Recipe} from '@cooking-atlas/shared'
import type {MealConstraints} from '@cooking-atlas/meal-engine'
import {demoFamilyProfile} from '../state/demo'

/**
 * 家庭料理智能体客户端：只调用公开演示服务 /api/agent，由服务端持有模型密钥。
 * 小程序不直接访问模型，避免把 DASHSCOPE_API_KEY 暴露到端上。
 */
const AGENT_BASE = (() => {
  try {
    return String(process.env.TARO_APP_AGENT_API_URL || '').replace(/\/$/, '')
  } catch {
    // 某些 H5 构建未注入该变量时 process 不存在，按未配置处理。
    return ''
  }
})()

export function agentEndpoint(): string {
  if (AGENT_BASE) return AGENT_BASE + '/api/agent'
  // H5 与演示服务同源部署时使用相对路径；小程序端必须有绝对地址。
  if (process.env.TARO_ENV === 'h5') return '/api/agent'
  return ''
}

export function isAgentConfigured(): boolean {
  return !!agentEndpoint()
}

export type AgentProposalItem = {
  recipeId: string
  title: string
  category: string
  role: 'main' | 'veg' | 'soup' | 'staple'
  reason: string
  servings: number
  cookingMinutes: number
  keyIngredients: string[]
}
export type AgentProposal = {
  title: string
  mealType: 'lunch' | 'dinner'
  servings: number
  items: AgentProposalItem[]
  warnings: string[]
  constraints: MealConstraints
  staplePolicy: 'auto' | 'none'
  stapleRecipeId?: string | null
}
export type AgentTraceItem = {index: number; type: string; name?: string; detail: string; ms: number}
export type AgentRunResult = {
  status: 'ok' | 'partial' | 'failed'
  reply: string
  reason?: string
  proposal: AgentProposal | null
  model: {name: string; calls: number; totalTokens: number; errors: string[]}
  trace: AgentTraceItem[]
  usedFallback: boolean
}

export type AgentFamilyProfile = {
  spaceId: string
  spaceName: string
  members: {id: string; name: string; role?: string; ageGroup?: string}[]
  tastes: string[]
  restrictions: {memberName: string; ingredient: string; type: 'allergy' | 'avoid'; severity?: 'mild' | 'strict'}[]
  pantry: string[]
  budget?: number
  defaultServings: number
  notes?: string
}

export function demoProfile(): AgentFamilyProfile {
  return demoFamilyProfile as unknown as AgentFamilyProfile
}

export function spaceProfile(spaceName: string, defaultServings: number): AgentFamilyProfile {
  return {
    spaceId: 'current-space',
    spaceName: spaceName || '我的家庭',
    members: [],
    tastes: [],
    restrictions: [],
    pantry: [],
    defaultServings: Math.max(1, Math.min(20, defaultServings || 3)),
    notes: '真实家庭空间；成员与忌口以掌勺者确认的菜单为准。',
  }
}

function compactRecipe(recipe: Recipe) {
  return {
    id: recipe.id,
    title: recipe.title,
    category: recipe.category,
    servings: recipe.servings,
    cookingMinutes: recipe.cookingMinutes,
    difficulty: recipe.difficulty,
    description: recipe.description,
    ingredients: recipe.ingredients,
    steps: recipe.steps,
  }
}

export async function runFamilyAgentRequest(input: {
  request: string
  recipes: Recipe[]
  profile: AgentFamilyProfile
  favoriteRecipeIds?: string[]
  recentRecipeIds?: string[]
  pendingRequests?: {memberName: string; recipeIds: string[]; note?: string}[]
}): Promise<AgentRunResult> {
  const endpoint = agentEndpoint()
  if (!endpoint) throw Object.assign(new Error('AGENT_NOT_CONFIGURED'), {code: 'AGENT_NOT_CONFIGURED'})
  const res = await Taro.request({
    url: endpoint,
    method: 'POST',
    header: {'content-type': 'application/json'},
    timeout: 90000,
    data: {
      request: input.request,
      data: {
        recipes: input.recipes.slice(0, 30).map(compactRecipe),
        profile: input.profile,
        favoriteRecipeIds: input.favoriteRecipeIds || [],
        recentRecipeIds: input.recentRecipeIds || [],
        pendingRequests: input.pendingRequests || [],
      },
    },
  })
  const body: any = res.data
  if (res.statusCode < 200 || res.statusCode >= 300) {
    const code = String(body?.error || 'AGENT_FAILED')
    throw Object.assign(new Error(code), {code, statusCode: res.statusCode, detail: body?.detail})
  }
  if (!body?.proposal) {
    throw Object.assign(new Error('AGENT_EMPTY_RESPONSE'), {code: 'AGENT_EMPTY_RESPONSE', detail: body?.reason || body?.reply})
  }
  if (!Array.isArray(body.proposal.constraints?.restrictions)) {
    throw Object.assign(new Error('AGENT_CONSTRAINTS_MISSING'), {code: 'AGENT_CONSTRAINTS_MISSING'})
  }
  return body as AgentRunResult
}

export function agentErrorMessage(error: unknown): string {
  const code = String((error as any)?.code || (error as Error)?.message || error)
  const detail = String((error as any)?.detail || '')
  if (code === 'AGENT_NOT_CONFIGURED') return '智能体服务未配置：请在构建时设置 TARO_APP_AGENT_API_URL'
  if (code === 'RATE_LIMITED') return '请求过于频繁（每个 IP 每分钟 3 次、每天 20 次），请稍后再试'
  if (code === 'DEMO_BUSY') return '另一个配餐正在进行，请稍后再试'
  if (code === 'DEMO_BUDGET_EXHAUSTED') return '今日演示额度已用尽或不足，请明天再试'
  if (code === 'MODEL_NOT_CONFIGURED') return '演示服务未配置模型密钥，暂时无法调用千问'
  if (code === 'AGENT_NEEDS_CLARIFICATION') return detail || '请补充需要避开的食材，再重新配餐。'
  if (code === 'AGENT_CONSTRAINTS_MISSING') return '智能体未返回本餐约束，请更新服务后重试。'
  if (code === 'AGENT_FAILED') return '模型处理失败：' + (detail || '请稍后再试')
  if (code === 'AGENT_EMPTY_RESPONSE') return detail || '没有可用菜单，请换个说法再试'
  return '智能体调用失败：' + (detail || code)
}
