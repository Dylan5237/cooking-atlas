import {describe, expect, it} from 'vitest'
import {
  MemoryCompiler,
  compileFamilyMemory,
  estimateTokens,
  memoryFactKey,
  renderMemoryBrief,
  stableFactId,
} from './index'
import type {CompileMemoryInput, FamilyFactInput, FoodEvent} from './index'

const SPACE = 'family-demo'
const NOW = '2026-12-08T12:00:00.000Z'

function event(
  id: string,
  type: FoodEvent['type'],
  occurredAt: string,
  payload: Record<string, unknown> = {},
  source: FoodEvent['source'] = 'app',
): FoodEvent {
  return {id, spaceId: SPACE, type, occurredAt, payload, source}
}

function compile(overrides: Partial<CompileMemoryInput> = {}) {
  return compileFamilyMemory({spaceId: SPACE, events: [], now: NOW, ...overrides})
}

describe('家庭饮食记忆编译器', () => {
  it('把换菜和评分确定性编译成带证据的软偏好', () => {
    const result = compile({
      events: [
        event('e1', 'swap', '2026-12-01T12:00:00.000Z', {
          removedRecipe: {recipeId: 'bitter', title: '苦瓜炒蛋'},
          addedRecipe: {recipeId: 'tomato', title: '番茄炒蛋'},
        }),
        event('e2', 'swap', '2026-12-03T12:00:00.000Z', {
          removedRecipeId: 'bitter',
          removedTitle: '苦瓜炒蛋',
        }),
        event('e3', 'rating', '2026-12-04T12:00:00.000Z', {
          recipeId: 'tomato',
          recipeTitle: '番茄炒蛋',
          score: 5,
        }),
      ],
    })

    const like = result.facts.find(fact => fact.predicate === 'likes')
    const dislike = result.facts.find(fact => fact.predicate === 'dislikes')
    expect(like?.object).toBe('番茄炒蛋')
    expect(like?.confidence).toBeCloseTo(0.78)
    expect(like?.evidenceEventIds).toEqual(['e1', 'e3'])
    expect(dislike?.object).toBe('苦瓜炒蛋')
    expect(dislike?.confidence).toBeCloseTo(0.63)
    expect(dislike?.evidenceEventIds).toEqual(['e1', 'e2'])

    expect(result.brief.softPreferences.map(item => item.object)).toEqual(['番茄炒蛋', '苦瓜炒蛋'])
    expect(result.brief.softPreferences[0].evidenceCount).toBe(2)
    expect(result.brief.hardConstraints).toEqual([])
  })

  it('模型推测的过敏只能进入待确认，用户确认后才成为硬约束', () => {
    const unconfirmed = compile({
      events: [
        event('e1', 'restriction_change', '2026-12-01T12:00:00.000Z', {
          memberName: '小满', ingredient: '花生', type: 'allergy', severity: 'strict',
        }),
      ],
    })
    expect(unconfirmed.brief.hardConstraints).toEqual([])
    expect(unconfirmed.brief.pendingConfirmations).toHaveLength(1)
    expect(unconfirmed.brief.pendingConfirmations[0].ingredient).toBe('花生')
    expect(unconfirmed.facts).toEqual([])

    const confirmed = compile({
      events: [
        event('e1', 'restriction_change', '2026-12-01T12:00:00.000Z', {
          memberName: '小满', ingredient: '花生', type: 'allergy', severity: 'strict',
        }),
        event('e2', 'restriction_change', '2026-12-02T12:00:00.000Z', {
          memberName: '小满', ingredient: '花生', type: 'allergy', severity: 'strict', confirmedByUser: true,
        }),
      ],
    })
    expect(confirmed.brief.hardConstraints).toHaveLength(1)
    expect(confirmed.brief.hardConstraints[0]).toMatchObject({
      memberName: '小满', ingredient: '花生', predicate: 'allergy', severity: 'strict', source: 'confirmed_fact',
    })
    expect(confirmed.brief.pendingConfirmations).toEqual([])

    // 已确认的硬约束不能被后来一条模型推测降级。
    const notDowngraded = compile({
      events: [
        event('e1', 'restriction_change', '2026-12-01T12:00:00.000Z', {
          memberName: '小满', ingredient: '花生', type: 'allergy', confirmedByUser: true,
        }),
        event('e2', 'restriction_change', '2026-12-02T12:00:00.000Z', {
          memberName: '小满', ingredient: '花生', type: 'allergy',
        }),
      ],
    })
    expect(notDowngraded.brief.hardConstraints).toHaveLength(1)
    expect(notDowngraded.brief.pendingConfirmations).toEqual([])
  })

  it('用户确认取消后，硬约束和旧事实一起失效', () => {
    const result = compile({
      events: [
        event('e1', 'restriction_change', '2026-12-01T12:00:00.000Z', {
          memberName: '小满', ingredient: '花生', type: 'allergy', confirmedByUser: true,
        }),
        event('e2', 'restriction_change', '2026-12-02T12:00:00.000Z', {
          memberName: '小满', ingredient: '花生', type: 'allergy', confirmedByUser: true, retracted: true,
        }),
      ],
    })
    expect(result.brief.hardConstraints).toEqual([])
    expect(result.brief.pendingConfirmations).toEqual([])
    expect(result.facts).toHaveLength(1)
    expect(result.facts[0].status).toBe('retracted')
  })

  it('家庭档案里的过敏始终是硬约束，不会被软偏好或预算裁剪', () => {
    const events = Array.from({length: 100}, (_, index) => event(
      `e${index}`,
      'swap',
      `2026-12-0${(index % 5) + 1}T12:00:00.000Z`,
      {removedRecipeId: `r${index}`, removedTitle: `不喜欢的菜${index}`},
    ))
    const result = compile({
      events,
      profile: {
        defaultServings: 4,
        restrictions: [{memberName: '小满', ingredient: '花生', type: 'allergy', severity: 'strict'}],
      },
      tokenBudget: 300,
    })
    expect(result.brief.hardConstraints).toHaveLength(1)
    expect(result.brief.hardConstraints[0].ingredient).toBe('花生')
    expect(result.brief.truncated).toBe(true)
    expect(result.brief.omitted.softPreferences).toBeGreaterThan(0)
    expect(renderMemoryBrief(result.brief)).toContain('另有')
    expect(result.brief.tokenEstimate).toBeLessThanOrEqual(300)
    expect(result.brief.tokenEstimate).toBe(estimateTokens(renderMemoryBrief(result.brief)))
    expect(result.brief.softPreferences.length).toBeLessThan(100)
  })

  it('预算极小时硬约束仍然保留，并明确标记超预算', () => {
    const result = compile({
      profile: {
        restrictions: [{
          memberName: '一位名字特别特别长的家庭成员',
          ingredient: '一种名字特别特别长的过敏食材',
          type: 'allergy',
          severity: 'strict',
        }],
      },
      tokenBudget: 50,
    })
    expect(result.brief.hardConstraints).toHaveLength(1)
    expect(result.brief.overBudget).toBe(true)
  })

  it('过滤过期和已撤回的事实，但保留审计记录', () => {
    const facts: FamilyFactInput[] = [
      {
        spaceId: SPACE, subject: 'family', predicate: 'likes', object: '苦瓜',
        confidence: 0.8, lastSeenAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-02-01T00:00:00.000Z',
      },
      {
        spaceId: SPACE, subject: 'family', predicate: 'dislikes', object: '香菜',
        confidence: 0.9, lastSeenAt: '2026-12-01T00:00:00.000Z', status: 'retracted',
      },
      {
        spaceId: SPACE, subject: 'family', predicate: 'likes', object: '番茄',
        confidence: 0.7, lastSeenAt: '2026-12-01T00:00:00.000Z',
      },
    ]
    const result = compile({facts})
    expect(result.facts).toHaveLength(3)
    expect(result.brief.softPreferences.map(item => item.object)).toEqual(['番茄'])
  })

  it('最近做过与剩菜只保留窗口内、按时间倒序且去重', () => {
    const result = compile({
      events: [
        event('e1', 'cook', '2026-12-07T12:00:00.000Z', {recipeId: 'fish', recipeTitle: '清蒸鲈鱼'}),
        event('e2', 'cook', '2026-11-01T12:00:00.000Z', {recipeId: 'old', recipeTitle: '旧菜'}),
        event('e3', 'cook', '2026-12-07T18:00:00.000Z', {recipeId: 'fish', recipeTitle: '清蒸鲈鱼'}),
        event('e4', 'leftover', '2026-12-06T12:00:00.000Z', {recipeId: 'soup', recipeTitle: '排骨汤'}),
      ],
      recentDays: 14,
    })
    expect(result.brief.recent.cooked).toHaveLength(1)
    expect(result.brief.recent.cooked[0]).toMatchObject({recipeId: 'fish', title: '清蒸鲈鱼'})
    expect(result.brief.recent.leftovers).toHaveLength(1)
    expect(result.brief.recent.leftovers[0].recipeId).toBe('soup')
  })

  it('同一批事件无论输入顺序如何，编译结果一致', () => {
    const events = [
      event('e1', 'swap', '2026-12-01T12:00:00.000Z', {removedRecipeId: 'a', removedTitle: '苦瓜'}),
      event('e2', 'rating', '2026-12-02T12:00:00.000Z', {recipeId: 'b', recipeTitle: '番茄', score: 5}),
      event('e3', 'cook', '2026-12-03T12:00:00.000Z', {recipeId: 'b', recipeTitle: '番茄'}),
    ]
    const first = compile({events})
    const second = compile({events: [...events].reverse()})
    expect(JSON.stringify(first.brief)).toBe(JSON.stringify(second.brief))
    expect(first.facts.map(fact => fact.id)).toEqual(second.facts.map(fact => fact.id))
  })

  it('忽略无效事件，非法 now 直接报错', () => {
    const result = compile({
      events: [
        event('ok', 'cook', '2026-12-01T12:00:00.000Z', {recipeId: 'a'}),
        event('bad-date', 'cook', 'not-a-date', {recipeId: 'b'}),
        {...event('other-space', 'cook', '2026-12-01T12:00:00.000Z', {recipeId: 'c'}), spaceId: 'other'},
      ],
    })
    expect(result.brief.trace[0]).toBe('events:3 valid:1 ignored:2')
    expect(result.brief.recent.cooked.map(item => item.recipeId)).toEqual(['a'])
    expect(() => compile({now: 'not-a-date'})).toThrow('now')
  })

  it('库存合并家庭常备与显式数量，临期优先展示', () => {
    const result = compile({
      profile: {pantry: ['番茄']},
      pantry: [
        {name: '鸡蛋', quantity: 6, unit: '个', confidence: 0.9, expiresAt: '2026-12-10T12:00:00.000Z'},
        {name: '番茄', quantity: 2, unit: '个', confidence: 0.95},
        {name: '牛奶', quantity: 1, unit: '盒', status: 'consumed'},
      ],
    })
    expect(result.brief.pantry).toHaveLength(2)
    expect(result.brief.pantry[0]).toMatchObject({name: '鸡蛋', quantity: 6, unit: '个', expiringSoon: true})
    expect(result.brief.pantry[1]).toMatchObject({name: '番茄', quantity: 2, unit: '个', confidence: 0.95})
  })

  it('档案与确认事实重复时去重，过敏优先于忌口', () => {
    const result = compile({
      profile: {restrictions: [{memberName: '小满', ingredient: '花生', type: 'allergy', severity: 'mild'}]},
      events: [
        event('e1', 'restriction_change', '2026-12-01T12:00:00.000Z', {
          memberName: '小满', ingredient: '花生', type: 'avoid', severity: 'strict', confirmedByUser: true,
        }),
      ],
    })
    expect(result.brief.hardConstraints).toHaveLength(1)
    expect(result.brief.hardConstraints[0]).toMatchObject({
      ingredient: '花生', predicate: 'allergy', severity: 'strict', source: 'profile',
    })
  })

  it('软偏好冲突按时间取最新，同一时间保守选择不喜欢', () => {
    const result = compile({
      facts: [
        {spaceId: SPACE, subject: 'family', predicate: 'likes', object: '苦瓜', confidence: 0.9, lastSeenAt: '2026-12-01T00:00:00.000Z'},
        {spaceId: SPACE, subject: 'family', predicate: 'dislikes', object: '苦瓜', confidence: 0.5, lastSeenAt: '2026-12-05T00:00:00.000Z'},
      ],
    })
    expect(result.brief.softPreferences).toHaveLength(1)
    expect(result.brief.softPreferences[0].predicate).toBe('dislikes')
    expect(result.brief.trace.some(line => line.startsWith('conflict:苦瓜'))).toBe(true)

    const tie = compile({
      facts: [
        {spaceId: SPACE, subject: 'family', predicate: 'likes', object: '香菜', confidence: 0.9, lastSeenAt: '2026-12-05T00:00:00.000Z'},
        {spaceId: SPACE, subject: 'family', predicate: 'dislikes', object: '香菜', confidence: 0.5, lastSeenAt: '2026-12-05T00:00:00.000Z'},
      ],
    })
    expect(tie.brief.softPreferences[0].predicate).toBe('dislikes')
  })

  it('事实 key 和 id 对空格/大小写归一化，MemoryCompiler 支持默认预算', () => {
    expect(memoryFactKey({spaceId: SPACE, subject: 'family', predicate: 'likes', object: ' 番茄 炒蛋 '}))
      .toBe(memoryFactKey({spaceId: SPACE, subject: 'family', predicate: 'likes', object: '番茄炒蛋'}))
    expect(stableFactId(SPACE, 'family', 'likes', ' 番茄 炒蛋 '))
      .toBe(stableFactId(SPACE, 'family', 'likes', '番茄炒蛋'))

    const compiler = new MemoryCompiler({tokenBudget: 300, recentDays: 7})
    const result = compiler.compile({spaceId: SPACE, events: [], now: NOW})
    expect(result.brief.tokenBudget).toBe(300)
    expect(result.brief.recent.windowDays).toBe(7)
  })
})
