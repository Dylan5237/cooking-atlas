import { describe, it, expect } from 'vitest'
import {
  buildShoppingList,
  classifyShoppingItem,
  formatShoppingQuantity,
  FRIDGE_POSSIBLE_NOTE,
  PANTRY_POSSIBLE_NOTE,
  isPossibleStockNote,
  isPlainCookingWater,
} from './index'

describe('shopping engine', () => {
  it('scales and merges ingredients by name and unit', () => {
    const p: any = {
      id: 'p',
      spaceId: 's',
      title: '晚餐',
      servings: 4,
      items: [
        { recipeId: 'a', servings: 2, snapshotIngredients: [{ name: '番茄', quantity: 2, unit: '个' }] },
        { recipeId: 'b', servings: 2, snapshotIngredients: [{ name: '番茄', quantity: 1, unit: '个' }] },
      ],
    }
    const l = buildShoppingList(p)
    expect(l.items).toHaveLength(1)
    expect(l.items[0].quantity).toBe(6)
  })

  it('按每项计划份数换算：排骨 500g/原 4 人份/计划 2 人份 = 250g', () => {
    const p: any = {
      id: 'p',
      spaceId: 's',
      title: '晚餐',
      servings: 3,
      items: [{ recipeId: 'a', servings: 4, plannedServings: 2, snapshotIngredients: [{ name: '排骨', quantity: 500, unit: 'g' }] }],
    }
    const l = buildShoppingList(p)
    expect(l.items[0].quantity).toBe(250)
    expect(l.items[0].displayQuantity).toBe('250g')
  })

  it('缺省 plannedServings 时沿用整桌 plan.servings（向后兼容）', () => {
    const p: any = {
      id: 'p',
      spaceId: 's',
      title: '晚餐',
      servings: 3,
      items: [{ recipeId: 'a', servings: 4, snapshotIngredients: [{ name: '排骨', quantity: 500, unit: 'g' }] }],
    }
    expect(buildShoppingList(p).items[0].quantity).toBe(375)
  })

  it('计划份数混合时同食材分别缩放后合并；主食独立计价（大米 150g/2 人份×3 人份=225g）', () => {
    const p: any = {
      id: 'p',
      spaceId: 's',
      title: '晚餐',
      servings: 3,
      items: [
        { recipeId: 'a', servings: 2, plannedServings: 3, snapshotIngredients: [{ name: '大米', quantity: 150, unit: 'g' }] },
        { recipeId: 'b', servings: 2, plannedServings: 3, snapshotIngredients: [{ name: '鸡蛋', quantity: 3, unit: '个' }] },
      ],
    }
    const l = buildShoppingList(p)
    expect(l.items.find(i => i.name === '大米')!.quantity).toBe(225)
    expect(l.items.find(i => i.name === '鸡蛋')!.quantity).toBe(4.5)
  })

  it('未知用量保持 null 并原样展示，不伪造数值', () => {
    const p: any = {
      id: 'p',
      spaceId: 's',
      title: '晚餐',
      servings: 2,
      items: [{ recipeId: 'a', servings: 2, plannedServings: 1, snapshotIngredients: [{ name: '盐', quantity: null, unit: '适量' }] }],
    }
    const item = buildShoppingList(p).items[0]
    expect(item.quantity).toBeNull()
    expect(item.displayQuantity).toBe('适量')
  })

  it('formatShoppingQuantity：个数向上取整，g/ml 三档步进，未知用量原样保留', () => {
    expect(formatShoppingQuantity(4.5, '个')).toBe('5个')
    expect(formatShoppingQuantity(10.67, '个')).toBe('11个')
    expect(formatShoppingQuantity(1.5, '颗')).toBe('2颗')
    expect(formatShoppingQuantity(4, '根')).toBe('4根')
    expect(formatShoppingQuantity(6.25, 'g')).toBe('约7g')
    expect(formatShoppingQuantity(12, 'g')).toBe('12g')
    expect(formatShoppingQuantity(46.67, 'ml')).toBe('约50ml')
    expect(formatShoppingQuantity(50, 'g')).toBe('50g')
    expect(formatShoppingQuantity(266.67, 'ml')).toBe('约270ml')
    expect(formatShoppingQuantity(250, 'g')).toBe('250g')
    expect(formatShoppingQuantity(null, '适量')).toBe('适量')
    expect(formatShoppingQuantity(null, '待核对')).toBe('待核对')
  })

  it('classifyShoppingItem：蒸鱼豉油归入调料，油菜/青椒/排骨保留生鲜', () => {
    expect(classifyShoppingItem('蒸鱼豉油')).toBe('condiment')
    expect(classifyShoppingItem('生抽')).toBe('condiment')
    expect(classifyShoppingItem('食用油')).toBe('condiment')
    expect(classifyShoppingItem('香醋')).toBe('condiment')
    expect(classifyShoppingItem('花椒粉')).toBe('condiment')
    expect(classifyShoppingItem('盐')).toBe('condiment')
    expect(classifyShoppingItem('油菜')).toBe('fresh')
    expect(classifyShoppingItem('油麦菜')).toBe('fresh')
    expect(classifyShoppingItem('青椒')).toBe('fresh')
    expect(classifyShoppingItem('酱牛肉')).toBe('fresh')
    expect(classifyShoppingItem('排骨')).toBe('fresh')
    expect(classifyShoppingItem('鲈鱼')).toBe('fresh')
  })

  it('fridgeItems 与 pantryItems 保留待购状态并标注请核对，不误伤番茄酱或含过敏原食用油', () => {
    const p: any = {
      id: 'p',
      spaceId: 's',
      title: '晚餐',
      servings: 4,
      items: [
        {
          recipeId: 'a',
          servings: 2,
          snapshotIngredients: [
            { name: '番茄', quantity: 2, unit: '个' },
            { name: '番茄酱', quantity: 20, unit: 'g' },
            { name: '大米', quantity: 200, unit: 'g' },
            { name: '西兰花', quantity: 1, unit: '颗' },
            { name: '花生油', quantity: 15, unit: 'ml' },
            { name: '大豆油', quantity: 15, unit: 'ml' },
          ],
        },
      ],
    }
    const l = buildShoppingList(p, { fridgeItems: ['西红柿'], pantryItems: ['大米', '食用油'] })
    const tomato = l.items.find(i => i.name === '番茄')!
    const ketchup = l.items.find(i => i.name === '番茄酱')!
    const rice = l.items.find(i => i.name === '大米')!
    const broccoli = l.items.find(i => i.name === '西兰花')!
    const peanutOil = l.items.find(i => i.name === '花生油')!
    const soyOil = l.items.find(i => i.name === '大豆油')!
    expect(tomato.status).toBe('needed')
    expect(tomato.note).toBe(FRIDGE_POSSIBLE_NOTE)
    expect(isPossibleStockNote(tomato.note)).toBe(true)
    expect(ketchup.status).toBe('needed')
    expect(ketchup.note).toBeUndefined()
    expect(rice.status).toBe('needed')
    expect(rice.note).toBe(PANTRY_POSSIBLE_NOTE)
    expect(isPossibleStockNote(rice.note)).toBe(true)
    expect(broccoli.status).toBe('needed')
    expect(broccoli.note).toBeUndefined()
    expect(peanutOil.status).toBe('needed')
    expect(peanutOil.note).toBeUndefined()
    expect(soyOil.status).toBe('needed')
    expect(soyOil.note).toBeUndefined()
  })

  it('排除普通烹饪用水（温水/清水/开水等），保留需要购买的特殊水类与淀粉', () => {
    expect(isPlainCookingWater('温水')).toBe(true)
    expect(isPlainCookingWater('矿泉水')).toBe(false)
    const p: any = {
      id: 'p',
      spaceId: 's',
      title: '午餐',
      servings: 2,
      items: [
        {
          recipeId: 'r11',
          servings: 2,
          snapshotIngredients: [
            { name: '鸡蛋', quantity: 3, unit: '个' },
            { name: '温水', quantity: 150, unit: 'ml' },
            { name: '清水', quantity: 200, unit: 'ml' },
            { name: '开水', quantity: 100, unit: 'ml' },
            { name: '冷水', quantity: 300, unit: 'ml' },
            { name: '水', quantity: 50, unit: 'ml' },
            { name: '矿泉水', quantity: 500, unit: 'ml' },
            { name: '苏打水', quantity: 330, unit: 'ml' },
            { name: '气泡水', quantity: 330, unit: 'ml' },
            { name: '椰子水', quantity: 250, unit: 'ml' },
            { name: '水淀粉', quantity: 30, unit: 'ml' },
          ],
        },
      ],
    }
    const names = buildShoppingList(p).items.map(i => i.name)
    expect(names).not.toContain('温水')
    expect(names).not.toContain('清水')
    expect(names).not.toContain('开水')
    expect(names).not.toContain('冷水')
    expect(names).not.toContain('水')
    expect(names).toEqual(['鸡蛋', '矿泉水', '苏打水', '气泡水', '椰子水', '水淀粉'])
  })
})
