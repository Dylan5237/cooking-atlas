import { describe, it, expect, vi } from 'vitest'
import { demoRecipes, demoFamilyProfile } from '../src/state/demo'
import { mealConstraintViolation } from '@cooking-atlas/meal-engine'
import type { MealConstraints } from '@cooking-atlas/meal-engine'
import {
  AI_QUICK_CHIPS,
  parsePromptHints,
  composeEffectiveAgentRequest,
  formatEffectiveSummary,
  applyClarificationToPrompt,
  matchRecipeFridgeItems,
  computeExcludedRecipes,
  swapSingleDish,
  friendlyAgentError,
  displayDishReason,
  friendlyErrorMessage,
} from '../src/services/mealUi'

const checkViolation = (id: string, c: MealConstraints) => {
  const r = demoRecipes.find(x => x.id === id)
  return r ? mealConstraintViolation(r, c) : undefined
}

describe('mealUi 纯逻辑与安全回归', () => {
  it('parsePromptHints 准确识别人数、餐次、半小时、忌口与冰箱已有食材', () => {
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
    expect(hints.unresolvedAllergen).toBeNull()
    expect(hints.fridgeItems).toEqual(expect.arrayContaining(['番茄', '鸡蛋', '青菜']))
    expect(hints.pantryItems).toEqual(expect.arrayContaining(['大米', '生姜']))
    expect(hints.pantryItems).not.toContain('番茄')
  })

  it('parsePromptHints 识别中文人数、午餐、素食与不安排主食', () => {
    const hints = parsePromptHints('今天中午两个人吃，快手一点，不安排主食', demoRecipes)
    expect(hints.servings).toBe(2)
    expect(hints.meal).toBe('lunch')
    expect(hints.maxMinutes).toBe(30)
    expect(hints.stapleOff).toBe(true)
    expect(hints.unresolvedAllergen).toBeNull()

    const veganHints = parsePromptHints('请为两位成人安排纯素便当，二十分钟内完成，不要主食', demoRecipes)
    expect(veganHints.servings).toBe(2)
    expect(veganHints.meal).toBe('lunch')
    expect(veganHints.maxMinutes).toBe(20)
    expect(veganHints.vegetarian).toBe(true)
    expect(veganHints.vegan).toBe(true)
    expect(veganHints.stapleOff).toBe(true)
  })

  it('parsePromptHints 拦截未明确的过敏原，不遗漏或猜错', () => {
    const nutClass = parsePromptHints('今晚4人，对坚果类过敏', demoRecipes)
    expect(nutClass.unresolvedAllergen).toBe('坚果类')

    const vague = parsePromptHints('孩子对鸡蛋和某种调料过敏，请安排晚饭', demoRecipes)
    expect(vague.restrictions).toContain('鸡蛋')
    expect(vague.unresolvedAllergen).toBe('某种调料')

    const cleared = parsePromptHints('', demoRecipes)
    expect(cleared.restrictions).toEqual([])
    expect(cleared.maxMinutes).toBeUndefined()
    expect(cleared.stapleOff).toBeUndefined()
    expect(cleared.unresolvedAllergen).toBeNull()
  })

  it('composeEffectiveAgentRequest 让控件的最后明确选择覆盖原文旧人数/餐次/主食', () => {
    const updated = composeEffectiveAgentRequest(
      '今晚 4 个人，清淡一点，孩子不能吃辣也不能碰花生，不吃主食',
      { people: 2, meal: 'lunch', stapleMode: 'custom', stapleTitle: '米饭' },
      demoRecipes,
    )
    const reparsed = parsePromptHints(updated, demoRecipes)
    expect(reparsed.servings).toBe(2)
    expect(reparsed.meal).toBe('lunch')
    expect(reparsed.stapleOff).toBeUndefined()
    expect(reparsed.restrictions).toEqual(expect.arrayContaining(['辣椒', '花生']))
    expect(updated).toContain('主食选米饭')

    const offUpdated = composeEffectiveAgentRequest(
      '今晚 4 个人吃清淡家常菜',
      { people: 3, meal: 'dinner', stapleMode: 'off' },
      demoRecipes,
    )
    const offHints = parsePromptHints(offUpdated, demoRecipes)
    expect(offHints.servings).toBe(3)
    expect(offHints.meal).toBe('dinner')
    expect(offHints.stapleOff).toBe(true)

    expect(formatEffectiveSummary({
      people: 2,
      meal: 'lunch',
      stapleMode: 'off',
      restrictions: ['花生', '辣椒', '花生'],
      maxMinutes: 30,
      effectiveRequest: updated,
    })).toBe('2人午餐 · 不吃主食 · 避开花生、辣椒 · 单菜≤30分')

    expect(formatEffectiveSummary({
      people: 4,
      meal: 'dinner',
      stapleMode: 'custom',
      stapleTitle: '米饭',
      effectiveRequest: '今晚4人吃米饭',
    })).toBe('4人晚餐 · 主食米饭')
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
    expect(excludedIds).toContain('r08')
    expect(excludedIds).toContain('r14')
    expect(excludedIds).toContain('r03')
    expect(excludedIds).toContain('r10')
  })

  it('swapSingleDish 优先同类替换且严守忌口与排除列表', () => {
    const constraints: MealConstraints = { restrictions: ['花生', '辣椒'], maxMinutes: 30 }
    const next = swapSingleDish({
      targetId: 'r02',
      currentIds: ['r01', 'r02', 'r09', 'r04'],
      recipes: demoRecipes,
      constraints,
      excludedIds: [],
      favoriteIds: ['r10'],
      recentIds: [],
      violationFn: checkViolation,
    })
    expect(next).not.toBeNull()
    expect(next!.id).toBe('r10')
  })

  it('friendlyAgentError 不泄露开发术语；未澄清过敏原绝不提供本地兜底也不被举例词花生误导', () => {
    const notConf = friendlyAgentError({ code: 'AGENT_NOT_CONFIGURED' })
    expect(notConf.message).not.toMatch(/TARO_APP_|URL|IP|ERR_/i)
    expect(notConf.canFallbackLocal).toBe(true)

    const rate = friendlyAgentError({ code: 'RATE_LIMITED' })
    expect(rate.message).not.toMatch(/IP|ERR_/i)
    expect(rate.canFallbackLocal).toBe(true)

    // 后端 detail 含举例词“例如鸡蛋、花生”，但用户原话写的是“某种调料过敏”
    const vagueSpice = friendlyAgentError(
      { code: 'AGENT_NEEDS_CLARIFICATION', detail: '请说明本餐需要避开的具体食材（例如鸡蛋、花生），我再配餐。' },
      '孩子对某种调料过敏',
    )
    expect(vagueSpice.isClarification).toBe(true)
    expect(vagueSpice.canFallbackLocal).toBe(false)
    expect(vagueSpice.suggestions).toEqual([])
    expect(vagueSpice.title).not.toContain('坚果')

    // 坚果类澄清选项必须对应原话，且明确区分树坚果 vs 树坚果+花生
    const nutClar = friendlyAgentError(
      { code: 'AGENT_NEEDS_CLARIFICATION', detail: '请说明本餐需要避开的具体食材（例如鸡蛋、花生），我再配餐。' },
      '今晚4人，对坚果类过敏',
    )
    expect(nutClar.isClarification).toBe(true)
    expect(nutClar.canFallbackLocal).toBe(false)
    expect(nutClar.suggestions).toContain('避开核桃/腰果/杏仁等树坚果（不含花生）')
    expect(nutClar.suggestions).toContain('同时避开树坚果和花生（最稳妥）')
    expect(nutClar.suggestions.join(' ')).not.toMatch(/仅避开花生|默认忌口/)

    // 澄清替换后应移除模糊短语并明确限制
    const clarified = applyClarificationToPrompt('今晚4人，对坚果类过敏', '同时避开树坚果和花生（最稳妥）')
    const afterHints = parsePromptHints(clarified, demoRecipes)
    expect(afterHints.unresolvedAllergen).toBeNull()
    expect(afterHints.restrictions).toEqual(expect.arrayContaining(['坚果', '花生']))
  })

  it('displayDishReason 与 friendlyErrorMessage 只返回有事实依据的增量理由且不暴露技术代码', () => {
    expect(displayDishReason('响应家人点菜', { isWish: true })).toBe('家人想吃')
    expect(displayDishReason('响应家人点菜', { isWish: false })).toBe('')
    expect(displayDishReason('兼顾菜品结构与多样性')).toBe('')
    expect(displayDishReason('搭配主食')).toBe('')
    expect(displayDishReason('配餐主食')).toBe('')
    expect(displayDishReason('符合家庭偏好')).toBe('已收藏')
    expect(displayDishReason('同类换菜')).toBe('刚换的这道')
    expect(displayDishReason(undefined, { isCustomStaple: true })).toBe('自己选的主食')

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(friendlyErrorMessage(new Error('ERR_NETWORK_TIMEOUT'), '没能连上')).not.toMatch(/ERR_|TIMEOUT/)
      expect(friendlyErrorMessage(new Error('OWNER_REQUIRED'), '无权限')).toContain('掌勺者')
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('AI_QUICK_CHIPS 提供 4 个口语短胶囊示例', () => {
    expect(AI_QUICK_CHIPS).toHaveLength(4)
    expect(AI_QUICK_CHIPS.every(c => c.label.length <= 14 && c.prompt.length > 5)).toBe(true)
  })
})
