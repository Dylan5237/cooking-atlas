/**
 * REST repository 单元测试：mock Taro 存储/网络与全局 fetch，
 * 验证「服务端行 → 领域类型」映射、缓存一致性、写入契约与 demo 模式行为。
 * 不依赖真实后端；真实后端契约由 apps/api/test/contract.test.ts 覆盖。
 */
import {describe, it, expect, vi, beforeEach} from 'vitest'

const storage = new Map<string, unknown>()
vi.mock('@tarojs/taro', () => ({
  default: {
    getStorageSync: (k: string) => storage.get(k) ?? '',
    setStorageSync: (k: string, v: unknown) => { storage.set(k, v) },
    removeStorageSync: (k: string) => { storage.delete(k) },
    request: vi.fn(),
    login: vi.fn(),
    uploadFile: vi.fn()
  }
}))

import Taro from '@tarojs/taro'
import {repository, isDemoMode} from '../src/services/repository'
import type {Store} from '../src/services/repository'
import {setActiveSpaceId, ensureSession, joinSpaceByCode} from '../src/services/api'
import {demoRecipes} from '../src/state/demo'
import {FRIDGE_POSSIBLE_NOTE} from '@cooking-atlas/shopping-engine'
import type {MealConstraints} from '@cooking-atlas/meal-engine'

const SPACE = 'space-test-1'
const TOKEN = 'test-token'

function mockRequest(routes: Record<string, {statusCode?: number; data: unknown}>) {
  ;(Taro.request as any).mockImplementation(async ({url, method}: any) => {
    const path = url.replace(/^https?:\/\/[^/]+/, '')
    const key = `${method} ${path.split('?')[0]}`
    const hit = routes[key] || routes[path.split('?')[0]]
    if (!hit) return {statusCode: 404, data: {error: 'NO_MOCK_FOR_' + key}}
    return {statusCode: hit.statusCode ?? 200, data: hit.data}
  })
}

const serverRecipe = {
  id: 'r1', spaceId: SPACE, title: '番茄炒蛋', category: '家常菜', coverKey: `spaces/${SPACE}/x.png`,
  servings: 2, cookingMinutes: 15, difficulty: '简单', description: '好吃',
  ingredients: [{name: '番茄', quantity: 2, unit: '个'}], steps: [{content: '炒'}],
  version: 3, status: 'active', createdById: 'u1',
  createdAt: '2026-11-16T06:00:00.000Z', updatedAt: '2026-11-16T06:00:00.000Z'
}
const serverPlan = {
  id: 'p1', spaceId: SPACE, title: '家庭晚餐', mealType: 'dinner', servings: 3, status: 'confirmed',
  items: [{recipeId: 'r1', recipeTitle: '番茄炒蛋', servings: 2, source: 'library', recipeVersion: 3, snapshotIngredients: serverRecipe.ingredients}],
  createdById: 'u1', createdAt: '2026-11-16T06:00:00.000Z', confirmedAt: '2026-11-16T06:30:00.000Z'
}
const serverList = {
  id: 'l1', spaceId: SPACE, mealPlanId: 'p1', title: '家庭晚餐 · 采购清单', status: 'active',
  items: [{id: 'i1', name: '番茄', quantity: 6, unit: '个', displayQuantity: '6个', status: 'needed', sourceRecipeIds: ['r1']}],
  createdAt: '2026-11-16T06:00:00.000Z', updatedAt: '2026-11-16T06:00:00.000Z'
}

beforeEach(() => {
  storage.clear()
  vi.clearAllMocks()
  process.env.TARO_APP_DEMO_MODE = 'false'
  storage.set('cooking-atlas-access-token', TOKEN)
  setActiveSpaceId(SPACE)
})

describe('模式与前置条件', () => {
  it('默认非演示模式', () => {
    expect(isDemoMode()).toBe(false)
  })
  it('未登录时 refresh 返回空缓存而不发请求', async () => {
    storage.delete('cooking-atlas-access-token')
    const s = await repository.refresh()
    expect(s.recipes).toEqual([])
    expect(Taro.request).not.toHaveBeenCalled()
  })
})

describe('refresh 映射与缓存', () => {
  beforeEach(() => {
    mockRequest({
      'GET /api/recipes': {data: [serverRecipe]},
      'GET /api/meal-plans': {data: [serverPlan]},
      'GET /api/shopping-lists': {data: [serverList]},
      'GET /api/favorites': {data: [{recipeId: 'r1'}]},
      'GET /api/cooking-logs': {data: []}
    })
  })
  it('服务端行正确映射为领域类型', async () => {
    const s = await repository.refresh()
    expect(s.recipes[0].id).toBe('r1')
    expect(s.recipes[0].createdBy).toBe('u1')
    expect(s.recipes[0].coverKey).toBe(`spaces/${SPACE}/x.png`)
    expect(s.recipes[0].coverUrl).toBe('')
    expect(s.recipes[0].version).toBe(3)
    expect(s.plan?.status).toBe('confirmed')
    expect(s.plan?.items[0].recipeVersion).toBe(3)
    expect(s.plan?.items[0].snapshotIngredients.length).toBe(1)
    expect(s.shopping?.items[0].displayQuantity).toBe('6个')
    expect(s.favoriteIds).toEqual(['r1'])
  })
  it('getStore 同步返回最近一次刷新结果', async () => {
    await repository.refresh()
    expect(repository.getStore().recipes.length).toBe(1)
  })
  it('coverKey 为 null 时映射为 undefined', async () => {
    mockRequest({
      'GET /api/recipes': {data: [{...serverRecipe, coverKey: null}]},
      'GET /api/meal-plans': {data: []},
      'GET /api/shopping-lists': {data: []},
      'GET /api/favorites': {data: []},
      'GET /api/cooking-logs': {data: []}
    })
    const s = await repository.refresh()
    expect(s.recipes[0].coverKey).toBeUndefined()
  })
})

describe('写入契约（服务端权威）', () => {
  it('createRecipe 携带 spaceId 且缓存前插', async () => {
    mockRequest({'POST /api/recipes': {data: serverRecipe}})
    const r = await repository.createRecipe({title: '番茄炒蛋', ingredients: [], steps: []})
    const call = (Taro.request as any).mock.calls[0][0]
    expect(call.method).toBe('POST')
    expect(call.data.spaceId).toBe(SPACE)
    expect(call.header.Authorization).toBe('Bearer ' + TOKEN)
    expect(r.id).toBe('r1')
    expect(repository.getStore().recipes[0].id).toBe('r1')
  })
  it('confirmPlan 只传 recipeIds（快照由服务端构建）', async () => {
    mockRequest({'POST /api/meal-plans': {data: serverPlan}})
    await repository.confirmPlan({title: '家庭晚餐', mealType: 'dinner', servings: 3, recipeIds: ['r1']})
    const call = (Taro.request as any).mock.calls[0][0]
    expect(call.data.recipeIds).toEqual(['r1'])
    expect(call.data.items).toBeUndefined()
    expect(repository.getStore().plan?.items[0].snapshotIngredients.length).toBe(1)
  })
  it('toggleFavorite 依据服务端返回更新缓存', async () => {
    mockRequest({'POST /api/recipes/r1/favorite': {data: {favorite: true}}})
    const fav = await repository.toggleFavorite('r1')
    expect(fav).toBe(true)
    expect(repository.getStore().favoriteIds).toContain('r1')
  })
  it('updateShoppingItem 走 PATCH 且刷新缓存', async () => {
    mockRequest({
      'GET /api/recipes': {data: []}, 'GET /api/meal-plans': {data: []},
      'GET /api/shopping-lists': {data: [serverList]}, 'GET /api/favorites': {data: []},
      'GET /api/cooking-logs': {data: []},
      'PATCH /api/shopping-lists/l1/items/i1': {data: {...serverList, items: [{...serverList.items[0], status: 'purchased'}]}}
    })
    await repository.refresh()
    const l = await repository.updateShoppingItem('i1', {status: 'purchased'})
    expect(l.items[0].status).toBe('purchased')
    expect(repository.getStore().shopping?.items[0].status).toBe('purchased')
  })
  it('服务端 403 透传错误（owner 校验在服务端）', async () => {
    mockRequest({'POST /api/recipes': {statusCode: 403, data: {error: 'OWNER_REQUIRED'}}})
    await expect(repository.createRecipe({title: 'x', ingredients: [], steps: []})).rejects.toThrow('OWNER_REQUIRED')
  })
  it('无激活空间时写入抛 NO_ACTIVE_SPACE', async () => {
    storage.delete('cooking-atlas-active-space')
    await expect(repository.createRecipe({title: 'x', ingredients: [], steps: []})).rejects.toThrow('NO_ACTIVE_SPACE')
  })
})

describe('会话编排 ensureSession', () => {
  it('已登录且有空间：沿用 activeSpaceId，owner 取回邀请码', async () => {
    mockRequest({
      'GET /api/me': {data: {id: 'u1', displayName: '掌勺者'}},
      'GET /api/spaces': {data: [{id: 'm1', role: 'owner', status: 'active', space: {id: SPACE, name: '我们的餐桌', ownerId: 'u1'}}]},
      [`GET /api/spaces/${SPACE}/invite-code`]: {data: {inviteCode: 'ABC123'}}
    })
    const s = await ensureSession()
    expect(s.space.id).toBe(SPACE)
    expect(s.role).toBe('owner')
    expect(s.space.inviteCode).toBe('ABC123')
  })
  it('member 不请求邀请码接口', async () => {
    mockRequest({
      'GET /api/me': {data: {id: 'u2'}},
      'GET /api/spaces': {data: [{id: 'm1', role: 'member', status: 'active', space: {id: SPACE, name: '家', ownerId: 'u1'}}]}
    })
    const s = await ensureSession()
    expect(s.role).toBe('member')
    expect(s.space.inviteCode).toBeUndefined()
    const calls = (Taro.request as any).mock.calls.map((c: any) => c[0].url)
    expect(calls.some((u: string) => u.includes('invite-code'))).toBe(false)
  })
  it('401 时自动重新登录', async () => {
    ;(Taro.login as any).mockResolvedValue({code: 'wx-code'})
    mockRequest({
      'GET /api/me': {statusCode: 401, data: {error: 'UNAUTHORIZED'}},
      'POST /api/auth/wechat': {data: {token: 'new-token', user: {id: 'u1'}}},
      'GET /api/spaces': {data: [{id: 'm1', role: 'member', status: 'active', space: {id: SPACE, name: '家', ownerId: 'u2'}}]}
    })
    const s = await ensureSession()
    expect(s.role).toBe('member')
    expect(storage.get('cooking-atlas-access-token')).toBe('new-token')
  })
  it('无任何空间时自动创建并持久化', async () => {
    mockRequest({
      'GET /api/me': {data: {id: 'u1'}},
      'GET /api/spaces': {data: []},
      'POST /api/spaces': {data: {id: 'new-space', name: '我们的餐桌', inviteCode: 'ABC123'}}
    })
    const s = await ensureSession()
    expect(s.space.id).toBe('new-space')
    expect(s.role).toBe('owner')
    expect(storage.get('cooking-atlas-active-space')).toBe('new-space')
  })
  it('joinSpaceByCode 成功后切换 activeSpaceId', async () => {
    mockRequest({'POST /api/spaces/join': {data: {id: 'joined-space', name: '家人空间'}}})
    const space = await joinSpaceByCode('abc123')
    expect(space.id).toBe('joined-space')
    expect(storage.get('cooking-atlas-active-space')).toBe('joined-space')
    const call = (Taro.request as any).mock.calls[0][0]
    expect(call.data.inviteCode).toBe('ABC123')
  })
})

describe('菜单编辑与烹饪记录', () => {
  const refreshRoutes = {
    'GET /api/recipes': {data: [serverRecipe]},
    'GET /api/meal-plans': {data: [serverPlan]},
    'GET /api/shopping-lists': {data: [serverList]},
    'GET /api/favorites': {data: []},
    'GET /api/cooking-logs': {data: []}
  }
  it('updatePlan 走 PUT 且刷新缓存（采购差异同步由服务端完成）', async () => {
    // 真实服务端 PUT 后 GET 会返回最新数据，mock 保持一致
    mockRequest({...refreshRoutes, 'GET /api/meal-plans': {data: [{...serverPlan, servings: 4}]}, 'PUT /api/meal-plans/p1': {data: {...serverPlan, servings: 4}}})
    const p = await repository.updatePlan('p1', {title: '家庭晚餐', servings: 4, recipeIds: ['r1']})
    const call = (Taro.request as any).mock.calls[0][0]
    expect(call.method).toBe('PUT')
    expect(call.data.recipeIds).toEqual(['r1'])
    expect(p.servings).toBe(4)
    expect(repository.getStore().plan?.servings).toBe(4)
  })
  it('addCookingLog 携带 spaceId 且缓存前插', async () => {
    const serverLog = {id: 'c1', spaceId: SPACE, recipeId: 'r1', mealPlanId: 'p1', cookedAt: '2026-11-16T07:00:00.000Z', photos: [], notes: '好吃', rating: 5, createdById: 'u1'}
    mockRequest({'POST /api/cooking-logs': {data: serverLog}})
    const log = await repository.addCookingLog({recipeId: 'r1', notes: '好吃', rating: 5})
    const call = (Taro.request as any).mock.calls[0][0]
    expect(call.data.spaceId).toBe(SPACE)
    expect(log.id).toBe('c1')
    expect(repository.getStore().cookingLogs[0].id).toBe('c1')
  })
  it('refresh 映射烹饪记录', async () => {
    const serverLog = {id: 'c1', spaceId: SPACE, recipeId: 'r1', mealPlanId: null, cookedAt: '2026-11-16T07:00:00.000Z', photos: [`spaces/${SPACE}/p.png`], notes: '香', rating: 4, createdById: 'u2'}
    mockRequest({...refreshRoutes, 'GET /api/cooking-logs': {data: [serverLog]}})
    const s = await repository.refresh()
    expect(s.cookingLogs[0].rating).toBe(4)
    expect(s.cookingLogs[0].photos.length).toBe(1)
  })
})

describe('演示模式', () => {
  beforeEach(() => { process.env.TARO_APP_DEMO_MODE = 'true' })
  it('全新存储仅载入当前样例且不发网络请求', async () => {
    const s = await repository.refresh()
    expect(s.recipes).toEqual(demoRecipes)
    expect(s.sampleCoverIds).toEqual(['r04', 'r05'])
    expect(Taro.request).not.toHaveBeenCalled()
  })
  it('本地可写并持久化：createRecipe 不调 API，写入 localStorage', async () => {
    await repository.refresh()
    const r = await repository.createRecipe({title: '演示新菜', ingredients: [], steps: []})
    expect(Taro.request).not.toHaveBeenCalled()
    expect(r.title).toBe('演示新菜')
    const stored = storage.get('cooking-atlas-demo') as any
    expect(stored.recipes.some((x: any) => x.title === '演示新菜')).toBe(true)
    // 再次读取（模拟刷新）仍在，且种子样例未被清掉
    const s = await repository.refresh()
    expect(s.recipes.some(x => x.title === '演示新菜')).toBe(true)
    expect(s.recipes.some(x => x.title === '番茄炒蛋')).toBe(true)
  })
  it('confirmPlan 记录逐项计划份数，generateShopping 按计划份数换算', async () => {
    await repository.refresh()
    const plan = await repository.confirmPlan({title: '家庭晚餐', mealType: 'dinner', servings: 3, recipeIds: ['r03'], portions: {r03: 2}})
    expect(plan.items[0].servings).toBe(4)        // 原配方份数
    expect(plan.items[0].plannedServings).toBe(2) // 本项计划份数
    const list = await repository.generateShopping(plan.id)
    const ribs = list.items.find(i => i.name === '排骨')!
    expect(ribs.quantity).toBe(250) // 500g × 2/4
  })
  it('演示模式支持本地删除菜谱并同步清理收藏', async () => {
    await repository.refresh()
    await repository.toggleFavorite('r01')
    expect(repository.getStore().favoriteIds).toContain('r01')
    await repository.deleteRecipe('r01')
    expect(repository.getStore().recipes.some(r => r.id === 'r01')).toBe(false)
    expect(repository.getStore().favoriteIds).not.toContain('r01')
  })
  it('generateShopping 对冰箱可能有食材保留待买状态与核对提示，确认家里有后可撤销', async () => {
    await repository.refresh()
    const plan = await repository.confirmPlan({title: '家庭晚餐', mealType: 'dinner', servings: 4, recipeIds: ['r01']})
    const list = await repository.generateShopping(plan.id, {fridgeItems: ['番茄']})
    const tomato = list.items.find(i => i.name === '番茄')!
    const egg = list.items.find(i => i.name === '鸡蛋')!
    expect(tomato.status).toBe('needed')
    expect(tomato.note).toBe(FRIDGE_POSSIBLE_NOTE)
    expect(egg.status).toBe('needed')

    const confirmedHave = await repository.updateShoppingItem(tomato.id, {status: 'have', note: '家里有'})
    expect(confirmedHave.items.find(i => i.id === tomato.id)?.status).toBe('have')

    const undone = await repository.updateShoppingItem(tomato.id, {status: 'needed', note: undefined})
    expect(undone.items.find(i => i.id === tomato.id)?.status).toBe('needed')
    expect(undone.items.find(i => i.id === tomato.id)?.note).toBeUndefined()
  })
  it('confirmPlan 确认菜单后把纳入的家人点菜请求标为已采纳', async () => {
    await repository.refresh()
    const req = await repository.submitMealRequest({mealType: 'dinner', servings: 4, recipeIds: ['r01'], note: '孩子想吃'})
    expect(req.status).toBe('submitted')
    await repository.confirmPlan({title: '家庭晚餐', mealType: 'dinner', servings: 4, recipeIds: ['r01', 'r04']})
    const updatedReq = repository.getStore().requests.find(r => r.id === req.id)!
    expect(updatedReq.status).toBe('included')
  })
})
describe('演示模式主食唯一性', () => {
  beforeEach(() => { process.env.TARO_APP_DEMO_MODE = 'true' })
  it('confirmPlan 对重复 recipeIds 去重：同一主食重复选取只建一项快照（大米 225g 而非 450g）', async () => {
    await repository.refresh()
    const plan = await repository.confirmPlan({title: '家庭晚餐', mealType: 'dinner', servings: 3, recipeIds: ['r04', 'r04'], portions: {r04: 3}})
    expect(plan.items).toHaveLength(1)
    expect(plan.items[0].plannedServings).toBe(3)
    const list = await repository.generateShopping(plan.id)
    expect(list.items.find(i => i.name === '大米')!.quantity).toBe(225) // 150g × 3/2
  })
})

describe('演示样例迁移', () => {
  const key = 'cooking-atlas-demo'
  const oldSeeds = demoRecipes.slice(0, 5).map(recipe => ({...recipe, id: 'r' + Number(recipe.id.slice(1)), createdBy: 'owner-demo'}))

  beforeEach(() => { process.env.TARO_APP_DEMO_MODE = 'true' })

  it('混合旧版与新版样例仅保留一套，并迁移各处引用和示例照片标记', async () => {
    const custom = {...oldSeeds[0], id: 'd-user-recipe', createdBy: 'demo'}
    const historicalIngredient = {name: '番茄', quantity: 9, unit: '个', sourceRecipeIds: ['r1']}
    const legacy: Store = {
      recipes: [...oldSeeds, demoRecipes[0], custom],
      requests: [{id: 'q1', spaceId: 'family-demo', memberId: '家人', mealDate: serverRecipe.createdAt,
        mealType: 'dinner', servings: 3, recipeIds: ['r1', 'r01', 'r4', custom.id], note: '留着这些', status: 'submitted', createdAt: serverRecipe.createdAt}],
      plan: {...serverPlan, mealType: 'dinner', status: 'confirmed', items: [{recipeId: 'r1', recipeTitle: oldSeeds[0].title,
        servings: 2, plannedServings: 3, source: 'library', snapshotIngredients: [historicalIngredient]}]},
      shopping: {...serverList, status: 'active', items: [{...serverList.items[0], sourceRecipeIds: ['r1', 'r01', custom.id], status: 'purchased'}]},
      favoriteIds: ['r1', 'r01', 'r5', custom.id],
      cookingLogs: [{id: 'c1', spaceId: 'family-demo', recipeId: 'r1', mealPlanId: serverPlan.id, cookedAt: serverRecipe.createdAt,
        photos: ['保留照片'], notes: '保留记录', rating: 4, createdById: 'demo'}],
      sampleCoverIds: ['r4', 'r5'],
    }
    storage.set(key, legacy)

    const migrated = await repository.refresh()
    expect(migrated.recipes.map(recipe => recipe.id).sort()).toEqual([...demoRecipes.map(recipe => recipe.id), custom.id].sort())
    expect(migrated.recipes.find(recipe => recipe.id === custom.id)).toEqual(custom)
    expect(migrated.favoriteIds).toEqual(['r01', 'r05', custom.id])
    expect(migrated.requests[0]).toEqual({...legacy.requests[0], recipeIds: ['r01', 'r04', custom.id]})
    expect(migrated.plan?.items[0]).toEqual({...legacy.plan!.items[0], recipeId: 'r01',
      snapshotIngredients: [{...historicalIngredient, sourceRecipeIds: ['r01']}]})
    expect(migrated.shopping?.items[0]).toEqual({...legacy.shopping!.items[0], sourceRecipeIds: ['r01', custom.id]})
    expect(migrated.cookingLogs[0]).toEqual({...legacy.cookingLogs[0], recipeId: 'r01'})
    expect(migrated.sampleCoverIds).toEqual(['r04', 'r05'])
    expect(storage.get(key)).toBe(migrated)
    expect(await repository.refresh()).toBe(migrated)
    expect(legacy.favoriteIds).toContain('r1')
  })

  it('读取早期缺少收藏和制作记录的存储，保留改过的旧样例', async () => {
    const edited = {...oldSeeds[3], title: '改配方的米饭', coverUrl: 'data:image/png;base64,custom', version: 2}
    storage.set(key, {recipes: [edited], requests: [], plan: null, shopping: null})

    const migrated = await repository.refresh()
    expect(migrated.recipes).toHaveLength(demoRecipes.length)
    expect(migrated.recipes.find(recipe => recipe.id === 'r04')).toEqual({...edited, id: 'r04'})
    expect(migrated.sampleCoverIds).toEqual(['r05'])
    expect(migrated.favoriteIds).toEqual([])
    expect(migrated.cookingLogs).toEqual([])
  })

  it('同一道样例的两个版本都被编辑时保留各自的配方和引用', async () => {
    const old = {...oldSeeds[0], title: '旧版自调番茄炒蛋', version: 2}
    const current = {...demoRecipes[0], title: '新版自调番茄炒蛋', version: 2}
    storage.set(key, {recipes: [old, current], requests: [], plan: null, shopping: null, favoriteIds: [old.id, current.id]})

    const migrated = await repository.refresh()
    expect(migrated.recipes.find(recipe => recipe.id === old.id)).toEqual(old)
    expect(migrated.recipes.find(recipe => recipe.id === current.id)).toEqual(current)
    expect(migrated.favoriteIds).toEqual([old.id, current.id])
  })
})

describe('本餐约束', () => {
  const constraints: MealConstraints = {restrictions: ['鸡蛋'], maxMinutes: 30, staplePolicy: 'none', excludedRecipeIds: ['r09']}
  const validIds = ['r02', 'r06', 'r10', 'r11']

  beforeEach(async () => {
    process.env.TARO_APP_DEMO_MODE = 'true'
    await repository.refresh()
  })

  it('推荐与换组同时执行本餐与家庭限制，冲突的点菜或锁定项不能进菜单', async () => {
    const requestedRecipeIds = ['r01', 'r04', 'r07', 'r08', 'r09', 'r10', 'r14']
    const input = {mealType: 'dinner' as const, servings: 3, stapleRecipeId: 'r04', constraints}
    const first = await repository.recommend({...input, requestedRecipeIds})
    const second = repository.reroll({...input, protect: requestedRecipeIds, current: first.items.map(item => item.recipeId)})
    expect(first.items.map(item => item.recipeId).sort()).toEqual(validIds)
    expect(second.items.map(item => item.recipeId).sort()).toEqual(validIds)
    expect(second.keptProtected).toBe(1)
    expect(Taro.request).not.toHaveBeenCalled()
  })

  it('手动加菜与最终确认都拒绝冲突项，并按已确认快照生成采购', async () => {
    const forbidden = ['r01', 'r04', 'r07', 'r08', 'r09', 'r13', 'r14']
    const input = {title: '无蛋晚餐', mealType: 'dinner' as const, servings: 3, constraints}
    for (const id of forbidden) {
      const violation = repository.recipeConstraintViolation(id, constraints)
      expect(violation).toBeTruthy()
      await expect(repository.confirmPlan({...input, recipeIds: ['r02', id]})).rejects.toThrow(violation)
    }
    expect(repository.getStore().plan).toBeNull()
    expect(repository.getStore().shopping).toBeNull()

    const plan = await repository.confirmPlan({...input, recipeIds: validIds})
    const dish = repository.getStore().recipes.find(recipe => recipe.id === 'r02')!
    await repository.updateRecipe(dish.id, {...dish, ingredients: [...dish.ingredients, {name: '蛋液', quantity: 1, unit: '个'}]})
    await expect(repository.confirmPlan({...input, recipeIds: validIds})).rejects.toThrow(/忌口/)
    const shopping = await repository.generateShopping(plan.id)
    expect(repository.getStore().plan?.id).toBe(plan.id)
    expect(shopping.mealPlanId).toBe(plan.id)
    expect(plan.items.flatMap(item => item.snapshotIngredients.map(i => i.name))).not.toContain('蛋液')
    expect(shopping.items.map(i => i.name).join('、')).not.toMatch(/鸡蛋|蛋液|辣|花生|大米/)
    const item = shopping.items[0]
    await repository.updateShoppingItem(item.id, {status: 'purchased'})
    const regenerated = await repository.generateShopping(plan.id)
    expect(regenerated.id).toBe(shopping.id)
    expect(regenerated.items[0]).toMatchObject({id: item.id, status: 'purchased'})
  })

  it('同一毫秒确认另一餐时，采购清单不会沿用上一餐的食材', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1796181056515)
    const input = {title: '家庭晚餐', mealType: 'dinner' as const, servings: 3}
    try {
      const previous = await repository.confirmPlan({...input, recipeIds: ['r01']})
      expect((await repository.generateShopping(previous.id)).items.map(item => item.name)).toContain('鸡蛋')
      const plan = await repository.confirmPlan({...input, recipeIds: ['r02'], constraints})
      expect(plan.id).not.toBe(previous.id)
      expect((await repository.generateShopping(plan.id)).items.map(item => item.name)).not.toContain('鸡蛋')
    } finally {
      clock.mockRestore()
    }
  })
})
