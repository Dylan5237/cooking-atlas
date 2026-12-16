import { describe, expect, it } from 'vitest'
import {
  conflictsWithAvoidance,
  extractMentionedPantry,
  ingredientMatches,
  parseConstraints,
} from '../shared/mealConditions'

describe('配餐自然语言条件（共享纯 TS 规则）', () => {
  it('解析时限：半小时为 30 分钟，一个半小时为 90 分钟，多时限取最严', () => {
    expect(parseConstraints('半小时内搞定').maxMinutes).toBe(30)
    expect(parseConstraints('一个半小时内搞定').maxMinutes).toBe(90)
    expect(parseConstraints('一个半小时，但最好半小时内').maxMinutes).toBe(30)
    expect(parseConstraints('随便吃点').maxMinutes).toBeNull()
  })

  it('保留原字段：人数/疲惫/少油/存菜/忌口', () => {
    const c = parseConstraints('两个人吃，今天比较累，希望半小时内完成，家里还有半颗洋葱和一些瘦肉，最近不想吃太油腻的，不吃辣')
    expect(c).toMatchObject({
      servings: 2,
      maxMinutes: 30,
      tired: true,
      noOil: true,
      usePantry: true,
      avoidSpicy: true,
    })
    expect(Array.isArray(c.avoidTerms)).toBe(true)
  })

  it('手头/厨房有食材也启用存菜加权，普通提及或忌口不误触发', () => {
    expect(parseConstraints('手头有洋葱，半小时内').usePantry).toBe(true)
    expect(parseConstraints('厨房有鸡蛋').usePantry).toBe(true)
    expect(parseConstraints('厨房里还有半颗洋葱').usePantry).toBe(true)
    expect(parseConstraints('厨房有点乱').usePantry).toBe(false)
    expect(parseConstraints('不吃洋葱').usePantry).toBe(false)
  })

  it('提取半颗洋葱和一些瘦肉，剥离数量但保留食材本名', () => {
    expect(extractMentionedPantry('家里还有半颗洋葱和一些瘦肉', [])).toEqual([
      { original: '洋葱', normalized: '洋葱' },
      { original: '瘦肉', normalized: '瘦肉' },
    ])
  })

  it('五花肉、三文鱼、八角与鸡蛋面保留原名，鸡蛋面不等于鸡蛋', () => {
    const text = '家里还有一块五花肉、三文鱼、两颗八角和鸡蛋面'
    expect(extractMentionedPantry(text, []).map(entry => entry.original)).toEqual([
      '五花肉',
      '三文鱼',
      '八角',
      '鸡蛋面',
    ])
    expect(ingredientMatches('五花肉', '五花肉')).toBe(true)
    expect(ingredientMatches('五花肉', '三文鱼')).toBe(false)
    expect(ingredientMatches('三文鱼', '三文鱼')).toBe(true)
    expect(ingredientMatches('鸡蛋', '鸡蛋面')).toBe(false)
    expect(ingredientMatches('鸡蛋', '鸡蛋')).toBe(true)
  })

  it('忌口不会被当作存菜', () => {
    const text = '半小时内，家里有瘦肉，不吃洋葱'
    const c = parseConstraints(text)
    expect(c.avoidTerms).toContain('洋葱')
    expect(extractMentionedPantry(text, c.avoidTerms)).toEqual([
      { original: '瘦肉', normalized: '瘦肉' },
    ])
    expect(extractMentionedPantry('不吃洋葱', ['洋葱'])).toEqual([])
    expect(extractMentionedPantry('家里有瘦肉、洋葱，不吃洋葱', ['洋葱'])).toEqual([
      { original: '瘦肉', normalized: '瘦肉' },
    ])
  })

  it('名称匹配只看精确同名或同一别名组，不做包含匹配', () => {
    expect(ingredientMatches('番茄', '西红柿')).toBe(true)
    expect(ingredientMatches('青瓜', '黄瓜')).toBe(true)
    expect(ingredientMatches('猪肉', '猪瘦肉')).toBe(true)
    expect(ingredientMatches('猪肉', '五花肉')).toBe(false)
    expect(ingredientMatches('鸡蛋', '蛋液')).toBe(true)
    expect(ingredientMatches('洋葱', '葱')).toBe(false)
    expect(ingredientMatches('', '鸡蛋')).toBe(false)
  })

  it('相邻多条忌口正确拆开，不误伤“不想吃太油腻的”', () => {
    const repeated = parseConstraints('不要鸡蛋也不要辣')
    expect(repeated.avoidSpicy).toBe(true)
    expect(repeated.avoidTerms).toContain('鸡蛋')
    expect(repeated.avoidTerms.some(term => term.includes('也不'))).toBe(false)

    expect(parseConstraints('不吃鸡蛋和大蒜').avoidTerms).toEqual(['鸡蛋', '大蒜'])
    expect(parseConstraints('不吃 鸡蛋').avoidTerms).toEqual(['鸡蛋'])
    expect(parseConstraints('忌口： 鸡蛋 和 大蒜 、 香菜 清淡一点').avoidTerms).toEqual(['鸡蛋', '大蒜', '香菜'])
    expect(parseConstraints('不吃 鸡蛋\n想吃清淡点').avoidTerms).toEqual(['鸡蛋'])
    expect(parseConstraints('不吃鸡蛋也不吃辣').avoidTerms).toEqual(['鸡蛋', '辣'])

    const light = parseConstraints('今天不吃鸡蛋，想吃清淡点')
    expect(light.avoidTerms).toEqual(['鸡蛋'])
    expect(light.noOil).toBe(true)
    expect(light.avoidSpicy).toBe(false)

    const oily = parseConstraints('最近不想吃太油腻的')
    expect(oily.noOil).toBe(true)
    expect(oily.avoidTerms).toEqual([])
  })

  it('忌口冲突按菜名、分类与用料判断，支持同义词和照片轻录无食材', () => {
    const lightEgg = { title: '洋葱炒鸡蛋', category: '家常菜', ingredients: [] }
    expect(conflictsWithAvoidance(lightEgg, { avoidSpicy: false, avoidTerms: ['鸡蛋'] })).toBe(true)
    expect(conflictsWithAvoidance(lightEgg, { avoidSpicy: false, avoidTerms: [] })).toBe(false)
    expect(
      conflictsWithAvoidance(
        { title: '西红柿炒蛋', category: '家常菜', ingredients: [] },
        { avoidSpicy: false, avoidTerms: ['番茄'] },
      ),
    ).toBe(true)
    expect(
      conflictsWithAvoidance(
        { title: '家常小炒', category: '家常菜', ingredients: [{ name: '蛋液', quantity: 2, unit: '个' }] },
        { avoidSpicy: false, avoidTerms: ['鸡蛋'] },
      ),
    ).toBe(true)
    expect(
      conflictsWithAvoidance(
        { title: '蒜蓉西兰花', category: '素菜', ingredients: [] },
        { avoidSpicy: false, avoidTerms: ['大蒜'] },
      ),
    ).toBe(true)
    expect(conflictsWithAvoidance(lightEgg, { avoidSpicy: false, avoidTerms: ['葱'] })).toBe(false)
    expect(
      conflictsWithAvoidance(
        { title: '红烧五花肉', category: '荤菜', ingredients: [] },
        { avoidSpicy: false, avoidTerms: ['猪肉'] },
      ),
    ).toBe(false)
  })

  it('不吃辣按同义词识别，包括不含“辣”字的常见辣味菜名', () => {
    for (const title of ['麻婆豆腐', '水煮鱼', '剁椒鱼头', '花椒鸡', '香辣虾']) {
      expect(
        conflictsWithAvoidance({ title, category: '', ingredients: [] }, { avoidSpicy: true, avoidTerms: [] }),
      ).toBe(true)
    }
    expect(
      conflictsWithAvoidance(
        { title: '清炒西兰花', category: '素菜', ingredients: [{ name: '西兰花', quantity: 1, unit: '颗' }] },
        { avoidSpicy: true, avoidTerms: [] },
      ),
    ).toBe(false)
    expect(
      conflictsWithAvoidance(
        { title: '麻婆豆腐', category: '川菜', ingredients: [] },
        { avoidSpicy: false, avoidTerms: ['辣'] },
      ),
    ).toBe(true)
  })
})
