import Taro from '@tarojs/taro'
import type{Recipe,MealRequest,MealPlan,ShoppingList,Ingredient}from'@cooking-atlas/shared'
import{demoFamilyProfile,demoRecipes,demoSampleCoverIds}from'../state/demo'
import{mealConstraintViolation,recommendMeal}from'@cooking-atlas/meal-engine'
import type{MealConstraints}from'@cooking-atlas/meal-engine'
import{buildShoppingList,FRIDGE_POSSIBLE_NOTE,PANTRY_POSSIBLE_NOTE}from'@cooking-atlas/shopping-engine'
import type{ShoppingBuildOptions}from'@cooking-atlas/shopping-engine'
import{apiRequest,getActiveSpaceId,getAccessToken}from'./api'

export type CookingLog={id:string;spaceId:string;recipeId:string;mealPlanId?:string|null;cookedAt:string;photos:string[];notes:string;rating?:number|null;createdById:string}
type ConfirmedMeal={mealPlan:MealPlan;shoppingList:ShoppingList}
export type Store={recipes:Recipe[];requests:MealRequest[];plan:MealPlan|null;shopping:ShoppingList|null;favoriteIds:string[];cookingLogs:CookingLog[];sampleCoverIds?:string[];weeklyMeals?:Record<string,ConfirmedMeal>}
const KEY='cooking-atlas-demo'
const empty:Store={recipes:[],requests:[],plan:null,shopping:null,favoriteIds:[],cookingLogs:[]}
// 演示模式从空菜单开始：点菜→确认→采购的完整流程由本地引擎跑通并持久化
const demoInitial:Store={...empty,recipes:demoRecipes,sampleCoverIds:demoSampleCoverIds}
const legacySampleIds=new Map([['r1','r01'],['r2','r02'],['r3','r03'],['r4','r04'],['r5','r05']])

export function isDemoMode(){return process.env.TARO_APP_DEMO_MODE==='true'}

// ---------- 服务端行 → 领域类型映射（身份/时间以服务端为准） ----------
function mapRecipe(r:any):Recipe{
 return{id:r.id,spaceId:r.spaceId,title:r.title,category:r.category,coverUrl:'',coverKey:r.coverKey??undefined,servings:r.servings,cookingMinutes:r.cookingMinutes,difficulty:r.difficulty,description:r.description,ingredients:(r.ingredients||[]) as Ingredient[],steps:r.steps||[],createdBy:r.createdById,createdAt:typeof r.createdAt==='string'?r.createdAt:new Date(r.createdAt).toISOString(),updatedAt:typeof r.updatedAt==='string'?r.updatedAt:new Date(r.updatedAt).toISOString(),source:'manual',version:r.version}
}
function mapRequest(r:any):MealRequest{
 return{id:r.id,spaceId:r.spaceId,memberId:r.userId,mealDate:typeof r.mealDate==='string'?r.mealDate:new Date(r.mealDate).toISOString(),mealType:r.mealType,servings:r.servings,recipeIds:r.recipeIds||[],note:r.note||'',status:r.status,createdAt:typeof r.createdAt==='string'?r.createdAt:new Date(r.createdAt).toISOString()}
}
function mapPlan(p:any):MealPlan{
 return{id:p.id,spaceId:p.spaceId,title:p.title,mealType:p.mealType,servings:p.servings,status:p.status,items:(p.items||[]).map((x:any)=>({recipeId:x.recipeId,recipeTitle:x.recipeTitle,servings:x.servings,plannedServings:x.plannedServings,source:x.source,snapshotIngredients:x.snapshotIngredients||[],suggestionNote:x.suggestionNote,recipeVersion:x.recipeVersion})),createdAt:typeof p.createdAt==='string'?p.createdAt:new Date(p.createdAt).toISOString(),confirmedAt:p.confirmedAt?(typeof p.confirmedAt==='string'?p.confirmedAt:new Date(p.confirmedAt).toISOString()):undefined}
}
function mapList(l:any):ShoppingList{
 return{id:l.id,spaceId:l.spaceId,mealPlanId:l.mealPlanId,title:l.title,status:l.status,items:l.items||[],createdAt:typeof l.createdAt==='string'?l.createdAt:new Date(l.createdAt).toISOString(),updatedAt:typeof l.updatedAt==='string'?l.updatedAt:new Date(l.updatedAt).toISOString()}
}
function mapLog(l:any):CookingLog{
 return{id:l.id,spaceId:l.spaceId,recipeId:l.recipeId,mealPlanId:l.mealPlanId,cookedAt:typeof l.cookedAt==='string'?l.cookedAt:new Date(l.cookedAt).toISOString(),photos:l.photos||[],notes:l.notes||'',rating:l.rating,createdById:l.createdById}
}

// ---------- 内存缓存：同步读（UI 渲染），异步刷新（bootstrap/写后） ----------
let cache:Store=isDemoMode()?readDemo():empty
let nextDemoPlan=0
let nextDemoLog=0
function readDemo():Store{
 let stored:Store|null
 try{stored=Taro.getStorageSync(KEY) as Store|null}catch{return demoInitial}
 if(!stored||!Array.isArray(stored.recipes))return demoInitial
 const migrated=migrateDemo(stored)
 if(migrated!==stored){
  // 写入失败时仍可使用迁移后的内存数据，保留原存储供下次重试。
  try{writeDemo(migrated)}catch{}
 }
 return migrated
}

function migrateDemo(store:Store):Store{
 const aliases=new Map(legacySampleIds)
 const replacements:Recipe[]=[]
 let changed=false
 for(const[legacyId,id] of legacySampleIds){
  const previous=store.recipes.find(recipe=>recipe.id===legacyId)
  if(!previous)continue
  const current=store.recipes.find(recipe=>recipe.id===id)
  if(previous.spaceId!=='family-demo'||previous.createdBy!=='owner-demo'||(previous.version>1&&(current?.version??1)>1)){
   // 两个版本都已经由用户编辑时保留各自的菜谱与引用。
   aliases.delete(legacyId)
   continue
  }
  changed=true
  if(previous.version>1)replacements.push({...previous,id})
 }
 const recipes=[...store.recipes.filter(recipe=>!aliases.has(recipe.id)&&!replacements.some(replacement=>replacement.id===recipe.id)),...replacements]
 const missing=demoRecipes.filter(seed=>!recipes.some(recipe=>recipe.id===seed.id))
 const mapId=(id:string)=>{
  const next=aliases.get(id)
  if(next)changed=true
  return next??id
 }
 const mapIds=(ids:string[])=>[...new Set(ids.map(mapId))]
 const mapIngredients=(ingredients:Ingredient[])=>ingredients.map(ingredient=>ingredient.sourceRecipeIds
  ?{...ingredient,sourceRecipeIds:mapIds(ingredient.sourceRecipeIds)}:ingredient)
 const sampleCoverIds:string[]=[]
 const mappedRecipes=[...missing,...recipes].map(recipe=>{
  const sampleId=legacySampleIds.get(recipe.id)??recipe.id
  const cover=demoSampleCoverIds.includes(sampleId)?demoRecipes.find(seed=>seed.id===sampleId)?.coverUrl:undefined
  const asset=sampleId==='r04'?'sample-rice':'sample-noodles'
  if(cover&&(recipe.coverUrl===cover||recipe.coverUrl?.includes('/'+asset))){
   sampleCoverIds.push(recipe.id)
   if(recipe.coverUrl!==cover){recipe={...recipe,coverUrl:cover};changed=true}
  }
  return {...recipe,ingredients:mapIngredients(recipe.ingredients)}
 })
 const favoriteIds=mapIds(store.favoriteIds??[])
 const requests=(store.requests??[]).map(request=>({...request,recipeIds:mapIds(request.recipeIds)}))
 const cookingLogs=(store.cookingLogs??[]).map(log=>({...log,recipeId:mapId(log.recipeId)}))
 // 仅迁移 ID 引用，已确认的食材用量、采购状态和制作记录保留原值。
 const plan=store.plan&&{...store.plan,items:store.plan.items.map(item=>({
  ...item,recipeId:item.recipeId===undefined?undefined:mapId(item.recipeId),snapshotIngredients:mapIngredients(item.snapshotIngredients),
 }))}
 const shopping=store.shopping&&{...store.shopping,items:store.shopping.items.map(item=>({...item,sourceRecipeIds:mapIds(item.sourceRecipeIds)}))}
 const coversChanged=store.sampleCoverIds?.length!==sampleCoverIds.length||sampleCoverIds.some(id=>!store.sampleCoverIds?.includes(id))
 return changed||missing.length||coversChanged||!store.favoriteIds||!store.cookingLogs||!store.requests
  ?{...store,recipes:mappedRecipes,requests,plan:plan??null,shopping:shopping??null,favoriteIds,cookingLogs,sampleCoverIds}:store
}
function writeDemo(s:Store){Taro.setStorageSync(KEY,s);return s}
function spaceId(){const id=getActiveSpaceId();if(!id)throw new Error('NO_ACTIVE_SPACE');return id}

function withFamilyRestrictions(constraints?:MealConstraints,restrictions:string[]=[]):MealConstraints{
 const family=isDemoMode()?demoFamilyProfile.restrictions.map(r=>r.ingredient):[]
 return {...constraints,restrictions:[...new Set([...family,...restrictions,...(constraints?.restrictions??[])])]}
}

export const repository={
 getStore():Store{return cache},

 recipeConstraintViolation(recipeId:string,constraints?:MealConstraints):string|undefined{
  const recipe=cache.recipes.find(r=>r.id===recipeId)
  if(!recipe)return '菜谱已不存在，请重新选择。'
  return mealConstraintViolation(recipe,withFamilyRestrictions(constraints))
 },

 /** 从 API 全量刷新当前空间数据；未登录/无空间时保持空缓存 */
 async refresh():Promise<Store>{
  if(isDemoMode()){cache=readDemo();return cache}
  if(!getAccessToken()||!getActiveSpaceId()){cache=empty;return cache}
  const sid=spaceId()
  const[recipes,plans,lists,favorites,logs]=await Promise.all([
   apiRequest<any[]>('/api/recipes?spaceId='+encodeURIComponent(sid)),
   apiRequest<any[]>('/api/meal-plans?spaceId='+encodeURIComponent(sid)),
   apiRequest<any[]>('/api/shopping-lists?spaceId='+encodeURIComponent(sid)),
   apiRequest<any[]>('/api/favorites?spaceId='+encodeURIComponent(sid)),
   apiRequest<any[]>('/api/cooking-logs?spaceId='+encodeURIComponent(sid))
  ])
  const mappedPlans=plans.map(mapPlan)
  const mappedLists=lists.map(mapList)
  cache={
   recipes:recipes.map(mapRecipe),
   requests:cache.requests,
   plan:mappedPlans.find(p=>p.status==='confirmed')||mappedPlans[0]||null,
   shopping:mappedLists[0]||null,
   favoriteIds:favorites.map((f:any)=>f.recipeId),
   cookingLogs:logs.map(mapLog)
  }
  return cache
 },

 /** owner 汇总点菜请求（仅 owner 可调用，member 调用会 403） */
 async refreshRequests():Promise<MealRequest[]>{
  if(isDemoMode())return cache.requests
  const rows=await apiRequest<any[]>('/api/meal-requests?spaceId='+encodeURIComponent(spaceId()))
  cache={...cache,requests:rows.map(mapRequest)}
  return cache.requests
 },

 async createRecipe(input:{title:string;category?:string;coverUrl?:string;coverKey?:string;servings?:number;cookingMinutes?:number;difficulty?:string;description?:string;ingredients:Ingredient[];steps:{content:string}[]}):Promise<Recipe>{
  const now=new Date().toISOString()
  if(isDemoMode()){
   // 演示模式本地可写（localStorage 持久化）；成品照存 dataURL，不上传
   const recipe:Recipe={id:'d'+Date.now().toString(36),spaceId:'family-demo',title:input.title,category:input.category||'家常菜',coverUrl:input.coverUrl||'',coverKey:undefined,servings:input.servings||2,cookingMinutes:input.cookingMinutes||0,difficulty:input.difficulty||'待补充',description:input.description||'',ingredients:input.ingredients,steps:input.steps,createdBy:'demo',createdAt:now,updatedAt:now,source:'manual',version:1}
   cache={...cache,recipes:[recipe,...cache.recipes]};writeDemo(cache);return recipe
  }
  const r=await apiRequest<any>('/api/recipes','POST',{spaceId:spaceId(),...input})
  const recipe=mapRecipe(r)
  cache={...cache,recipes:[recipe,...cache.recipes]}
  return recipe
 },

 async updateRecipe(id:string,input:{title:string;category:string;coverKey?:string|null;coverUrl?:string;servings:number;cookingMinutes:number;difficulty:string;description?:string;ingredients:Ingredient[];steps:{content:string}[]}):Promise<Recipe>{
  if(isDemoMode()){
   const old=cache.recipes.find(x=>x.id===id);if(!old)throw new Error('RECIPE_NOT_FOUND')
   const recipe:Recipe={...old,...input,coverUrl:input.coverUrl??old.coverUrl,updatedAt:new Date().toISOString(),version:(old.version||1)+1}
   cache={...cache,recipes:cache.recipes.map(x=>x.id===id?recipe:x)};writeDemo(cache);return recipe
  }
  const r=await apiRequest<any>('/api/recipes/'+id,'PUT',{spaceId:spaceId(),...input})
  const recipe=mapRecipe(r)
  cache={...cache,recipes:cache.recipes.map(x=>x.id===id?recipe:x)}
  return recipe
 },

 async deleteRecipe(id:string):Promise<void>{
  if(isDemoMode()){
   cache={...cache,recipes:cache.recipes.filter(x=>x.id!==id),favoriteIds:cache.favoriteIds.filter(x=>x!==id)}
   writeDemo(cache)
   return
  }
  await apiRequest('/api/recipes/'+id+'?spaceId='+encodeURIComponent(spaceId()),'DELETE')
  cache={...cache,recipes:cache.recipes.filter(x=>x.id!==id),favoriteIds:cache.favoriteIds.filter(x=>x!==id)}
 },

 async toggleFavorite(recipeId:string):Promise<boolean>{
  if(isDemoMode()){
   const has=cache.favoriteIds.includes(recipeId)
   cache={...cache,favoriteIds:has?cache.favoriteIds.filter(x=>x!==recipeId):[...cache.favoriteIds,recipeId]}
   writeDemo(cache);return !has
  }
  const r=await apiRequest<{favorite:boolean}>('/api/recipes/'+recipeId+'/favorite','POST',{spaceId:spaceId()})
  cache={...cache,favoriteIds:r.favorite?[...cache.favoriteIds,recipeId]:cache.favoriteIds.filter(x=>x!==recipeId)}
  return r.favorite
 },

 async submitMealRequest(input:{mealType:'lunch'|'dinner';servings:number;recipeIds:string[];note?:string}):Promise<MealRequest>{
  if(isDemoMode()){
   const req:MealRequest={id:'q'+Date.now().toString(36),spaceId:'family-demo',memberId:'demo-member',mealDate:new Date().toISOString(),mealType:input.mealType,servings:input.servings,recipeIds:input.recipeIds,note:input.note||'',status:'submitted',createdAt:new Date().toISOString()}
   cache={...cache,requests:[req,...cache.requests]};writeDemo(cache);return req
  }
  const r=await apiRequest<any>('/api/meal-requests','POST',{spaceId:spaceId(),...input})
  const req=mapRequest(r)
  cache={...cache,requests:[req,...cache.requests]}
  return req
 },

 async recommend(input:{servings:number;mealType:'lunch'|'dinner';requestedRecipeIds?:string[];restrictions?:string[];constraints?:MealConstraints;staplePolicy?:'auto'|'none';stapleRecipeId?:string|null;excludedRecipeIds?:string[]}){
  if(isDemoMode()){
   // 演示模式用本地配餐引擎（与服务端同一套规则），不冒充 AI
   const rec=recommendMeal({recipes:cache.recipes,servings:input.servings,mealType:input.mealType,favoriteRecipeIds:cache.favoriteIds,recentRecipeIds:cache.cookingLogs.slice(0,5).map(l=>l.recipeId),requestedRecipeIds:input.requestedRecipeIds||[],restrictions:[],constraints:withFamilyRestrictions(input.constraints,input.restrictions),allowNewSuggestions:true,staplePolicy:input.staplePolicy,stapleRecipeId:input.stapleRecipeId??null,excludedRecipeIds:input.excludedRecipeIds||[]})
   return{items:rec.items.map(x=>({recipeId:x.recipe.id,title:x.title,source:x.source,servings:x.recipe.servings,snapshotIngredients:x.recipe.ingredients,recipeVersion:x.recipe.version||1,reason:x.reason})),warnings:rec.warnings,newDishSuggestions:rec.newDishSuggestions}
  }
  return apiRequest<{items:{recipeId:string;title:string;source:string;servings:number;snapshotIngredients:Ingredient[];recipeVersion:number;reason:string}[];warnings:string[];newDishSuggestions:string[]}>('/api/meal-recommendations','POST',{spaceId:spaceId(),favoriteRecipeIds:cache.favoriteIds,...input})
 },

 /**
  * 换一组推荐（本地引擎，演示/真实 API 同一套确定性规则）：
  * 保留满足本餐约束的家人点菜与手动锁定，其余当前候选降低优先级。
  */
 reroll(input:{servings:number;mealType:'lunch'|'dinner';protect:string[];current:string[];constraints?:MealConstraints;staplePolicy?:'auto'|'none';stapleRecipeId?:string|null;excludedIds?:string[]}){
  const rec=recommendMeal({
   recipes:cache.recipes,servings:input.servings,mealType:input.mealType,
   favoriteRecipeIds:cache.favoriteIds,
   recentRecipeIds:input.current.filter(id=>!input.protect.includes(id)),
   requestedRecipeIds:input.protect.filter(id=>cache.recipes.some(r=>r.id===id)),
   restrictions:[],constraints:withFamilyRestrictions(input.constraints),allowNewSuggestions:false,
   staplePolicy:input.staplePolicy,stapleRecipeId:input.stapleRecipeId??null,
   excludedRecipeIds:input.excludedIds||[],
  })
  const ids=rec.items.map(x=>x.recipe.id)
  const changed=input.current.filter(id=>!ids.includes(id)&&!input.protect.includes(id)).length
  const kept=input.protect.filter(id=>ids.includes(id)).length
  return{items:rec.items.map(x=>({recipeId:x.recipe.id,title:x.title,source:x.source,servings:x.recipe.servings,snapshotIngredients:x.recipe.ingredients,recipeVersion:x.recipe.version||1,reason:x.reason})),warnings:rec.warnings,newDishSuggestions:rec.newDishSuggestions,changed,keptProtected:kept}
 },

 /** owner 确认菜单：快照项 servings=原配方份数、plannedServings=本项计划份数（缺省整桌人数）。
  *  API 与 demo 同一语义；采购换算 = 原用量 × plannedServings / servings（shopping-engine）。 */
 async confirmPlan(input:{title:string;mealType:'lunch'|'dinner';servings:number;recipeIds:string[];portions?:Record<string,number>;constraints?:MealConstraints},
  demoWeek?:{key:string;pantryNames:string[]}):Promise<MealPlan>{
  const uniqueIds=[...new Set(input.recipeIds)]
  if(!uniqueIds.length)throw new Error('请先选择菜品。')
  if(isDemoMode()){
   const now=new Date().toISOString()
   const saved=demoWeek && cache.weeklyMeals?.[demoWeek.key]
   if(saved){
    cache=writeDemo({...cache,plan:saved.mealPlan,shopping:saved.shoppingList})
    return saved.mealPlan
   }
   const constraints=demoWeek ? input.constraints || {restrictions:[]} : withFamilyRestrictions(input.constraints)
   const items=uniqueIds.map(id=>{
    const r=cache.recipes.find(x=>x.id===id)
    if(!r)throw new Error('菜谱已不存在，请重新选择。')
    const violation=mealConstraintViolation(r,constraints)
    if(violation)throw new Error(violation)
    return{recipeId:id,recipeTitle:r.title,servings:r.servings||2,plannedServings:input.portions?.[id]||input.servings,source:'library' as const,snapshotIngredients:r.ingredients.map(ingredient=>({...ingredient})),recipeVersion:r.version||1}
   })
   const plan:MealPlan={id:`p${Date.now().toString(36)}-${++nextDemoPlan}`,spaceId:'family-demo',title:input.title,mealType:input.mealType,servings:input.servings,status:'confirmed',items,createdAt:now,confirmedAt:now}
   if(demoWeek){
    const shopping=buildShoppingList(plan,{fridgeItems:demoWeek.pantryNames})
    const weeklyMeals={...cache.weeklyMeals,[demoWeek.key]:{mealPlan:plan,shoppingList:shopping}}
    cache=writeDemo({...cache,plan,shopping,weeklyMeals})
    return plan
   }
   const requests=cache.requests.map(q=>q.status==='submitted'&&q.recipeIds.some(id=>uniqueIds.includes(id))?{...q,status:'included' as const}:q)
   cache=writeDemo({...cache,plan,requests});return plan
  }
  const portions=Object.entries(input.portions||{}).map(([recipeId,servings])=>({recipeId,servings}))
  const p=await apiRequest<any>('/api/meal-plans','POST',{spaceId:spaceId(),title:input.title,mealType:input.mealType,servings:input.servings,recipeIds:uniqueIds,portions,constraints:input.constraints})
  const plan=mapPlan(p)
  cache={...cache,plan}
  return plan
 },

 useWeeklyMeal(space:string, mealPlan:MealPlan, shoppingList:ShoppingList):ShoppingList{
  if(spaceId()!==space || mealPlan?.spaceId!==space || shoppingList?.spaceId!==space || shoppingList.mealPlanId!==mealPlan.id){
   throw new Error('家庭或买菜清单已变化，请重新打开本周安排。')
  }
  const list=mapList(shoppingList)
  cache={...cache,plan:mapPlan(mealPlan),shopping:list}
  return list
 },

 async generateShopping(planId:string,prestock?:ShoppingBuildOptions):Promise<ShoppingList>{
  if(isDemoMode()){
   const plan=cache.plan?.id===planId&&cache.plan.status==='confirmed'?cache.plan:null
   if(!plan)throw new Error('PLAN_NOT_FOUND')
   if(cache.shopping?.mealPlanId===plan.id)return cache.shopping
   const list=buildShoppingList(plan,prestock)
   cache=writeDemo({...cache,shopping:list});return list
  }
  const l=await apiRequest<any>('/api/meal-plans/'+planId+'/shopping-list','POST',{spaceId:spaceId()})
  let list=mapList(l)
  cache={...cache,shopping:list}
  if(prestock&&(prestock.fridgeItems?.length||prestock.pantryItems?.length)&&cache.plan?.id===planId){
   const preview=buildShoppingList(cache.plan,prestock)
   const keyOf=(x:{name:string;unit:string})=>x.name.trim().toLowerCase()+'|'+x.unit.trim().toLowerCase()
   const preNote=new Map(preview.items.filter(x=>x.note===FRIDGE_POSSIBLE_NOTE||x.note===PANTRY_POSSIBLE_NOTE).map(x=>[keyOf(x),x.note]))
   list={
    ...list,
    items:list.items.map(it=>{
     const note=preNote.get(keyOf(it))
     return it.status==='needed'&&!it.note&&note!==undefined?{...it,note}:it
    }),
   }
   cache={...cache,shopping:list}
  }
  return list
 },

 async updateShoppingItem(itemId:string,patch:{status:'needed'|'have'|'purchased';quantity?:number|null;note?:string}):Promise<ShoppingList>{
  if(isDemoMode()){
   if(!cache.shopping)throw new Error('NO_SHOPPING_LIST')
   const list:ShoppingList={...cache.shopping,items:cache.shopping.items.map(i=>i.id===itemId?{...i,...patch}:i),updatedAt:new Date().toISOString()}
   const key=Object.keys(cache.weeklyMeals||{}).find(id=>cache.weeklyMeals?.[id].shoppingList.id===list.id)
   const weeklyMeals=key?{...cache.weeklyMeals,[key]:{...cache.weeklyMeals![key],shoppingList:list}}:cache.weeklyMeals
   cache=writeDemo({...cache,shopping:list,weeklyMeals});return list
  }
  const{note,...apiPatch}=patch
  const l=await apiRequest<any>('/api/shopping-lists/'+cache.shopping!.id+'/items/'+itemId,'PATCH',{spaceId:spaceId(),...apiPatch})
  let list=mapList(l)
  if('note'in patch){
   list={...list,items:list.items.map(i=>i.id===itemId?{...i,note}:i)}
  }
  cache={...cache,shopping:list}
  return list
 },

 /** owner 编辑已确认菜单：服务端重建快照并差异同步采购清单；portions 缺省时服务端沿用已存计划份数 */
 async updatePlan(planId:string,input:{title:string;servings:number;recipeIds:string[];portions?:Record<string,number>}):Promise<MealPlan>{
  if(isDemoMode())throw new Error('DEMO_MODE_READONLY')
  const portions=input.portions?Object.entries(input.portions).map(([recipeId,servings])=>({recipeId,servings})):undefined
  const p=await apiRequest<any>('/api/meal-plans/'+planId,'PUT',{spaceId:spaceId(),title:input.title,servings:input.servings,recipeIds:input.recipeIds,portions})
  const plan=mapPlan(p)
  cache={...cache,plan}
  await this.refresh()
  return plan
 },

 async addCookingLog(input:{recipeId:string;mealPlanId?:string;notes?:string;rating?:number;photos?:string[]}):Promise<CookingLog>{
  if(isDemoMode()){
   const log:CookingLog={id:`l${Date.now().toString(36)}-${++nextDemoLog}`,spaceId:'family-demo',recipeId:input.recipeId,mealPlanId:input.mealPlanId||null,cookedAt:new Date().toISOString(),photos:input.photos||[],notes:input.notes||'',rating:input.rating,createdById:'demo'}
   cache={...cache,cookingLogs:[log,...cache.cookingLogs]};writeDemo(cache);return log
  }
  const l=await apiRequest<any>('/api/cooking-logs','POST',{spaceId:spaceId(),...input})
  const log=mapLog(l)
  cache={...cache,cookingLogs:[log,...cache.cookingLogs]}
  return log
 }
}
