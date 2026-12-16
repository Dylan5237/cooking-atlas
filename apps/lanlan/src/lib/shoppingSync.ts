import type { Command, ShoppingItem, State } from '../../contract'

export type ShoppingStatus = ShoppingItem['status']

export type ShoppingItemSnapshot = Readonly<ShoppingItem>

export type ShopCommand = Extract<Command, { type: 'shop' }>

export type ShopMutationOutcome =
  | { ok: true; state: State }
  | {
      ok: false
      conflict?: boolean
      error: { status: number; code: string; message: string }
      latestState?: State
    }

export type ShopUndoGuard = {
  expectedCurrentStatus: ShoppingStatus
  targetStatus: ShoppingStatus
  itemSnapshot: ShoppingItemSnapshot
}

export type ShopStatusRequest = {
  mealId: string
  itemId: string
  itemName: string
  nextStatus: ShoppingStatus
  /** 点击时看到的食材快照：排队/轮询后若它已变化则阻断，不静默覆盖。 */
  expectedItem?: ShoppingItemSnapshot
  undoGuard?: ShopUndoGuard
}

export type ShopStatusOutcome =
  | { kind: 'applied'; state: State; prevStatus: ShoppingStatus; itemSnapshot: ShoppingItemSnapshot }
  | { kind: 'already-synced'; state: State }
  | { kind: 'blocked'; message: string; state?: State }
  | { kind: 'failed'; message: string; errorMessage: string; unknownResult: boolean; state?: State }

export type ShopConflictDecision =
  | { kind: 'already-synced' }
  | { kind: 'retry' }
  | { kind: 'blocked'; message: string }

/** 只自动处理明确的服务端版本冲突；其他 409（餐单已结束/重复项/请求编号冲突）一律不重试。 */
export function isExplicitShopVersionConflict(error: { status: number; code: string }): boolean {
  return (
    error.status === 409 &&
    (error.code === 'VERSION_CONFLICT' || error.code === 'REVISION_CONFLICT')
  )
}

export function shopStatusLabel(status: ShoppingStatus): string {
  if (status === 'have') return '本顿家有'
  if (status === 'purchased') return '已买'
  return '待买'
}

export function snapshotShoppingItem(item: ShoppingItem): ShoppingItemSnapshot {
  return {
    ...item,
    dishIds: [...item.dishIds],
  }
}

function sameDishIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

function itemDivergenceMessage(
  base: ShoppingItemSnapshot,
  current: ShoppingItemSnapshot,
): string | null {
  const name = base.name
  if (current.status !== base.status) {
    return `「${name}」本次未保存。清单已先更新为「${shopStatusLabel(current.status)}」，请核对后再操作。`
  }
  if (current.name !== base.name) {
    return `「${name}」未保存：当前名称已变化，请核对后再操作。`
  }
  if (current.displayQuantity !== base.displayQuantity) {
    return `「${name}」未保存：当前用量是「${current.displayQuantity}」，请核对后再标记。`
  }
  // 采购显示值向上取整，相同的「约 110 克」可能来自不同的实际用量。
  if (
    current.unit !== base.unit || current.quantity !== base.quantity ||
    current.uncertain !== base.uncertain || current.unknownCount !== base.unknownCount ||
    current.note !== base.note
  ) {
    return `「${name}」未保存：用量或备料说明有变，请核对后再标记。`
  }
  if (!sameDishIds(current.dishIds, base.dishIds)) {
    return `「${name}」未保存：当前来源菜品已变化，请核对后再标记。`
  }
  return null
}

export const MAX_SHOP_CONFLICT_RETRIES = 1

/**
 * 版本冲突并在回读最新状态后决定：目标已到达则不写；目标项未变才允许用最新版本重试一次；
 * 其他任何分歧（状态、用量、来源、名称、物品消失、餐单结束、身份不符）都阻断并给出可持久展示的文案。
 */
export function decideShopConflict(params: {
  base: {
    restaurantId: string
    memberId: string
    mealId: string
    item: ShoppingItemSnapshot
  }
  nextStatus: ShoppingStatus
  latestState: State | null | undefined
  retriesUsed: number
  maxRetries?: number
}): ShopConflictDecision {
  const { base, nextStatus, latestState } = params
  const maxRetries = params.maxRetries ?? MAX_SHOP_CONFLICT_RETRIES
  const name = base.item.name
  if (
    !latestState ||
    latestState.id !== base.restaurantId ||
    latestState.me.id !== base.memberId
  ) {
    return {
      kind: 'blocked',
      message: `「${name}」未保存：暂时无法确认最新采购清单，请核对后再操作。`,
    }
  }
  const latestMeal = latestState.meals.find(m => m.id === base.mealId)
  if (!latestMeal) {
    return { kind: 'blocked', message: `「${name}」未保存：这顿餐单已不存在，请核对。` }
  }
  const latestItem = latestMeal.shopping.find(item => item.id === base.item.id)
  if (latestItem && latestItem.status === nextStatus) {
    return { kind: 'already-synced' }
  }
  if (latestMeal.status !== 'confirmed') {
    return {
      kind: 'blocked',
      message: `「${name}」未保存：这顿餐单已结束或状态变化，请核对。`,
    }
  }
  if (!latestItem) {
    return { kind: 'blocked', message: `「${name}」未保存：这项已不在采购清单中，请核对。` }
  }
  const divergence = itemDivergenceMessage(base.item, latestItem)
  if (divergence) return { kind: 'blocked', message: divergence }
  if (params.retriesUsed >= maxRetries) {
    return {
      kind: 'blocked',
      message: `「${name}」未保存：另一端仍在同时更新采购清单，请稍后核对后再操作。`,
    }
  }
  return { kind: 'retry' }
}

/** 本机撤销只有在目标项仍是本机刚标成的状态、且用量/来源未变时才允许执行。 */
export function checkUndoBeforeSend(
  state: State,
  mealId: string,
  guard: ShopUndoGuard,
): { kind: 'send' } | { kind: 'already-synced' } | { kind: 'blocked'; message: string } {
  const name = guard.itemSnapshot.name
  const meal = state.meals.find(m => m.id === mealId)
  if (!meal || meal.status !== 'confirmed') {
    return {
      kind: 'blocked',
      message: `「${name}」的撤销未执行：这顿餐单已结束或状态变化，请核对。`,
    }
  }
  const item = meal.shopping.find(entry => entry.id === guard.itemSnapshot.id)
  if (!item) {
    return {
      kind: 'blocked',
      message: `「${name}」的撤销未执行：这项已不在采购清单中，请核对。`,
    }
  }
  if (item.status === guard.targetStatus) return { kind: 'already-synced' }
  if (item.status !== guard.expectedCurrentStatus) {
    return {
      kind: 'blocked',
      message: `「${name}」的撤销未执行：当前状态已是「${shopStatusLabel(item.status)}」，请核对后再操作。`,
    }
  }
  if (item.name !== guard.itemSnapshot.name) {
    return {
      kind: 'blocked',
      message: `「${name}」的撤销未执行：当前名称已变化，请核对后再操作。`,
    }
  }
  if (item.displayQuantity !== guard.itemSnapshot.displayQuantity) {
    return {
      kind: 'blocked',
      message: `「${name}」的撤销未执行：当前用量是「${item.displayQuantity}」，请核对后再操作。`,
    }
  }
  if (!sameDishIds(item.dishIds, guard.itemSnapshot.dishIds)) {
    return {
      kind: 'blocked',
      message: `「${name}」的撤销未执行：当前来源菜品已变化，请核对后再操作。`,
    }
  }
  return { kind: 'send' }
}

/**
 * 执行一次采购状态变更（含撤销）。只在明确 409 版本冲突且回读安全时自动用最新版本重试一次；
 * 网络超时/结果不明绝不重发；所有阻断与失败都返回明确到具体食材的文案供界面持久展示。
 */
export async function runShopStatusChange(
  request: ShopStatusRequest,
  getState: () => State | null,
  send: (command: ShopCommand) => Promise<ShopMutationOutcome>,
  maxRetries = MAX_SHOP_CONFLICT_RETRIES,
): Promise<ShopStatusOutcome> {
  const name = request.itemName
  const initialState = getState()
  if (!initialState) {
    return {
      kind: 'failed',
      message: `「${name}」未保存：登录状态已变化，请重新登录后再操作。`,
      errorMessage: '登录状态已变化，请重新登录',
      unknownResult: false,
    }
  }
  if (request.undoGuard) {
    const undoCheck = checkUndoBeforeSend(initialState, request.mealId, request.undoGuard)
    if (undoCheck.kind === 'already-synced') return { kind: 'already-synced', state: initialState }
    if (undoCheck.kind === 'blocked') {
      return { kind: 'blocked', message: undoCheck.message, state: initialState }
    }
  } else {
    const initMeal = initialState.meals.find(m => m.id === request.mealId)
    if (!initMeal) {
      return { kind: 'blocked', message: `「${name}」未保存：这顿餐单已不存在，请核对。`, state: initialState }
    }
    const initItem = initMeal.shopping.find(item => item.id === request.itemId)
    if (initItem && initItem.status === request.nextStatus) {
      return { kind: 'already-synced', state: initialState }
    }
    if (initMeal.status !== 'confirmed') {
      return { kind: 'blocked', message: `「${name}」未保存：这顿餐单已结束或状态变化，请核对。`, state: initialState }
    }
    if (!initItem) {
      return { kind: 'blocked', message: `「${name}」未保存：这项已不在采购清单中，请核对。`, state: initialState }
    }
    if (request.expectedItem) {
      const divergence = itemDivergenceMessage(request.expectedItem, initItem)
      if (divergence) {
        return { kind: 'blocked', message: divergence, state: initialState }
      }
    }
  }

  const identity = { restaurantId: initialState.id, memberId: initialState.me.id }
  let currentState = initialState
  let currentMeal = currentState.meals.find(m => m.id === request.mealId)!
  let baseItem = snapshotShoppingItem(currentMeal.shopping.find(item => item.id === request.itemId)!)
  let retriesUsed = 0

  for (;;) {
    const command: ShopCommand = {
      type: 'shop',
      id: request.mealId,
      version: currentMeal.version,
      itemId: request.itemId,
      status: request.nextStatus,
    }
    const res = await send(command)
    if (res.ok) {
      const updatedItem = res.state.meals
        .find(m => m.id === request.mealId)
        ?.shopping.find(item => item.id === request.itemId)
      return {
        kind: 'applied',
        state: res.state,
        prevStatus: baseItem.status,
        itemSnapshot: updatedItem
          ? snapshotShoppingItem(updatedItem)
          : { ...baseItem, status: request.nextStatus },
      }
    }
    if (res.conflict) {
      const latestState = res.latestState
      if (!isExplicitShopVersionConflict(res.error)) {
        const message =
          res.error.code === 'INVALID_STATE'
            ? `「${name}」未保存：这顿餐单已结束或状态变化，请核对。`
            : `「${name}」未保存：${res.error.message}`
        return { kind: 'blocked', message, state: latestState ?? currentState }
      }
      const decision = decideShopConflict({
        base: { ...identity, mealId: request.mealId, item: baseItem },
        nextStatus: request.nextStatus,
        latestState,
        retriesUsed,
        maxRetries,
      })
      if (decision.kind === 'already-synced' && latestState) {
        return { kind: 'already-synced', state: latestState }
      }
      if (decision.kind === 'blocked') {
        return { kind: 'blocked', message: decision.message, state: latestState ?? currentState }
      }
      const latestMeal = latestState?.meals.find(m => m.id === request.mealId)
      const latestItem = latestMeal?.shopping.find(item => item.id === request.itemId)
      if (!latestState || !latestMeal || !latestItem) {
        return {
          kind: 'blocked',
          message: `「${name}」未保存：暂时无法确认最新采购清单，请核对后再操作。`,
          state: latestState ?? currentState,
        }
      }
      currentState = latestState
      currentMeal = latestMeal
      baseItem = snapshotShoppingItem(latestItem)
      retriesUsed += 1
      continue
    }
    const unknownResult = res.error.status === 0 || res.error.status >= 500
    const message = unknownResult
      ? `「${name}」保存结果未确认（${res.error.message}），未自动重试，请核对当前状态后再操作。`
      : `「${name}」未保存：${res.error.message}`
    return {
      kind: 'failed',
      message,
      errorMessage: res.error.message,
      unknownResult,
      state: currentState,
    }
  }
}
