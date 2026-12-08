import {describe, expect, it, vi} from 'vitest'
import {compileFamilyMemory} from '@cooking-atlas/family-memory'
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

  it('读取家庭记忆简报：硬约束、近期做过和库存都能交给模型', async () => {
    const memory = compileFamilyMemory({
      spaceId: 'family-demo',
      events: [
        {id: 'e1', spaceId: 'family-demo', type: 'cook', occurredAt: '2026-12-01T12:00:00.000Z', payload: {recipeId: 'c', recipeTitle: '冬瓜排骨汤'}, source: 'app'},
        {id: 'e2', spaceId: 'family-demo', type: 'swap', occurredAt: '2026-12-02T12:00:00.000Z', payload: {removedRecipeId: 'f', removedTitle: '莲藕花生排骨汤'}, source: 'app'},
      ],
      profile: {
        defaultServings: 4,
        restrictions: [{memberName: '小满', ingredient: '花生', type: 'allergy', severity: 'strict'}],
        pantry: ['番茄'],
      },
      now: '2026-12-08T12:00:00.000Z',
    }).brief
    let firstMessages: LlmMessage[] = []
    let lastMessages: LlmMessage[] = []
    const llm: LlmClient = {
      model: 'fake-qwen',
      async chat(req: LlmChatRequest): Promise<LlmChatResponse> {
        if (!firstMessages.length) firstMessages = req.messages
        lastMessages = req.messages
        if (req.messages.some(message => message.role === 'tool' && message.name === 'get_family_memory')) {
          return {message: textMessage('已读取家庭记忆。')}
        }
        return {message: toolMessage('get_family_memory', {})}
      },
    }
    const run = await runFamilyAgent({
      llm,
      data: {...data, memoryBrief: memory},
      request: '今晚吃什么',
      mode: 'interactive',
    })

    const userMessage = firstMessages.find(message => message.role === 'user')
    expect(userMessage?.content).toContain('家庭记忆] 可用')
    const toolResult = lastMessages.find(message => message.role === 'tool' && message.name === 'get_family_memory')
    expect(toolResult).toBeTruthy()
    const payload = JSON.parse(toolResult?.content ?? '{}')
    expect(payload.available).toBe(true)
    expect(payload.prompt).toContain('小满')
    expect(payload.prompt).toContain('花生')
    expect(payload.prompt).toContain('冬瓜排骨汤')
    expect(payload.prompt).toContain('番茄')
    expect(run.trace.some(step => step.name === 'get_family_memory')).toBe(true)
  })

  it('一周需求调用 plan_week，交互模式拿到七天草稿和逐日工具摘要', async () => {
    const llm = scripted([
      toolMessage('get_family_profile', {}),
      toolMessage('plan_week', {weekStart: '2026-12-07'}),
      textMessage('一周草稿已排好。'),
    ])
    const chat = vi.spyOn(llm, 'chat')
    const run = await runFamilyAgent({
      llm, data, request: '这周七天晚饭怎么吃？', mode: 'interactive', now: new Date('2026-12-06T16:00:00Z'),
    })
    const firstCall = chat.mock.calls[0][0]
    const names = firstCall.tools?.map(tool => tool.function.name)
    expect(names).toContain('plan_week')
    expect(names).not.toContain('confirm_menu')
    expect(names).not.toContain('build_shopping_list')
    expect(firstCall.messages[0].content).toContain('多日安排使用一次 plan_week')
    expect(firstCall.messages[1].content).toContain('2026-12-07（北京时间）')
    expect(run).toMatchObject({status: 'ok', usedFallback: false, proposal: null, plan: null, shoppingList: null})
    expect(run.weeklyPlan).toMatchObject({status: 'draft', weekStart: '2026-12-07', stats: {plannedDays: 7}})
    expect(run.weeklyPlan?.days.map(day => day.date)).toEqual([
      '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13',
    ])
    expect(run.weeklyPlan?.days.every(day => day.servings === data.profile.defaultServings)).toBe(true)
    expect(run.trace.filter(step => step.type === 'tool').map(step => step.name)).toEqual(['get_family_profile', 'plan_week'])
    const toolResult = chat.mock.calls[2][0].messages.find(message => message.name === 'plan_week')
    const summary = JSON.parse(toolResult?.content ?? '{}')
    expect(summary.days).toHaveLength(7)
    expect(summary.days[0].items[0]).toMatchObject({recipeId: expect.any(String), title: expect.any(String), reason: expect.any(String)})
    expect(summary).not.toHaveProperty('shoppingPreview')
    expect(run.reply).toContain('2026-12-13')
  })

  it('周计划合并已确认记忆和档案的过敏约束，并把库存保留为待购提示', async () => {
    const spaceId = 'family-demo'
    const now = '2026-12-06T12:00:00.000Z'
    const memoryBrief = compileFamilyMemory({spaceId, now, facts: [
      {spaceId, subject: 'member:m2', predicate: 'allergy', object: '鸡蛋', confirmedByUser: true, source: 'user', lastSeenAt: now},
      {spaceId, subject: 'family', predicate: 'likes', object: '菜谱:a', confirmedByUser: true, source: 'user', lastSeenAt: now},
    ], events: [
      {id: 'pending', spaceId, type: 'restriction_change', occurredAt: now, source: 'agent', payload: {ingredient: '西兰花', type: 'allergy'}},
    ], profile: {pantry: ['西兰花']}}).brief
    expect(memoryBrief.pendingConfirmations).toHaveLength(1)
    expect(memoryBrief.softPreferences).toHaveLength(1)
    const llm = scripted([
      toolMessage('plan_week', {weekStart: '2026-12-07', days: [
        {date: '2026-12-08', presentMemberNames: ['小满'], lockedRecipeIds: ['b', 'a']},
        {date: '2026-12-12', requestedRecipeIds: ['f']},
      ]}),
      textMessage('已排好。'),
    ])
    const run = await runFamilyAgent({llm, data: {...data, memoryBrief}, request: '安排一周晚饭', mode: 'interactive'})
    const plan = run.weeklyPlan!
    expect(plan.days[1].items.map(item => item.recipeId)).toEqual(['b'])
    expect(plan.days[1].warnings.join('')).toContain('锁定菜谱未纳入')
    expect(plan.days[5].warnings.join('')).toContain('家人点菜未纳入')
    expect(plan.days.flatMap(day => day.items.flatMap(item => item.keyIngredients)).join('')).not.toMatch(/鸡蛋|花生/)
    expect(plan.shoppingPreview.map(item => item.name).join('')).not.toMatch(/鸡蛋|花生/)
    const broccoliServings = plan.days.flatMap(day => day.items).filter(item => item.recipeId === 'b')
      .reduce((servings, item) => servings + item.servings, 0)
    expect(plan.shoppingPreview).toContainEqual(expect.objectContaining({
      name: '西兰花', status: 'needed', quantity: broccoliServings / 2, note: '家里可能有 · 请核对',
    }))
  })

  it('周计划保留锁定日与当日设置，支持点菜与跳过', async () => {
    const llm = scripted([
      toolMessage('plan_week', {weekStart: '2026-12-07', theme: '清淡', days: [
        {date: '2026-12-08', requestedRecipeIds: ['a']},
        {date: '2026-12-09', lockedRecipeIds: ['b'], mealType: 'lunch', servings: 2, maxMinutes: 20, theme: '快手', note: '提早用餐'},
        {date: '2026-12-12', enabled: false},
      ]}),
      textMessage('周计划已排好。'),
    ])
    const run = await runFamilyAgent({llm, data, request: '帮我安排一周', mode: 'auto'})
    expect(run).toMatchObject({status: 'ok', proposal: null, plan: null, shoppingList: null})
    expect(run.weeklyPlan?.days[1].items).toContainEqual(expect.objectContaining({recipeId: 'a', reason: '响应家人点菜'}))
    expect(run.weeklyPlan?.days[1].theme).toBe('清淡')
    expect(run.weeklyPlan?.days[2]).toMatchObject({
      status: 'locked', mealType: 'lunch', servings: 2, maxMinutes: 20, theme: '快手', note: '提早用餐',
      items: [{recipeId: 'b', servings: 2}],
    })
    expect(run.weeklyPlan?.days[5]).toMatchObject({status: 'skipped', items: []})
    expect(run.reply).toContain('（已锁定）')
    expect(run.reply).toContain('（点菜）')
  })

  it('周计划将两处近期做菜记录作为排序提示，仍可纳入合规点菜', async () => {
    const spaceId = 'family-demo'
    const now = '2026-12-06T12:00:00.000Z'
    const memoryBrief = compileFamilyMemory({spaceId, now, events: [
      {id: 'cooked', spaceId, type: 'cook', occurredAt: now, source: 'app', payload: {recipeId: 'a'}},
    ]}).brief
    const llm = scripted([
      toolMessage('plan_week', {weekStart: '2026-12-07', days: [{date: '2026-12-08', requestedRecipeIds: ['a']}]}),
      textMessage('已排好。'),
    ])
    const run = await runFamilyAgent({llm, request: '安排一周晚饭', mode: 'interactive', data: {
      ...data, memoryBrief, recentRecipeIds: ['b'], favoriteRecipeIds: [],
      profile: {...data.profile, defaultServings: 1, pantry: []},
      recipes: ['a', 'b', 'c'].map(id => ({...recipes[1], id})),
    }})
    expect(run.weeklyPlan?.days[0].items.map(item => item.recipeId)).toEqual(['c'])
    expect(run.weeklyPlan?.days[1].items.map(item => item.recipeId)).toEqual(['a'])
  })

  it.each([
    {weekStart: '2026-12-08', recipes, error: '有效周一'},
    {weekStart: '2026-02-30', recipes, error: '有效周一'},
    {weekStart: '2026-12-07', recipes: [], error: '图鉴暂无菜谱'},
  ])('周计划工具错误保留原因为 $error（$weekStart）', async ({weekStart, recipes, error}) => {
    const llm = scripted([toolMessage('plan_week', {weekStart}), textMessage('已排好。')])
    const chat = vi.spyOn(llm, 'chat')
    const run = await runFamilyAgent({llm, data: {...data, recipes}, request: '安排一周晚饭', mode: 'interactive'})
    const toolResult = chat.mock.calls[1][0].messages.find(message => message.name === 'plan_week')
    expect(JSON.parse(toolResult?.content ?? '{}')).toEqual({error: expect.stringContaining(error)})
    expect(run).toMatchObject({status: 'partial', proposal: null, plan: null, shoppingList: null, usedFallback: false})
    expect(run.weeklyPlan).toBeUndefined()
    expect(run.reply).toContain(error)
    expect(run.trace).toContainEqual(expect.objectContaining({name: 'plan_week', detail: expect.stringContaining(error)}))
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
    expect(run.plan?.items.map(item => item.recipeId)).toEqual(run.proposal?.items.map(item => item.recipeId))
    expect(run.plan?.items.some(item => item.recipeId === 'd')).toBe(true)
    expect(run.shoppingList?.items.length).toBeGreaterThan(0)
    expect(run.shoppingList?.items.some(item => item.sourceRecipeIds.includes('d'))).toBe(true)
    expect(run.trace.some(s => s.detail.includes('自动确认'))).toBe(true)
    expect(run.reply).toContain('菜谱没有价格，金额需按实际采购价核对')
  })

  it('自动模式：确认失败后模型重新提案，仍能自动收口', async () => {
    const llm = scripted([
      toolMessage('get_family_profile', {}),
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner'}, 'call_propose_1'),
      toolMessage('confirm_menu', {recipeIds: ['f']}, 'call_bad_confirm'),
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner'}, 'call_propose_2'),
      textMessage('已重新提案。'),
    ])
    const run = await runFamilyAgent({llm, data, request: '今晚4个人，清淡点', mode: 'auto'})
    expect(run.status).toBe('ok')
    expect(run.plan?.status).toBe('confirmed')
    expect(run.plan?.items.length).toBeGreaterThan(0)
    expect(run.shoppingList?.items.length).toBeGreaterThan(0)
    expect(run.usedFallback).toBe(false)
  })

  it('原提案确认失败后更正选择，保留失败记录并按更正后的快照生成采购', async () => {
    const llm = scripted([
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner'}),
      toolMessage('confirm_menu', {recipeIds: ['a', 'b']}, 'bad_confirm'),
      toolMessage('confirm_menu', {recipeIds: ['b'], portions: {b: 2}}, 'corrected_confirm'),
      textMessage('采购已经完成。'),
    ])
    const run = await runFamilyAgent({llm, data, request: '今晚晚饭，孩子鸡蛋过敏', mode: 'auto'})
    expect(run.status).toBe('ok')
    expect(run.plan?.items).toEqual([expect.objectContaining({recipeId: 'b', plannedServings: 2})])
    expect(run.shoppingList?.items).toEqual([expect.objectContaining({name: '西兰花', quantity: 1, sourceRecipeIds: ['b']})])
    expect(run.trace).toContainEqual(expect.objectContaining({name: 'confirm_menu', detail: expect.stringContaining('番茄炒蛋与家庭过敏或忌口限制冲突')}))
  })

  it('合并本餐过敏原和档案限制，已点或模型要求保留的冲突菜也无法进入快照', async () => {
    const custom = {...data, recipes: [
      ...recipes,
      {...recipes[1], id: 'g', title: '芙蓉青菜', ingredients: [{name: '蛋液', quantity: 1, unit: '份'}]},
    ], pendingRequests: [{memberName: '小满', recipeIds: ['e']}]}
    const llm = scripted([
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner', mustIncludeRecipeIds: ['a', 'g', 'f']}),
      textMessage('菜单好了。'),
    ])
    const run = await runFamilyAgent({llm, data: custom, request: '今晚四个人，孩子对鸡蛋过敏', mode: 'auto'})
    expect(run.status).toBe('ok')
    expect(run.proposal?.constraints.restrictions).toEqual(['花生', '辣椒', '鸡蛋'])
    expect(run.proposal?.warnings.join('')).toContain('麻婆豆腐与家庭过敏或忌口限制冲突')
    expect(run.plan?.items.length).toBeGreaterThan(0)
    expect(run.plan?.items.flatMap(item => item.snapshotIngredients.map(ingredient => ingredient.name)).join('')).not.toMatch(/鸡蛋|蛋液|花生|辣椒/)
    expect(run.shoppingList?.items.map(item => item.name).join('')).not.toMatch(/鸡蛋|蛋液|花生|辣椒/)
  })

  it('本餐过敏没有明确食材时请求澄清', async () => {
    const llm = scripted([toolMessage('propose_menu', {servings: 4, mealType: 'dinner'})])
    const chat = vi.spyOn(llm, 'chat')
    const run = await runFamilyAgent({llm, data, request: '孩子对鸡蛋和某种调料过敏，请安排晚饭', mode: 'interactive'})
    expect(run).toMatchObject({status: 'partial', reasonCode: 'clarification_required', proposal: null, plan: null, shoppingList: null})
    expect(run.reply).toContain('具体食材')
    expect(chat).not.toHaveBeenCalled()
  })

  it('保留人数与纯素要求，明确不要主食时忽略模型强行选择米饭', async () => {
    const llm = scripted([
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner', maxMinutes: 60, stapleRecipeId: 'd', mustIncludeRecipeIds: ['a', 'c', 'd']}),
      textMessage('为四人配了排骨和米饭。'),
    ])
    const run = await runFamilyAgent({llm, data, request: '请为两位成人安排纯素便当，二十分钟内完成，不要主食。', mode: 'auto'})
    expect(run).toMatchObject({status: 'ok', proposal: {
      servings: 2, mealType: 'lunch', staplePolicy: 'none', stapleRecipeId: null,
      constraints: {maxMinutes: 20, vegetarian: true, vegan: true, staplePolicy: 'none'},
    }})
    expect(run.plan?.items.map(item => item.recipeId)).toEqual(['b'])
    expect(run.shoppingList?.items.map(item => item.name)).toEqual(['西兰花'])
    expect(run.reply).toContain('本餐未安排主食')
  })

  it.each([
    '今晚七点二十分开饭，冰箱有两个鸡蛋、三份番茄',
    '提前二十分钟提醒我，晚饭四个人',
  ])('日程、时刻和食材数量不改变配餐人数和耗时限制：%s', async request => {
    const llm = scripted([
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner', maxMinutes: 20, mustIncludeRecipeIds: ['c']}),
      textMessage('配好了。'),
    ])
    const run = await runFamilyAgent({llm, data, request, mode: 'auto'})
    expect(run.proposal?.servings).toBe(4)
    expect(run.proposal?.constraints.maxMinutes).toBeUndefined()
    expect(run.plan?.items.map(item => item.recipeId)).toContain('c')
  })

  it('模型自行完成确认和采购时，金额、人数及主食说明仍以实际结果为准', async () => {
    const llm = scripted([
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner', title: '只需二十元晚餐'}),
      toolMessage('confirm_menu', {recipeIds: ['b'], title: '二十元成交'}),
      {...toolMessage('build_shopping_list', {}), content: '八人和两道主食共计20元，在预算内。'},
    ])
    const run = await runFamilyAgent({llm, data, request: '晚饭两个人，预算多少钱？', mode: 'auto'})
    expect(run.status).toBe('ok')
    expect(run.proposal?.title).toBe('家庭晚餐')
    expect(run.plan?.title).toBe('家庭晚餐')
    expect(run.reply).toContain('为 2 人')
    expect(run.reply).toContain('本餐未安排主食')
    expect(run.reply).toContain('共 1 项')
    expect(run.reply).toContain('金额需按实际采购价核对')
    expect(run.reply).not.toMatch(/20元|八人|预算内/)
  })

  it('用户提出半小时限制时，模型传入更长的时间也无法放宽上限', async () => {
    const llm = scripted([
      toolMessage('get_family_profile', {}),
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner', maxMinutes: 120}, 'call_propose'),
      textMessage('整桌 30 分钟内就能做好。'),
    ])
    const run = await runFamilyAgent({llm, data, request: '今晚4个人，清淡点，最好半小时内做好', mode: 'interactive'})
    expect(run.proposal?.items.length).toBeGreaterThan(0)
    expect(run.proposal?.items.every(i => i.cookingMinutes <= 30)).toBe(true)
    expect(run.proposal?.items.some(i => i.title === '冬瓜排骨汤')).toBe(false)
    expect(run.proposal?.warnings.some(w => w.includes('30 分钟上限'))).toBe(true)
    expect(run.reply).toContain('整桌完工时间需按实际安排核对')
    expect(run.reply).not.toContain('整桌 30 分钟内')
  })

  it('模型传 maxMinutes=0 时仍按用户请求的时间上限筛选', async () => {
    const llm = scripted([
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner', maxMinutes: 0}, 'call_propose'),
      textMessage('好了。'),
    ])
    const run = await runFamilyAgent({llm, data, request: '今晚4个人，每道菜不超过半小时', mode: 'interactive'})
    expect(run.proposal?.items.length).toBeGreaterThan(0)
    expect(run.proposal?.items.every(i => i.cookingMinutes <= 30)).toBe(true)
    expect(run.proposal?.items.some(i => i.title === '冬瓜排骨汤')).toBe(false)
  })

  it.each([
    {request: '今晚吃饭，每道菜不超过 3 分钟', maxMinutes: 120},
    {request: '今晚吃饭，半小时内做好', maxMinutes: 3},
  ])('没有符合 3 分钟上限的菜时，不恢复全库或确认空菜单', async ({request, maxMinutes}) => {
    const llm = scripted([
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner', maxMinutes}),
      textMessage('菜单已经好了。'),
    ])
    const run = await runFamilyAgent({llm, data, request, mode: 'auto'})
    expect(run).toMatchObject({status: 'failed', usedFallback: false, proposal: null, plan: null, shoppingList: null})
    expect(run.reason).toContain('3 分钟')
    expect(run.reply).toBe(run.reason)
  })

  it.each([
    {recipeIds: ['f'], error: '与家庭过敏或忌口限制冲突'},
    {recipeIds: ['e'], error: '与家庭过敏或忌口限制冲突'},
    {recipeIds: ['c'], error: '不符合每道菜 30 分钟的上限'},
    {recipeIds: ['b'], error: '已在本餐排除'},
    {recipeIds: [], error: '请选择至少一道有效的候选菜谱'},
  ])('拒绝确认违规菜品、候选外菜品和空选择 $recipeIds', async ({recipeIds, error}) => {
    const llm = scripted([
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner', maxMinutes: 120, excludeRecipeIds: ['b']}),
      toolMessage('confirm_menu', {recipeIds}),
      textMessage('菜单已经确认。'),
    ])
    const run = await runFamilyAgent({llm, data, request: '今晚吃饭，半小时内做好', mode: 'auto'})
    expect(run.proposal?.items.length).toBeGreaterThan(0)
    expect(run).toMatchObject({status: 'failed', usedFallback: false, plan: null, shoppingList: null})
    expect(run.reason).toContain(error)
    expect(run.trace).toContainEqual(expect.objectContaining({
      type: 'tool', name: 'confirm_menu', detail: expect.stringContaining(error),
    }))
  })

  it('确认有效候选的非空子集并按确认份数生成采购', async () => {
    const llm = scripted([
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner'}),
      toolMessage('confirm_menu', {recipeIds: ['b'], portions: {b: 2}}),
      textMessage('已选西兰花。'),
    ])
    const run = await runFamilyAgent({llm, data, request: '今晚吃饭，半小时内做好', mode: 'auto'})
    expect(run.status).toBe('ok')
    expect(run.plan?.items).toEqual([expect.objectContaining({recipeId: 'b', plannedServings: 2})])
    expect(run.shoppingList?.items).toEqual([expect.objectContaining({quantity: 1, sourceRecipeIds: ['b']})])
  })

  it('提前调用采购失败后，自动确认和采购不掩盖错误', async () => {
    const llm = scripted([
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner'}),
      toolMessage('build_shopping_list', {}),
      textMessage('采购已完成。'),
    ])
    const run = await runFamilyAgent({llm, data, request: '今晚吃饭', mode: 'auto'})
    expect(run).toMatchObject({status: 'failed', plan: null, shoppingList: null})
    expect(run.reason).toContain('build_shopping_list 失败')
  })

  it('已确认菜单没有食材时记录采购失败', async () => {
    const llm = scripted([toolMessage('propose_menu', {servings: 4, mealType: 'dinner'}), textMessage('菜单已给出。')])
    const noIngredients = {...data, profile: {...data.profile, restrictions: []}, recipes: [{...recipes[0], ingredients: []}]}
    const run = await runFamilyAgent({llm, data: noIngredients, request: '今晚吃饭', mode: 'auto'})
    expect(run.plan?.status).toBe('confirmed')
    expect(run).toMatchObject({status: 'failed', shoppingList: null})
    expect(run.reason).toContain('没有食材')
  })

  it('交互模式拒绝提案前后模型发起的确认和采购', async () => {
    const llm = scripted([
      toolMessage('confirm_menu', {recipeIds: ['a']}, 'call_early_confirm'),
      toolMessage('propose_menu', {servings: 4, mealType: 'dinner'}),
      toolMessage('confirm_menu', {}),
      toolMessage('build_shopping_list', {}),
      textMessage('我已经为你确认并生成采购清单。'),
    ])
    const chat = vi.spyOn(llm, 'chat')
    const run = await runFamilyAgent({llm, data, request: '今晚吃饭，半小时内做好', mode: 'interactive'})
    const names = chat.mock.calls[0][0].tools?.map(tool => tool.function.name)
    expect(names).not.toContain('confirm_menu')
    expect(names).not.toContain('build_shopping_list')
    expect(run).toMatchObject({status: 'ok', usedFallback: false, plan: null, shoppingList: null})
    expect(run.proposal?.items.length).toBeGreaterThan(0)
    expect(run.trace.filter(step => step.type === 'tool' && step.detail.includes('模型仅能提供候选'))).toHaveLength(3)
    expect(run.reply).toContain('菜单还没确认')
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
