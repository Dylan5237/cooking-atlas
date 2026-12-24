export type ViewportRect = {
  top: number
  bottom: number
  height: number
}

export type SafeViewportBounds = {
  safeTop: number
  safeBottom: number
}

export type ServingsRevealInput = {
  stepperTop: number
  targetBottom: number
  safeTop: number
  safeBottom: number
  minClearance?: number
  topPadding?: number
  bottomPadding?: number
}

function isFiniteRect(rect: ViewportRect): boolean {
  return (
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.bottom) &&
    Number.isFinite(rect.height)
  )
}

/** 根据顶部与底部浮层矩形，计算当前可用的安全视口上下边界。 */
export function computeSafeViewportBounds(
  viewportHeight: number,
  topObstacles: readonly ViewportRect[],
  bottomObstacles: readonly ViewportRect[],
): SafeViewportBounds {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return { safeTop: 0, safeBottom: 0 }
  }

  let safeTop = 0
  let safeBottom = viewportHeight

  for (const r of topObstacles) {
    if (isFiniteRect(r) && r.height > 0 && r.bottom > 0 && r.top < viewportHeight / 2) {
      safeTop = Math.max(safeTop, Math.min(viewportHeight, r.bottom))
    }
  }

  for (const r of bottomObstacles) {
    if (isFiniteRect(r) && r.height > 0 && r.top < viewportHeight && r.top > viewportHeight / 2) {
      safeBottom = Math.min(safeBottom, Math.max(0, r.top))
    }
  }

  return { safeTop, safeBottom }
}

/** 计算将份数步进器、预览提示与首屏热量摘要移入可用视野所需的最小纵向滚动差值。 */
export function computeServingsRevealScrollDelta(input: ServingsRevealInput): number {
  const {
    stepperTop,
    targetBottom,
    safeTop,
    safeBottom,
    minClearance = 8,
    topPadding = 8,
    bottomPadding = 16,
  } = input

  if (
    !Number.isFinite(stepperTop) ||
    !Number.isFinite(targetBottom) ||
    !Number.isFinite(safeTop) ||
    !Number.isFinite(safeBottom) ||
    !Number.isFinite(minClearance) ||
    !Number.isFinite(topPadding) ||
    !Number.isFinite(bottomPadding) ||
    targetBottom <= stepperTop ||
    safeBottom <= safeTop
  ) {
    return 0
  }

  const safeHeight = safeBottom - safeTop
  const effMinClearance = safeHeight > minClearance * 2 ? minClearance : 0
  const effTopPad = safeHeight > topPadding + bottomPadding ? topPadding : 0
  const effBottomPad = safeHeight > topPadding + bottomPadding ? bottomPadding : 0

  if (stepperTop >= safeTop + effMinClearance && targetBottom <= safeBottom - effMinClearance) {
    return 0
  }

  const usableTop = safeTop + effTopPad
  const usableBottom = safeBottom - effBottomPad

  const rawDelta =
    stepperTop < safeTop + effMinClearance
      ? stepperTop - usableTop
      : Math.min(targetBottom - usableBottom, stepperTop - usableTop)

  if (Math.abs(rawDelta) < 1) {
    return 0
  }

  return rawDelta > 0 ? Math.ceil(rawDelta) : Math.floor(rawDelta)
}
