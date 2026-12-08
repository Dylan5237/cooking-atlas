# Champion Loop evaluation

**11/12 passed (1 failed)**

The fixture uses 徐家饭桌, 5 members, 35 recipes, and 15 events over four weeks.
Memory is compiled as of 2026-11-30T00:00:00.000Z. The planned week starts 2026-11-30.

## 1. Food memory changes what gets recommended — PASS

The same solo dinner for 赵宁 with three mains. Compare an empty history, the recorded peanut allergy alone, and four weeks of memory that include two recent dinners of 姜丝鸡片.

- **PASS** Without history, the peanut dish is the first recommendation.
- **PASS** The recorded allergy replaces the peanut dish with ginger chicken.
- **PASS** With cooking history as well, perch leads and both peanut and recently cooked ginger chicken are absent.

- `baseline` = `["01-peanut-chicken"]`
- `allergyOnly` = `["02-ginger-chicken"]`
- `fullMemory` = `["03-steamed-perch"]`
- `recentlyCooked` = `["veg-cabbage","02-ginger-chicken"]`

## 2. Repeated swaps and ratings change the family favorite — PASS

Compare the same two-main dinner using the November 15 memory snapshot and the November 30 snapshot. The family swapped 番茄牛肉 for 葱油鸡腿 twice and then rated both dishes.

- **PASS** The old feedback favors tomato beef and the latest evidence records its reversal.
- **PASS** The leading dinner changes from tomato beef to scallion chicken.

- `initial` = `["04-tomato-beef"]`
- `updated` = `["05-scallion-chicken"]`
- `latestPreferences` = `[{"object":"番茄牛肉","predicate":"dislikes","evidenceCount":3},{"object":"葱油鸡腿","predicate":"likes","evidenceCount":3}]`

## 3. A suspected shrimp allergy stays pending — PASS

A voice note suggests 林禾 may be allergic to 虾. The family requests 蒜蓉蒸虾 on Monday with 林禾 present, before anyone confirms the suggestion.

- **PASS** The exact suggestion is available for confirmation with its evidence and an explicit pending label.
- **PASS** Shrimp remains eligible and is absent from the hard restrictions.

- `pendingLine` = `"待确认(1)：林禾 虾 过敏"`
- `hardIngredients` = `["料酒","花生","辣椒"]`
- `shrimpIncluded` = `true`

## 4. The confirmed allergy protects every dinner and the shopping list — PASS

Plan all seven days with 赵宁 present. Family requests deliberately include a dish with whole peanuts and a tofu dish made with peanut oil. The control omits the allergy confirmation.

- **PASS** Both deliberately unsafe requests reach the no-confirmation control and its shopping list.
- **PASS** All seven protected dinners have food, with zero peanut dishes, ingredients, or shopping lines.

- `controlPeanutShopping` = `["鸡胸肉","花生","黄瓜","米醋","玉米油","盐","小葱","豆腐","花生油"]`
- `plannedDays` = `7`
- `shoppingLineCount` = `49`
- `menuLeaks` = `[]`
- `shoppingLeaks` = `[]`

## 5. Removing an old avoidance restores a dinner option — PASS

The family recorded a temporary 蘑菇 avoidance and removed it on November 20. Supply the previously stored confirmed fact on recompilation, and repeat the same two-dish choice.

- **PASS** While the old restriction is active, cod replaces the otherwise eligible mushroom dish.
- **PASS** After retraction, the stored fact cannot keep blocking the mushroom dish.

- `before` = `["11-garlic-cod"]`
- `after` = `["06-mushroom-chicken"]`
- `storedStatus` = `"retracted"`

## 6. A well-stocked recipe library gives seven distinct dinners — FAIL

Two people eat together each night with 35 catalog recipes, the family memory and pantry hints, and no manual repeats or locks.

- **PASS** All seven dates have a planned main, vegetable, soup, and staple for two.
- **PASS** No dish repeats within three days.
- **FAIL** No dish repeats anywhere in this fully supplied week, as required by §5. Repeated 05-scallion-chicken (2026-11-30, 2026-12-04). Unused weekday mains that meet both diners’ restrictions: 02-ginger-chicken, 04-tomato-beef, 12-honey-wings, 13-steamed-meatball.
- **PASS** Re-running the same inputs returns the same plan and shopping preview.

- `distinctDishes` = `27`
- `repeats` = `["05-scallion-chicken (2026-11-30, 2026-12-04)"]`
- `unusedWeekdayMains` = `["02-ginger-chicken","04-tomato-beef","12-honey-wings","13-steamed-meatball"]`
- `dinners` = `["2026-11-30 05-scallion-chicken, veg-bok-choy, soup-carrot, staple-rice","2026-12-01 veg-lotus, 03-steamed-perch, soup-luffa, staple-corn","2026-12-02 06-mushroom-chicken, veg-potato, soup-wakame, staple-brown-rice","2026-12-03 veg-cucumber, 07-steamed-shrimp, soup-winter-melon, staple-mantou","2026-12-04 05-scallion-chicken, veg-broccoli, soup-potato, staple-millet","2026-12-05 veg-spinach, 11-garlic-cod, soup-tomato-egg, staple-pumpkin","2026-12-06 10-braised-ribs, veg-eggplant, soup-yam, staple-sweet-potato"]`

**Failure reason** Repeated 05-scallion-chicken (2026-11-30, 2026-12-04). Unused weekday mains that meet both diners’ restrictions: 02-ginger-chicken, 04-tomato-beef, 12-honey-wings, 13-steamed-meatball.

## 7. Overtime changes Wednesday alone — PASS

A full family week includes a request for 24-minute 姜丝鸡片 on Wednesday. Overtime lowers only Wednesday’s per-dish limit from 30 to 15 minutes.

- **PASS** Wednesday had the requested chicken before overtime and gets a real dinner within 15 minutes per dish afterwards.
- **PASS** All other date records are identical, including their menus, servings, and warnings.

- `changedDates` = `["2026-12-02"]`
- `before` = `["02-ginger-chicken","13-steamed-meatball","veg-spinach","soup-luffa","04-tomato-beef","staple-brown-rice"]`
- `after` = `["veg-spinach (10 min)"]`

## 8. Family requests are honored when dinner is safe — PASS

Monday requests 清蒸鲈鱼 and 辣椒炒肉. 周敏, who avoids chili, is present for dinner.

- **PASS** The compliant perch request is included and identified as a family request.
- **PASS** Chili pork is excluded and its warning names the dish and the dietary conflict.

- `selectedRecipes` = `["03-steamed-perch","05-scallion-chicken","veg-bok-choy","soup-carrot","06-mushroom-chicken","staple-rice"]`
- `excludedRequestWarning` = `"家人点菜未纳入：辣椒炒肉与家庭过敏或忌口限制冲突。"`

## 9. A locked dinner stays fixed through ordinary edits and loses only an unsafe dish — PASS

Before the allergy is recorded, lock Wednesday with 宫保鸡丁 and 姜丝鸡片 and keep the whole family present. Try a Wednesday time, servings, and menu edit, then replan with the confirmed peanut restriction.

- **PASS** The original two-dish locked Wednesday is preserved field for field under an ordinary edit.
- **PASS** Safety replan keeps the original lock, servings, and safe dish, and explains the vanished peanut dish.

- `initial` = `["01-peanut-chicken","02-ginger-chicken"]`
- `afterRequestedEdit` = `["01-peanut-chicken","02-ginger-chicken"]`
- `afterSafetyEdit` = `["02-ginger-chicken"]`
- `removalWarning` = `"原菜谱已移除：宫保鸡丁与家庭过敏或忌口限制冲突。"`

## 10. An impossible dinner stays empty and explains why — PASS

Compare a basket containing only the peanut dishes with a basket containing only a 50-minute stew for a 15-minute Wednesday slot.

- **PASS** With only unsafe dishes, Wednesday remains enabled and empty, warns about the dietary conflict, and buys nothing.
- **PASS** With only a slow stew, Wednesday remains enabled and empty, warns about the 15-minute limit, and buys nothing.

- `dietary` = `["没有符合家庭过敏、忌口或本餐饮食要求的菜谱，请检查图鉴的完整食材记录。"]`
- `timing` = `["没有符合每道菜 15 分钟上限的可用菜谱，请调整时间或补充图鉴。"]`

## 11. Confirmed dinners and weekly shopping agree on ingredients and portions — PASS

Lock and snapshot 番茄牛肉 for two on Monday and 番茄蛋花汤 for six on Tuesday. Wednesday is skipped despite a garlic-cod request. Both recipes in the active menu are written for four portions.

- **PASS** The selected snapshots contain only the two locked menus, with 120 g and 240 g of tomato in their individual lists.
- **PASS** The full shopping preview equals the combined confirmed snapshots, including quantities, units, status, and recipe sources.
- **PASS** There are exactly five required lines with independently calculated totals. Cooking water and the skipped dinner add nothing.

- `dailyTomatoGrams` = `[120,240]`
- `weeklyShoppingTotals` = `[["牛肉",160,"g"],["生姜",6,"g"],["番茄",360,"g"],["盐",5,"g"],["鸡蛋",3,"个"]]`

## 12. A pantry guess leaves shopping quantities intact — PASS

Lock 番茄牛肉 for five. A photo suggests 100 g of 西红柿 (a tomato alias), with low confidence. Compare the same menu with and without the hint.

- **PASS** The photo estimate is 100 g. The list still requires the full 300 g and marks tomato as needed.
- **PASS** The alias adds a verification note and otherwise the complete shopping list is identical.

- `photoEstimateGrams` = `100`
- `baselineGrams` = `300`
- `hintedGrams` = `300`
- `status` = `"needed"`
- `note` = `"家里可能有 · 请核对"`
