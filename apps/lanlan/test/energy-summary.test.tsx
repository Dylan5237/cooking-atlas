// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import type { Energy } from '../contract'
import { EnergySummary } from '../src/components/EnergySummary'

test.each([true, false])('热量显示区分未知、零和部分结果，并按未舍入的数值均分（紧凑模式 %s）', async compact => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = (energy: Energy) =>
    act(async () => root.render(<EnergySummary energy={energy} servings={2} compact={compact} />))
  try {
    await render({ kcal: null, source: 'unknown', missing: ['鲈鱼'] })
    expect(host.textContent).toContain('鲈鱼')
    expect(host.textContent).not.toMatch(/0\s*千卡/)
    await render({ kcal: 0, source: 'mixed', missing: ['鲈鱼'] })
    expect(host.textContent).toContain('热量未知')
    expect(host.textContent).toContain('鲈鱼')
    expect(host.textContent).not.toMatch(/0\s*千卡/)
    await render({ kcal: 0, source: 'manual', missing: [] })
    expect(host.textContent).toContain('手填 0 千卡')
    await render({ kcal: 8.8, source: 'mixed', missing: ['鲈鱼', '大葱'] })
    const partialText = host.textContent ?? ''
    expect(partialText).toContain('仅已知部分')
    expect(partialText).toContain('热量未算全')
    expect(partialText).toContain('鲈鱼、大葱')
    expect(partialText).toContain('已知小计')
    expect(partialText).toContain('非整份')
    expect(partialText).not.toContain('每人平均')
    expect(partialText).toMatch(/9\s*千卡/)
    expect(partialText).toMatch(/4\s*千卡/)
    expect(partialText.indexOf('未计入')).toBeLessThan(partialText.indexOf('9 千卡'))
    expect(partialText.indexOf('鲈鱼、大葱')).toBeLessThan(partialText.indexOf('9 千卡'))
    expect(host.querySelector('.energy-metrics')).toBeNull()
    expect(host.querySelectorAll('.energy-nowrap').length).toBeGreaterThanOrEqual(2)
    if (compact) {
      expect(host.querySelector('.energy-compact-head')).not.toBeNull()
      expect(host.querySelector('.energy-compact-head .energy-compact-side')).not.toBeNull()
    }
    await act(async () => host.querySelector('button')!.click())
    expect(host.textContent).toContain('明显偏低')
    expect(host.textContent).toContain('USDA')
    expect(host.querySelector('button')!.getAttribute('aria-expanded')).toBe('true')

    await render({ kcal: 247, source: 'ingredients', missing: [] })
    expect(host.textContent).toContain('247')
    expect(host.textContent).toContain('124')
    if (!compact) {
      expect(host.querySelector('.energy-metrics')).not.toBeNull()
    }
    await render({ kcal: 320, source: 'manual', missing: [] })
    expect(host.textContent).toContain('320')
    expect(host.textContent).toContain('160')
    if (!compact) {
      expect(host.querySelector('.energy-metrics')).not.toBeNull()
    }
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})
