import { describe, expect, test } from 'vitest'
import type { Meal, Memory, State } from '../contract'
import {
  captureMemoryBaseline,
  decideMemoryConflictResubmit,
  isExplicitMemoryVersionConflict,
  parseMemoryBaseline,
  resolveAdvancedBaseVersionAfterSave,
  type MemoryBaseline,
} from '../src/lib/memorySync'

const chef = { id: 'chef', role: 'chef' as const, name: '森几', avatar: null }
const taster = { id: 'taster', role: 'taster' as const, name: '晓兰', avatar: null }

function memory(overrides: Partial<Memory> & Pick<Memory, 'by' | 'dishId'>): Memory {
  return {
    note: '',
    rating: null,
    again: false,
    photo: null,
    updatedAt: '2026-12-16T13:00:00Z',
    ...overrides,
  }
}

function meal(overrides: Partial<Meal> = {}): Meal {
  return {
    id: 'dinner',
    date: '2026-12-16',
    slot: 'dinner',
    by: 'taster',
    note: '',
    reply: '',
    status: 'completed',
    version: 6,
    requestedIds: ['soup'],
    dishIds: ['soup', 'rice'],
    snapshots: [
      { id: 'soup', title: '排骨汤', photo: null },
      { id: 'rice', title: '米饭', photo: null },
    ],
    shopping: [],
    memories: [],
    createdAt: '',
    updatedAt: '',
    completedAt: '2026-12-16T12:00:00Z',
    ...overrides,
  }
}

function state(mealOverrides: Partial<Meal> = {}, overrides: Partial<State> = {}): State {
  return {
    id: 'home',
    me: chef,
    name: '兰兰餐厅',
    hours: '',
    members: [chef, taster],
    pantry: [],
    dishes: [],
    meals: [meal(mealOverrides)],
    wishes: [],
    favorites: {},
    revision: 13,
    invite: null,
    ai: { text: false, vision: false },
    ...overrides,
  }
}

const identity = { restaurantId: 'home', memberId: 'chef' }

function base(baseline: MemoryBaseline, overrides: { dishId?: string } = {}) {
  return { ...identity, mealId: 'dinner', dishId: overrides.dishId ?? 'soup', baseline }
}

describe('餐后记忆冲突判定', () => {
  test('只把 409 的 VERSION_CONFLICT / REVISION_CONFLICT 视为可自动补交的明确版本冲突', () => {
    expect(isExplicitMemoryVersionConflict({ status: 409, code: 'VERSION_CONFLICT' })).toBe(true)
    expect(isExplicitMemoryVersionConflict({ status: 409, code: 'REVISION_CONFLICT' })).toBe(true)
    expect(isExplicitMemoryVersionConflict({ status: 409, code: 'INVALID_STATE' })).toBe(false)
    expect(isExplicitMemoryVersionConflict({ status: 409, code: 'REQUEST_CONFLICT' })).toBe(false)
    expect(isExplicitMemoryVersionConflict({ status: 409, code: 'CONFLICT' })).toBe(false)
    expect(isExplicitMemoryVersionConflict({ status: 0, code: 'TIMEOUT' })).toBe(false)
    expect(isExplicitMemoryVersionConflict({ status: 500, code: 'REVISION_CONFLICT' })).toBe(false)
  })

  test('无原记录与有原记录基线可区分；旧草稿缺失或损坏基线解析为未知', () => {
    expect(captureMemoryBaseline(meal(), 'chef', 'soup')).toEqual({ kind: 'none' })
    const existing = memory({ by: 'chef', dishId: 'soup', note: '原味', rating: 4, again: true })
    expect(
      captureMemoryBaseline(meal({ memories: [existing] }), 'chef', 'soup'),
    ).toEqual({
      kind: 'record',
      snapshot: { rating: 4, again: true, note: '原味', photo: null },
    })
    expect(parseMemoryBaseline(undefined)).toEqual({ kind: 'unknown' })
    expect(parseMemoryBaseline({ kind: 'record', snapshot: { rating: 9 } })).toEqual({
      kind: 'unknown',
    })
    expect(parseMemoryBaseline({ kind: 'none' })).toEqual({ kind: 'none' })
  })

  test('另一位成员写入同一道菜或别的菜/别的菜变化不挡自动补交', () => {
    const readback = state({
      version: 7,
      memories: [
        memory({ by: 'taster', dishId: 'soup', note: '对方也写了', rating: 5 }),
        memory({ by: 'chef', dishId: 'rice', note: '外端米饭' }),
      ],
    })
    expect(
      decideMemoryConflictResubmit({
        base: base({ kind: 'none' }),
        latestState: readback,
        retriesUsed: 0,
      }),
    ).toEqual({ kind: 'resubmit', version: 7 })
  })

  test('本人同菜原记录变化、无原记录却出现本人记录、基线未知都不自动补交', () => {
    const baselineRecord: MemoryBaseline = {
      kind: 'record',
      snapshot: { rating: 3, again: false, note: '原来', photo: null },
    }
    const changed = state({
      version: 7,
      memories: [memory({ by: 'chef', dishId: 'soup', note: '另一端改过', rating: 2 })],
    })
    expect(
      decideMemoryConflictResubmit({
        base: base(baselineRecord),
        latestState: changed,
        retriesUsed: 0,
      }),
    ).toEqual({ kind: 'prompt', reason: 'own-memory-changed' })

    const createdOwn = state({
      version: 7,
      memories: [memory({ by: 'chef', dishId: 'soup', note: '另一端新建' })],
    })
    expect(
      decideMemoryConflictResubmit({
        base: base({ kind: 'none' }),
        latestState: createdOwn,
        retriesUsed: 0,
      }),
    ).toEqual({ kind: 'prompt', reason: 'own-memory-changed' })

    expect(
      decideMemoryConflictResubmit({
        base: base({ kind: 'unknown' }),
        latestState: state({ version: 7 }),
        retriesUsed: 0,
      }),
    ).toEqual({ kind: 'prompt', reason: 'baseline-unknown' })
  })

  test('回读失败、身份变化、餐单未完成/消失、菜品移出或超过补交上限都转提示', () => {
    const none: MemoryBaseline = { kind: 'none' }
    const cases: Array<{
      latestState: State | null
      reason: string
      retriesUsed?: number
    }> = [
      { latestState: null, reason: 'readback-missing' },
      { latestState: state({}, { id: 'other' }), reason: 'identity-changed' },
      {
        latestState: state({}, { me: taster }),
        reason: 'identity-changed',
      },
      { latestState: state({}, { meals: [] }), reason: 'meal-missing' },
      { latestState: state({ status: 'confirmed' }), reason: 'meal-not-completed' },
      {
        latestState: state({ dishIds: ['rice'], snapshots: [{ id: 'rice', title: '米饭', photo: null }] }),
        reason: 'dish-missing',
      },
      { latestState: state({ version: 7 }), reason: 'retry-limit', retriesUsed: 1 },
    ]
    for (const entry of cases) {
      const decision = decideMemoryConflictResubmit({
        base: base(none),
        latestState: entry.latestState,
        retriesUsed: entry.retriesUsed ?? 0,
      })
      expect(decision, entry.reason).toEqual({ kind: 'prompt', reason: entry.reason })
    }
  })

  test('本人保存成功后，仅在草稿基线仍匹配权威状态时推进其他菜草稿版本', () => {
    const staleRice = state({
      version: 7,
      memories: [memory({ by: 'chef', dishId: 'rice', note: '同账号外端新改' })],
    })
    const unchangedRice = state({
      version: 7,
      memories: [memory({ by: 'chef', dishId: 'rice', note: '原米饭' })],
    })
    const riceBaseline: MemoryBaseline = {
      kind: 'record',
      snapshot: { rating: null, again: false, note: '原米饭', photo: null },
    }
    const params = {
      draftBaseVersion: 6,
      draftBaseline: riceBaseline,
      mealId: 'dinner',
      dishId: 'rice',
      sentVersion: 6,
      nextVersion: 7,
      identity,
    }
    expect(
      resolveAdvancedBaseVersionAfterSave({ ...params, latestState: staleRice }),
    ).toBe(6)
    expect(
      resolveAdvancedBaseVersionAfterSave({ ...params, latestState: unchangedRice }),
    ).toBe(7)
    expect(
      resolveAdvancedBaseVersionAfterSave({
        ...params,
        draftBaseline: { kind: 'unknown' },
        latestState: unchangedRice,
      }),
    ).toBe(6)
    expect(
      resolveAdvancedBaseVersionAfterSave({ ...params, latestState: null }),
    ).toBe(6)
  })
})
