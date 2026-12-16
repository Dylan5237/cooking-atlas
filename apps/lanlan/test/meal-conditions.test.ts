import { describe, expect, it } from 'vitest'
import { extractMentionedPantry, ingredientMatches, parseConstraints } from '../shared/mealConditions'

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
})
