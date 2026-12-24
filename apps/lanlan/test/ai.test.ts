import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Dish, Meal, Memory, Person, Restaurant } from '../contract'
import { aiCapabilities, assist } from '../server/ai'
import { applyCommand } from '../server/domain'

const NOW = '2026-12-16T00:00:00.000Z'
const CHEF: Person = { id: 'm-chef', role: 'chef', name: '森几', avatar: null }
const TASTER: Person = { id: 'm-taster', role: 'taster', name: '晓兰', avatar: null }

function makeDish(
  id: string,
  title: string,
  category: string,
  minutes: number | null,
  ingredients: Array<[string, number | null, string]>,
  extra: Partial<Dish> = {},
): Dish {
  return {
    id,
    title,
    category,
    photo: null,
    description: '',
    minutes,
    servings: 2,
    ingredients: ingredients.map(([name, quantity, unit]) => ({ name, quantity, unit })),
    steps: ['清洗切配', '下锅烹熟'],
    signature: false,
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
    archived: false,
    ...extra,
  }
}

function makeStore(overrides: Partial<Restaurant> = {}): Restaurant {
  const dishes: Dish[] = [
    makeDish('d-tomato-egg', '番茄炒蛋', '家常菜', 10, [
      ['番茄', 2, '个'],
      ['鸡蛋', 3, '个'],
      ['盐', null, '适量'],
    ]),
    makeDish('d-fish', '清蒸鱼', '荤菜', 20, [
      ['鲈鱼', 1, '条'],
      ['姜', 3, '片'],
      ['葱', 1, '根'],
    ]),
    makeDish('d-broccoli', '蒜蓉西兰花', '素菜', 15, [
      ['西兰花', 1, '颗'],
      ['大蒜', 3, '瓣'],
    ]),
    makeDish('d-rice', '米饭', '主食', 25, [['大米', 1, '杯']]),
    makeDish('d-pork', '红烧肉', '荤菜', 60, [
      ['五花肉', 500, '克'],
      ['冰糖', 20, '克'],
    ]),
    makeDish('d-fried', '炸鸡翅', '荤菜', 40, [
      ['鸡翅', 8, '个'],
      ['油', null, '适量'],
    ]),
    makeDish('d-cucumber', '凉拌黄瓜', '素菜', 5, [
      ['黄瓜', 1, '根'],
      ['蒜', 2, '瓣'],
    ]),
    makeDish('d-shrimp', '虾仁蒸蛋', '荤菜', 12, [
      ['虾仁', 100, '克'],
      ['鸡蛋', 2, '个'],
    ]),
    makeDish('d-archived', '老菜', '家常菜', 10, [['白菜', 1, '颗']], { archived: true }),
  ]
  return {
    id: 'rest-secret',
    name: '兰兰餐厅',
    hours: '主厨下班后',
    pantry: ['西红柿', '鸡蛋', '西兰花', '大米'],
    members: [CHEF, TASTER],
    dishes,
    meals: [],
    wishes: [
      { id: 'w-1', title: '佛跳墙', note: '想试试', by: TASTER.id, createdAt: NOW, dishId: null, unlockedAt: null },
    ],
    favorites: { [CHEF.id]: [], [TASTER.id]: [] },
    ...overrides,
  }
}

function completedMeal(
  id: string,
  dishIds: string[],
  by: string,
  memories: Memory[],
  completedAt: string,
): Meal {
  return {
    id,
    date: completedAt.slice(0, 10),
    slot: 'dinner',
    by,
    note: '',
    requestedIds: dishIds,
    dishIds,
    reply: '',
    status: 'completed',
    version: 1,
    createdAt: completedAt,
    updatedAt: completedAt,
    completedAt,
    snapshots: [],
    shopping: [],
    memories,
  }
}

function memory(dishId: string, by: string, note = '', rating: number | null = null, again = false): Memory {
  return { dishId, by, note, rating, again, photo: null, updatedAt: NOW }
}

function configureAi(overrides: Record<string, string> = {}) {
  const env: Record<string, string> = {
    LANLAN_AI_URL: 'https://ai.example.test/v1',
    LANLAN_AI_KEY: 'sk-test-secret',
    LANLAN_AI_MODEL: 'text-model',
    LANLAN_VISION_MODEL: 'vision-model',
    LANLAN_AI_TIMEOUT_MS: '2000',
    ...overrides,
  }
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
}

function aiResponse(content: unknown): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

function mockFetch(...responses: Array<() => Promise<Response> | Response>) {
  let index = 0
  const fn = vi.fn(async () => {
    const factory = responses[Math.min(index, responses.length - 1)]
    index += 1
    return factory()
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

function requestBody(fetchMock: ReturnType<typeof vi.fn>) {
  const init = fetchMock.mock.calls[0][1] as RequestInit
  return JSON.parse(String(init.body))
}

function recommendPayload(fetchMock: ReturnType<typeof vi.fn>) {
  const body = requestBody(fetchMock)
  const content = body.messages[1].content as string
  return JSON.parse(content.slice(content.indexOf('\n') + 1))
}

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
const noPhoto = vi.fn(() => undefined)

beforeEach(() => {
  vi.stubEnv('LANLAN_AI_URL', '')
  vi.stubEnv('LANLAN_AI_KEY', '')
  vi.stubEnv('LANLAN_AI_MODEL', '')
  vi.stubEnv('LANLAN_VISION_MODEL', '')
  vi.stubEnv('LANLAN_AI_TIMEOUT_MS', '')
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('AI 能力声明与输入权限', () => {
  it('缺省不声明能力，配置地址、密钥与对应模型才声明', () => {
    expect(aiCapabilities()).toEqual({ text: false, vision: false })
    vi.stubEnv('LANLAN_AI_URL', 'https://ai.example.test/v1')
    expect(aiCapabilities()).toEqual({ text: false, vision: false })
    vi.stubEnv('LANLAN_AI_MODEL', 'text-model')
    expect(aiCapabilities()).toEqual({ text: false, vision: false })
    vi.stubEnv('LANLAN_AI_KEY', 'sk-test-secret')
    expect(aiCapabilities()).toEqual({ text: true, vision: false })
    vi.stubEnv('LANLAN_VISION_MODEL', 'vision-model')
    expect(aiCapabilities()).toEqual({ text: true, vision: true })
    // 只配视觉模型时不声明文字能力，但视觉可用
    vi.stubEnv('LANLAN_AI_MODEL', '')
    expect(aiCapabilities()).toEqual({ text: false, vision: true })
  })

  it('拒绝非成员、越权草稿与非法输入', async () => {
    const store = makeStore()
    await expect(assist(store, { ...TASTER, id: 'outsider' }, { task: 'recommend', text: '', consent: false }, noPhoto))
      .rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' })
    await expect(assist(store, TASTER, { task: 'draft', text: '番茄炒蛋', consent: true }, noPhoto))
      .rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' })
    await expect(assist(store, CHEF, { task: 'other' }, noPhoto)).rejects.toMatchObject({ statusCode: 400 })
    await expect(assist(store, CHEF, null, noPhoto)).rejects.toMatchObject({ statusCode: 400 })
    await expect(assist(store, CHEF, { task: 'draft', text: '菜', consent: 'yes' }, noPhoto))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect(assist(store, CHEF, { task: 'draft', consent: false }, noPhoto))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect(assist(store, CHEF, { task: 'draft', photo: 123, consent: false }, noPhoto))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect(assist(store, CHEF, { task: 'recommend', text: 5, consent: false }, noPhoto))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect(assist(store, CHEF, { task: 'recommend', text: '', maxMinutes: -1, consent: false }, noPhoto))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect(assist(store, CHEF, { task: 'recommend', text: '', maxMinutes: 10.5, consent: false }, noPhoto))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect(assist(store, CHEF, { task: 'recommend', text: '', excludeIds: 'x', consent: false }, noPhoto))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect(assist(store, CHEF, { task: 'recommend', text: '', useHistory: 'yes', consent: false }, noPhoto))
      .rejects.toMatchObject({ statusCode: 400 })
    await expect(assist(store, CHEF, { task: 'recommend', text: '', swapOne: 'yes', consent: false }, noPhoto))
      .rejects.toMatchObject({ statusCode: 400 })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('只读取已授权 JPEG，缺失、越权和格式不对直接拒绝且不外发', async () => {
    configureAi()
    const fetchMock = mockFetch(() => aiResponse({ title: 'x' }))
    const store = makeStore()
    const unauthorized = vi.fn(() => undefined)
    await expect(
      assist(store, CHEF, { task: 'draft', photo: 'photo-other', consent: true }, unauthorized),
    ).rejects.toMatchObject({ statusCode: 404, code: 'PHOTO_NOT_FOUND' })
    const notJpeg = vi.fn(() => Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    await expect(
      assist(store, CHEF, { task: 'draft', photo: 'photo-png', consent: true }, notJpeg),
    ).rejects.toMatchObject({ statusCode: 415, code: 'INVALID_PHOTO' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('菜谱草稿整理', () => {
  it('未授权时不外发，按本机规则整理文字草稿且不落库', async () => {
    configureAi()
    const fetchMock = mockFetch(() => aiResponse({ title: '不应使用' }))
    const store = makeStore()
    const before = JSON.stringify(store)
    const result = await assist(
      store,
      CHEF,
      {
        task: 'draft',
        text: '菜名：番茄炒蛋\n分类：家常菜\n耗时：15分钟\n份量：2人\n食材：\n番茄 2个\n鸡蛋 3个\n盐 适量\n步骤：\n1. 番茄切块\n2. 下锅炒熟',
        consent: false,
      },
      noPhoto,
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.source).toBe('local')
    expect(result.message).toContain('未获得外发授权')
    expect(result.message).toContain('仅供核对修改')
    expect(result.message).toContain('尚未保存')
    expect(result.draft).toMatchObject({
      title: '番茄炒蛋',
      category: '家常菜',
      minutes: 15,
      servings: 2,
      photo: null,
    })
    expect(result.draft?.ingredients).toEqual([
      { name: '番茄', quantity: 2, unit: '个' },
      { name: '鸡蛋', quantity: 3, unit: '个' },
      { name: '盐', quantity: null, unit: '适量' },
    ])
    expect(result.draft?.steps).toEqual(['番茄切块', '下锅炒熟'])
    expect(JSON.stringify(store)).toBe(before)
  })

  it('未配置模型或视觉模型时不外发并明确说明', async () => {
    const fetchMock = mockFetch(() => aiResponse({ title: '不应使用' }))
    const store = makeStore()
    const noConfig = await assist(store, CHEF, { task: 'draft', text: '清炒小白菜\n食材：小白菜 1颗', consent: true }, noPhoto)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(noConfig.source).toBe('local')
    expect(noConfig.message).toContain('未配置外部模型')
    expect(noConfig.draft?.title).toBe('清炒小白菜')

    configureAi({ LANLAN_VISION_MODEL: '' })
    const photoOnly = vi.fn(() => JPEG)
    const noVision = await assist(store, CHEF, { task: 'draft', photo: 'photo-own', consent: true }, photoOnly)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(noVision.source).toBe('local')
    expect(noVision.draft).toBeUndefined()
    expect(noVision.message).toContain('未配置视觉模型')
    expect(noVision.message).toContain('照片未外发')

    // 缺少密钥时不视为已配置，不外发
    configureAi({ LANLAN_AI_KEY: '' })
    const noKey = await assist(store, CHEF, { task: 'draft', text: '清炒小白菜', consent: true }, noPhoto)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(noKey.source).toBe('local')
    expect(noKey.message).toContain('未配置外部模型')
  })

  it('文字草稿走文字模型，外发内容最小化并清洗恶意字段', async () => {
    configureAi()
    const fetchMock = mockFetch(() =>
      aiResponse(
        JSON.stringify({
          title: '<b>番茄炒蛋</b>',
          category: '家常菜',
          description: '家常做法',
          minutes: -5,
          servings: 200,
          ingredients: [
            { name: '番茄', quantity: 2, unit: '个', note: '切块' },
            { name: '水', quantity: -1, unit: '毫升', extra: 'x' },
            { name: '', quantity: 1, unit: '个' },
            '__proto__',
          ],
          steps: ['炒蛋', 42, ''],
          id: 'fake-id',
          archived: true,
          version: 99,
          signature: true,
          photo: 'https://evil.example/x.jpg',
        }),
      ),
    )
    const store = makeStore()
    const before = JSON.stringify(store)
    const result = await assist(
      store,
      CHEF,
      { task: 'draft', text: '番茄炒蛋 番茄2个 鸡蛋3个', consent: true },
      noPhoto,
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://ai.example.test/v1/chat/completions')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test-secret')
    const body = requestBody(fetchMock)
    expect(body.model).toBe('text-model')
    expect(body.max_tokens).toBeGreaterThanOrEqual(2000)
    const bodyText = JSON.stringify(body)
    expect(bodyText).not.toContain('森几')
    expect(bodyText).not.toContain('晓兰')
    expect(bodyText).not.toContain('rest-secret')
    expect(bodyText).not.toContain('m-chef')
    expect(result.source).toBe('ai')
    expect(result.message).toContain('外部模型')
    expect(result.message).toContain('仅供核对修改')
    expect(result.message).toContain('尚未保存')
    expect(result.message).not.toContain('本机')
    expect(result.message).not.toContain('未硬凑')
    expect(result.draft).toBeDefined()
    expect(Object.keys(result.draft!).sort()).toEqual(['category', 'description', 'ingredients', 'minutes', 'photo', 'steps', 'title'])
    expect(result.draft!.title).toBe('<b>番茄炒蛋</b>')
    expect(result.draft!.minutes).toBeNull()
    expect(result.draft!.servings).toBeUndefined()
    expect(result.draft!.photo).toBeNull()
    expect(result.draft!.ingredients).toEqual([
      { name: '番茄', quantity: 2, unit: '个', note: '切块' },
      { name: '水', quantity: null, unit: '待补充' },
    ])
    expect(result.draft!.steps).toEqual(['炒蛋'])
    expect(JSON.stringify(store)).toBe(before)
  })

  it('照片草稿走视觉模型，只外发授权 JPEG 和文字，不泄露照片 ID 与身份', async () => {
    configureAi()
    const fetchMock = mockFetch(() =>
      aiResponse({
        title: '红烧茄子',
        ingredients: [
          { name: '茄子', quantity: 2, unit: '个' },
          { name: '猪肉', quantity: 250, unit: 'g' },
        ],
        steps: ['茄子切段', '加肉末烧熟'],
      }),
    )
    const store = makeStore()
    const photo = vi.fn(() => JPEG)
    const result = await assist(
      store,
      CHEF,
      { task: 'draft', photo: 'photo-own-1', consent: true },
      photo,
    )
    expect(photo).toHaveBeenCalledWith('photo-own-1')
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://ai.example.test/v1/chat/completions')
    const body = requestBody(fetchMock)
    expect(body.model).toBe('vision-model')
    const userContent = body.messages[1].content as Array<Record<string, any>>
    const imagePart = userContent.find(part => part.type === 'image_url')
    expect(imagePart).toBeDefined()
    expect(imagePart!.image_url.url).toBe(`data:image/jpeg;base64,${JPEG.toString('base64')}`)
    const bodyText = JSON.stringify(body)
    expect(bodyText).not.toContain('photo-own-1')
    expect(bodyText).not.toContain('森几')
    expect(bodyText).not.toContain('晓兰')
    expect(bodyText).not.toContain('rest-secret')
    expect(result.source).toBe('ai')
    expect(result.draft?.photo).toBe('photo-own-1')
    // 纯照片不推断精确用量
    expect(result.draft?.ingredients).toEqual([
      { name: '茄子', quantity: null, unit: '个' },
      { name: '猪肉', quantity: null, unit: '待补充' },
    ])
  })

  it('外部模型返回不合规或异常时回退本机草稿并说明原因', async () => {
    configureAi()
    const store = makeStore()
    const cases: Array<{ response: () => Promise<Response> | Response; expect: string }> = [
      { response: () => aiResponse('不是 JSON'), expect: '返回内容不合规' },
      { response: () => aiResponse({ title: '' }), expect: '返回内容不合规' },
      { response: () => aiResponse('[1,2,3]'), expect: '返回内容不合规' },
      { response: () => new Response('oops', { status: 500 }), expect: '服务返回异常' },
      { response: () => Promise.reject(new TypeError('fetch failed')), expect: '连接失败' },
    ]
    for (const item of cases) {
      vi.stubGlobal('fetch', vi.fn(item.response))
      const result = await assist(store, CHEF, { task: 'draft', text: '蛋炒饭\n食材：米饭 1碗\n鸡蛋 2个', consent: true }, noPhoto)
      expect(result.source).toBe('local')
      expect(result.message).toContain(item.expect)
      expect(result.message).toContain('已用内置规则整理文字草稿')
      expect(result.message).not.toContain('本机')
      expect(result.message).not.toContain('未硬凑')
      expect(result.draft?.title).toBe('蛋炒饭')
    }
  })

  it('兼容 Markdown 代码块与分段 content 的模型响应', async () => {
    configureAi()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: [
                    { type: 'text', text: '```json\n{"title":"清炒时蔬",' },
                    { type: 'text', text: '"ingredients":[{"name":"青菜","quantity":1,"unit":"颗"}],"steps":["翻炒"]}\n```' },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    )
    const result = await assist(makeStore(), CHEF, { task: 'draft', text: '清炒时蔬', consent: true }, noPhoto)
    expect(result.source).toBe('ai')
    expect(result.draft?.title).toBe('清炒时蔬')
    expect(result.draft?.ingredients).toEqual([{ name: '青菜', quantity: null, unit: '颗' }])
  })

  it('混合照片文字或纯文字未明示用量时不采纳模型自创精确克数，标题不超过 60 字', async () => {
    configureAi()
    mockFetch(() =>
      aiResponse({
        title: '超长菜名'.repeat(20),
        minutes: 0.4,
        servings: 200,
        ingredients: [
          { name: '番茄', quantity: 300, unit: '克' },
          { name: '鸡蛋', quantity: 2, unit: '个' },
          { name: '猪肉', quantity: 250, unit: 'g' },
        ],
        steps: ['炒熟'],
      }),
    )
    const mixed = await assist(
      makeStore(),
      CHEF,
      { task: 'draft', text: '番茄炒蛋，番茄2个，鸡蛋3个', photo: 'photo-own-1', consent: true },
      vi.fn(() => JPEG),
    )
    expect(mixed.source).toBe('ai')
    expect(mixed.draft?.title.length).toBeLessThanOrEqual(60)
    expect(mixed.draft?.minutes).toBeNull()
    expect(mixed.draft?.servings).toBeUndefined()
    expect(mixed.draft?.ingredients).toEqual([
      { name: '番茄', quantity: 2, unit: '个' },
      { name: '鸡蛋', quantity: 3, unit: '个' },
      { name: '猪肉', quantity: null, unit: '待补充' },
    ])
    expect(JSON.stringify(mixed.draft)).not.toContain('250')
    expect(JSON.stringify(mixed.draft)).not.toContain('300')

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        aiResponse({
          title: '番茄炒蛋',
          ingredients: [
            { name: '番茄', quantity: 300, unit: '克' },
            { name: '鸡蛋', quantity: 2, unit: '个' },
            { name: '盐', quantity: null, unit: '适量' },
          ],
        }),
      ),
    )
    const textOnly = await assist(makeStore(), CHEF, { task: 'draft', text: '番茄炒蛋', consent: true }, noPhoto)
    expect(textOnly.draft?.ingredients).toEqual([
      { name: '番茄', quantity: null, unit: '待补充' },
      { name: '鸡蛋', quantity: null, unit: '个' },
      { name: '盐', quantity: null, unit: '适量' },
    ])
  })

  it('保留半颗、两瓣等明确用量，不能把另一种肉的克数或操作时长移到食材上', async () => {
    configureAi()
    const text = '洋葱炒瘦肉\n食材：半颗洋葱、蒜两瓣、瘦肉150克、盐适量'
    const expected = [
      { name: '洋葱', quantity: 0.5, unit: '颗' },
      { name: '蒜', quantity: 2, unit: '瓣' },
      { name: '瘦肉', quantity: 150, unit: '克' },
      { name: '盐', quantity: null, unit: '适量' },
    ]
    const local = await assist(makeStore(), CHEF, { task: 'draft', text, consent: false }, noPhoto)
    expect(local.draft?.ingredients).toEqual(expected)
    mockFetch(() => aiResponse({
      title: '洋葱炒瘦肉',
      ingredients: [...expected, { name: '五花肉' }, { name: '鸡蛋' }].map(({ name }) =>
        ({ name, quantity: 99, unit: '克' })),
    }))
    const result = await assist(makeStore(), CHEF, {
      task: 'draft', text: text + '。另煮鸡蛋10分钟。', consent: true,
    }, noPhoto)
    expect(result.draft?.ingredients).toEqual([
      ...expected,
      { name: '五花肉', quantity: null, unit: '待补充' },
      { name: '鸡蛋', quantity: null, unit: '待补充' },
    ])
  })

  it('模型草稿清洗后满足领域可保存边界且忽略伪造历史/库存字段', async () => {
    configureAi()
    mockFetch(() =>
      aiResponse({
        title: '菜'.repeat(80),
        category: '类'.repeat(40),
        description: '述'.repeat(1200),
        minutes: 1440,
        servings: 2,
        ingredients: Array.from({ length: 120 }, () => ({
          name: '食'.repeat(50),
          quantity: 999999,
          unit: '克'.repeat(30),
          note: '注'.repeat(120),
        })),
        steps: Array.from({ length: 60 }, () => '步'.repeat(600)),
        id: 'fake',
        archived: true,
        signature: true,
        photo: 'photo-other',
        history: ['伪造历史'],
        pantry: ['伪造库存'],
      }),
    )
    const store = makeStore()
    const result = await assist(store, CHEF, { task: 'draft', text: '家常菜', consent: true }, noPhoto)
    expect(result.source).toBe('ai')
    const draft = result.draft!
    expect(draft.title.length).toBe(60)
    expect(draft.category!.length).toBeLessThanOrEqual(30)
    expect(draft.description!.length).toBeLessThanOrEqual(1000)
    expect(draft.ingredients!.length).toBeLessThanOrEqual(100)
    expect(draft.steps!.length).toBeLessThanOrEqual(50)
    expect(draft.photo).toBeNull()
    expect(JSON.stringify(result)).not.toContain('伪造')
    applyCommand(store, CHEF, { type: 'addDish', dish: draft }, () => false)
    const saved = store.dishes.find(dish => dish.title === draft.title)!
    expect(saved).toBeDefined()
    expect(saved.archived).toBe(false)
    expect(saved.signature).toBe(false)
    expect(saved.photo).toBeNull()
  })

  it('外部模型超时后中止请求并回退本地', async () => {
    configureAi({ LANLAN_AI_TIMEOUT_MS: '25' })
    let aborted = false
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        })
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await assist(
      makeStore(),
      CHEF,
      { task: 'draft', text: '紫菜蛋花汤\n食材：紫菜 1片\n鸡蛋 1个', consent: true },
      noPhoto,
    )
    expect(aborted).toBe(true)
    expect(result.source).toBe('local')
    expect(result.message).toContain('请求超时')
    expect(result.draft?.title).toBe('紫菜蛋花汤')
  })
})

describe('本地规则配餐与替换', () => {
  it('按自然语言约束（人数/累/半小时/少油/冰箱）本地配餐，不返回归档菜', async () => {
    configureAi()
    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1] }))
    const store = makeStore()
    const before = JSON.stringify(store)
    const result = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '2个人，累了，半小时搞定，少油，冰箱有番茄鸡蛋', consent: false },
      noPhoto,
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.source).toBe('local')
    expect(result.suggestion).toBeUndefined()
    expect(result.message).toContain('未获得外发授权')
    expect(result.message).toContain('2人')
    expect(result.message).toContain('30分钟内整桌合计')
    expect(result.message).toContain('少油清淡')
    expect(result.message).toContain('省事快手')
    expect(result.message).toContain('家中食材清单')
    expect(result.message).not.toContain('本机')
    expect(result.message).not.toContain('未硬凑')
    const active = new Map(store.dishes.filter(d => !d.archived).map(d => [d.id, d]))
    expect(result.dishIds?.length).toBeGreaterThan(0)
    for (const id of result.dishIds!) {
      expect(active.has(id)).toBe(true)
      expect(id).not.toBe('d-archived')
      expect(id).not.toBe('d-pork')
      expect(id).not.toBe('d-fried')
      expect(active.get(id)!.minutes).toBeLessThanOrEqual(30)
    }
    expect(result.dishIds).toContain('d-tomato-egg')
    const total = result.dishIds!.reduce((sum, id) => sum + active.get(id)!.minutes!, 0)
    expect(total).toBeLessThanOrEqual(30)
    expect(result.message).toContain(`整桌合计约 ${total} 分钟`)
    expect(JSON.stringify(store)).toBe(before)
  })

  it('识别原话“两个人吃…半小时内…洋葱瘦肉…不油腻”，整桌不超时且不写库存', async () => {
    const store = makeStore({
      pantry: ['西红柿', '鸡蛋'],
      dishes: [
        ...makeStore().dishes,
        makeDish('d-onion-pork', '洋葱炒瘦肉', '荤菜', 12, [['洋葱', 1, '个'], ['瘦肉', 150, '克']]),
        makeDish('d-onion-egg', '洋葱炒蛋', '家常菜', 10, [['洋葱', 1, '个'], ['鸡蛋', 2, '个']]),
      ],
    })
    const before = JSON.stringify(store)
    const result = await assist(
      store,
      CHEF,
      {
        task: 'recommend',
        text: '两个人吃，今天比较累，希望半小时内完成，家里还有半颗洋葱和一些瘦肉，最近不想吃太油腻的',
        consent: false,
      },
      noPhoto,
    )
    expect(result.source).toBe('local')
    expect(result.message).toContain('2人')
    expect(result.message).toContain('30分钟内整桌合计')
    expect(result.message).toContain('少油清淡')
    expect(result.message).toContain('省事快手')
    expect(result.message).toContain('洋葱')
    expect(result.message).toContain('瘦肉')
    expect(result.message).not.toContain('本机')
    const byId = new Map(store.dishes.map(dish => [dish.id, dish]))
    expect(result.dishIds).toContain('d-onion-pork')
    expect(result.dishIds).not.toContain('d-pork')
    expect(result.dishIds).not.toContain('d-fried')
    const total = result.dishIds!.reduce((sum, id) => sum + byId.get(id)!.minutes!, 0)
    expect(total).toBeLessThanOrEqual(30)
    expect(result.message).toContain(`整桌合计约 ${total} 分钟`)
    expect(JSON.stringify(store)).toBe(before)
    expect(store.pantry).toEqual(['西红柿', '鸡蛋'])
  })

  it('显式 maxMinutes 与文字约束取更严值，缺少耗时的菜不硬凑', async () => {
    const store = makeStore({
      dishes: [
        ...makeStore().dishes,
        makeDish('d-unknown-time', '神秘菜', '家常菜', null, [['番茄', 1, '个']]),
      ],
    })
    const result = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '半小时内来点吃的', maxMinutes: 12, consent: false },
      noPhoto,
    )
    expect(result.source).toBe('local')
    expect(result.message).toContain('12分钟内整桌合计')
    expect(result.message).toContain('缺少耗时')
    expect(result.dishIds?.length).toBeGreaterThan(0)
    const byId = new Map(store.dishes.map(d => [d.id, d]))
    for (const id of result.dishIds!) {
      const dish = byId.get(id)!
      expect(dish.minutes).toBeGreaterThan(0)
      expect(dish.minutes!).toBeLessThanOrEqual(12)
    }
    const total = result.dishIds!.reduce((sum, id) => sum + byId.get(id)!.minutes!, 0)
    expect(total).toBeLessThanOrEqual(12)
    expect(result.dishIds).not.toContain('d-unknown-time')
  })

  it('单道替换保留指定菜、替换排除菜，不复活排除项也不返回归档菜', async () => {
    const store = makeStore()
    const result = await assist(
      store,
      CHEF,
      {
        task: 'recommend',
        text: '换一道，一个半小时内，少油',
        keepIds: ['d-tomato-egg', 'd-broccoli', 'd-rice', 'd-fish', 'd-archived'],
        excludeIds: ['d-fish'],
        consent: false,
      },
      noPhoto,
    )
    expect(result.source).toBe('local')
    expect(result.dishIds).toContain('d-tomato-egg')
    expect(result.dishIds).toContain('d-broccoli')
    expect(result.dishIds).toContain('d-rice')
    expect(result.dishIds).not.toContain('d-fish')
    expect(result.dishIds).not.toContain('d-archived')
    const byId = new Map(store.dishes.map(d => [d.id, d]))
    const added = result.dishIds!.filter(id => !['d-tomato-egg', 'd-broccoli', 'd-rice'].includes(id))
    expect(added.length).toBeGreaterThanOrEqual(1)
    for (const id of added) {
      expect(byId.get(id)!.archived).toBe(false)
      expect(byId.get(id)!.minutes!).toBeLessThanOrEqual(90)
    }
    const total = result.dishIds!.reduce((sum, id) => sum + byId.get(id)!.minutes!, 0)
    expect(total).toBeLessThanOrEqual(90)
    expect(result.message).toContain('90分钟内整桌合计')
    expect(result.message).toContain('排除项不能复活')
    expect(result.message).toContain('已归档或不存在')
  })

  it('保留项不符合约束时仍保留并在提示中说明', async () => {
    const store = makeStore()
    const result = await assist(
      store,
      CHEF,
      {
        task: 'recommend',
        text: '半小时内，换一道',
        keepIds: ['d-pork', 'd-broccoli'],
        excludeIds: ['d-fish'],
        consent: false,
      },
      noPhoto,
    )
    expect(result.dishIds).toContain('d-pork')
    expect(result.dishIds).toContain('d-broccoli')
    expect(result.message).toContain('不完全符合本次约束')
    expect(result.message).toContain('超过整桌 30 分钟上限')
    expect(result.dishIds).not.toContain('d-fish')
  })

  it('冰箱约束只依据家中食材清单，清单为空时不虚构库存', async () => {
    const store = makeStore({ pantry: [] })
    const result = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '冰箱里有什么就做什么，2个人', consent: false },
      noPhoto,
    )
    expect(result.source).toBe('local')
    expect(result.message).toContain('家中食材清单为空')
    expect(result.message).toContain('不虚构库存')
    expect(result.dishIds?.length).toBeGreaterThan(0)
  })

  it('没有符合条件或全部被排除时返回空列表，不硬凑', async () => {
    const store = makeStore()
    const allIds = store.dishes.map(d => d.id)
    const result = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '2个人', excludeIds: allIds, consent: false },
      noPhoto,
    )
    expect(result.source).toBe('local')
    expect(result.dishIds).toEqual([])
    expect(result.message).toContain('没有符合条件的本店菜品')
    expect(result.message).not.toContain('未硬凑')
  })

  it('可选使用本人收藏与历史偏好，且不影响未开启时的结果', async () => {
    const meals: Meal[] = [
      completedMeal(
        'meal-1',
        ['d-tomato-egg'],
        TASTER.id,
        [memory('d-tomato-egg', TASTER.id, '最近刚吃过', 3, true)],
        '2026-12-15T12:00:00.000Z',
      ),
    ]
    const store = makeStore({
      meals,
      favorites: { [CHEF.id]: ['d-shrimp'], [TASTER.id]: ['d-cucumber'] },
    })
    const withoutHistory = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '2个人，半小时内', consent: false, useHistory: false },
      noPhoto,
    )
    expect(withoutHistory.message).not.toContain('收藏与历史偏好')
    const withHistory = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '2个人，半小时内', consent: false, useHistory: true },
      noPhoto,
    )
    expect(withHistory.message).toContain('收藏与历史偏好')
    expect(withHistory.dishIds).toContain('d-shrimp')
    expect(withoutHistory.dishIds).not.toContain('d-shrimp')

    // 只看本人的数据：品鉴官的收藏不应影响主厨
    const other = makeStore({
      meals,
      favorites: { [CHEF.id]: [], [TASTER.id]: ['d-shrimp'] },
    })
    const chefHistory = await assist(
      other,
      CHEF,
      { task: 'recommend', text: '2个人，半小时内', consent: false, useHistory: true },
      noPhoto,
    )
    expect(chefHistory.message).not.toContain('已结合你的收藏与历史偏好')
    expect(chefHistory.message).toContain('暂无本人可用收藏或历史记录')
  })
  it('未勾下次还想吃或只写心得不算讨厌，只有低分才降权', async () => {
    configureAi()
    const checkFirst = async (memories: Memory[], expectedFirst: boolean) => {
      const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [], suggestion: '仅供参考' }))
      const store = makeStore({
        meals: [completedMeal('m-history', ['d-tomato-egg'], CHEF.id, memories, NOW)],
        favorites: { [CHEF.id]: [], [TASTER.id]: [] },
      })
      await assist(store, CHEF, { task: 'recommend', text: '2个人', consent: true, useHistory: true }, noPhoto)
      const titles = recommendPayload(fetchMock).candidates.map((c: any) => c.title)
      expect(titles).toContain('番茄炒蛋')
      if (expectedFirst) expect(titles[0]).toBe('番茄炒蛋')
      else expect(titles[0]).not.toBe('番茄炒蛋')
    }
    await checkFirst([memory('d-tomato-egg', CHEF.id, '只写了心得', null, false)], true)
    await checkFirst([memory('d-tomato-egg', CHEF.id, '一般', 3, false)], true)
    await checkFirst([memory('d-tomato-egg', CHEF.id, '不好吃', 1, false)], false)
  })
})

describe('外部模型配餐、替换与许愿菜建议', () => {
  it('外部配餐只接受候选编号并映射回本店有效菜，最小化外发数据', async () => {
    configureAi()
    const fetchMock = mockFetch(() =>
      aiResponse({ dishIndexes: [1, 2], suggestion: '想换口味可以学做清汤类', archived: true, ids: ['fake'] }),
    )
    const store = makeStore({
      meals: [
        completedMeal(
          'meal-secret',
          ['d-tomato-egg'],
          CHEF.id,
          [memory('d-tomato-egg', CHEF.id, '只有我知道的原始评价', 5, true)],
          '2026-12-15T12:00:00.000Z',
        ),
        completedMeal(
          'meal-taster-secret',
          ['d-fish'],
          TASTER.id,
          [memory('d-fish', TASTER.id, '品鉴官的原始评价', 1, false)],
          '2026-12-14T12:00:00.000Z',
        ),
      ],
      favorites: { [CHEF.id]: ['d-broccoli'], [TASTER.id]: ['d-cucumber'] },
    })
    const before = JSON.stringify(store)
    const result = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '2个人，半小时内少油', consent: true, useHistory: true },
      noPhoto,
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://ai.example.test/v1/chat/completions')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test-secret')
    const body = requestBody(fetchMock)
    expect(body.model).toBe('text-model')
    expect(body.max_tokens).toBeGreaterThanOrEqual(2000)
    const payload = recommendPayload(fetchMock)
    expect(payload.request).toBe('2个人，半小时内少油')
    expect(payload.servings).toBe(2)
    expect(payload.maxMinutes).toBe(30)
    expect(payload.pantry).toBeUndefined()
    expect(payload.preferCategories).toEqual(['素菜', '家常菜'])
    const bodyText = JSON.stringify(body)
    for (const secret of [
      'rest-secret',
      '兰兰餐厅',
      '森几',
      '晓兰',
      'm-chef',
      'm-taster',
      'd-tomato-egg',
      'd-broccoli',
      '只有我知道的原始评价',
      '品鉴官的原始评价',
      'd-fish',
      'd-cucumber',
      'sk-test-secret',
      'meal-secret',
      'meal-taster-secret',
    ]) {
      expect(bodyText).not.toContain(secret)
    }
    expect(payload.candidates.every((c: any) => typeof c.no === 'number' && typeof c.title === 'string')).toBe(true)
    const byTitle = new Map(store.dishes.map(d => [d.title, d.id]))
    const expected = payload.candidates
      .filter((c: any) => c.no === 1 || c.no === 2)
      .map((c: any) => byTitle.get(c.title))
    expect(result.source).toBe('ai')
    expect(result.dishIds).toEqual(expected)
    for (const id of result.dishIds!) {
      const dish = store.dishes.find(d => d.id === id)!
      expect(dish.archived).toBe(false)
    }
    expect(result.suggestion).toBe('想换口味可以学做清汤类')
    expect(result.message).toContain('外部模型')
    expect(result.message).toContain('外部灵感')
    expect(result.message).toContain('未保存')
    expect(result.message).toContain('汇总分类偏好')
    expect(result.message).not.toContain('本机')
    expect(result.message).not.toContain('未硬凑')
    expect(JSON.stringify(store)).toBe(before)
  })

  it('外部替换保留 keeps、屏蔽 excluded，并遵守整桌耗时与编号校验', async () => {
    configureAi()
    const store = makeStore()
    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1] }))
    const result = await assist(
      store,
      CHEF,
      {
        task: 'recommend',
        text: '换一道，半小时内',
        keepIds: ['d-tomato-egg', 'd-broccoli'],
        excludeIds: ['d-fish'],
        consent: true,
      },
      noPhoto,
    )
    const payload = recommendPayload(fetchMock)
    const candidateTitles = payload.candidates.map((c: any) => c.title)
    expect(candidateTitles).not.toContain('清蒸鱼')
    expect(candidateTitles).not.toContain('老菜')
    expect(candidateTitles).not.toContain('番茄炒蛋')
    expect(candidateTitles).not.toContain('蒜蓉西兰花')
    // 保留 10+15 分钟，整桌 30 分钟只剩 5 分钟：只把放得下的凉拌黄瓜交给模型
    expect(payload.maxMinutes).toBe(5)
    expect(candidateTitles).toEqual(['凉拌黄瓜'])
    const mappedTitle = payload.candidates.find((c: any) => c.no === 1).title
    const mappedId = store.dishes.find(d => d.title === mappedTitle)!.id
    expect(result.source).toBe('ai')
    expect(result.dishIds).toEqual(['d-tomato-egg', 'd-broccoli', mappedId])
    expect(result.dishIds).not.toContain('d-fish')
    expect(result.dishIds).not.toContain('d-archived')
    expect(result.message).toContain('整桌合计约 30 分钟')

    // 模型返回真实 ID、越界编号、归档/排除菜：一律拒绝，回退本地规则
    for (const malicious of [
      { dishIndexes: ['d-tomato-egg'] },
      { dishIndexes: [999, -1, 0] },
      { dishIndexes: '1' },
      { dishIndexes: [1, 999], suggestion: 42 },
    ]) {
      vi.stubGlobal('fetch', vi.fn(async () => aiResponse(malicious)))
      const fallback = await assist(
        store,
        CHEF,
        { task: 'recommend', text: '半小时内', excludeIds: ['d-fish'], consent: true },
        noPhoto,
      )
      if (malicious.dishIndexes instanceof Array && malicious.dishIndexes[0] === 1 && malicious.dishIndexes.length > 1) {
        // 部分合法编号：只保留合法项并提示忽略不合规编号
        expect(fallback.source).toBe('ai')
        expect(fallback.message).toContain('已忽略不合规')
        expect(fallback.dishIds).not.toContain('d-fish')
      } else {
        expect(fallback.source).toBe('local')
        expect(fallback.message).toContain('返回内容不合规')
        const active = new Map(store.dishes.filter(d => !d.archived).map(d => [d.id, d]))
        for (const id of fallback.dishIds ?? []) {
          expect(active.has(id)).toBe(true)
          expect(id).not.toBe('d-archived')
          expect(id).not.toBe('d-fish')
        }
      }
    }

    // 两道候选各自都放得进剩余 20 分钟，但累计超过整桌 30 分钟：后一道编号被拒绝
    const cumulativeFetch = mockFetch(() => aiResponse({ dishIndexes: [1, 3] }))
    const cumulative = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '半小时内', keepIds: ['d-tomato-egg'], excludeIds: ['d-fish'], consent: true },
      noPhoto,
    )
    const cumulativePayload = recommendPayload(cumulativeFetch)
    expect(cumulativePayload.maxMinutes).toBe(20)
    expect(cumulativePayload.candidates.map((c: any) => c.title)).toEqual(['蒜蓉西兰花', '凉拌黄瓜', '虾仁蒸蛋'])
    expect(cumulative.source).toBe('ai')
    expect(cumulative.dishIds).toEqual(['d-tomato-egg', 'd-broccoli'])
    expect(cumulative.message).toContain('已忽略不合规')
    expect(cumulative.message).toContain('整桌合计约 25 分钟')

    // 累计超限被拒但有外部灵感时：保留除超限项外的合法选择并附灵感
    vi.stubGlobal('fetch', vi.fn(async () => aiResponse({ dishIndexes: [1, 3], suggestion: '可以尝试凉拌黄瓜' })))
    const withSuggestion = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '半小时内', keepIds: ['d-tomato-egg'], excludeIds: ['d-fish'], consent: true },
      noPhoto,
    )
    expect(withSuggestion.source).toBe('ai')
    expect(withSuggestion.dishIds).toEqual(['d-tomato-egg', 'd-broccoli'])
    expect(withSuggestion.message).toContain('已忽略不合规')
    expect(withSuggestion.suggestion).toBe('可以尝试凉拌黄瓜')

    // 模型没有返回合法编号且无灵感：回退本地规则，只保留 keeps
    vi.stubGlobal('fetch', vi.fn(async () => aiResponse({ dishIndexes: [999] })))
    const overBudget = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '半小时内', keepIds: ['d-tomato-egg', 'd-broccoli'], excludeIds: ['d-fish'], consent: true },
      noPhoto,
    )
    expect(overBudget.source).toBe('local')
    expect(overBudget.message).toContain('返回内容不合规')
    expect(overBudget.dishIds).toEqual(['d-tomato-egg', 'd-broccoli', 'd-cucumber'])
  })

  it('部分不合规编号被忽略，合法编号保留', async () => {
    configureAi()
    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1, 999, 1], suggestion: '' }))
    const store = makeStore()
    const result = await assist(store, CHEF, { task: 'recommend', text: '2个人', consent: true }, noPhoto)
    const payload = recommendPayload(fetchMock)
    const mappedTitle = payload.candidates.find((c: any) => c.no === 1).title
    const mappedId = store.dishes.find(d => d.title === mappedTitle)!.id
    expect(result.source).toBe('ai')
    expect(result.dishIds).toEqual([mappedId])
    expect(result.message).toContain('已忽略不合规')
    expect(result.suggestion).toBeUndefined()
  })

  it('外部配餐遵守整桌耗时上限且最多选一道主食', async () => {
    configureAi()
    const stapleStore = makeStore({
      dishes: [
        makeDish('s-noodle', '阳春面', '主食', 5, [['面条', 1, '份']]),
        makeDish('s-rice', '米饭', '主食', 5, [['大米', 1, '杯']]),
        makeDish('s-egg', '炒蛋', '家常菜', 5, [['鸡蛋', 2, '个']]),
      ],
      pantry: [],
    })
    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1, 2, 3] }))
    const result = await assist(
      stapleStore,
      CHEF,
      { task: 'recommend', text: '2个人，半小时内', consent: true },
      noPhoto,
    )
    expect(recommendPayload(fetchMock).candidates.map((c: any) => c.title)).toEqual(['阳春面', '米饭', '炒蛋'])
    expect(result.source).toBe('ai')
    expect(result.dishIds).toEqual(['s-noodle', 's-egg'])
    expect(result.message).toContain('已忽略不合规')
    const local = await assist(stapleStore, CHEF, { task: 'recommend', text: '2个人，半小时内', consent: false }, noPhoto)
    expect(local.dishIds!.filter(id => id === 's-noodle' || id === 's-rice').length).toBeLessThanOrEqual(1)

    // 默认图鉴：模型返回全部候选，超出整桌 30 分钟的编号被忽略
    const store = makeStore()
    const defaultFetch = mockFetch(() => aiResponse({ dishIndexes: [1, 2, 3, 4, 5, 6] }))
    const defaultResult = await assist(store, CHEF, { task: 'recommend', text: '2个人，半小时内', consent: true }, noPhoto)
    expect(defaultResult.source).toBe('ai')
    const byTitle = new Map(store.dishes.map(dish => [dish.title, dish.id]))
    const picked = recommendPayload(defaultFetch).candidates
      .filter((c: any, index: number) => defaultResult.dishIds!.includes(byTitle.get(c.title)!))
      .map((c: any) => c.title)
    expect(picked).toEqual(['番茄炒蛋', '清蒸鱼'])
    const total = defaultResult.dishIds!.reduce(
      (sum, id) => sum + store.dishes.find(dish => dish.id === id)!.minutes!,
      0,
    )
    expect(total).toBe(30)
    expect(defaultResult.message).toContain('已忽略不合规')
  })

  it('许愿菜研究只返回独立外部灵感，不落库、不变菜；缺菜不硬凑', async () => {
    configureAi()
    const fetchMock = mockFetch(() =>
      aiResponse({ dishIndexes: [], suggestion: '佛跳墙可先从高汤和发制海味学起，不必追求餐厅级精确配比。' }),
    )
    const store = makeStore({
      dishes: makeStore().dishes.map(d => ({ ...d, archived: true })),
    })
    const before = JSON.stringify(store)
    const result = await assist(
      store,
      TASTER,
      { task: 'recommend', text: '想吃佛跳墙，帮我研究一下', consent: true },
      noPhoto,
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const payload = recommendPayload(fetchMock)
    expect(payload.candidates).toEqual([])
    expect(payload.focus).toBe('wish_research')
    expect(result.source).toBe('ai')
    expect(result.dishIds).toEqual([])
    expect(result.draft).toBeUndefined()
    expect(result.suggestion).toContain('高汤')
    expect(result.message).toContain('外部灵感')
    expect(result.message).toContain('未保存')
    expect(result.message).toContain('外部模型未选出本店菜品')
    expect(result.message).not.toContain('本机')
    expect(result.message).not.toContain('未硬凑')
    expect(JSON.stringify(store)).toBe(before)

    // 没有候选时模型硬塞编号：忽略编号；没有合法输出也没有灵感 → 本地兜底为空
    vi.stubGlobal('fetch', vi.fn(async () => aiResponse({ dishIndexes: [1] })))
    const local = await assist(store, TASTER, { task: 'recommend', text: '想吃佛跳墙', consent: true }, noPhoto)
    expect(local.source).toBe('local')
    expect(local.dishIds).toEqual([])
    expect(local.suggestion).toBeUndefined()
  })

  it('外发灵感超长或类型异常会被清洗', async () => {
    configureAi()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => aiResponse({ dishIndexes: [], suggestion: '灵'.repeat(900) })),
    )
    const store = makeStore({ dishes: makeStore().dishes.map(d => ({ ...d, archived: true })) })
    const result = await assist(store, TASTER, { task: 'recommend', text: '想吃新菜', consent: true }, noPhoto)
    expect(result.source).toBe('ai')
    expect(result.suggestion?.length).toBe(500)

    vi.stubGlobal('fetch', vi.fn(async () => aiResponse({ dishIndexes: [], suggestion: { evil: true } })))
    const fallback = await assist(store, TASTER, { task: 'recommend', text: '想吃新菜', consent: true }, noPhoto)
    expect(fallback.source).toBe('local')
    expect(fallback.suggestion).toBeUndefined()
  })

  it('冰箱约束外发时只附家中食材名称，不附 ID 与昵称', async () => {
    configureAi()
    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1] }))
    const store = makeStore()
    const result = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '冰箱有西红柿和鸡蛋，2个人半小时内', consent: true },
      noPhoto,
    )
    expect(result.source).toBe('ai')
    const payload = recommendPayload(fetchMock)
    expect(payload.pantry).toEqual(['西红柿', '鸡蛋', '西兰花', '大米'])
    const bodyText = JSON.stringify(requestBody(fetchMock))
    expect(bodyText).not.toContain('m-chef')
    expect(bodyText).not.toContain('rest-secret')
  })

  it('外部模型离线、超时、HTTP 异常时回退本地规则并保留授权边界', async () => {
    configureAi({ LANLAN_AI_TIMEOUT_MS: '25' })
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((_resolve, reject) => {
            setTimeout(() => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), 200)
          }),
      ),
    )
    const timeout = await assist(
      makeStore(),
      CHEF,
      { task: 'recommend', text: '2个人，半小时内', consent: true },
      noPhoto,
    )
    expect(timeout.source).toBe('local')
    expect(timeout.message).toContain('请求超时')
    expect(timeout.dishIds?.length).toBeGreaterThan(0)

    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))))
    const offline = await assist(
      makeStore(),
      CHEF,
      { task: 'recommend', text: '2个人', consent: true },
      noPhoto,
    )
    expect(offline.source).toBe('local')
    expect(offline.message).toContain('连接失败')
    expect(offline.suggestion).toBeUndefined()

    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad', { status: 500 })))
    const httpError = await assist(
      makeStore(),
      CHEF,
      { task: 'recommend', text: '2个人', consent: true },
      noPhoto,
    )
    expect(httpError.source).toBe('local')
    expect(httpError.message).toContain('服务返回异常')
    expect(httpError.message).toContain('HTTP 500')
  })

  it('未授权时即使配置了模型也不调用外部接口', async () => {
    configureAi()
    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1] }))
    const result = await assist(
      makeStore(),
      TASTER,
      { task: 'recommend', text: '2个人，半小时内', consent: false, useHistory: true },
      noPhoto,
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.source).toBe('local')
    expect(result.message).toContain('未获得外发授权')
  })
})

describe('走查回归：本地草稿拆分', () => {
  const offlineText = '蒜蓉空心菜，空心菜300克、大蒜10克、食用油6克、盐2克。做法：蒜切碎，快炒空心菜。'
  const offlineIngredients = [
    { name: '空心菜', quantity: 300, unit: '克' },
    { name: '大蒜', quantity: 10, unit: '克' },
    { name: '食用油', quantity: 6, unit: '克' },
    { name: '盐', quantity: 2, unit: '克' },
  ]

  it('同一行中文句号接做法时食材用量与步骤分开，未授权不外发', async () => {
    const store = makeStore()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const result = await assist(store, CHEF, { task: 'draft', text: offlineText, consent: false }, noPhoto)
    expect(result.source).toBe('local')
    expect(result.message).toContain('未获得外发授权')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.draft?.title).toBe('蒜蓉空心菜')
    expect(result.draft?.ingredients).toEqual(offlineIngredients)
    expect(result.draft?.steps).toEqual(['蒜切碎，快炒空心菜。'])
    expect(result.draft?.minutes).toBeNull()
  })

  it('中文句号、中英文分号冒号、小数与末尾句号可共存且不伪造食材或标题', async () => {
    const store = makeStore()
    const chinese = await assist(
      store,
      CHEF,
      { task: 'draft', text: '蒜蓉空心菜。用料：空心菜300克；大蒜10克。做法：蒜切碎；快炒空心菜。', consent: false },
      noPhoto,
    )
    expect(chinese.draft?.title).toBe('蒜蓉空心菜')
    expect(chinese.draft?.ingredients).toEqual(offlineIngredients.slice(0, 2))
    expect(chinese.draft?.steps).toEqual(['蒜切碎；快炒空心菜。'])

    const mixed = await assist(
      store,
      CHEF,
      {
        task: 'draft',
        text: '蒜蓉空心菜; 食材: 空心菜0.3千克、大蒜10克、食用油1.5克、盐2克。步骤: 蒜切碎，快炒空心菜。',
        consent: false,
      },
      noPhoto,
    )
    expect(mixed.draft?.title).toBe('蒜蓉空心菜')
    expect(mixed.draft?.ingredients).toEqual([
      { name: '空心菜', quantity: 0.3, unit: '千克' },
      { name: '大蒜', quantity: 10, unit: '克' },
      { name: '食用油', quantity: 1.5, unit: '克' },
      { name: '盐', quantity: 2, unit: '克' },
    ])
    expect(mixed.draft?.steps).toEqual(['蒜切碎，快炒空心菜。'])

    const trailing = await assist(
      store,
      CHEF,
      { task: 'draft', text: '青瓜炒虾仁。虾仁150克，青瓜半根。', consent: false },
      noPhoto,
    )
    expect(trailing.draft?.title).toBe('青瓜炒虾仁')
    expect(trailing.draft?.ingredients).toEqual([
      { name: '虾仁', quantity: 150, unit: '克' },
      { name: '青瓜', quantity: 0.5, unit: '根' },
    ])
    expect(trailing.draft?.steps).toEqual([])

    const bare = await assist(
      store,
      CHEF,
      { task: 'draft', text: '蒜蓉空心菜\n食材：空心菜、大蒜。\n步骤：蒜切碎，快炒空心菜。', consent: false },
      noPhoto,
    )
    expect(bare.draft?.title).toBe('蒜蓉空心菜')
    expect(bare.draft?.ingredients).toEqual([
      { name: '空心菜', quantity: null, unit: '待补充' },
      { name: '大蒜', quantity: null, unit: '待补充' },
    ])
    expect(bare.draft?.steps).toEqual(['蒜切碎，快炒空心菜。'])
  })

  it('模型失败回退本地时同一原文仍准确保留食材用量与步骤', async () => {
    configureAi()
    const fetchMock = mockFetch(() => new Response('bad', { status: 500 }))
    const result = await assist(makeStore(), CHEF, { task: 'draft', text: offlineText, consent: true }, noPhoto)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.source).toBe('local')
    expect(result.message).toContain('服务返回异常')
    expect(result.message).toContain('未采用外部结果')
    expect(result.draft?.title).toBe('蒜蓉空心菜')
    expect(result.draft?.ingredients).toEqual(offlineIngredients)
    expect(result.draft?.steps).toEqual(['蒜切碎，快炒空心菜。'])
  })

  it('单行含逗号和用量时整理出菜名、明确食材与用量，支持顿号和多行', async () => {
    const store = makeStore()
    const single = await assist(
      store,
      CHEF,
      { task: 'draft', text: '青瓜炒虾仁，虾仁150克，青瓜半根', consent: false },
      noPhoto,
    )
    expect(single.source).toBe('local')
    expect(single.draft?.title).toBe('青瓜炒虾仁')
    expect(single.draft?.ingredients).toEqual([
      { name: '虾仁', quantity: 150, unit: '克' },
      { name: '青瓜', quantity: 0.5, unit: '根' },
    ])
    expect(single.draft?.steps).toEqual([])
    expect(single.draft?.minutes).toBeNull()

    const multi = await assist(
      store,
      CHEF,
      { task: 'draft', text: '青瓜炒虾仁\n虾仁150克、青瓜半根\n做法：虾仁滑炒后下青瓜', consent: false },
      noPhoto,
    )
    expect(multi.draft?.title).toBe('青瓜炒虾仁')
    expect(multi.draft?.ingredients).toEqual([
      { name: '虾仁', quantity: 150, unit: '克' },
      { name: '青瓜', quantity: 0.5, unit: '根' },
    ])
    expect(multi.draft?.steps).toEqual(['虾仁滑炒后下青瓜'])

    const spaced = await assist(
      store,
      CHEF,
      { task: 'draft', text: '青瓜炒虾仁，虾仁150克 青瓜半根，步骤：先炒虾仁再放青瓜', consent: false },
      noPhoto,
    )
    expect(spaced.draft?.title).toBe('青瓜炒虾仁')
    expect(spaced.draft?.ingredients).toEqual([
      { name: '虾仁', quantity: 150, unit: '克' },
      { name: '青瓜', quantity: 0.5, unit: '根' },
    ])
    expect(spaced.draft?.steps?.join('')).toContain('先炒虾仁再放青瓜')

    const noComma = await assist(
      store,
      CHEF,
      { task: 'draft', text: '青瓜炒虾仁 虾仁150克 青瓜半根', consent: false },
      noPhoto,
    )
    expect(noComma.draft?.title).toBe('青瓜炒虾仁')
    expect(noComma.draft?.ingredients).toEqual([
      { name: '虾仁', quantity: 150, unit: '克' },
      { name: '青瓜', quantity: 0.5, unit: '根' },
    ])
  })

  it('纯菜名与未知用量不杜撰食材或数量，照片无识别不生成草稿', async () => {
    const store = makeStore()
    const pure = await assist(store, CHEF, { task: 'draft', text: '青瓜炒虾仁', consent: false }, noPhoto)
    expect(pure.draft?.title).toBe('青瓜炒虾仁')
    expect(pure.draft?.ingredients).toEqual([])
    expect(pure.draft?.steps).toEqual([])
    expect(pure.draft?.minutes).toBeNull()

    const unknown = await assist(
      store,
      CHEF,
      { task: 'draft', text: '青瓜炒虾仁\n食材：虾仁、青瓜', consent: false },
      noPhoto,
    )
    expect(unknown.draft?.ingredients).toEqual([
      { name: '虾仁', quantity: null, unit: '待补充' },
      { name: '青瓜', quantity: null, unit: '待补充' },
    ])
    const bare = await assist(
      store,
      CHEF,
      { task: 'draft', text: '青瓜炒虾仁，虾仁，青瓜', consent: false },
      noPhoto,
    )
    expect(bare.draft?.title).toBe('青瓜炒虾仁')
    expect(bare.draft?.ingredients).toEqual([
      { name: '虾仁', quantity: null, unit: '待补充' },
      { name: '青瓜', quantity: null, unit: '待补充' },
    ])

    configureAi()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad', { status: 500 })))
    const photoOnly = await assist(
      store,
      CHEF,
      { task: 'draft', photo: 'photo-own-1', consent: true },
      vi.fn(() => JPEG),
    )
    expect(photoOnly.source).toBe('local')
    expect(photoOnly.draft).toBeUndefined()
    expect(photoOnly.message).toContain('未生成草稿')
  })

  it('外部模型返回同句草稿时只采纳原文明确写出的用量', async () => {
    configureAi()
    mockFetch(() =>
      aiResponse({
        title: '青瓜炒虾仁',
        ingredients: [
          { name: '虾仁', quantity: 999, unit: '克' },
          { name: '青瓜', quantity: 2, unit: '个' },
          { name: '盐', quantity: 5, unit: '克' },
        ],
        steps: ['炒熟'],
      }),
    )
    const result = await assist(
      makeStore(),
      CHEF,
      { task: 'draft', text: '青瓜炒虾仁，虾仁150克，青瓜半根', consent: true },
      noPhoto,
    )
    expect(result.source).toBe('ai')
    expect(result.draft?.title).toBe('青瓜炒虾仁')
    expect(result.draft?.ingredients).toEqual([
      { name: '虾仁', quantity: 150, unit: '克' },
      { name: '青瓜', quantity: 0.5, unit: '根' },
      { name: '盐', quantity: null, unit: '待补充' },
    ])
  })
})

describe('走查回归：配餐真实性与多样性', () => {
  it('结合本次提到的两种食材配餐，区分常备清单且避免两道相似主料', async () => {
    const store = makeStore({
      pantry: ['鸡蛋'],
      dishes: [
        makeDish('d-onion-pork', '洋葱炒瘦肉', '荤菜', 15, [['洋葱', 1, '个'], ['瘦肉', 150, '克']]),
        makeDish('d-onion-egg', '洋葱炒鸡蛋', '家常菜', 12, [['洋葱', 1, '个'], ['鸡蛋', 2, '个']]),
        makeDish('d-egg-custard', '鸡蛋羹', '汤羹', 12, [['鸡蛋', 2, '个']]),
        makeDish('d-cucumber', '凉拌黄瓜', '素菜', 5, [['黄瓜', 1, '根'], ['蒜', 2, '瓣']]),
        makeDish('d-pork', '红烧肉', '荤菜', 60, [['五花肉', 500, '克']]),
      ],
    })
    const before = JSON.stringify(store)
    const result = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '清淡一点，半小时做完一桌，家里有洋葱、瘦肉', consent: false },
      noPhoto,
    )
    expect(result.source).toBe('local')
    expect(result.dishIds).toContain('d-onion-pork')
    expect(result.dishIds).toContain('d-egg-custard')
    expect(result.dishIds).not.toContain('d-onion-egg')
    expect(result.dishIds).not.toContain('d-pork')
    const byId = new Map(store.dishes.map(dish => [dish.id, dish]))
    const total = result.dishIds!.reduce((sum, id) => sum + byId.get(id)!.minutes!, 0)
    expect(total).toBeLessThanOrEqual(30)
    expect(result.message).toContain('本次文字提到：洋葱、瘦肉')
    expect(result.message).toContain('常备清单匹配：鸡蛋')
    expect(result.message).toContain('不代表精确库存')
    expect(JSON.stringify(store)).toBe(before)
  })

  it('不吃洋葱不当作拥有，忌口仍硬排除且不参与食材清单', async () => {
    const store = makeStore({
      pantry: ['鸡蛋'],
      dishes: [
        makeDish('d-onion-pork', '洋葱炒瘦肉', '荤菜', 15, [['洋葱', 1, '个'], ['瘦肉', 150, '克']]),
        makeDish('d-onion-egg', '洋葱炒鸡蛋', '家常菜', 12, [['洋葱', 1, '个'], ['鸡蛋', 2, '个']]),
        makeDish('d-egg-custard', '鸡蛋羹', '汤羹', 12, [['鸡蛋', 2, '个']]),
        makeDish('d-cucumber', '凉拌黄瓜', '素菜', 5, [['黄瓜', 1, '根'], ['蒜', 2, '瓣']]),
      ],
    })
    const result = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '半小时内，家里有瘦肉，不吃洋葱', consent: false },
      noPhoto,
    )
    expect(result.dishIds).not.toContain('d-onion-pork')
    expect(result.dishIds).not.toContain('d-onion-egg')
    expect(result.message).toContain('避开洋葱')
    expect(result.message).not.toMatch(/本次文字提到：[^。]*洋葱/)
    expect(result.message).not.toMatch(/常备清单匹配：[^。]*洋葱/)

    const conflicted = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '半小时内，家里有瘦肉、洋葱，不吃洋葱', consent: false },
      noPhoto,
    )
    expect(conflicted.dishIds).not.toContain('d-onion-pork')
    expect(conflicted.dishIds).not.toContain('d-onion-egg')
    expect(conflicted.message).not.toMatch(/本次文字提到：[^。]*洋葱/)
  })

  it('五花肉、三文鱼和八角保留原名，鸡蛋面不被常备的鸡蛋替代', async () => {
    const store = makeStore({
      pantry: ['鸡蛋'],
      dishes: [makeDish('noodle', '汤面', '主食', 15, [['鸡蛋面', 150, '克']])],
    })
    const result = await assist(store, CHEF, {
      task: 'recommend', text: '家里还有一块五花肉、三文鱼、两颗八角和鸡蛋面', consent: false,
    }, noPhoto)
    expect(result.message).toContain('本次文字提到：五花肉、三文鱼、八角、鸡蛋面')
    expect(result.message).not.toContain('常备清单匹配：鸡蛋')
  })

  it('一次提出的多种不想吃的食材及其别名都从候选中排除', async () => {
    const store = makeStore({
      dishes: [
        makeDish('a', '番茄蛋汤', '汤羹', 8, [['番茄', 1, '个']]),
        makeDish('b', '凉拌黄瓜', '素菜', 5, [['黄瓜', 1, '根']]),
        makeDish('c', '蒜蓉空心菜', '素菜', 8, [['空心菜', 300, '克']]),
      ],
    })
    const result = await assist(store, CHEF, {
      task: 'recommend', text: '不想吃西红柿、青瓜', consent: false,
    }, noPhoto)
    expect(result.dishIds).toEqual(['c'])
  })

  it('识别瘦肉与猪瘦肉等别名，未提及的候选菜食材不进入食材清单', async () => {
    const store = makeStore({
      pantry: [],
      dishes: [
        makeDish('d-lean', '青椒炒猪瘦肉', '荤菜', 12, [['青椒', 1, '个'], ['猪瘦肉', 150, '克']]),
        makeDish('d-belly', '红烧五花肉', '荤菜', 12, [['五花肉', 300, '克']]),
        makeDish('d-tomato', '番茄炒蛋', '家常菜', 10, [['番茄', 2, '个'], ['鸡蛋', 3, '个']]),
      ],
    })
    const result = await assist(
      store,
      CHEF,
      { task: 'recommend', text: '半小时内，家里有瘦肉，少油', consent: false },
      noPhoto,
    )
    expect(result.source).toBe('local')
    expect(result.dishIds).toContain('d-lean')
    expect(result.message).toContain('本次文字提到：瘦肉')
    expect(result.message).not.toContain('本次文字提到：鸡蛋')
    expect(result.message).not.toContain('本次文字提到：番茄')
  })
})

describe('换一道 swapOne、手头食材与偏好外发边界', () => {
  it('swapOne 本地只保留 keepIds 并最多新增 1 道，说明合计与最终列表一致，未授权不外发', async () => {
    configureAi()
    const deniedFetch = vi.fn()
    vi.stubGlobal('fetch', deniedFetch)
    const store = makeStore()
    const request = {
      task: 'recommend' as const,
      text: '换一道，一个半小时内，少油',
      keepIds: ['d-tomato-egg', 'd-cucumber'],
      excludeIds: ['d-fish'],
      swapOne: true,
    }
    const result = await assist(store, CHEF, { ...request, consent: false }, noPhoto)
    expect(deniedFetch).not.toHaveBeenCalled()
    expect(result.source).toBe('local')
    expect(result.message).toContain('未获得外发授权')
    const byId = new Map(store.dishes.map(dish => [dish.id, dish]))
    expect(result.dishIds!.slice(0, 2)).toEqual(['d-tomato-egg', 'd-cucumber'])
    const added = result.dishIds!.filter(id => !['d-tomato-egg', 'd-cucumber'].includes(id))
    expect(added.length).toBe(1)
    expect(added).not.toContain('d-fish')
    expect(added).not.toContain('d-archived')
    const total = result.dishIds!.reduce((sum, id) => sum + byId.get(id)!.minutes!, 0)
    expect(total).toBeLessThanOrEqual(90)
    expect(result.message).toContain(`整桌合计约 ${total} 分钟`)

    // 非 swapOne 保持原多道搭配，兼容旧请求
    const multi = await assist(store, CHEF, { ...request, swapOne: undefined, consent: false }, noPhoto)
    expect(multi.dishIds!.length).toBeGreaterThanOrEqual(4)
  })

  it('swapOne 外部模型最多采纳 1 道新菜，异常回退本地也同样受限', async () => {
    configureAi()
    const store = makeStore()
    const request = {
      task: 'recommend' as const,
      text: '换一道，一个半小时内',
      keepIds: ['d-tomato-egg', 'd-cucumber'],
      excludeIds: ['d-fish'],
      consent: true,
      swapOne: true,
    }
    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1, 2, 3], suggestion: '' }))
    const result = await assist(store, CHEF, request, noPhoto)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(recommendPayload(fetchMock).maxPicks).toBe(1)
    expect(result.source).toBe('ai')
    expect(result.dishIds!.slice(0, 2)).toEqual(['d-tomato-egg', 'd-cucumber'])
    const added = result.dishIds!.filter(id => !['d-tomato-egg', 'd-cucumber'].includes(id))
    expect(added.length).toBe(1)
    expect(added).not.toContain('d-fish')
    expect(added).not.toContain('d-archived')
    expect(result.message).toContain('已忽略不合规')
    const byId = new Map(store.dishes.map(dish => [dish.id, dish]))
    const total = result.dishIds!.reduce((sum, id) => sum + byId.get(id)!.minutes!, 0)
    expect(result.message).toContain(`整桌合计约 ${total} 分钟`)

    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad', { status: 500 })))
    const fallback = await assist(store, CHEF, request, noPhoto)
    expect(fallback.source).toBe('local')
    expect(fallback.message).toContain('服务返回异常')
    expect(fallback.dishIds!.slice(0, 2)).toEqual(['d-tomato-egg', 'd-cucumber'])
    const fallbackAdded = fallback.dishIds!.filter(id => !['d-tomato-egg', 'd-cucumber'].includes(id))
    expect(fallbackAdded.length).toBe(1)
    const fallbackTotal = fallback.dishIds!.reduce((sum, id) => sum + byId.get(id)!.minutes!, 0)
    expect(fallback.message).toContain(`整桌合计约 ${fallbackTotal} 分钟`)
  })

  it('手头/厨房有食材启用本次加权，常备满 50 项也不挤掉本次明确食材', async () => {
    const fullPantry = Array.from({ length: 50 }, (_, index) => `常备食材${index + 1}`)
    const store = makeStore({
      pantry: fullPantry,
      dishes: [
        makeDish('h-broccoli', '蒜蓉西兰花', '素菜', 10, [['西兰花', 1, '颗'], ['大蒜', 2, '瓣']]),
        makeDish('h-onion', '洋葱炒蛋', '家常菜', 10, [['洋葱', 1, '个'], ['鸡蛋', 2, '个']]),
      ],
    })
    for (const text of ['手头有洋葱，十分钟内', '厨房有洋葱，十分钟内']) {
      const result = await assist(store, CHEF, { task: 'recommend', text, consent: false }, noPhoto)
      expect(result.source).toBe('local')
      expect(result.dishIds).toEqual(['h-onion'])
      expect(result.message).toContain('本次文字提到：洋葱')
    }

    configureAi()
    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1], suggestion: '' }))
    const external = await assist(store, CHEF, { task: 'recommend', text: '手头有洋葱，十分钟内', consent: true }, noPhoto)
    expect(external.source).toBe('ai')
    const payload = recommendPayload(fetchMock)
    expect(payload.pantry[0]).toBe('洋葱')
    expect(payload.pantry.length).toBe(50)
    expect(payload.pantry).toContain('洋葱')

    // 未提食材清单时仍不外发常备清单
    const plainFetch = mockFetch(() => aiResponse({ dishIndexes: [], suggestion: '灵感' }))
    await assist(store, CHEF, { task: 'recommend', text: '2个人，十分钟内', consent: true }, noPhoto)
    expect(recommendPayload(plainFetch).pantry).toBeUndefined()
  })

  it('保留菜已够两人份仍能单换，满 30 道不自动加菜或外发', async () => {
    configureAi()
    const dishes = Array.from({ length: 31 }, (_, i) =>
      makeDish('v-' + i, '炒时蔬' + i, '素菜', 5, [['油麦菜', 100, '克']]))
    const ids = dishes.map(d => d.id)
    const store = makeStore({ dishes })
    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1] }))
    const swap = await assist(store, CHEF, {
      task: 'recommend', text: '两个人', consent: false, swapOne: true,
      keepIds: ids.slice(0, 3), excludeIds: [ids[3]],
    }, noPhoto)
    expect(swap.dishIds).toHaveLength(4)
    expect(swap.dishIds).not.toContain(ids[3])
    const full = await assist(store, CHEF, {
      task: 'recommend', text: '两个人', consent: true, keepIds: ids.slice(0, 30),
    }, noPhoto)
    expect(full.dishIds).toEqual(ids.slice(0, 30))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('未勾选 useHistory 时外发不含任何偏好字段或记录', async () => {
    configureAi()
    const meals = [
      completedMeal(
        'm-pref',
        ['d-tomato-egg'],
        CHEF.id,
        [memory('d-tomato-egg', CHEF.id, '只有我知道的偏好原文', 5, true)],
        NOW,
      ),
    ]
    const store = makeStore({
      meals,
      favorites: { [CHEF.id]: ['d-shrimp'], [TASTER.id]: ['d-cucumber'] },
    })
    for (const useHistory of [undefined, false]) {
      const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [], suggestion: '灵感' }))
      const result = await assist(
        store,
        CHEF,
        {
          task: 'recommend',
          text: '2个人，半小时内',
          consent: true,
          ...(useHistory === undefined ? {} : { useHistory }),
        },
        noPhoto,
      )
      const payload = recommendPayload(fetchMock)
      expect(payload.preferCategories).toBeUndefined()
      const bodyText = JSON.stringify(requestBody(fetchMock))
      expect(bodyText).not.toContain('只有我知道的偏好原文')
      expect(bodyText).not.toContain('d-shrimp')
      expect(bodyText).not.toContain('d-tomato-egg')
      expect(result.message).not.toContain('偏好')
      expect(result.message).not.toContain('收藏')
    }
  })
})

describe('配餐时间约束：候选预筛、剩余时间外发与零外发边界', () => {
  it('保留 12 分钟后只剩 8 分钟：只外发放得下的快手菜，原话更长时限不能覆盖后端约束', async () => {
    configureAi()
    const store = makeStore({
      dishes: [
        makeDish('k-fish', '清蒸鲈鱼', '荤菜', 12, [['鲈鱼', 1, '条']]),
        makeDish('k-long', '红烧排骨', '荤菜', 10, [['排骨', 300, '克']]),
        makeDish('k-quick', '凉拌黄瓜', '素菜', 5, [['黄瓜', 1, '根']]),
      ],
      pantry: [],
    })
    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1] }))
    const request = {
      task: 'recommend' as const,
      text: '换一道，一个半小时内',
      maxMinutes: 20,
      keepIds: ['k-fish'],
      swapOne: true,
      consent: true,
    }
    const result = await assist(store, CHEF, request, noPhoto)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = requestBody(fetchMock)
    const payload = recommendPayload(fetchMock)
    expect(payload.maxMinutes).toBe(8)
    expect(payload.request).toContain('一个半小时内')
    expect(Object.keys(payload).sort()).toEqual([
      'candidates',
      'focus',
      'maxMinutes',
      'maxPicks',
      'preferLight',
      'preferQuick',
      'request',
      'servings',
    ])
    expect(payload.candidates.map((c: any) => c.title)).toEqual(['凉拌黄瓜'])
    expect(payload.candidates.every((c: any) => c.minutes <= 8)).toBe(true)
    expect(Object.keys(payload.candidates[0]).sort()).toEqual(['category', 'ingredients', 'minutes', 'no', 'title'])
    const systemPrompt = body.messages[0].content as string
    expect(systemPrompt).toContain('剩余时间上限')
    expect(systemPrompt).toContain('不能覆盖后端约束')
    const bodyText = JSON.stringify(body)
    expect(bodyText).not.toContain('k-fish')
    expect(bodyText).not.toContain('清蒸鲈鱼')
    expect(bodyText).not.toContain('k-long')
    expect(result.source).toBe('ai')
    expect(result.dishIds).toEqual(['k-fish', 'k-quick'])
    expect(result.message).toContain('整桌合计约 17 分钟')
    expect(result.message).toContain('20分钟内整桌合计')

    // 未授权时本地规则同样能按剩余 8 分钟找到快手菜，且零外发
    const deniedFetch = vi.fn()
    vi.stubGlobal('fetch', deniedFetch)
    for (const swapOne of [true, false]) {
      const local = await assist(store, CHEF, { ...request, swapOne, consent: false }, noPhoto)
      expect(local.source).toBe('local')
      expect(local.message).toContain('未获得外发授权')
      expect(local.dishIds).toContain('k-fish')
      expect(local.dishIds).toContain('k-quick')
      expect(local.dishIds).not.toContain('k-long')
      const total = local.dishIds!.reduce((sum, id) => sum + store.dishes.find(d => d.id === id)!.minutes!, 0)
      expect(total).toBeLessThanOrEqual(20)
      expect(local.message).toContain(`整桌合计约 ${total} 分钟`)
    }
    expect(deniedFetch).not.toHaveBeenCalled()
  })

  it('百道菜候选先按剩余时间筛掉放不下的菜再截断，快手菜不会被 120 上限挤掉', async () => {
    configureAi()
    const longDishes = Array.from({ length: 130 }, (_, i) =>
      makeDish('b-long-' + i, '慢炖菜' + i, '荤菜', 10, [['食材' + i, 100, '克']]))
    const store = makeStore({
      dishes: [
        makeDish('b-keep', '清蒸鲈鱼', '荤菜', 12, [['鲈鱼', 1, '条']]),
        ...longDishes,
        makeDish('b-quick', '凉拌黄瓜', '素菜', 5, [['黄瓜', 1, '根']]),
      ],
      pantry: [],
    })
    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1] }))
    const result = await assist(store, CHEF, {
      task: 'recommend', text: '20分钟内换一道', keepIds: ['b-keep'], swapOne: true, consent: true,
    }, noPhoto)
    const payload = recommendPayload(fetchMock)
    expect(payload.maxMinutes).toBe(8)
    expect(payload.candidates.map((c: any) => c.title)).toEqual(['凉拌黄瓜'])
    expect(result.source).toBe('ai')
    expect(result.dishIds).toEqual(['b-keep', 'b-quick'])

    const deniedFetch = vi.fn()
    vi.stubGlobal('fetch', deniedFetch)
    const local = await assist(store, CHEF, {
      task: 'recommend', text: '20分钟内换一道', keepIds: ['b-keep'], swapOne: true, consent: false,
    }, noPhoto)
    expect(local.source).toBe('local')
    expect(local.dishIds).toContain('b-quick')
    expect(deniedFetch).not.toHaveBeenCalled()
  })

  it('保留主食时先从候选中去掉多余主食，再按剩余时间截断', async () => {
    configureAi()
    const manyStaples = Array.from({ length: 130 }, (_, i) =>
      makeDish('s-extra-' + i, '米饭' + i, '主食', 5, [['大米', 1, '杯']]))
    const store = makeStore({
      dishes: [
        makeDish('s-keep', '蛋炒饭', '主食', 5, [['大米', 1, '杯'], ['鸡蛋', 2, '个']]),
        ...manyStaples,
        makeDish('s-veg', '蒜蓉西兰花', '素菜', 5, [['西兰花', 1, '颗']]),
      ],
      pantry: [],
    })
    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1] }))
    const result = await assist(store, CHEF, {
      task: 'recommend', text: '10分钟内换一道', keepIds: ['s-keep'], swapOne: true, consent: true,
    }, noPhoto)
    const payload = recommendPayload(fetchMock)
    expect(payload.maxMinutes).toBe(5)
    expect(payload.candidates.map((c: any) => c.title)).toEqual(['蒜蓉西兰花'])
    expect(result.source).toBe('ai')
    expect(result.dishIds).toEqual(['s-keep', 's-veg'])
  })

  it('保留菜超限、含未知耗时或耗尽预算时不调用外部模型并明确解释', async () => {
    configureAi()
    const store = makeStore({
      dishes: [
        ...makeStore().dishes,
        makeDish('d-unknown', '神秘菜', '家常菜', null, [['番茄', 1, '个']]),
      ],
    })
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const over = await assist(store, CHEF, {
      task: 'recommend', text: '半小时内换一道', keepIds: ['d-pork'], swapOne: true, consent: true,
    }, noPhoto)
    expect(over.source).toBe('local')
    expect(over.dishIds).toEqual(['d-pork'])
    expect(over.message).toContain('超过整桌 30 分钟上限')
    expect(over.message).toContain('未调用外部模型')

    const unknown = await assist(store, CHEF, {
      task: 'recommend', text: '半小时内换一道', keepIds: ['d-unknown'], swapOne: true, consent: true,
    }, noPhoto)
    expect(unknown.source).toBe('local')
    expect(unknown.dishIds).toEqual(['d-unknown'])
    expect(unknown.message).toContain('耗时未知')
    expect(unknown.message).toContain('未调用外部模型')

    const exhausted = await assist(store, CHEF, {
      task: 'recommend', text: '半小时内换一道', keepIds: ['d-fish', 'd-tomato-egg'], swapOne: true, consent: true,
    }, noPhoto)
    expect(exhausted.source).toBe('local')
    expect(exhausted.dishIds).toEqual(['d-fish', 'd-tomato-egg'])
    expect(exhausted.message).toContain('已用完整桌 30 分钟时限')
    expect(exhausted.message).toContain('未调用外部模型')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('保留菜后剩余时间内没有候选或只剩多余主食时不调用外部模型并明确解释', async () => {
    configureAi()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const noFitStore = makeStore({
      dishes: [
        makeDish('n-keep', '清蒸鲈鱼', '荤菜', 12, [['鲈鱼', 1, '条']]),
        makeDish('n-long', '红烧肉', '荤菜', 15, [['五花肉', 300, '克']]),
      ],
      pantry: [],
    })
    const noFit = await assist(noFitStore, CHEF, {
      task: 'recommend', text: '20分钟内换一道', keepIds: ['n-keep'], swapOne: true, consent: true,
    }, noPhoto)
    expect(noFit.source).toBe('local')
    expect(noFit.dishIds).toEqual(['n-keep'])
    expect(noFit.message).toContain('剩余 8 分钟内没有可替换的候选菜品')
    expect(noFit.message).toContain('未调用外部模型')

    const stapleStore = makeStore({
      dishes: [
        makeDish('s-rice', '米饭', '主食', 5, [['大米', 1, '杯']]),
        makeDish('s-noodle', '阳春面', '主食', 5, [['面条', 1, '份']]),
        makeDish('s-long', '红烧肉', '荤菜', 16, [['五花肉', 300, '克']]),
      ],
      pantry: [],
    })
    const onlyExtraStaple = await assist(stapleStore, CHEF, {
      task: 'recommend', text: '20分钟内换一道', keepIds: ['s-rice'], swapOne: true, consent: true,
    }, noPhoto)
    expect(onlyExtraStaple.source).toBe('local')
    expect(onlyExtraStaple.dishIds).toEqual(['s-rice'])
    expect(onlyExtraStaple.message).toContain('剩余 15 分钟内没有可替换的候选菜品')
    expect(onlyExtraStaple.message).toContain('未调用外部模型')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('待点单保留菜与明确忌口冲突', () => {
  it('待点单含明确忌口菜时在拼推荐与调用模型前抛 400 KEPT_AVOID_CONFLICT，不改数据', async () => {
    configureAi()
    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1] }))
    const store = makeStore({
      dishes: [
        makeDish('d-onion-egg', '洋葱炒鸡蛋', '家常菜', 12, [['洋葱', 1, '个'], ['鸡蛋', 2, '个']]),
        makeDish('d-onion-pork', '洋葱炒瘦肉', '荤菜', 15, [['洋葱', 1, '个'], ['瘦肉', 150, '克']]),
        makeDish('d-photo-tomato', '西红柿炒蛋', '家常菜', 10, []),
        makeDish('d-mapotofu', '麻婆豆腐', '川菜', 12, []),
      ],
      pantry: [],
    })
    const before = JSON.stringify(store)
    let caught: unknown
    try {
      await assist(store, CHEF, {
        task: 'recommend',
        text: '今天不吃鸡蛋，想吃清淡点',
        keepIds: ['d-onion-pork', 'd-onion-egg'],
        consent: true,
      }, noPhoto)
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({ statusCode: 400, code: 'KEPT_AVOID_CONFLICT' })
    const message = (caught as Error).message
    expect(message).toContain('洋葱炒鸡蛋')
    expect(message).toContain('带上待点单')
    expect(message).toContain('待点单保持不变')
    expect(message).not.toContain('洋葱炒瘦肉')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(JSON.stringify(store)).toBe(before)

    for (const item of [
      { text: '不吃番茄', keepId: 'd-photo-tomato', title: '西红柿炒蛋' },
      { text: '不吃鸡蛋和大蒜', keepId: 'd-photo-tomato', title: '西红柿炒蛋' },
      { text: '不要鸡蛋也不要辣', keepId: 'd-mapotofu', title: '麻婆豆腐' },
    ]) {
      const callFetch = mockFetch(() => aiResponse({ dishIndexes: [1] }))
      let error: unknown
      try {
        await assist(store, CHEF, {
          task: 'recommend', text: item.text, keepIds: [item.keepId], consent: true,
        }, noPhoto)
      } catch (caughtError) {
        error = caughtError
      }
      expect(error).toMatchObject({ statusCode: 400, code: 'KEPT_AVOID_CONFLICT' })
      expect((error as Error).message).toContain(item.title)
      expect(callFetch).not.toHaveBeenCalled()
      expect(JSON.stringify(store)).toBe(before)
    }
  })

  it('保留项已被排除或已归档时忽略，不触发忌口冲突', async () => {
    const store = makeStore({
      dishes: [
        makeDish('d-onion-egg', '洋葱炒鸡蛋', '家常菜', 12, []),
        makeDish('d-archived-egg', '鸡蛋羹', '汤羹', 8, [], { archived: true }),
        makeDish('d-onion-pork', '洋葱炒瘦肉', '荤菜', 15, [['洋葱', 1, '个'], ['瘦肉', 150, '克']]),
      ],
      pantry: [],
    })
    const excluded = await assist(store, CHEF, {
      task: 'recommend', text: '今天不吃鸡蛋，想吃清淡点',
      keepIds: ['d-onion-egg'], excludeIds: ['d-onion-egg'], consent: false,
    }, noPhoto)
    expect(excluded.source).toBe('local')
    expect(excluded.dishIds).not.toContain('d-onion-egg')
    expect(excluded.message).toContain('排除项不能复活')

    const archived = await assist(store, CHEF, {
      task: 'recommend', text: '今天不吃鸡蛋，想吃清淡点',
      keepIds: ['d-archived-egg'], consent: false,
    }, noPhoto)
    expect(archived.source).toBe('local')
    expect(archived.dishIds).not.toContain('d-archived-egg')
    expect(archived.message).toContain('已归档或不存在')
  })

  it('仅耗时过长或耗时未知时仍保留，swapOne 与时间约束不被拆散', async () => {
    configureAi()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const store = makeStore({
      dishes: [
        makeDish('d-long', '红烧肉', '荤菜', 60, [['五花肉', 500, '克']]),
        makeDish('d-unknown', '神秘菜', '家常菜', null, [['番茄', 1, '个']]),
        makeDish('d-onion-pork', '洋葱炒瘦肉', '荤菜', 15, [['洋葱', 1, '个'], ['瘦肉', 150, '克']]),
        makeDish('d-onion-egg', '洋葱炒鸡蛋', '家常菜', 12, [['洋葱', 1, '个'], ['鸡蛋', 2, '个']]),
        makeDish('d-cucumber', '凉拌黄瓜', '素菜', 5, [['黄瓜', 1, '根']]),
      ],
      pantry: [],
    })
    const over = await assist(store, CHEF, {
      task: 'recommend', text: '最近不想吃太油腻的，半小时内，换一道',
      keepIds: ['d-long'], consent: true,
    }, noPhoto)
    expect(over.source).toBe('local')
    expect(over.dishIds).toContain('d-long')
    expect(over.message).toContain('超过整桌 30 分钟上限')
    expect(fetchMock).not.toHaveBeenCalled()

    const unknown = await assist(store, CHEF, {
      task: 'recommend', text: '半小时内，换一道', keepIds: ['d-unknown'], consent: true,
    }, noPhoto)
    expect(unknown.source).toBe('local')
    expect(unknown.dishIds).toContain('d-unknown')
    expect(unknown.message).toContain('缺少耗时')
    expect(fetchMock).not.toHaveBeenCalled()

    const swapped = await assist(store, CHEF, {
      task: 'recommend', text: '不吃鸡蛋，换一道', keepIds: ['d-onion-pork'], swapOne: true, consent: false,
    }, noPhoto)
    expect(swapped.source).toBe('local')
    expect(swapped.dishIds).toContain('d-onion-pork')
    expect(swapped.dishIds).not.toContain('d-onion-egg')
    expect(swapped.dishIds!.length).toBeLessThanOrEqual(2)
  })

  it('未保留时冲突菜被硬过滤，本地不选且不进入外发候选', async () => {
    configureAi()
    const store = makeStore({
      dishes: [
        makeDish('d-photo-tomato', '西红柿炒蛋', '家常菜', 10, []),
        makeDish('d-photo-egg', '洋葱炒鸡蛋', '家常菜', 12, []),
        makeDish('d-pork', '青椒瘦肉', '荤菜', 15, [['瘦肉', 150, '克'], ['青椒', 1, '个']]),
      ],
      pantry: [],
    })
    const local = await assist(store, CHEF, {
      task: 'recommend', text: '今天不吃鸡蛋，想吃清淡点', consent: false,
    }, noPhoto)
    expect(local.dishIds).toEqual(['d-pork'])

    const fetchMock = mockFetch(() => aiResponse({ dishIndexes: [1, 2] }))
    const external = await assist(store, CHEF, {
      task: 'recommend', text: '今天不吃鸡蛋，想吃清淡点', consent: true,
    }, noPhoto)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const payload = recommendPayload(fetchMock)
    expect(payload.candidates.map((c: any) => c.title)).toEqual(['青椒瘦肉'])
    const bodyText = JSON.stringify(requestBody(fetchMock))
    expect(bodyText).not.toContain('西红柿炒蛋')
    expect(bodyText).not.toContain('洋葱炒鸡蛋')
    expect(external.dishIds).toEqual(['d-pork'])
  })
})
