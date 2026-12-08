import type{Recipe}from'@cooking-atlas/shared'

export type MealConstraints = {
  restrictions: string[]
  maxMinutes?: number
  vegetarian?: boolean
  vegan?: boolean
  staplePolicy?: 'auto' | 'none'
  excludedRecipeIds?: string[]
}

export type MealInput={
 recipes:Recipe[];servings:number;mealType:'lunch'|'dinner'
 favoriteRecipeIds:string[];recentRecipeIds:string[];requestedRecipeIds:string[];restrictions:string[]
 allowNewSuggestions:boolean
 /** 主食策略：auto=有候选且未安排一餐式主食时自动配一份（默认）；none=用户明确本餐不安排主食 */
 staplePolicy?:'auto'|'none'
 /** 用户在主食选择器中明确选择的主食菜谱 id */
 stapleRecipeId?:string|null
 /** 本餐明确删除/排除的菜谱 id：退出推荐候选（普通候选与自动主食位都不再选回），重新主动加入前不恢复 */
 excludedRecipeIds?:string[]
 constraints?:MealConstraints
}

/**
 * 分类优先于标题关键词：明确分类的菜不被标题字面误读
 * （「主食」分类的牛肉汤面是主食而非汤羹；「汤羹」分类仍是汤）。
 * 标题关键词仅在分类不属于已知特定分类（荤菜/素菜/汤羹/主食/家常菜/甜品）时兜底。
 */
const KNOWN_CATS=['荤菜','素菜','汤羹','主食','家常菜','甜品']
export function isStapleRecipe(r:Pick<Recipe,'title'|'category'>):boolean{
 if(r.category==='主食')return true
 if(KNOWN_CATS.includes(r.category))return false
 return /饭|面|粉|粥|馒头|饺子/.test(r.title)
}
/** 菜肴结构角色：staple 主食 / soup 汤 / veg 素 / main 荤 */
export function dishRole(r:Pick<Recipe,'title'|'category'>):'main'|'veg'|'soup'|'staple'{
 if(isStapleRecipe(r))return'staple'
 if(r.category==='汤羹'||/汤|羹/.test(r.title))return'soup'
 if(r.category==='素菜'||/素|蔬/.test(r.category))return'veg'
 return'main'
}
/** 主食类型：side 配餐主食（米饭/馒头，搭配菜肴）；meal 一餐式主食（汤面/炒饭/饺子，本身是这餐主体） */
export function stapleKind(r:Pick<Recipe,'title'|'category'>):'side'|'meal'{
 return /面|粉|饺|炒饭|拌饭|盖饭|煲仔/.test(r.title)?'meal':'side'
}

const FOOD_GROUPS = [
  {name: '鸡蛋', aliases: ['蛋', '蛋类', '禽蛋'], ingredients: ['鸭蛋', '鹅蛋', '鹌鹑蛋', '蛋清', '蛋白液', '蛋液', '蛋黄', '皮蛋', '咸蛋', '炒蛋', '蒸蛋', '荷包蛋', '蛋花', '蛋羹']},
  {name: '牛奶', aliases: ['奶', '奶制品', '乳制品', '牛乳'], ingredients: ['羊奶', '乳粉', '奶粉', '乳糖', '乳清', '奶酪', '芝士', '奶油', '酸奶', '炼乳', '黄油']},
  {name: '花生', aliases: ['落花生'], ingredients: []},
  {name: '辣椒', aliases: ['辣', '辣味', '辣的'], ingredients: ['小米辣', '辣酱', '辣油', '辣子', '红油', '剁椒', '泡椒', '豆瓣酱', '郫县豆瓣']},
  {name: '坚果', aliases: ['树坚果'], ingredients: ['核桃', '杏仁', '扁桃仁', '巴旦木', '腰果', '榛子', '开心果', '碧根果', '夏威夷果', '松子', '栗子', '榧子']},
  {name: '海鲜', aliases: ['海产', '水产'], ingredients: ['鱼', '虾', '蟹', '蚝', '蛤', '贝', '鲍', '海参', '鱿鱼', '鲜贝']},
  {name: '甲壳类', aliases: [], ingredients: ['虾', '蟹']},
  {name: '贝类', aliases: [], ingredients: ['蚝', '蛤', '贝', '鲍']},
  {name: '大豆', aliases: ['黄豆', '豆制品'], ingredients: ['豆腐', '豆浆', '豆皮', '腐竹', '千张', '酱油', '豆豉', '豉油', '生抽', '老抽']},
  {name: '小麦', aliases: ['小麦粉'], ingredients: ['面粉', '麦麸', '面筋', '面条', '面包', '馒头', '饺子皮']},
  {name: '番茄', aliases: ['西红柿'], ingredients: []},
  {name: '芝麻', aliases: [], ingredients: ['香油']},
]

// 食材限制使用图鉴的标注，常见别名和复合食材名称也需要参与判断。
function normalizeFood(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

/** Missing attendance means all members. An empty list applies only household restrictions. */
export function restrictionsForDay(
  familyRestrictions: ReadonlyArray<{memberName?: string; ingredient: string}>,
  day: {presentMemberNames?: readonly string[]},
): string[] {
  const present = day.presentMemberNames && new Set(day.presentMemberNames.map(normalizeFood))
  return [...new Set(familyRestrictions.filter(({memberName}) => {
    const member = normalizeFood(memberName ?? '')
    return !present || !member || present.has(member)
  }).map(({ingredient}) => ingredient))]
}

function hasRestrictedFood(foods: string[], value: string): boolean {
  const term = normalizeFood(value)
  const group = FOOD_GROUPS.find(group => group.name === term || group.aliases.includes(term))
  if (!group) return foods.some(food => food.includes(term))
  return foods.some(food => [group.name, ...group.ingredients].some(ingredient => food.includes(ingredient)) ||
    group.aliases.some(alias => alias.length === 1 ? food === alias : food.includes(alias)))
}

/** 解析请求中的常用食材写法，同时保留指向某种坚果或海产的具体限制。 */
export function knownMealRestriction(value: string, recipes: Recipe[]): string | undefined {
  const term = normalizeFood(value)
  const group = FOOD_GROUPS.find(group => group.name === term || group.aliases.includes(term))
  if (group) return group.name
  if (FOOD_GROUPS.some(group => group.ingredients.includes(term)) || recipes.some(recipe => recipe.ingredients.some(ingredient => {
    const name = normalizeFood(ingredient.name)
    return name === term || (term.length > 1 && name.includes(term))
  }))) return term
  return undefined
}

const ANIMAL_FOOD = /肉|排骨|猪|牛骨|牛杂|牛油|鸡(?!蛋)|鸭(?!蛋)|鹅(?!蛋)|火腿|腊肠|香肠|培根|鱼|虾|蟹|蚝|蛤|扇贝|海参|鲍|鲜贝|干贝|鱿鱼|墨鱼|章鱼|荤油|荤汤|骨汤|高汤/
const PLANT_NAMES = /素肉|植物肉|鱼香|鱼腥草|素鸡|鸡腿菇|鸡枞|鸡毛菜|牛肝菌|蟹味菇|虾子花/g

/** 返回本餐候选、手动选菜及确认共用的拒绝原因。 */
export function mealConstraintViolation(recipe: Recipe, constraints: MealConstraints): string | undefined {
  const restrictions = constraints.restrictions.filter(restriction => restriction.trim())
  const {maxMinutes, vegetarian, vegan} = constraints
  if ((restrictions.length || vegetarian || vegan) && (!recipe.ingredients.length || recipe.ingredients.some(i => !i.name.trim()))) {
    return `${recipe.title}缺少完整食材，无法核对本餐过敏或忌口限制。`
  }
  const foods = [recipe.title, ...recipe.ingredients.flatMap(ingredient => [ingredient.name, ingredient.note ?? ''])].map(normalizeFood)
  if (restrictions.some(restriction => hasRestrictedFood(foods, restriction))) {
    return `${recipe.title}与家庭过敏或忌口限制冲突。`
  }
  if ((vegetarian || vegan) && (recipe.category === '荤菜' || foods.some(food => ANIMAL_FOOD.test(food.replace(PLANT_NAMES, ''))))) {
    return `${recipe.title}含荤食，不符合本餐素食要求。`
  }
  if (vegan && ['蜂蜜', '鸡蛋', '牛奶'].some(food => hasRestrictedFood(foods, food))) {
    return `${recipe.title}不符合本餐纯素要求。`
  }
  if (maxMinutes !== undefined && (!Number.isFinite(recipe.cookingMinutes) || recipe.cookingMinutes <= 0 || recipe.cookingMinutes > maxMinutes)) {
    return `${recipe.title}不符合每道菜 ${maxMinutes} 分钟的上限。`
  }
  if (constraints.staplePolicy === 'none' && isStapleRecipe(recipe)) return `本餐不安排主食，${recipe.title}未纳入。`
  if (constraints.excludedRecipeIds?.includes(recipe.id)) return `${recipe.title}已在本餐排除。`
  return undefined
}

const RECENT_PENALTY=4
export function recommendMeal(x:MealInput){
 const n=Math.max(1,Math.min(20,Math.floor(x.servings||1)))
 const warnings:string[]=[]
 // 本餐明确排除（掌勺者删除）优先于一切：退出候选池，普通填充与自动主食位都不会选回
 const excluded=new Set([...(x.excludedRecipeIds||[]),...(x.constraints?.excludedRecipeIds||[])])
 const staplePolicy=x.staplePolicy==='none'||x.constraints?.staplePolicy==='none'?'none':'auto'
 const constraints:MealConstraints={...x.constraints,restrictions:[...new Set([...x.restrictions,...(x.constraints?.restrictions||[])])],staplePolicy}
 const pool=x.recipes.filter(r=>!excluded.has(r.id))
 const available=pool.filter(r=>!mealConstraintViolation(r,constraints))

 // 明确请求（家人点菜/手动锁定）保证保留：可用者全部入组，不受菜数上限约束
 const requested=available.filter(r=>x.requestedRecipeIds.includes(r.id))
 for (const recipe of x.recipes) {
  if (!x.requestedRecipeIds.includes(recipe.id)) continue
  const reason = mealConstraintViolation(recipe, {...constraints, excludedRecipeIds: [...excluded]})
  if (reason) warnings.push(`家人点菜未纳入：${reason}`)
 }

 // 主食意图
 let staplePick:Recipe|undefined
 if(x.stapleRecipeId){
  staplePick=available.find(r=>r.id===x.stapleRecipeId&&isStapleRecipe(r))
  if(!staplePick)warnings.push('所选主食不符合本餐限制或已不可用，未纳入。')
 }
 const requestedStaples=requested.filter(r=>dishRole(r)==='staple')
 const mealMainPicked=requestedStaples.some(r=>stapleKind(r)==='meal')||(staplePick?stapleKind(staplePick)==='meal':false)

 // 菜肴（荤/素/汤）目标数：一餐式主食已是这餐主体时，只配少量菜，不机械补齐
 const dishTarget=mealMainPicked?(n<=2?1:2):(n===1?1:n<=2?3:n<=4?4:n<=6?5:6)

 const score=(r:Recipe)=>(x.requestedRecipeIds.includes(r.id)?8:0)+(x.favoriteRecipeIds.includes(r.id)?5:0)-(x.recentRecipeIds.includes(r.id)?RECENT_PENALTY:0)
 const ordered=[...available].sort((a,b)=>score(b)-score(a))
 const picked:Recipe[]=[...requested]
 const dishCount=()=>picked.filter(r=>dishRole(r)!=='staple').length
 for(const want of(n===1?['main']:['main','veg','soup','main'])as('main'|'veg'|'soup')[]){
  if(dishCount()>=dishTarget)break
  const r=ordered.find(v=>dishRole(v)===want&&!picked.some(p=>p.id===v.id))
  if(r)picked.push(r)
 }
 for(const r of ordered){
  if(dishCount()>=dishTarget)break
  if(dishRole(r)!=='staple'&&!picked.some(p=>p.id===r.id))picked.push(r)
 }
 if(dishCount()<dishTarget&&!mealMainPicked)warnings.push('图鉴菜谱数量有限，未达到建议菜品数量。')

 // 主食位：不计入菜肴上限，不会被普通菜数截断
 let staple=staplePick
 if(!staple&&staplePolicy!=='none'&&!mealMainPicked&&requestedStaples.length===0){
  const side=ordered.find(v=>dishRole(v)==='staple'&&stapleKind(v)==='side'&&!picked.some(p=>p.id===v.id))
  const meal=ordered.find(v=>dishRole(v)==='staple'&&stapleKind(v)==='meal'&&!picked.some(p=>p.id===v.id))
  staple=side||meal
 }
 if(staple&&!picked.some(p=>p.id===staple.id))picked.push(staple)
 const hasStapleItem=picked.some(r=>dishRole(r)==='staple')
 if(staplePolicy!=='none'&&!hasStapleItem&&!mealMainPicked){
  warnings.push(pool.some(isStapleRecipe)
   ?'现有主食与本餐限制冲突，未纳入主食。'
   :x.recipes.some(isStapleRecipe)
    ?'主食已在本餐排除：可重新选择主食，或在图鉴录入主食。'
    :'这餐还没选主食：可在点菜页选择主食，或在图鉴录入主食。')
 }
 if(!x.recipes.length)warnings.push('图鉴暂无菜谱，无法推荐已有菜。')

 return{
  items:picked.map(recipe=>({
   recipe,title:recipe.title,source:'library' as const,
   reason:x.requestedRecipeIds.includes(recipe.id)?'响应家人点菜':dishRole(recipe)==='staple'?'搭配主食':x.favoriteRecipeIds.includes(recipe.id)?'符合家庭偏好':'兼顾菜品结构与多样性'
  })),
  warnings,
  newDishSuggestions:x.allowNewSuggestions&&dishCount()<dishTarget&&!mealMainPicked
   ?['可以考虑新增一道时令蔬菜或家常主菜（尚未加入图鉴，需人工确认菜谱）']
   :[]
 }
}
