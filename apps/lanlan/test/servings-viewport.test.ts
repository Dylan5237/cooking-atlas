import { describe, expect, test } from 'vitest'
import {
  computeSafeViewportBounds,
  computeServingsRevealScrollDelta,
} from '../src/lib/servingsViewport'

describe('份数视口可用边界与最小滚动计算', () => {
  test('computeSafeViewportBounds 准确扣除顶部与底部固定浮层并忽略无效矩形', () => {
    expect(
      computeSafeViewportBounds(
        690,
        [{ top: 0, bottom: 65, height: 65 }],
        [
          { top: 572, bottom: 633, height: 61 },
          { top: 633, bottom: 690, height: 57 },
        ],
      ),
    ).toEqual({ safeTop: 65, safeBottom: 572 })

    expect(
      computeSafeViewportBounds(
        690,
        [
          { top: 0, bottom: 40, height: 40 },
          { top: 40, bottom: 100, height: 60 },
        ],
        [{ top: 572, bottom: 633, height: 61 }],
      ),
    ).toEqual({ safeTop: 100, safeBottom: 572 })

    expect(computeSafeViewportBounds(900, [], [])).toEqual({ safeTop: 0, safeBottom: 900 })

    expect(
      computeSafeViewportBounds(
        690,
        [
          { top: 0, bottom: 80, height: 0 },
          { top: 420, bottom: 480, height: 60 },
          { top: Number.NaN, bottom: 65, height: 65 },
        ],
        [
          { top: 600, bottom: 600, height: 0 },
          { top: 100, bottom: 160, height: 60 },
          { top: 580, bottom: 640, height: Number.POSITIVE_INFINITY },
        ],
      ),
    ).toEqual({ safeTop: 0, safeBottom: 690 })

    expect(computeSafeViewportBounds(0, [], [])).toEqual({ safeTop: 0, safeBottom: 0 })
  })

  test('E1（320x690）步进器刚露出点击至 3 人份时最小滚动使提示、切回按钮与首屏热量全可见', () => {
    const delta = computeServingsRevealScrollDelta({
      stepperTop: 520,
      targetBottom: 868,
      safeTop: 65,
      safeBottom: 572,
    })
    expect(delta).toBe(312)
    expect(520 - delta).toBeGreaterThanOrEqual(65)
    expect(868 - delta).toBeLessThanOrEqual(572)
  })

  test('E3（430x900）热量警告或数值被底栏遮挡时仅做最小下滚', () => {
    const delta = computeServingsRevealScrollDelta({
      stepperTop: 558,
      targetBottom: 890,
      safeTop: 65,
      safeBottom: 782,
    })
    expect(delta).toBe(124)
    expect(558 - delta).toBe(434)
    expect(890 - delta).toBe(766)
  })

  test('目标区域已处于安全视野内时返回 0（不劫持浏览且连点不重复漂移）', () => {
    expect(
      computeServingsRevealScrollDelta({
        stepperTop: 200,
        targetBottom: 540,
        safeTop: 65,
        safeBottom: 572,
      }),
    ).toBe(0)

    // 紧贴安全边距边界（+8 / -8）也不触发微小抖动滚动
    expect(
      computeServingsRevealScrollDelta({
        stepperTop: 73,
        targetBottom: 564,
        safeTop: 65,
        safeBottom: 572,
      }),
    ).toBe(0)
  })

  test('极矮横屏视口下不把步进器顶出顶部且再次检测不震荡', () => {
    const delta = computeServingsRevealScrollDelta({
      stepperTop: 190,
      targetBottom: 500,
      safeTop: 56,
      safeBottom: 256,
    })
    expect(delta).toBe(126)
    expect(190 - delta).toBe(64)

    expect(
      computeServingsRevealScrollDelta({
        stepperTop: 64,
        targetBottom: 374,
        safeTop: 56,
        safeBottom: 256,
      }),
    ).toBe(0)
  })

  test('步进器被顶部栏遮挡时最小上滚使其露出', () => {
    const delta = computeServingsRevealScrollDelta({
      stepperTop: 40,
      targetBottom: 380,
      safeTop: 65,
      safeBottom: 572,
    })
    expect(delta).toBe(-33)
    expect(40 - delta).toBe(73)
  })

  test('无效坐标或零高度边界安全返回 0', () => {
    expect(
      computeServingsRevealScrollDelta({
        stepperTop: 200,
        targetBottom: 200,
        safeTop: 65,
        safeBottom: 572,
      }),
    ).toBe(0)
    expect(
      computeServingsRevealScrollDelta({
        stepperTop: 200,
        targetBottom: 400,
        safeTop: 300,
        safeBottom: 300,
      }),
    ).toBe(0)
    expect(
      computeServingsRevealScrollDelta({
        stepperTop: Number.NaN,
        targetBottom: 400,
        safeTop: 65,
        safeBottom: 572,
      }),
    ).toBe(0)
  })
})
