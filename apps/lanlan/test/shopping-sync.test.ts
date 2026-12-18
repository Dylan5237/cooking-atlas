import { describe, expect, test } from 'vitest'
import type { Meal, ShoppingItem, State } from '../contract'
import {
  checkUndoBeforeSend,
  decideShopConflict,
  isExplicitShopVersionConflict,
  runShopStatusChange,
  snapshotShoppingItem,
  type ShopCommand,
  type ShopMutationOutcome,
  type ShopStatusRequest,
  type ShopUndoGuard,
} from '../src/lib/shoppingSync'

function item(overrides: Partial<ShoppingItem> = {}): ShoppingItem {
  return {
    id: 'item-1',
    name: '空心菜',
    displayQuantity: '2把',
    status: 'needed',
    dishIds: ['dish-1'],
    ...overrides,
  }
}

function meal(overrides: Partial<Meal> = {}): Meal {
  return {
    id: 'meal-1',
    date: '2026-12-16',
    slot: 'dinner',
    by: 'm2',
    note: '',
    requestedIds: [],
    dishIds: ['dish-1'],
    reply: '',
    status: 'confirmed',
    version: 4,
    createdAt: '',
    updatedAt: '',
    completedAt: null,
    snapshots: [],
    shopping: [item()],
    memories: [],
    ...overrides,
  }
}

function state(meals: Meal[] = [meal()], overrides: Partial<State> = {}): State {
  return {
    id: 'rest-1',
    name: '兰兰餐厅',
    hours: '',
    pantry: [],
    members: [],
    dishes: [],
    meals,
    wishes: [],
    favorites: {},
    me: { id: 'm1', role: 'chef', name: '森几', avatar: null },
    revision: 10,
    invite: null,
    ai: { text: false, vision: false },
    ...overrides,
  }
}

function baseSnapshot() {
  return {
    restaurantId: 'rest-1',
    memberId: 'm1',
    mealId: 'meal-1',
    item: snapshotShoppingItem(item()),
  }
}

describe('采购版本冲突决策', () => {
  test('只把 409 的 VERSION_CONFLICT / REVISION_CONFLICT 视为可回读的版本冲突', () => {
    expect(isExplicitShopVersionConflict({ status: 409, code: 'VERSION_CONFLICT' })).toBe(true)
    expect(isExplicitShopVersionConflict({ status: 409, code: 'REVISION_CONFLICT' })).toBe(true)
    expect(isExplicitShopVersionConflict({ status: 409, code: 'INVALID_STATE' })).toBe(false)
    expect(isExplicitShopVersionConflict({ status: 409, code: 'REQUEST_CONFLICT' })).toBe(false)
    expect(isExplicitShopVersionConflict({ status: 409, code: 'CONFLICT' })).toBe(false)
    expect(isExplicitShopVersionConflict({ status: 0, code: 'TIMEOUT' })).toBe(false)
    expect(isExplicitShopVersionConflict({ status: 500, code: 'INTERNAL_ERROR' })).toBe(false)
  })

  test('另一端改了别的食材、目标食材未变时允许用最新版本重试', () => {
    const latest = state([
      meal({
        version: 5,
        shopping: [item(), item({ id: 'item-2', name: '大蒜', status: 'purchased' })],
      }),
    ])
    expect(
      decideShopConflict({
        base: baseSnapshot(),
        nextStatus: 'purchased',
        latestState: latest,
        retriesUsed: 0,
      }),
    ).toEqual({ kind: 'retry' })
  })

  test('目标已到达时当作已同步，不再写；同项被标成其他状态时阻断且不覆盖', () => {
    const reached = state([meal({ version: 5, shopping: [item({ status: 'purchased' })] })])
    expect(
      decideShopConflict({
        base: baseSnapshot(),
        nextStatus: 'purchased',
        latestState: reached,
        retriesUsed: 0,
      }),
    ).toEqual({ kind: 'already-synced' })

    const diverged = state([meal({ version: 5, shopping: [item({ status: 'have' })] })])
    const decision = decideShopConflict({
      base: baseSnapshot(),
      nextStatus: 'purchased',
      latestState: diverged,
      retriesUsed: 0,
    })
    expect(decision.kind).toBe('blocked')
    if (decision.kind !== 'blocked') throw new Error('expected blocked')
    expect(decision.message).toContain('空心菜')
    expect(decision.message).toContain('未保存')
    expect(decision.message).toContain('清单已先更新')
    expect(decision.message).toContain('本顿家有')
    expect(decision.message).toContain('请核对')
  })

  test('即使展示文案相同，也不替原始用量或备注已变化的条目自动勾选', () => {
    const before = item({ displayQuantity: '约110克', quantity: 102, unit: '克', uncertain: false })
    const base = { ...baseSnapshot(), item: snapshotShoppingItem(before) }
    for (const change of [{ quantity: 108 }, { note: '买嫩叶' }, { unit: 'g' }, { uncertain: true }, { unknownCount: 2 }]) {
      const latestState = state([meal({ version: 5, shopping: [{ ...before, ...change }] })])
      const decision = decideShopConflict({ base, nextStatus: 'purchased', latestState, retriesUsed: 0 })
      expect(decision).toMatchObject({ kind: 'blocked', message: expect.stringContaining('请核对') })
    }
  })

  test('用量、来源、名称改变、物品消失、餐单结束、回读缺失或身份不符都不自动重试', () => {
    const cases: Array<{ latestState: State | null; fragment: string }> = [
      {
        latestState: state([
          meal({ version: 5, shopping: [item({ displayQuantity: '3把 · 用量增加，待核对' })] }),
        ]),
        fragment: '用量',
      },
      {
        latestState: state([meal({ version: 5, shopping: [item({ dishIds: ['dish-2'] })] })]),
        fragment: '来源',
      },
      {
        latestState: state([meal({ version: 5, shopping: [item({ name: '小白菜' })] })]),
        fragment: '名称',
      },
      { latestState: state([meal({ version: 5, shopping: [] })]), fragment: '不在采购清单' },
      {
        latestState: state([meal({ version: 5, status: 'completed' })]),
        fragment: '餐单已结束',
      },
      { latestState: null, fragment: '无法确认最新采购清单' },
      {
        latestState: state([meal({ version: 5 })], { id: 'rest-2' }),
        fragment: '无法确认最新采购清单',
      },
      {
        latestState: state([meal({ version: 5 })], {
          me: { id: 'm2', role: 'taster', name: '晓兰', avatar: null },
        }),
        fragment: '无法确认最新采购清单',
      },
    ]
    for (const entry of cases) {
      const decision = decideShopConflict({
        base: baseSnapshot(),
        nextStatus: 'purchased',
        latestState: entry.latestState,
        retriesUsed: 0,
      })
      expect(decision.kind, entry.fragment).toBe('blocked')
      if (decision.kind !== 'blocked') continue
      expect(decision.message).toContain('空心菜')
      expect(decision.message).toContain(entry.fragment)
    }
  })

  test('重试次数用尽后阻断并说明需核对', () => {
    const latest = state([meal({ version: 5 })])
    const decision = decideShopConflict({
      base: baseSnapshot(),
      nextStatus: 'purchased',
      latestState: latest,
      retriesUsed: 1,
      maxRetries: 1,
    })
    expect(decision.kind).toBe('blocked')
    if (decision.kind !== 'blocked') throw new Error('expected blocked')
    expect(decision.message).toContain('空心菜')
    expect(decision.message).toContain('请稍后核对')
  })
})

describe('本机撤销过期保护', () => {
  const guard: ShopUndoGuard = {
    expectedCurrentStatus: 'purchased',
    targetStatus: 'needed',
    itemSnapshot: snapshotShoppingItem(item({ status: 'purchased' })),
  }

  test('目标项仍保持本机标成的状态且内容未变时允许撤销', () => {
    const current = state([meal({ version: 5, shopping: [item({ status: 'purchased' })] })])
    expect(checkUndoBeforeSend(current, 'meal-1', guard)).toEqual({ kind: 'send' })
  })

  test('目标已是待买时视为已达成，不重复写', () => {
    const current = state([meal({ version: 5, shopping: [item({ status: 'needed' })] })])
    expect(checkUndoBeforeSend(current, 'meal-1', guard)).toEqual({ kind: 'already-synced' })
  })

  test('状态被另一端改动、用量/来源变化、物品消失或餐单结束时撤销过期', () => {
    const cases: Array<{ state: State; fragment: string }> = [
      {
        state: state([meal({ version: 5, shopping: [item({ status: 'have' })] })]),
        fragment: '本顿家有',
      },
      {
        state: state([
          meal({ version: 5, shopping: [item({ status: 'purchased', displayQuantity: '3把' })] }),
        ]),
        fragment: '用量',
      },
      {
        state: state([
          meal({
            version: 5,
            shopping: [item({ status: 'purchased', dishIds: ['dish-2'] })],
          }),
        ]),
        fragment: '来源',
      },
      {
        state: state([meal({ version: 5, shopping: [] })]),
        fragment: '不在采购清单',
      },
      {
        state: state([meal({ version: 5, status: 'completed', shopping: [item({ status: 'purchased' })] })]),
        fragment: '餐单已结束',
      },
    ]
    for (const entry of cases) {
      const result = checkUndoBeforeSend(entry.state, 'meal-1', guard)
      expect(result.kind, entry.fragment).toBe('blocked')
      if (result.kind !== 'blocked') continue
      expect(result.message).toContain('空心菜')
      expect(result.message).toContain('撤销未执行')
      expect(result.message).toContain(entry.fragment)
    }
  })
})

describe('采购状态执行循环', () => {
  const request: ShopStatusRequest = {
    mealId: 'meal-1',
    itemId: 'item-1',
    itemName: '空心菜',
    nextStatus: 'purchased',
  }

  test('明确版本冲突且目标项未变：用最新版本自动重试一次并成功', async () => {
    const initial = state([meal({ version: 4 })])
    const readback = state([meal({ version: 5 })], { revision: 11 })
    const final = state([meal({ version: 6, shopping: [item({ status: 'purchased' })] })], {
      revision: 12,
    })
    const sent: ShopCommand[] = []
    const outcomes: ShopMutationOutcome[] = [
      {
        ok: false,
        conflict: true,
        error: { status: 409, code: 'VERSION_CONFLICT', message: '数据已变动，请刷新后重试' },
        latestState: readback,
      },
      { ok: true, state: final },
    ]
    const result = await runShopStatusChange(
      request,
      () => initial,
      async command => {
        sent.push(command)
        return outcomes.shift()!
      },
    )
    expect(sent.map(command => command.version)).toEqual([4, 5])
    expect(sent.every(command => command.itemId === 'item-1' && command.status === 'purchased')).toBe(true)
    expect(result.kind).toBe('applied')
    if (result.kind !== 'applied') throw new Error('expected applied')
    expect(result.prevStatus).toBe('needed')
    expect(result.itemSnapshot.status).toBe('purchased')
  })

  test('冲突回读目标已到达：不发送第二次写请求', async () => {
    const initial = state([meal({ version: 4 })])
    const readback = state([meal({ version: 5, shopping: [item({ status: 'purchased' })] })], {
      revision: 11,
    })
    let calls = 0
    const result = await runShopStatusChange(
      request,
      () => initial,
      async () => {
        calls += 1
        return {
          ok: false,
          conflict: true,
          error: { status: 409, code: 'REVISION_CONFLICT', message: '数据已更新' },
          latestState: readback,
        }
      },
    )
    expect(calls).toBe(1)
    expect(result.kind).toBe('already-synced')
    if (result.kind !== 'already-synced') throw new Error('expected already-synced')
    expect(result.state).toBe(readback)
  })

  test('同项分歧与改量：只发送一次并返回具体未保存文案', async () => {
    for (const [readbackItem, fragment] of [
      [item({ status: 'have' }), '本顿家有'],
      [item({ displayQuantity: '3把 · 用量增加，待核对' }), '用量'],
    ] as const) {
      const initial = state([meal({ version: 4 })])
      const readback = state([meal({ version: 5, shopping: [readbackItem] })], { revision: 11 })
      let calls = 0
      const result = await runShopStatusChange(
        request,
        () => initial,
        async () => {
          calls += 1
          return {
            ok: false,
            conflict: true,
            error: { status: 409, code: 'VERSION_CONFLICT', message: '数据已变动' },
            latestState: readback,
          }
        },
      )
      expect(calls).toBe(1)
      expect(result.kind).toBe('blocked')
      if (result.kind !== 'blocked') throw new Error('expected blocked')
      expect(result.message).toContain('空心菜')
      expect(result.message).toContain('未保存')
      expect(result.message).toContain(fragment)
    }
  })

  test('重试后仍冲突：有界停止并提示核对', async () => {
    const initial = state([meal({ version: 4 })])
    const readback = state([meal({ version: 5 })], { revision: 11 })
    const versions: number[] = []
    const result = await runShopStatusChange(
      request,
      () => initial,
      async command => {
        versions.push(command.version)
        return {
          ok: false,
          conflict: true,
          error: { status: 409, code: 'VERSION_CONFLICT', message: '数据已变动' },
          latestState: readback,
        }
      },
      1,
    )
    expect(versions).toEqual([4, 5])
    expect(result.kind).toBe('blocked')
    if (result.kind !== 'blocked') throw new Error('expected blocked')
    expect(result.message).toContain('仍在同时更新')
  })

  test('非版本 409 不自动重试；回读缺失不重发', async () => {
    const initial = state([meal({ version: 4 })])
    const completed = state([meal({ version: 5, status: 'completed' })], { revision: 11 })
    let calls = 0
    const invalidState = await runShopStatusChange(
      request,
      () => initial,
      async () => {
        calls += 1
        return {
          ok: false,
          conflict: true,
          error: { status: 409, code: 'INVALID_STATE', message: '只有已确认且未完成的餐可以操作采购' },
          latestState: completed,
        }
      },
    )
    expect(calls).toBe(1)
    expect(invalidState.kind).toBe('blocked')
    if (invalidState.kind === 'blocked') expect(invalidState.message).toContain('餐单已结束')

    calls = 0
    const missingReadback = await runShopStatusChange(
      request,
      () => initial,
      async () => {
        calls += 1
        return {
          ok: false,
          conflict: true,
          error: { status: 409, code: 'VERSION_CONFLICT', message: '数据已变动' },
        }
      },
    )
    expect(calls).toBe(1)
    expect(missingReadback.kind).toBe('blocked')
    if (missingReadback.kind === 'blocked') {
      expect(missingReadback.message).toContain('无法确认最新采购清单')
    }
  })

  test('网络超时/结果不明绝不重发，返回未确认提示', async () => {
    const initial = state([meal({ version: 4 })])
    let calls = 0
    const result = await runShopStatusChange(
      request,
      () => initial,
      async () => {
        calls += 1
        return {
          ok: false,
          error: { status: 0, code: 'TIMEOUT', message: '请求超时，请检查网络后重试' },
        }
      },
    )
    expect(calls).toBe(1)
    expect(result.kind).toBe('failed')
    if (result.kind !== 'failed') throw new Error('expected failed')
    expect(result.unknownResult).toBe(true)
    expect(result.message).toContain('空心菜')
    expect(result.message).toContain('未确认')
    expect(result.message).toContain('未自动重试')
  })

  test('排队期间目标项已被轮询改成其他状态或改量：发送前阻断，不覆盖', async () => {
    const expectedItem = snapshotShoppingItem(item())
    for (const [currentItem, fragment] of [
      [item({ status: 'have' }), '本顿家有'],
      [item({ displayQuantity: '3把 · 用量增加，待核对' }), '用量'],
    ] as const) {
      const current = state([meal({ version: 5, shopping: [currentItem] })])
      let calls = 0
      const result = await runShopStatusChange(
        { ...request, expectedItem },
        () => current,
        async () => {
          calls += 1
          throw new Error('不应发送请求')
        },
      )
      expect(calls).toBe(0)
      expect(result.kind).toBe('blocked')
      if (result.kind !== 'blocked') continue
      expect(result.message).toContain('空心菜')
      expect(result.message).toContain('未保存')
      expect(result.message).toContain(fragment)
    }
  })

  test('排队期间只有版本被别的操作推进：目标项未变时仍用最新版本发送', async () => {
    const expectedItem = snapshotShoppingItem(item())
    const latestState = state([meal({ version: 5 })], { revision: 11 })
    const final = state([meal({ version: 6, shopping: [item({ status: 'purchased' })] })], {
      revision: 12,
    })
    const versions: number[] = []
    const result = await runShopStatusChange(
      { ...request, expectedItem },
      () => latestState,
      async command => {
        versions.push(command.version)
        return { ok: true, state: final }
      },
    )
    expect(versions).toEqual([5])
    expect(result.kind).toBe('applied')
  })

  test('执行前目标已到达直接视为已同步，过期撤销不发请求', async () => {
    const already = state([meal({ version: 5, shopping: [item({ status: 'purchased' })] })])
    let calls = 0
    const result = await runShopStatusChange(
      request,
      () => already,
      async () => {
        calls += 1
        throw new Error('不应发送请求')
      },
    )
    expect(calls).toBe(0)
    expect(result.kind).toBe('already-synced')

    const stale = state([meal({ version: 5, shopping: [item({ status: 'have' })] })])
    const undoRequest: ShopStatusRequest = {
      mealId: 'meal-1',
      itemId: 'item-1',
      itemName: '空心菜',
      nextStatus: 'needed',
      undoGuard: {
        expectedCurrentStatus: 'purchased',
        targetStatus: 'needed',
        itemSnapshot: snapshotShoppingItem(item({ status: 'purchased' })),
      },
    }
    const undoResult = await runShopStatusChange(
      undoRequest,
      () => stale,
      async () => {
        calls += 1
        throw new Error('不应发送请求')
      },
    )
    expect(calls).toBe(0)
    expect(undoResult.kind).toBe('blocked')
    if (undoResult.kind === 'blocked') {
      expect(undoResult.message).toContain('撤销未执行')
      expect(undoResult.message).toContain('本顿家有')
    }
  })
})
