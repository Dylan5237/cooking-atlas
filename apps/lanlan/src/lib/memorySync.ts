import type { Meal, Memory, State } from '../../contract'

export type MemorySnapshot = {
  rating: number | null
  again: boolean
  note: string
  photo: string | null
}

/** none=开始编辑时本人该菜无记录；record=有原记录快照；unknown=旧草稿缺基线，必须保守。 */
export type MemoryBaseline =
  | { kind: 'none' }
  | { kind: 'record'; snapshot: MemorySnapshot }
  | { kind: 'unknown' }

export type MemoryIdentity = {
  restaurantId: string
  memberId: string
}

export type MemoryConflictDecision =
  | { kind: 'resubmit'; version: number }
  | {
      kind: 'prompt'
      reason:
        | 'readback-missing'
        | 'identity-changed'
        | 'meal-missing'
        | 'meal-not-completed'
        | 'dish-missing'
        | 'baseline-unknown'
        | 'own-memory-changed'
        | 'retry-limit'
        | 'invalid-version'
    }

export const MAX_MEMORY_CONFLICT_RETRIES = 1

/** 只自动处理明确的服务端版本冲突；其他 409（状态/请求编号等）不重试。 */
export function isExplicitMemoryVersionConflict(error: { status: number; code: string }): boolean {
  return (
    error.status === 409 &&
    (error.code === 'VERSION_CONFLICT' || error.code === 'REVISION_CONFLICT')
  )
}

export function snapshotMemory(memory: Memory): MemorySnapshot {
  return {
    rating: memory.rating,
    again: memory.again,
    note: memory.note,
    photo: memory.photo,
  }
}

function sameSnapshot(a: MemorySnapshot, b: MemorySnapshot): boolean {
  return (
    a.rating === b.rating &&
    a.again === b.again &&
    a.note === b.note &&
    a.photo === b.photo
  )
}

function findOwnMemory(meal: Meal, memberId: string, dishId: string): Memory | undefined {
  return meal.memories.find(m => m.by === memberId && m.dishId === dishId)
}

export function captureMemoryBaseline(
  meal: Meal | null | undefined,
  memberId: string,
  dishId: string,
): MemoryBaseline {
  if (!meal) return { kind: 'unknown' }
  const mine = findOwnMemory(meal, memberId, dishId)
  return mine ? { kind: 'record', snapshot: snapshotMemory(mine) } : { kind: 'none' }
}

function parseMemorySnapshot(raw: unknown): MemorySnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const ratingValid =
    obj.rating === null ||
    (typeof obj.rating === 'number' && Number.isInteger(obj.rating) && obj.rating >= 1 && obj.rating <= 5)
  const againValid = typeof obj.again === 'boolean'
  const noteValid = typeof obj.note === 'string'
  const photoValid = obj.photo === null || typeof obj.photo === 'string'
  if (!ratingValid || !againValid || !noteValid || !photoValid) return null
  return {
    rating: obj.rating as number | null,
    again: obj.again as boolean,
    note: obj.note as string,
    photo: obj.photo as string | null,
  }
}

/** 旧草稿没有 baseline 字段或字段损坏时一律视为基线未知，不猜测为无记录。 */
export function parseMemoryBaseline(raw: unknown): MemoryBaseline {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { kind: 'unknown' }
  const obj = raw as Record<string, unknown>
  if (obj.kind === 'none') return { kind: 'none' }
  if (obj.kind === 'record') {
    const snapshot = parseMemorySnapshot(obj.snapshot)
    if (snapshot) return { kind: 'record', snapshot }
  }
  return { kind: 'unknown' }
}

export function isSameMemoryIdentity(state: State | null | undefined, identity: MemoryIdentity): boolean {
  return Boolean(
    state &&
      state.id === identity.restaurantId &&
      state.me.id === identity.memberId,
  )
}

function mealOf(state: State, mealId: string): Meal | undefined {
  return state.meals.find(m => m.id === mealId)
}

function mealContainsDish(meal: Meal, dishId: string): boolean {
  return meal.dishIds.includes(dishId) || meal.snapshots.some(item => item.id === dishId)
}

export function isMemoryBaselineIntact(
  baseline: MemoryBaseline,
  latestState: State | null | undefined,
  identity: MemoryIdentity,
  mealId: string,
  dishId: string,
): boolean {
  if (!latestState || !isSameMemoryIdentity(latestState, identity)) return false
  const meal = mealOf(latestState, mealId)
  if (!meal) return false
  const mine = findOwnMemory(meal, identity.memberId, dishId)
  if (baseline.kind === 'none') return !mine
  if (baseline.kind === 'record') {
    return Boolean(mine && sameSnapshot(baseline.snapshot, snapshotMemory(mine)))
  }
  return false
}

/**
 * 冲突回读后决定是否值得自动补交一次：只有明确版本冲突、身份/餐厅/餐单/菜品均未变、
 * 且本人该菜原记录仍与编辑起点基线一致才允许；其他成员或别的菜变化不阻拦。
 */
export function decideMemoryConflictResubmit(params: {
  base: MemoryIdentity & { mealId: string; dishId: string; baseline: MemoryBaseline }
  latestState: State | null | undefined
  retriesUsed: number
  maxRetries?: number
}): MemoryConflictDecision {
  const { base, latestState } = params
  const maxRetries = params.maxRetries ?? MAX_MEMORY_CONFLICT_RETRIES
  if (!latestState) return { kind: 'prompt', reason: 'readback-missing' }
  if (!isSameMemoryIdentity(latestState, base)) {
    return { kind: 'prompt', reason: 'identity-changed' }
  }
  const meal = mealOf(latestState, base.mealId)
  if (!meal) return { kind: 'prompt', reason: 'meal-missing' }
  if (meal.status !== 'completed') return { kind: 'prompt', reason: 'meal-not-completed' }
  if (!mealContainsDish(meal, base.dishId)) return { kind: 'prompt', reason: 'dish-missing' }
  if (base.baseline.kind === 'unknown') {
    return { kind: 'prompt', reason: 'baseline-unknown' }
  }
  if (!isMemoryBaselineIntact(base.baseline, latestState, base, base.mealId, base.dishId)) {
    return { kind: 'prompt', reason: 'own-memory-changed' }
  }
  if (params.retriesUsed >= maxRetries) return { kind: 'prompt', reason: 'retry-limit' }
  if (!Number.isInteger(meal.version) || meal.version < 1) {
    return { kind: 'prompt', reason: 'invalid-version' }
  }
  return { kind: 'resubmit', version: meal.version }
}

/**
 * 本人保存成功后是否可把另一道菜草稿的旧 baseVersion 推进到 nextVersion。
 * 仅当草稿基线仍是权威最新状态里本人该菜的原记录时才推进，否则保留旧版本号，让后续保存走冲突提示。
 */
export function resolveAdvancedBaseVersionAfterSave(params: {
  draftBaseVersion: number
  draftBaseline: MemoryBaseline
  mealId: string
  dishId: string
  sentVersion: number
  nextVersion: number
  latestState: State | null | undefined
  identity: MemoryIdentity
}): number {
  const {
    draftBaseVersion,
    draftBaseline,
    mealId,
    dishId,
    sentVersion,
    nextVersion,
    latestState,
    identity,
  } = params
  if (draftBaseVersion !== sentVersion) return draftBaseVersion
  if (!latestState || !isSameMemoryIdentity(latestState, identity)) return draftBaseVersion
  if (!Number.isInteger(nextVersion) || nextVersion < 1) return draftBaseVersion
  const latestMeal = mealOf(latestState, mealId)
  if (!latestMeal || latestMeal.version !== nextVersion) return draftBaseVersion
  if (!isMemoryBaselineIntact(draftBaseline, latestState, identity, mealId, dishId)) {
    return draftBaseVersion
  }
  return nextVersion
}
