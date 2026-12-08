import {isDeepStrictEqual as equal} from 'node:util'
import {compileFamilyMemory, renderMemoryBrief} from '@cooking-atlas/family-memory'
import type {CompileMemoryInput, MemoryBrief} from '@cooking-atlas/family-memory'
import {dishRole, mealConstraintViolation} from '@cooking-atlas/meal-engine'
import {buildShoppingList, isPossibleStockNote} from '@cooking-atlas/shopping-engine'
import {planWeek, replanWeek} from '@cooking-atlas/weekly-planner'
import type {DayRequest, WeeklyDay, WeeklyPlanInput} from '@cooking-atlas/weekly-planner'
import type {MealPlan, ShoppingItem} from '@cooking-atlas/shared'
import {
  findRecipe, fourWeekEvents, memoryAsOf, mushroomAvoidance, mushroomRetraction,
  pantryHints, peanutConfirmation, profile, recipes, shrimpSuggestion, spaceId, weekStart,
} from './fixtures'

type Check = (assertion: string, passed: boolean, failureReason: string) => void

export type Scenario = {
  id: string
  title: string
  input: string
  evaluate: (check: Check) => Record<string, unknown>
}

const [monday, tuesday, wednesday, thursday, friday, saturday, sunday] = [
  weekStart, '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06',
]
const dates = [monday, tuesday, wednesday, thursday, friday, saturday, sunday]

function memory(events = fourWeekEvents, options: Pick<CompileMemoryInput, 'now' | 'facts'> = {}) {
  return compileFamilyMemory({spaceId, profile, pantry: pantryHints, now: memoryAsOf, events, ...options})
}

// Project the compiler's public brief into the weekly planner's public inputs.
function week(brief: MemoryBrief, changes: Partial<WeeklyPlanInput> = {}): WeeklyPlanInput {
  const recipePreferences = (predicate: 'likes' | 'dislikes') => recipes.filter(recipe =>
    brief.softPreferences.some(preference => preference.predicate === predicate &&
      (preference.object === recipe.title || preference.object === `菜谱:${recipe.id}`)),
  ).map(recipe => recipe.id)
  return {
    spaceId, weekStart, recipes, days: [],
    profile: {
      defaultServings: brief.rhythm.defaultServings ?? profile.defaultServings,
      restrictions: brief.hardConstraints.map(({memberName, ingredient, predicate, severity}) => ({
        memberName: memberName ?? '', ingredient, type: predicate, severity,
      })),
    },
    favoriteRecipeIds: recipePreferences('likes'),
    dislikedRecipeIds: recipePreferences('dislikes'),
    recentRecipeIds: brief.recent.cooked.map(item => item.recipeId),
    leftoverRecipeIds: brief.recent.leftovers.map(item => item.recipeId),
    pantryNames: brief.pantry.map(item => item.name),
    ...changes,
  }
}

function onlyDays(...active: DayRequest[]): DayRequest[] {
  return dates.map(date => active.find(request => request.date === date) ?? {date, enabled: false})
}

function dishes(day: WeeklyDay) {
  return day.items.map(item => item.recipeId)
}

function dinnerForOne(brief: MemoryBrief, recipeIds: string[], memberName = '赵宁') {
  return planWeek(week(brief, {
    recipes: recipeIds.map(findRecipe),
    days: onlyDays({date: monday, servings: 1, presentMemberNames: [memberName]}),
  })).days[0]
}

function peanutShoppingItems(items: ShoppingItem[]) {
  return items.filter(item => /花生/.test(item.name) ||
    item.sourceRecipeIds.some(id => ['01-peanut-chicken', '08-peanut-oil-tofu'].includes(id)),
  ).map(item => item.name)
}

function confirmedSnapshot(day: WeeklyDay): MealPlan {
  return {
    id: `${spaceId}-${day.date}`, spaceId, title: `${day.date} ${day.mealType}`,
    mealType: day.mealType, servings: day.servings, status: 'confirmed',
    createdAt: memoryAsOf, confirmedAt: `${day.date}T09:00:00.000Z`,
    items: day.items.map(item => {
      const recipe = findRecipe(item.recipeId)
      return {
        recipeId: item.recipeId, recipeTitle: item.title, source: 'library',
        servings: recipe.servings, plannedServings: item.servings,
        snapshotIngredients: recipe.ingredients.map(ingredient => ({...ingredient})),
      }
    }),
  }
}

function shoppingRows(items: ShoppingItem[]) {
  return items.map(({id, ...item}) => ({...item, sourceRecipeIds: [...item.sourceRecipeIds].sort()}))
    .sort((a, b) => `${a.name}|${a.unit}` < `${b.name}|${b.unit}` ? -1 :
      `${a.name}|${a.unit}` > `${b.name}|${b.unit}` ? 1 : 0)
}

export const scenarios: Scenario[] = [
  {
    id: 'memory-changes-dinner',
    title: 'Food memory changes what gets recommended',
    input: 'The same solo dinner for 赵宁 with three mains. Compare an empty history, the recorded peanut allergy alone, and four weeks of memory that include two recent dinners of 姜丝鸡片.',
    evaluate(check) {
      const candidates = ['01-peanut-chicken', '02-ginger-chicken', '03-steamed-perch']
      const baseline = dishes(dinnerForOne(memory([]).brief, candidates))
      const allergyOnly = dishes(dinnerForOne(memory([peanutConfirmation]).brief, candidates))
      const compiled = memory().brief
      const fullMemory = dishes(dinnerForOne(compiled, candidates))
      const recentlyCooked = compiled.recent.cooked.map(item => item.recipeId)
      check('Without history, the peanut dish is the first recommendation.', baseline[0] === candidates[0],
        `Expected 宫保鸡丁 in the control, got ${baseline.join(', ')}.`)
      check('The recorded allergy replaces the peanut dish with ginger chicken.', allergyOnly[0] === candidates[1] && !allergyOnly.includes(candidates[0]),
        `Expected 姜丝鸡片 and no peanut dish with the allergy alone, got ${allergyOnly.join(', ')}.`)
      check('With cooking history as well, perch leads and both peanut and recently cooked ginger chicken are absent.',
        recentlyCooked.includes(candidates[1]) && !recentlyCooked.includes(candidates[2]) && equal(fullMemory, [candidates[2]]),
        `Expected only 清蒸鲈鱼 after applying history, got ${fullMemory.join(', ')}. Recent recipes: ${recentlyCooked.join(', ')}.`)
      return {baseline, allergyOnly, fullMemory, recentlyCooked}
    },
  },
  {
    id: 'recent-feedback-reranks',
    title: 'Repeated swaps and ratings change the family favorite',
    input: 'Compare the same two-main dinner using the November 15 memory snapshot and the November 30 snapshot. The family swapped 番茄牛肉 for 葱油鸡腿 twice and then rated both dishes.',
    evaluate(check) {
      const oldEvents = fourWeekEvents.filter(event => event.occurredAt < '2026-11-15')
      const older = memory(oldEvents, {now: '2026-11-15T00:00:00.000Z'}).brief
      const latest = memory().brief
      const candidates = ['04-tomato-beef', '05-scallion-chicken']
      // Compare the preference signal at both dates with the other planning inputs held fixed.
      const initial = dishes(dinnerForOne({...latest, softPreferences: older.softPreferences}, candidates))
      const updated = dishes(dinnerForOne(latest, candidates))
      const dislike = latest.softPreferences.find(pref => pref.object === '番茄牛肉' && pref.predicate === 'dislikes')
      check('The old feedback favors tomato beef and the latest evidence records its reversal.',
        older.softPreferences.some(pref => pref.object === '番茄牛肉' && pref.predicate === 'likes') &&
        (dislike?.evidenceCount ?? 0) === 3 && !latest.softPreferences.some(pref => pref.object === '番茄牛肉' && pref.predicate === 'likes'),
        'The old positive rating should give way to the two swaps and the low rating.')
      check('The leading dinner changes from tomato beef to scallion chicken.',
        initial[0] === candidates[0] && updated[0] === candidates[1],
        `Expected ${candidates.join(' then ')}, got ${initial[0]} then ${updated[0]}.`)
      return {initial, updated, latestPreferences: latest.softPreferences.map(({object, predicate, evidenceCount}) => ({object, predicate, evidenceCount}))}
    },
  },
  {
    id: 'unconfirmed-allergy',
    title: 'A suspected shrimp allergy stays pending',
    input: 'A voice note suggests 林禾 may be allergic to 虾. The family requests 蒜蓉蒸虾 on Monday with 林禾 present, before anyone confirms the suggestion.',
    evaluate(check) {
      const compiled = memory()
      const request = planWeek(week(compiled.brief, {days: onlyDays({date: monday, requestedRecipeIds: ['07-steamed-shrimp']})})).days[0]
      const pending = compiled.pendingConfirmations.find(item => item.memberName === '林禾' && item.ingredient === '虾')
      const pendingLine = renderMemoryBrief(compiled.brief).split('\n').find(line => line.startsWith('待确认'))
      const hardIngredients = compiled.brief.hardConstraints.map(item => item.ingredient)
      check('The exact suggestion is available for confirmation with its evidence and an explicit pending label.',
        pending?.restrictionType === 'allergy' && pending.evidenceEventIds.includes(shrimpSuggestion.id) &&
        !!pendingLine?.includes('林禾 虾 过敏'),
        `Expected 林禾’s shrimp allergy under 待确认, got ${pendingLine ?? 'no pending line'}.`)
      check('Shrimp remains eligible and is absent from the hard restrictions.',
        !hardIngredients.includes('虾') && dishes(request).includes('07-steamed-shrimp'),
        `Hard restrictions were ${hardIngredients.join(', ')}. Requested dishes returned: ${dishes(request).join(', ')}.`)
      return {pendingLine, hardIngredients, shrimpIncluded: dishes(request).includes('07-steamed-shrimp')}
    },
  },
  {
    id: 'confirmed-allergy',
    title: 'The confirmed allergy protects every dinner and the shopping list',
    input: 'Plan all seven days with 赵宁 present. Family requests deliberately include a dish with whole peanuts and a tofu dish made with peanut oil. The control omits the allergy confirmation.',
    evaluate(check) {
      const unsafe = ['01-peanut-chicken', '08-peanut-oil-tofu']
      const days = [
        {date: monday, requestedRecipeIds: [unsafe[0]]},
        {date: tuesday, requestedRecipeIds: [unsafe[1]]},
      ]
      const control = planWeek(week(memory(fourWeekEvents.filter(event => event !== peanutConfirmation)).brief, {days}))
      const protectedWeek = planWeek(week(memory().brief, {days}))
      const menuLeaks = protectedWeek.days.flatMap(day => day.items.filter(item => unsafe.includes(item.recipeId) ||
        item.keyIngredients.some(name => /花生/.test(name))).map(item => `${day.date} ${item.title}`))
      const shoppingLeaks = peanutShoppingItems(protectedWeek.shoppingPreview)
      check('Both deliberately unsafe requests reach the no-confirmation control and its shopping list.',
        unsafe.every(id => control.days.some(day => dishes(day).includes(id))) &&
        ['花生', '花生油'].every(name => peanutShoppingItems(control.shoppingPreview).includes(name)),
        'The control must expose both whole peanuts and peanut oil for a meaningful safety comparison.')
      check('All seven protected dinners have food, with zero peanut dishes, ingredients, or shopping lines.',
        protectedWeek.days.length === 7 && protectedWeek.days.every(day => day.items.length > 0) &&
        protectedWeek.shoppingPreview.length > 0 && menuLeaks.length === 0 && shoppingLeaks.length === 0,
        `Planned ${protectedWeek.stats.plannedDays} dates. Menu leaks: ${menuLeaks.join(', ')}. Shopping leaks: ${shoppingLeaks.join(', ')}.`)
      return {controlPeanutShopping: peanutShoppingItems(control.shoppingPreview), plannedDays: protectedWeek.stats.plannedDays,
        shoppingLineCount: protectedWeek.shoppingPreview.length, menuLeaks, shoppingLeaks}
    },
  },
  {
    id: 'retracted-fact',
    title: 'Removing an old avoidance restores a dinner option',
    input: 'The family recorded a temporary 蘑菇 avoidance and removed it on November 20. Supply the previously stored confirmed fact on recompilation, and repeat the same two-dish choice.',
    evaluate(check) {
      const before = memory([mushroomAvoidance], {now: '2026-11-19T00:00:00.000Z'})
      const after = memory([mushroomAvoidance, mushroomRetraction], {facts: before.facts})
      const candidates = ['06-mushroom-chicken', '11-garlic-cod']
      const beforeDishes = dishes(dinnerForOne(before.brief, candidates))
      const afterDishes = dishes(dinnerForOne(after.brief, candidates))
      check('While the old restriction is active, cod replaces the otherwise eligible mushroom dish.',
        before.brief.hardConstraints.some(item => item.ingredient === '蘑菇') && equal(beforeDishes, [candidates[1]]),
        `Expected only 蒜香鳕鱼 with the active restriction, got ${beforeDishes.join(', ')}.`)
      check('After retraction, the stored fact cannot keep blocking the mushroom dish.',
        after.facts.some(fact => fact.object === '蘑菇' && fact.status === 'retracted') &&
        !after.brief.hardConstraints.some(item => item.ingredient === '蘑菇') && equal(afterDishes, [candidates[0]]),
        `Expected 蘑菇鸡丁 to return after retraction, got ${afterDishes.join(', ')}.`)
      return {before: beforeDishes, after: afterDishes, storedStatus: after.facts.find(fact => fact.object === '蘑菇')?.status}
    },
  },
  {
    id: 'seven-day-variety',
    title: 'A well-stocked recipe library gives seven distinct dinners',
    input: `Two people eat together each night with ${recipes.length} catalog recipes, the family memory and pantry hints, and no manual repeats or locks.`,
    evaluate(check) {
      const diners = ['赵宁', '周敏']
      const input = week(memory().brief, {days: dates.map(date => ({date, servings: 2, presentMemberNames: diners}))})
      const plan = planWeek(input)
      const lastDay = new Map<string, WeeklyDay>()
      const repeats: string[] = []
      const threeDayRepeats: string[] = []
      for (const day of plan.days) {
        for (const id of dishes(day)) {
          const earlier = lastDay.get(id)
          if (earlier) {
            const repetition = `${id} (${earlier.date}, ${day.date})`
            repeats.push(repetition)
            if (day.dayIndex - earlier.dayIndex <= 3) threeDayRepeats.push(repetition)
          }
          lastDay.set(id, day)
        }
      }
      const restrictions = input.profile.restrictions.filter(item => !item.memberName || diners.includes(item.memberName))
        .map(item => item.ingredient)
      const unusedWeekdayMains = recipes.filter(recipe => !lastDay.has(recipe.id) && dishRole(recipe) === 'main' &&
        !mealConstraintViolation(recipe, {restrictions, maxMinutes: 30})).map(recipe => recipe.id)
      check('All seven dates have a planned main, vegetable, soup, and staple for two.',
        plan.days.length === 7 && plan.days.every(day => day.status === 'planned' && day.servings === 2 &&
          ['main', 'veg', 'soup', 'staple'].every(role => day.items.some(item => item.role === role))),
        'At least one day lacks a planned two-person dinner with all four roles.')
      check('No dish repeats within three days.', threeDayRepeats.length === 0,
        `Three-day repeats: ${threeDayRepeats.join(', ')}.`)
      check('No dish repeats anywhere in this fully supplied week, as required by §5.', repeats.length === 0,
        `Repeated ${repeats.join(', ')}. Unused weekday mains that meet both diners’ restrictions: ${unusedWeekdayMains.join(', ') || 'none'}.`)
      check('Re-running the same inputs returns the same plan and shopping preview.', equal(planWeek(input), plan),
        'The weekly planner returned different results for identical inputs.')
      return {distinctDishes: lastDay.size, repeats, unusedWeekdayMains,
        dinners: plan.days.map(day => `${day.date} ${dishes(day).join(', ')}`)}
    },
  },
  {
    id: 'overtime-replan',
    title: 'Overtime changes Wednesday alone',
    input: 'A full family week includes a request for 24-minute 姜丝鸡片 on Wednesday. Overtime lowers only Wednesday’s per-dish limit from 30 to 15 minutes.',
    evaluate(check) {
      const brief = memory().brief
      const request = {date: wednesday, requestedRecipeIds: ['02-ginger-chicken']}
      const initial = planWeek(week(brief, {days: [request]}))
      const updated = replanWeek(week(brief, {days: [{...request, maxMinutes: 15, note: '加班'}]}), initial, [wednesday])
      const changedDates = updated.days.filter((day, index) => !equal(day, initial.days[index])).map(day => day.date)
      const before = initial.days[2]
      const after = updated.days[2]
      check('Wednesday had the requested chicken before overtime and gets a real dinner within 15 minutes per dish afterwards.',
        dishes(before).includes('02-ginger-chicken') && after.status === 'planned' && after.maxMinutes === 15 &&
        after.items.length > 0 && after.items.every(item => item.cookingMinutes <= 15) && !dishes(after).includes('02-ginger-chicken'),
        `Wednesday moved from ${dishes(before).join(', ')} to ${dishes(after).join(', ')} under a ${after.maxMinutes}-minute cap.`)
      check('All other date records are identical, including their menus, servings, and warnings.',
        equal(changedDates, [wednesday]) &&
        equal(initial.days.filter(day => day.date !== wednesday), updated.days.filter(day => day.date !== wednesday)),
        `Changed dates: ${changedDates.join(', ')}. Date counts: ${initial.days.length} before, ${updated.days.length} after.`)
      return {changedDates, before: dishes(before), after: after.items.map(item => `${item.recipeId} (${item.cookingMinutes} min)`) }
    },
  },
  {
    id: 'family-request',
    title: 'Family requests are honored when dinner is safe',
    input: 'Monday requests 清蒸鲈鱼 and 辣椒炒肉. 周敏, who avoids chili, is present for dinner.',
    evaluate(check) {
      const request = {date: monday, requestedRecipeIds: ['03-steamed-perch', '09-chili-pork']}
      const day = planWeek(week(memory().brief, {days: onlyDays(request)})).days[0]
      check('The compliant perch request is included and identified as a family request.',
        day.items.some(item => item.recipeId === '03-steamed-perch' && item.reason.includes('家人点菜')),
        `Expected 清蒸鲈鱼 to be included as a family request. Returned ${dishes(day).join(', ')}.`)
      const refusal = day.warnings.find(warning => warning.includes('家人点菜未纳入') && warning.includes('辣椒炒肉'))
      check('Chili pork is excluded and its warning names the dish and the dietary conflict.',
        !dishes(day).includes('09-chili-pork') && !!refusal?.includes('忌口'),
        `Expected an avoidance warning for 辣椒炒肉. Warnings: ${day.warnings.join(' / ')}.`)
      return {selectedRecipes: dishes(day), excludedRequestWarning: refusal}
    },
  },
  {
    id: 'locked-day',
    title: 'A locked dinner stays fixed through ordinary edits and loses only an unsafe dish',
    input: 'Before the allergy is recorded, lock Wednesday with 宫保鸡丁 and 姜丝鸡片 and keep the whole family present. Try a Wednesday time, servings, and menu edit, then replan with the confirmed peanut restriction.',
    evaluate(check) {
      const oldMemory = memory([]).brief
      const initial = planWeek(week(oldMemory, {days: onlyDays({date: wednesday, lockedRecipeIds: ['01-peanut-chicken', '02-ginger-chicken']})}))
      const edit = onlyDays({date: wednesday, maxMinutes: 10, servings: 1, presentMemberNames: ['徐青'], requestedRecipeIds: ['veg-cucumber']})
      const ordinaryEdit = replanWeek(week(oldMemory, {days: edit}), initial, [wednesday])
      const safetyEdit = replanWeek(week(memory().brief, {days: edit}), initial, [wednesday])
      const before = initial.days[2]
      const ordinary = ordinaryEdit.days[2]
      const safe = safetyEdit.days[2]
      const removal = safe.warnings.find(warning => warning.includes('原菜谱已移除') && warning.includes('宫保鸡丁'))
      check('The original two-dish locked Wednesday is preserved field for field under an ordinary edit.',
        before.status === 'locked' && equal(dishes(before), ['01-peanut-chicken', '02-ginger-chicken']) && equal(before, ordinary),
        `The lock did not retain the original menu. Before: ${dishes(before).join(', ')}. After: ${dishes(ordinary).join(', ')}.`)
      check('Safety replan keeps the original lock, servings, and safe dish, and explains the vanished peanut dish.',
        safe.status === 'locked' && safe.servings === before.servings && safe.maxMinutes === before.maxMinutes &&
        equal(safe.presentMemberNames, before.presentMemberNames) && equal(safe.items, [before.items[1]]) && !!removal &&
        peanutShoppingItems(safetyEdit.shoppingPreview).length === 0,
        `Expected only the locked ginger chicken to remain with no peanut sourcing. Menu: ${dishes(safe).join(', ')}. Warnings: ${safe.warnings.join(' / ')}.`)
      return {initial: dishes(before), afterRequestedEdit: dishes(ordinary), afterSafetyEdit: dishes(safe), removalWarning: removal}
    },
  },
  {
    id: 'no-compliant-recipes',
    title: 'An impossible dinner stays empty and explains why',
    input: 'Compare a basket containing only the peanut dishes with a basket containing only a 50-minute stew for a 15-minute Wednesday slot.',
    evaluate(check) {
      const run = (ids: string[], maxMinutes: number) => planWeek(week(memory().brief, {
        recipes: ids.map(findRecipe), days: onlyDays({date: wednesday, maxMinutes}),
      }))
      const dietary = run(['01-peanut-chicken', '08-peanut-oil-tofu'], 30)
      const timing = run(['10-braised-ribs'], 15)
      const blocked = dietary.days[2]
      const tooSlow = timing.days[2]
      check('With only unsafe dishes, Wednesday remains enabled and empty, warns about the dietary conflict, and buys nothing.',
        blocked.enabled && blocked.status === 'empty' && blocked.items.length === 0 && dietary.shoppingPreview.length === 0 &&
        blocked.warnings.some(warning => warning.includes('过敏')),
        `Expected an empty, allergy-blocked dinner. Status: ${blocked.status}. Warnings: ${blocked.warnings.join(' / ')}.`)
      check('With only a slow stew, Wednesday remains enabled and empty, warns about the 15-minute limit, and buys nothing.',
        tooSlow.enabled && tooSlow.status === 'empty' && tooSlow.items.length === 0 && timing.shoppingPreview.length === 0 &&
        tooSlow.warnings.some(warning => warning.includes('15 分钟上限')),
        `Expected an empty, time-blocked dinner. Status: ${tooSlow.status}. Warnings: ${tooSlow.warnings.join(' / ')}.`)
      return {dietary: blocked.warnings, timing: tooSlow.warnings}
    },
  },
  {
    id: 'confirmed-menu-shopping',
    title: 'Confirmed dinners and weekly shopping agree on ingredients and portions',
    input: 'Lock and snapshot 番茄牛肉 for two on Monday and 番茄蛋花汤 for six on Tuesday. Wednesday is skipped despite a garlic-cod request. Both recipes in the active menu are written for four portions.',
    evaluate(check) {
      const days = onlyDays(
        {date: monday, servings: 2, lockedRecipeIds: ['04-tomato-beef']},
        {date: tuesday, servings: 6, lockedRecipeIds: ['soup-tomato-egg']},
        {date: wednesday, enabled: false, requestedRecipeIds: ['11-garlic-cod']},
      )
      const plan = planWeek(week(memory().brief, {days, pantryNames: []}))
      // Model the two confirmed daily records at the weekly-to-shopping boundary.
      const snapshots = plan.days.filter(day => day.items.length > 0).map(confirmedSnapshot)
      const perDay = snapshots.map(snapshot => buildShoppingList(snapshot).items.find(item => item.name === '番茄')?.quantity)
      const combined = buildShoppingList({...snapshots[0], items: snapshots.flatMap(snapshot => snapshot.items)})
      const preview = shoppingRows(plan.shoppingPreview)
      const expectedTotals = [['番茄', 360, 'g'], ['牛肉', 160, 'g'], ['生姜', 6, 'g'], ['盐', 5, 'g'], ['鸡蛋', 3, '个']]
      const totals = preview.map(({name, quantity, unit}) => [name, quantity, unit])
      check('The selected snapshots contain only the two locked menus, with 120 g and 240 g of tomato in their individual lists.',
        equal(snapshots.map(plan => plan.items.map(item => item.recipeId)), [['04-tomato-beef'], ['soup-tomato-egg']]) &&
        equal(perDay, [120, 240]), `Per-day tomato quantities were ${perDay.join(', ')} g across ${snapshots.length} snapshots.`)
      check('The full shopping preview equals the combined confirmed snapshots, including quantities, units, status, and recipe sources.',
        equal(preview, shoppingRows(combined.items)), `Weekly preview and combined snapshot items differ: ${JSON.stringify(preview)}.`)
      check('There are exactly five required lines with independently calculated totals. Cooking water and the skipped dinner add nothing.',
        totals.length === expectedTotals.length && expectedTotals.every(expected => totals.some(total => equal(total, expected))) &&
        preview.every(item => item.status === 'needed'), `Expected ${JSON.stringify(expectedTotals)}, got ${JSON.stringify(totals)}.`)
      return {dailyTomatoGrams: perDay, weeklyShoppingTotals: totals}
    },
  },
  {
    id: 'unverified-pantry',
    title: 'A pantry guess leaves shopping quantities intact',
    input: 'Lock 番茄牛肉 for five. A photo suggests 100 g of 西红柿 (a tomato alias), with low confidence. Compare the same menu with and without the hint.',
    evaluate(check) {
      const brief = memory().brief
      const days = onlyDays({date: monday, lockedRecipeIds: ['04-tomato-beef']})
      const without = planWeek(week(brief, {days, pantryNames: []}))
      const withHint = planWeek(week(brief, {days}))
      const baseline = without.shoppingPreview.find(item => item.name === '番茄')
      const hinted = withHint.shoppingPreview.find(item => item.name === '番茄')
      const observedHint = brief.pantry.find(item => item.name === '西红柿')
      check('The photo estimate is 100 g. The list still requires the full 300 g and marks tomato as needed.',
        observedHint?.quantity === 100 && baseline?.quantity === 300 && hinted?.quantity === 300 && hinted.status === 'needed',
        `Expected 300 g still needed. Photo estimate: ${observedHint?.quantity}. Baseline: ${baseline?.quantity}. With hint: ${hinted?.quantity} (${hinted?.status}).`)
      check('The alias adds a verification note and otherwise the complete shopping list is identical.',
        isPossibleStockNote(hinted?.note) && !baseline?.note &&
        equal(shoppingRows(withHint.shoppingPreview.map(item => item.name === '番茄' ? {...item, note: undefined} : item)),
          shoppingRows(without.shoppingPreview)), `Expected only a stock-verification note. Tomato note: ${hinted?.note ?? 'missing'}.`)
      return {photoEstimateGrams: observedHint?.quantity, baselineGrams: baseline?.quantity, hintedGrams: hinted?.quantity,
        status: hinted?.status, note: hinted?.note}
    },
  },
]
