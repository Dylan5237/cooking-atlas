import { describe, it, expect } from 'vitest'
import { demoRecipes, demoFamilyProfile } from '../src/state/demo'
import { mealConstraintViolation } from '@cooking-atlas/meal-engine'
import type { MealConstraints } from '@cooking-atlas/meal-engine'
import {
  AI_QUICK_CHIPS,
  parsePromptHints,
  matchRecipeFridgeItems,
  computeExcludedRecipes,
  swapSingleDish,
  friendlyAgentError,
} from '../src/services/mealUi'

const checkViolation = (id: string, c: MealConstraints) => {
  const r = demoRecipes.find(x => x.id === id)
  return r ? mealConstraintViolation(r, c) : undefined
}

describe('mealUi 纯逻辑', () => {
  it('parsePromptHints 准确识别人数、餐次、半小时、忌口与冰箱现有食材', () => {
    const hints = parsePromptHints(
      '今晚 4 个人，清淡一点，孩子不能吃辣也不能碰花生，冰箱里有番茄、鸡蛋和青菜，希望每道菜半小时左右能做好',
      demoRecipes,
      demoFamilyProfile.pantry,
    )
    expect(hints.servings).toBe(4)
    expect(hints.meal).toBe('dinner')
    expect(hints.maxMinutes).toBe(30)
    expect(hints.restrictions).toEqual(expect.arrayContaining(['辣椒', '花生']))
    expect(hints.restrictions).not.toContain('鸡蛋')
    expect(hints.fridgeItems).toEqual(expect.arrayContaining(['番茄', '鸡蛋', '青菜']))
    expect(hints.pantryItems).toEqual(expect.arrayContaining(['大米', '生姜']))
    expect(hints.pantryItems).not.toContain('番茄')
  })

  it('parsePromptHints 识别中文人数、午餐与不安排主食', () => {
    const hints = parsePromptHints('今天中午两个人吃，快手一点，不安排主食', demoRecipes)
    expect(hints.servings).toBe(2)
    expect(hints.meal).toBe('lunch')
    expect(hints.maxMinutes).toBe(30)
    expect(hints.stapleOff).toBe(true)
  })

  it('matchRecipeFridgeItems 仅命中菜谱内真实食材且不误伤别名外复合词', () => {
    const tomatoEgg = demoRecipes.find(r => r.id === 'r01')!
    const hits = matchRecipeFridgeItems(tomatoEgg, ['西红柿', '鸡蛋', '大蒜'])
    expect(hits).toEqual(['番茄', '鸡蛋'])
  })

  it('computeExcludedRecipes 与 chosenIds 互斥且精确反映约束冲突与人工移出', () => {
    const constraints: MealConstraints = { restrictions: ['花生', '辣椒'], maxMinutes: 30 }
    const chosenIds = ['r01', 'r02', 'r09', 'r04']
    const excluded = computeExcludedRecipes(demoRecipes, chosenIds, constraints, ['r10'], checkViolation)
    const excludedIds = excluded.map(e => e.recipe.id)
    for (const id of chosenIds) {
      expect(excludedIds).not.toContain(id)
    }
    expect(excludedIds).toContain('r08') // 麻婆豆腐含辣
    expect(excludedIds).toContain('r14') // 莲藕花生排骨汤含花生
    expect(excludedIds).toContain('r03') // 冬瓜排骨汤 60 分钟 > 30
    expect(excludedIds).toContain('r10') // 手动移出
  })

  it('swapSingleDish 优先同类替换且严守忌口与排除列表', () => {
    const constraints: MealConstraints = { restrictions: ['花生', '辣椒'], maxMinutes: 30 }
    const next = swapSingleDish({
      targetId: 'r02', // 蒜蓉西兰花（素菜）
      currentIds: ['r01', 'r02', 'r09', 'r04'],
      recipes: demoRecipes,
      constraints,
      excludedIds: [],
      favoriteIds: ['r10'],
      recentIds: [],
      violationFn: checkViolation,
    })
    expect(next).not.toBeNull()
    expect(next!.id).toBe('r10') // 香菇青菜（素菜且<=30分）
  })

  it('friendlyAgentError 不泄露环境变量或 IP 术语，且支持过敏原澄清胶囊', () => {
    const notConf = friendlyAgentError({ code: 'AGENT_NOT_CONFIGURED' })
    expect(notConf.message).not.toMatch(/TARO_APP_|URL|IP/i)
    expect(notConf.canFallbackLocal).toBe(true)

    const rate = friendlyAgentError({ code: 'RATE_LIMITED' })
    expect(rate.message).not.toMatch(/IP/i)
    expect(rate.canFallbackLocal).toBe(true)

    const clar = friendlyAgentError({ code: 'AGENT_NEEDS_CLARIFICATION', detail: '坚果类不明确' })
    expect(clar.isClarification).toBe(true)
    expect(clar.suggestions.length).toBeGreaterThanOrEqual(2)
  })

  it('AI_QUICK_CHIPS 提供 4 个短胶囊示例', () => {
    expect(AI_QUICK_CHIPS).toHaveLength(4)
    expect(AI_QUICK_CHIPS.every(c => c.label.length <= 14 && c.prompt.length > 5)).toBe(true)
  })
})
