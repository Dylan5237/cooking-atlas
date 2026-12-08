import type {FoodEvent, MemoryProfile, PantryItem} from '@cooking-atlas/family-memory'
import type {Ingredient, Recipe} from '@cooking-atlas/shared'

export const spaceId = 'xu-family-demo'
export const weekStart = '2026-11-30'
export const memoryAsOf = '2026-11-30T00:00:00.000Z'

export const family = {
  name: '徐家饭桌',
  members: [
    {id: 'xu', name: '徐青', role: '家长'},
    {id: 'zhou', name: '周敏', role: '家长'},
    {id: 'zhao', name: '赵宁', role: '祖母'},
    {id: 'lin', name: '林禾', role: '孩子'},
    {id: 'tao', name: '徐桃', role: '孩子'},
  ],
}

export const profile = {
  defaultServings: family.members.length,
  restrictions: [
    {memberName: '', ingredient: '料酒', type: 'avoid'},
    {memberName: '周敏', ingredient: '辣椒', type: 'avoid'},
  ],
  pantry: ['大米'],
} satisfies MemoryProfile

export const pantryHints: PantryItem[] = [
  {name: '西红柿', quantity: 100, unit: 'g', confidence: 0.4, source: 'photo', lastSeenAt: '2026-11-28'},
  {name: '花生酱', quantity: null, confidence: 0.3, source: 'receipt', lastSeenAt: '2026-11-27'},
]

type IngredientLine = [name: string, quantity: number, unit?: string]

function recipe(
  id: string,
  title: string,
  category: string,
  cookingMinutes: number,
  ingredients: IngredientLine[],
  instruction: string,
): Recipe {
  return {
    id, title, category, cookingMinutes, spaceId, servings: 4,
    ingredients: ingredients.map(([name, quantity, unit = 'g']): Ingredient => ({name, quantity, unit})),
    steps: [{content: instruction}],
    coverUrl: '', difficulty: '家常', description: title, source: 'manual', createdBy: 'xu',
    createdAt: '2026-11-02T01:00:00.000Z', updatedAt: '2026-11-02T01:00:00.000Z', version: 1,
  }
}

export const recipes: Recipe[] = [
  recipe('01-peanut-chicken', '宫保鸡丁', '荤菜', 22,
    [['鸡胸肉', 360], ['花生', 60], ['黄瓜', 120], ['米醋', 15, 'ml'], ['玉米油', 12, 'ml'], ['盐', 4]],
    '将鸡肉和黄瓜切丁。炒熟鸡丁，加入黄瓜、米醋和盐，最后拌入炒香的花生。'),
  recipe('02-ginger-chicken', '姜丝鸡片', '荤菜', 24,
    [['鸡胸肉', 400], ['生姜', 20], ['玉米油', 12, 'ml'], ['盐', 4]],
    '鸡胸肉切片，用玉米油炒香姜丝，加鸡片炒熟后放盐。'),
  recipe('03-steamed-perch', '清蒸鲈鱼', '荤菜', 20,
    [['鲈鱼', 500], ['生姜', 15], ['小葱', 20], ['玉米油', 10, 'ml'], ['盐', 4]],
    '鲈鱼用盐和姜腌制，蒸熟后铺葱丝，淋上热油。'),
  recipe('04-tomato-beef', '番茄牛肉', '荤菜', 28,
    [['牛肉', 320], ['番茄', 240], ['生姜', 12], ['盐', 4], ['清水', 240, 'ml']],
    '牛肉切薄片。番茄和姜加水煮开，加入牛肉煮熟，用盐调味。'),
  recipe('05-scallion-chicken', '葱油鸡腿', '荤菜', 25,
    [['鸡腿', 480], ['小葱', 40], ['玉米油', 20, 'ml'], ['盐', 4]],
    '鸡腿抹盐蒸熟。小葱用热油爆香，浇在切好的鸡腿上。'),
  recipe('06-mushroom-chicken', '蘑菇鸡丁', '荤菜', 22,
    [['鸡胸肉', 360], ['蘑菇', 240], ['大蒜', 12], ['玉米油', 12, 'ml'], ['盐', 4]],
    '爆香蒜末，放入鸡丁炒至变色，加入蘑菇炒熟并调味。'),
  recipe('07-steamed-shrimp', '蒜蓉蒸虾', '荤菜', 15,
    [['鲜虾', 400], ['大蒜', 25], ['玉米油', 12, 'ml'], ['盐', 3]],
    '鲜虾去虾线，铺上蒜蓉和盐，蒸熟后浇热油。'),
  recipe('08-peanut-oil-tofu', '香煎豆腐', '素菜', 18,
    [['豆腐', 420], ['花生油', 20, 'ml'], ['小葱', 18], ['盐', 3]],
    '豆腐用花生油煎至两面金黄，放盐和葱花。'),
  recipe('09-chili-pork', '辣椒炒肉', '荤菜', 20,
    [['猪里脊', 320], ['辣椒', 80], ['玉米油', 15, 'ml'], ['盐', 4]],
    '猪肉切片炒熟，加入辣椒同炒，放盐。'),
  recipe('10-braised-ribs', '萝卜炖排骨', '荤菜', 50,
    [['猪排骨', 500], ['白萝卜', 350], ['生姜', 20], ['盐', 5], ['清水', 800, 'ml']],
    '排骨和姜加水炖软，加入萝卜煮透，用盐调味。'),
  recipe('11-garlic-cod', '蒜香鳕鱼', '荤菜', 12,
    [['鳕鱼', 400], ['大蒜', 16], ['橄榄油', 12, 'ml'], ['盐', 3]],
    '鳕鱼抹盐，用橄榄油煎熟，再放蒜末炒香。'),
  recipe('12-honey-wings', '蜂蜜烤翅', '荤菜', 28,
    [['鸡翅', 480], ['蜂蜜', 25], ['生抽', 15, 'ml']], '鸡翅用生抽腌制，刷蜂蜜烤至全熟。'),
  recipe('13-steamed-meatball', '荸荠蒸肉丸', '荤菜', 25,
    [['猪肉末', 350], ['荸荠', 150], ['淀粉', 15], ['盐', 4]], '荸荠切碎，与肉末、淀粉和盐拌匀，搓成丸子蒸熟。'),

  recipe('veg-bok-choy', '清炒小白菜', '素菜', 10,
    [['小白菜', 400], ['大蒜', 12], ['玉米油', 15, 'ml'], ['盐', 3]], '热油爆香蒜末，放小白菜炒软，放盐。'),
  recipe('veg-broccoli', '蒜香西兰花', '素菜', 12,
    [['西兰花', 400], ['大蒜', 16], ['橄榄油', 12, 'ml'], ['盐', 3], ['清水', 500, 'ml']],
    '西兰花焯水沥干，用蒜末和橄榄油炒熟，放盐。'),
  recipe('veg-cabbage', '手撕包菜', '素菜', 13,
    [['包菜', 420], ['米醋', 15, 'ml'], ['玉米油', 15, 'ml'], ['盐', 3]], '用热油翻炒手撕包菜，加米醋和盐。'),
  recipe('veg-cucumber', '拍黄瓜', '素菜', 8,
    [['黄瓜', 400], ['大蒜', 10], ['米醋', 20, 'ml'], ['盐', 3]], '黄瓜拍裂切块，用蒜末、米醋和盐拌匀。'),
  recipe('veg-eggplant', '生抽蒸茄子', '素菜', 18,
    [['茄子', 400], ['大蒜', 15], ['生抽', 20, 'ml']], '茄子切条蒸软，拌入蒜末和生抽。'),
  recipe('veg-lotus', '清炒莲藕', '素菜', 15,
    [['莲藕', 400], ['小葱', 15], ['玉米油', 12, 'ml'], ['盐', 3]], '莲藕切片炒熟，加入葱花和盐。'),
  recipe('veg-potato', '醋溜土豆丝', '素菜', 16,
    [['土豆', 400], ['米醋', 18, 'ml'], ['玉米油', 14, 'ml'], ['盐', 4]], '土豆切丝炒熟，淋米醋，加盐。'),
  recipe('veg-spinach', '清炒菠菜', '素菜', 10,
    [['菠菜', 400], ['大蒜', 10], ['橄榄油', 12, 'ml'], ['盐', 3]], '蒜末炒香后放菠菜，炒软后放盐。'),

  recipe('soup-carrot', '胡萝卜玉米汤', '汤羹', 25,
    [['胡萝卜', 160], ['甜玉米', 250], ['清水', 700, 'ml'], ['盐', 3]], '胡萝卜和甜玉米切块煮软，放盐。'),
  recipe('soup-luffa', '丝瓜豆腐汤', '汤羹', 16,
    [['丝瓜', 280], ['豆腐', 200], ['清水', 650, 'ml'], ['盐', 3]], '豆腐和丝瓜切块煮熟，用盐调味。'),
  recipe('soup-potato', '土豆洋葱汤', '汤羹', 22,
    [['土豆', 250], ['洋葱', 120], ['清水', 650, 'ml'], ['盐', 3]], '土豆和洋葱切块煮至软烂，搅匀后调味。'),
  recipe('soup-tomato-egg', '番茄蛋花汤', '汤羹', 12,
    [['番茄', 160], ['鸡蛋', 2, '个'], ['盐', 2], ['清水', 600, 'ml']], '番茄煮开后淋入蛋液，待蛋花凝固再加盐。'),
  recipe('soup-wakame', '裙带菜豆腐汤', '汤羹', 15,
    [['裙带菜', 20], ['豆腐', 240], ['清水', 650, 'ml'], ['盐', 3]], '裙带菜泡发，与豆腐同煮，最后加盐。'),
  recipe('soup-winter-melon', '冬瓜鸡肉汤', '汤羹', 25,
    [['冬瓜', 400], ['鸡胸肉', 160], ['生姜', 12], ['清水', 750, 'ml'], ['盐', 4]], '鸡肉和姜煮透后加入冬瓜煮软，放盐。'),
  recipe('soup-yam', '山药瘦肉汤', '汤羹', 28,
    [['山药', 300], ['猪里脊', 180], ['清水', 720, 'ml'], ['盐', 4]], '山药切块煮软，加入瘦肉片煮熟，放盐。'),

  recipe('staple-brown-rice', '糙米饭', '主食', 30,
    [['糙米', 260], ['清水', 420, 'ml']], '糙米预先泡软后加水煮熟。'),
  recipe('staple-corn', '蒸玉米', '主食', 20,
    [['甜玉米', 4, '根'], ['清水', 500, 'ml']], '水烧开后隔水蒸熟甜玉米。'),
  recipe('staple-mantou', '全麦馒头', '主食', 28,
    [['全麦面粉', 320], ['酵母', 3], ['温水', 180, 'ml']], '提前将面团发酵，揉匀分份后蒸熟。'),
  recipe('staple-millet', '小米饭', '主食', 24,
    [['小米', 280], ['清水', 420, 'ml']], '小米洗净加水煮熟，焖几分钟。'),
  recipe('staple-pumpkin', '蒸南瓜', '主食', 22,
    [['南瓜', 530], ['清水', 500, 'ml']], '南瓜切块，隔水蒸透。'),
  recipe('staple-rice', '白米饭', '主食', 25,
    [['大米', 300], ['清水', 390, 'ml']], '大米洗净，加水煮熟后焖匀。'),
  recipe('staple-sweet-potato', '蒸红薯', '主食', 25,
    [['红薯', 600], ['清水', 500, 'ml']], '红薯切块，隔水蒸至软糯。'),
]

export function findRecipe(id: string): Recipe {
  const found = recipes.find(item => item.id === id)
  if (!found) throw new Error(`Unknown fixture recipe: ${id}`)
  return found
}

function ref(recipeId: string) {
  return {recipeId, title: findRecipe(recipeId).title}
}

function event(
  id: string, day: string, actorId: string, type: FoodEvent['type'],
  payload: FoodEvent['payload'], source: FoodEvent['source'] = 'app',
): FoodEvent {
  return {id, spaceId, actorId, type, occurredAt: `${day}T11:00:00.000Z`, payload, source}
}

export const peanutConfirmation = event('peanut-confirmed', '2026-11-03', 'xu', 'restriction_change', {
  memberName: '赵宁', ingredient: '花生', type: 'allergy', severity: 'strict', confirmed: true,
}, 'manual')

export const mushroomAvoidance = event('mushroom-avoidance', '2026-11-05', 'xu', 'restriction_change', {
  ingredient: '蘑菇', type: 'avoid', confirmed: true,
}, 'manual')

export const shrimpSuggestion = event('shrimp-suggested', '2026-11-12', 'zhou', 'note', {
  suggestedRestriction: {memberName: '林禾', ingredient: '虾', type: 'allergy'},
}, 'voice')

export const mushroomRetraction = event('mushroom-retracted', '2026-11-20', 'xu', 'restriction_change', {
  ingredient: '蘑菇', type: 'avoid', confirmed: true, retracted: true,
}, 'manual')

export const fourWeekEvents: FoodEvent[] = [
  // Week 1. The family records a safety restriction and enjoys an old favorite.
  peanutConfirmation,
  mushroomAvoidance,
  event('tomato-beef-liked', '2026-11-07', 'tao', 'rating', {...ref('04-tomato-beef'), score: 5}),
  event('tomato-beef-cooked', '2026-11-07', 'xu', 'cook', ref('04-tomato-beef')),
  // Week 2. A voice note suggests an allergy. Nobody confirms it.
  shrimpSuggestion,
  event('old-perch-cook', '2026-11-14', 'xu', 'cook', ref('03-steamed-perch')),
  // Week 3. The household retracts a temporary avoidance and changes a request.
  event('swap-first', '2026-11-18', 'tao', 'swap', {
    removedRecipe: ref('04-tomato-beef'), addedRecipe: ref('05-scallion-chicken'),
  }),
  mushroomRetraction,
  event('ginger-cook-first', '2026-11-21', 'xu', 'cook', ref('02-ginger-chicken')),
  // Week 4. Another swap and fresh ratings reinforce the preference change.
  event('swap-second', '2026-11-24', 'zhou', 'swap', {
    removedRecipe: ref('04-tomato-beef'), addedRecipe: ref('05-scallion-chicken'),
  }),
  event('tomato-beef-rated-low', '2026-11-25', 'tao', 'rating', {...ref('04-tomato-beef'), score: 2}),
  event('scallion-chicken-liked', '2026-11-25', 'tao', 'rating', {...ref('05-scallion-chicken'), score: 5}),
  event('ginger-cook-second', '2026-11-27', 'xu', 'cook', ref('02-ginger-chicken')),
  event('cabbage-cook', '2026-11-29', 'zhou', 'cook', ref('veg-cabbage')),
  event('cabbage-leftover', '2026-11-29', 'zhou', 'leftover', {...ref('veg-cabbage'), servings: 2}),
]
