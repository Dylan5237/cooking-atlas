import {describe, expect, it} from 'vitest'
import {createOpenAiCompatibleClient, runFamilyAgent} from './index'
import type {FamilyAgentData, LlmChatRequest, LlmChatResponse, LlmClient, LlmMessage} from './index'
import type {Recipe} from '@cooking-atlas/shared'

const base = {
  spaceId: 'family-demo',
  difficulty: '简单',
  createdBy: 'sample',
  createdAt: '2026-11-20T00:00:00.000Z',
  updatedAt: '2026-11-20T00:00:00.000Z',
  source: 'manual' as const,
  version: 1,
  coverUrl: '',
  servings: 2,
  cookingMinutes: 15,
  description: '',
}

const recipes: Recipe[] = [
  {...base, id: 'a', title: '番茄炒蛋', category: '家常菜', ingredients: [{name: '番茄', quantity: 2, unit: '个'}, {name: '鸡蛋', quantity: 3, unit: '个'}], steps: [{content: '炒'}]},
  {...base, id: 'b', title: '蒜蓉西兰花', category: '素菜', ingredients: [{name: '西兰花', quantity: 1, unit: '颗'}], steps: [{content: '炒'}]},
  {...base, id: 'c', title: '冬瓜排骨汤', category: '汤羹', cookingMinutes: 60, servings: 4, ingredients: [{name: '冬瓜', quantity: 500, unit: 'g'}, {name: '排骨', quantity: 500, unit: 'g'}], steps: [{content: '炖'}]},
  {...base, id: 'd', title: '米饭', category: '主食', cookingMinutes: 30, ingredients: [{name: '大米', quantity: 150, unit: 'g'}], steps: [{content: '煮'}]},
  {...base, id: 'e', title: '麻婆豆腐', category: '家常菜', ingredients: [{name: '嫩豆腐', quantity: 400, unit: 'g'}, {name: '辣椒酱', quantity: 20, unit: 'g'}], steps: [{content: '烧'}]},
  {...base, id: 'f', title: '莲藕花生排骨汤', category: '汤羹', cookingMinutes: 60, servings: 4, ingredients: [{name: '排骨', quantity: 400, unit: 'g'}, {name: '花生', quantity: 50, unit: 'g'}], steps: [{content: '炖'}]},
]

const data: FamilyAgentData = {
  recipes,
  profile: {
    spaceId: 'family-demo',
    spaceName: '样例家庭',
    members: [{id: 'm1', name: '爸爸'}, {id: 'm2', name: '小满', ageGroup: '小学生'}],
    tastes: ['清淡少油'],
    restrictions: [
      {memberName: '小满', ingredient: '花生', type: 'allergy', severity: 'strict'},
      {memberName: '奶奶', ingredient: '辣椒', type: 'avoid', severity: 'strict'},
    ],
    pantry: ['番茄', '鸡蛋'],
    budget: 60,
    defaultServings: 4,
  },
  favoriteRecipeIds: ['a'],
  recentRecipeIds: ['c'],
}

function toolMessage(name: string, args: Record<string, unknown>, id = 'call_' + name): LlmMessage {
  return {
    role: 'assistant',
    content: '',
    tool_calls: [{id, type: 'function', function: {name, arguments: JSON.stringify(args)}}],
  }
}

function textMessage(content: string): LlmMessage {
  return {role: 'assistant', content}
}

function scripted(responses: LlmMessage[]): LlmClient {
  let index = 0
  return {
    model: 'fake-qwen',
    async chat(_req: LlmChatRequest): Promise<LlmChatResponse> {
      const message = responses[Math.min(index, responses.length - 1)]
      index += 1
      return {message}
    },
  }
}

describe('runFamilyAgent', () => {
  it('交互模式：模型调用工具后给出菜单，不擅自确认', async () => {
    const llm = scripted([
      toolMessage('get_family_profile', {}),
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner', title: '清爽晚餐'}, 'call_propose'),
      textMessage('给您搭了一桌清淡的晚餐，确认后我就生成采购清单。'),
    ])
    const run = await runFamilyAgent({llm, data, request: '今晚4个人，清淡点，孩子花生过敏', mode: 'interactive'})
    expect(run.status).toBe('ok')
    expect(run.model.calls).toBe(3)
    expect(run.proposal?.items.length).toBeGreaterThan(0)
    expect(run.proposal?.items.some(i => i.title === '麻婆豆腐')).toBe(false)
    expect(run.proposal?.items.some(i => i.title === '莲藕花生排骨汤')).toBe(false)
    expect(run.proposal?.items.some(i => i.title === '米饭')).toBe(true)
    expect(run.plan).toBeNull()
    expect(run.shoppingList).toBeNull()
    expect(run.reply).toContain('确认')
  })

  it('自动检测模式：模型给出菜单后按检测指令确认并生成采购清单', async () => {
    const llm = scripted([
      toolMessage('get_family_profile', {}),
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner', title: '清爽晚餐'}, 'call_propose'),
      textMessage('菜单已给出。'),
    ])
    const run = await runFamilyAgent({llm, data, request: '今晚4个人，清淡点', mode: 'auto'})
    expect(run.status).toBe('ok')
    expect(run.plan?.status).toBe('confirmed')
    expect(run.plan?.items.length).toBe(run.proposal?.items.length)
    expect(run.shoppingList?.items.length).toBeGreaterThan(0)
    expect(run.trace.some(s => s.detail.includes('自动确认'))).toBe(true)
  })

  it('用户提出半小时限制时，配餐引擎硬过滤超时菜', async () => {
    const llm = scripted([
      toolMessage('get_family_profile', {}),
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner'}, 'call_propose'),
      textMessage('好的。'),
    ])
    const run = await runFamilyAgent({llm, data, request: '今晚4个人，清淡点，最好半小时内做好', mode: 'interactive'})
    expect(run.proposal?.items.every(i => i.cookingMinutes <= 30)).toBe(true)
    expect(run.proposal?.items.some(i => i.title === '冬瓜排骨汤')).toBe(false)
    expect(run.proposal?.warnings.some(w => w.includes('30 分钟上限'))).toBe(true)
  })

  it('模型调用失败：记录失败，不伪造成功状态', async () => {
    const failing: LlmClient = {
      model: 'fake-qwen',
      async chat() {
        throw new Error('HTTP 429 rate limited')
      },
    }
    const run = await runFamilyAgent({llm: failing, data, request: '今晚吃什么', mode: 'auto'})
    expect(run.status).toBe('failed')
    expect(run.model.calls).toBe(0)
    expect(run.model.errors[0]).toContain('429')
    expect(run.usedFallback).toBe(true)
  })

  it('模型未调用工具时用本地引擎兜底，并明确标记', async () => {
    const llm = scripted([textMessage('好的，我来看看。')])
    const run = await runFamilyAgent({llm, data, request: '今晚吃什么', mode: 'interactive'})
    expect(run.status).toBe('ok')
    expect(run.usedFallback).toBe(true)
    expect(run.proposal?.items.length).toBeGreaterThan(0)
    expect(run.trace.some(s => s.detail.includes('兜底'))).toBe(true)
  })
})

describe('createOpenAiCompatibleClient', () => {
  it('遇到 429 会退避重试，成功后返回消息', async () => {
    let calls = 0
    const fakeFetch = (async () => {
      calls += 1
      if (calls === 1) return new Response('rate limited', {status: 429, headers: {'retry-after': '0'}})
      return new Response(JSON.stringify({
        model: 'qwen-plus',
        choices: [{message: {role: 'assistant', content: '重试成功'}, finish_reason: 'stop'}],
        usage: {prompt_tokens: 10, completion_tokens: 2, total_tokens: 12},
      }), {status: 200, headers: {'content-type': 'application/json'}})
    }) as typeof fetch
    const client = createOpenAiCompatibleClient({
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: 'test-key',
      model: 'qwen-plus',
      maxRetries: 2,
      retryBaseMs: 1,
      fetchImpl: fakeFetch,
    })
    const response = await client.chat({model: 'qwen-plus', messages: [{role: 'user', content: 'hi'}]})
    expect(calls).toBe(2)
    expect(response.message.content).toBe('重试成功')
    expect(response.usage?.total_tokens).toBe(12)
  })
})
