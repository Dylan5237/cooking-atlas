# 冠军闭环实施契约：家庭记忆 × 一周饭桌

- 基分支：`feat/champion-memory`（26c5c5c，已推送，PR #12 Draft）
- 集成分支：`feat/champion-loop`（本文件所在分支）
- 日期：2026-12-08
- 目标：交付一个可在本地实际体验的隔离版本，跑通
  **家庭记忆积累 → 生成一周计划 → 用户局部调整 → 确认每日菜单 → 采购 → 制作反馈 → 更新家庭记忆**。

> 本文件是多个实施工作流的共同契约。任何实现不得绕过这里的安全边界；发现需要改变契约，先在分支内更新本文件并说明原因。

## 0. 不可逾越的边界

- `feat/arena-alipay-agent`、`5709006`、PR #9、支付宝体验版 0.1.5、`.arena-out`、`cooking.hithot.com.cn` **只读**。
- 不合并参赛主线，不部署公网，不提交赛事，不办理上架。
- 不调用付费模型；评估和体验使用本地 fixture、确定性引擎和本地 Magpie/本地模型。
- 不连接生产数据库。本地测试库使用 PGlite socket（见 §5），连接串必须是 `127.0.0.1`。
- 真实家庭招募、外部用户测试另行安排，不在本阶段。

## 1. 分支与集成关系

```
feat/champion-memory（已推送，PR #12）
        │
        └── feat/champion-loop（本分支，最终集成）
                ├── packages/weekly-planner
                ├── apps/api（记忆持久化 + weekly 路由）
                ├── apps/miniprogram（记忆卡 + 本周条 + 周计划抽屉）
                └── eval/（固定业务场景评估）
```

- 所有新工作从 `feat/champion-loop` 起，完成后回合到该分支；不另开无法集成的平行分支。
- 工作流之间尽量不重叠文件：
  - **Weekly**：`packages/weekly-planner/**`、`packages/family-agent/src/index.ts`（仅加工具/类型）、`packages/family-agent/src/index.test.ts`。
  - **API**：`apps/api/prisma/**`、`apps/api/src/memory-*.ts`、`apps/api/src/weekly-*.ts`、`apps/api/src/server.ts`（仅注册路由）、`apps/api/test/**`。
  - **UX**：`apps/miniprogram/**`（只加组件、服务、页面局部改动，不重写整个页面）。
  - **Eval**：`eval/**`。
- 共享类型优先放 `packages/shared`；跨包契约不复制。

## 2. weekly-planner：独立业务引擎

包名：`@cooking-atlas/weekly-planner`，依赖 `@cooking-atlas/shared`、`@cooking-atlas/meal-engine`、`@cooking-atlas/shopping-engine`，可选依赖 `@cooking-atlas/family-memory` 的类型。

### 2.1 输入

```ts
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6 // 周一=0，周日=6

export type DayRequest = {
  date: string                    // YYYY-MM-DD
  enabled?: boolean               // 默认 true；false = 出去吃/不安排
  mealType?: 'lunch' | 'dinner'   // 默认 dinner
  servings?: number               // 默认家庭默认人数
  presentMemberNames?: string[]   // 省略表示全员，显式名单仅包含当日用餐成员
  maxMinutes?: number             // 默认工作日 30，周末 60；显式覆盖优先
  theme?: string                  // 清淡/快手/周末慢炖/有鱼/素食等
  lockedRecipeIds?: string[]      // 用户锁定，不重排
  requestedRecipeIds?: string[]   // 家人点菜，尽量满足
  note?: string                   // 加班/出去吃/剩菜日
}

export type WeeklyPlanInput = {
  spaceId: string
  weekStart: string               // 周一 YYYY-MM-DD
  recipes: Recipe[]
  profile: {
    defaultServings: number
    restrictions: {memberName: string; ingredient: string; type: 'allergy'|'avoid'; severity?: 'mild'|'strict'}[]
    tastes?: string[]              // 家庭口味及简报中的正向偏好词
  }
  favoriteRecipeIds?: string[]
  dislikedRecipeIds?: string[]    // 简报中不喜欢的菜谱，仅用于排序
  recentRecipeIds?: string[]      // 最近实际做过；用于重复惩罚
  recentRecipeFrequency?: Record<string, number> // 每道菜近期实际制作次数，正整数
  leftoverRecipeIds?: string[]    // 已有剩菜；优先安排“剩菜日”
  pantryNames?: string[]          // 只是“家里可能有”的提示，不当作确定库存
  days: DayRequest[]              // 1–7 天；缺失日期补默认
}
```

### 2.2 输出

```ts
export type WeeklyDay = {
  date: string
  dayIndex: Weekday
  enabled: boolean
  status: 'planned' | 'locked' | 'skipped' | 'empty'
  mealType: 'lunch' | 'dinner'
  servings: number
  presentMemberNames?: string[]   // 保留当日用餐名单，省略表示全员
  maxMinutes?: number
  theme?: string
  items: Array<{
    recipeId: string
    title: string
    role: 'main' | 'veg' | 'soup' | 'staple'
    reason: string
    servings: number
    cookingMinutes: number
    keyIngredients: string[]
  }>
  warnings: string[]
  note?: string
}

export type WeeklyPlan = {
  id: string
  spaceId: string
  weekStart: string
  status: 'draft' | 'confirmed'
  days: WeeklyDay[]
  shoppingPreview: ShoppingItem[]
  warnings: string[]
  stats: {
    plannedDays: number
    skippedDays: number
    lockedDays: number
    uniqueRecipeCount: number
    estimatedCookMinutes: number
  }
  version: number
}
```

### 2.3 必须真正考虑的规则

不能只是“循环 7 次 `recommendMeal`”。至少实现以下上下文：

1. **逐日条件**：每天可不同人数、用餐成员、餐次、时间上限、主题、启用/跳过。
2. **硬约束**：所有候选必须先过 `mealConstraintViolation`。校验全家限制和当天用餐成员的过敏与忌口。省略名单时校验所有成员，空名单时仅校验全家限制。限制记录的 `memberName` 留空表示全家限制。
3. **口味与偏好**：家庭档案和简报中的软偏好影响排序，不覆盖硬约束。简报中的未确认存储偏好保留为低置信度信号。
4. **重复控制**：
   - 菜谱足够时，荤菜、素菜、汤和主食在整周均不重复。整周菜谱或角色不足时，允许间隔超过 3 天的重复并提示。仍不足时允许 3 天内重复并提示。
   - 同等条件下，近期实际制作次数越多，排名越低。提供正整数次数时按次数计，只有 `recentRecipeIds` 的菜按一次计。
   - 有可选主菜时，连续两天使用不同的主菜角色。首道菜为本餐主菜，其余尽量保证荤/素/汤/主食结构。
5. **家人点菜**：合规的 `requestedRecipeIds` 优先纳入。不合规或与整日锁定冲突时给出明确警告。点菜需要重复时保留点菜并提示。
6. **食材复用**：优先选择与前一天/冰箱提示食材重叠的菜，减少采购种类；不得把 `pantryNames` 当确定数量。
7. **工作日/周末时间**：默认工作日 30 分钟、周末 60 分钟；显式 `maxMinutes` 覆盖默认。
8. **锁定**：新锁定按当日时间上限及饮食限制校验。重排保留已有锁定日的设置和合规菜谱。锁定或确认使菜谱在周内重复时，保留原菜并在周计划中提示。
9. **局部重排**：`replanWeek(input, previous, affectedDates)` 只重算受影响且未锁定的日期，其他日期逐项复制。受影响日期要把同周未受影响的日期纳入重复控制。固定日按保存的用餐名单校验最新饮食限制。冲突或图鉴缺失的原菜谱须移除并提示，当天剩余菜单继续保留。
10. **无合规菜谱**：该日 `status:'empty'`，写清原因（时间太紧/过敏冲突/图鉴不足），整体仍返回可用计划，不抛异常。
11. **采购预览**：用 `buildShoppingList` 对全部已计划日生成合并预览；`pantryNames` 只作为 `note` 提示“家里可能有 · 请核对”，**不扣减数量、不伪造库存**。
12. **确定性**：同一输入同一输出；不要依赖 `Math.random`/当前时间；`id` 可用 `week_<spaceId>_<weekStart>` 或稳定哈希。

### 2.4 实现建议

- 用 `recommendMeal` 作为单日候选生成器，在调用前按“周上下文”重排菜谱数组。依次尝试排除同周已用和已预留菜谱、只排除 3 天内重复的菜谱，以及使用全部合规候选。
- 已推荐菜谱出现重复时，尝试在可重算日期替换同角色的推荐菜，为限制较多的日期腾出合规菜谱。
- 对每个角色（main/veg/soup/staple）做周内覆盖统计，缺角色时优先补位。
- 食材复用分数：与 `pantryNames`、前一天食材、本周已用食材的重叠数；只影响排序。
- 保留 `warnings`，不要吞掉引擎已有的提醒。
- 采购预览的 `id` 归一化为 `preview-1…n`，保证可重复断言。

### 2.5 必测场景（至少 15 条）

- 7 天默认计划：每天有菜、结构合理、无过敏菜。
- 工作日 30 分钟 / 周末 60 分钟；显式 20 分钟覆盖。
- 菜谱充足时整周无重复，覆盖所有角色。菜谱不足时依次测试 3 天窗口与允许近距离重复的降级提示。
- 家人点菜合规纳入；不合规点菜给警告且不纳入。
- 同一家庭可按每天用餐成员应用不同饮食限制，局部重排按已保存名单校验固定日。
- 近期做过三次的菜，在其他条件相同的情况下排在做过一次的菜之后。
- 锁定周三后重排，周三不变。
- 临时加班把周三改为 20 分钟，只重排周三。
- 关闭周六（出去吃）不生成菜。
- 冰箱提示不扣减采购数量。
- 无合规菜谱时 `empty` + 原因。
- 过敏/忌口菜绝不出现。
- 采购预览与已计划日食材一致。
- 确定性：同一输入两次结果一致。

## 3. 家庭记忆持久化与 API

### 3.1 Prisma 模型（新增 migration）

在现有模型基础上新增，不删除/不改语义：

- `FoodEvent`：`id, spaceId, actorId?, type, occurredAt, payload Json, source, confidence?, createdAt`；索引 `[spaceId, occurredAt]`。
- `FamilyFact`：`id, spaceId, subject, predicate, object, confidence, evidenceEventIds Json, lastSeenAt, lastConfirmedAt?, expiresAt?, visibility, status, confirmedByUser, severity?, source, createdAt, updatedAt`；索引 `[spaceId,status,predicate]`，唯一 `[spaceId,subject,predicate,object]`。
- `MemoryAuditLog`：`id, spaceId, actorId, action, factId?, detail Json, createdAt`；索引 `[spaceId,createdAt]`。
- `WeeklyTable`：`id, spaceId, weekStart, status, theme?, days Json, shoppingListId?, createdById, createdAt, updatedAt, version`；索引 `[spaceId,weekStart]`。
- `PantryItem`：`id, spaceId, name, normalizedName, quantity?, unit, confidence, source, addedAt, lastSeenAt, expiresAt?, status`；唯一 `[spaceId,normalizedName,unit]`。
- `MealPlan` 增加可选 `weeklyTableId?`、`dayIndex?`、`mealDate?`，不改变现有字段。
- 关系：`FamilySpace` 增加对应反向关系；`WeeklyTable.shoppingListId` 可空，不强制外键到 ShoppingList（避免循环）。

### 3.2 路由

全部走现有 `member(spaceId,userId)` / `owner(spaceId,userId)` 隔离；不得只靠客户端传 spaceId。

| 方法 | 路径 | 权限 | 作用 |
|---|---|---|---|
| POST | `/api/memory/events` | member | 追加事件；schema 校验、payload 大小上限 |
| GET | `/api/memory/events` | member | 按时间倒序查询；只返回本空间 |
| GET | `/api/memory/facts` | member | 查询事实；支持 status/predicate |
| POST | `/api/memory/facts` | member（软偏好）/ owner（过敏/忌口） | 创建事实；硬约束必须 `confirmedByUser=true` |
| PATCH | `/api/memory/facts/:id` | owner | 确认、撤回、修改软偏好 |
| GET | `/api/memory/brief` | member | 用 `compileFamilyMemory` 编译简报 |
| GET | `/api/memory/audit` | owner | 审计日志 |
| POST | `/api/weekly/plan` | member | 调用 `planWeek` 生成草稿并保存 `WeeklyTable` |
| GET | `/api/weekly` | member | 查询周计划 |
| PATCH | `/api/weekly/:id` | owner | 锁定/跳过/改某天，调用 `replanWeek` |
| POST | `/api/weekly/:id/confirm-day` | owner | 确认某天 → 创建 `MealPlan` + `ShoppingList`，返回两者 |
| POST | `/api/weekly/:id/replan` | owner | 只重排 `affectedDates` |

实现要求：

- 路由放独立文件，`server.ts` 只做注册；不要把 1500 行文件继续膨胀。
- 所有响应不返回其他家庭数据；跨空间 IDOR 必须 403/404。
- `POST /api/memory/facts` 对 `allergy/avoid` 且非 owner/未确认的请求直接 403/400，**不能落库为硬约束**。
- `GET /api/memory/brief` 的结果传给 agent 时可作为 `memoryBrief`。
- 确认每日菜单后，`MealPlan.items` 必须来自 `WeeklyDay.items` 的快照，且与生成的 `ShoppingList` 一致。
- 写操作写 `MemoryAuditLog`；审计 detail 不含完整对话/图片 URL。
- 保留现有 API 契约；新增测试不能依赖公网/S3（记忆与周计划测试不碰上传接口）。

客户端接口约定：

- 所有写请求在 JSON 中传 `spaceId`；查询在 URL 中传 `spaceId`，列表直接返回数组。`GET /api/memory/brief` 直接返回 `MemoryBrief`。
- 事件写入传 `type`、`source`、`payload`，可选 `occurredAt`、`confidence`。`payload` 为 JSON 对象，最多 16 KiB。`restriction_change` 仅记录建议，掌勺者通过事实接口确认。
- 事实写入传 `subject`、`predicate`、`object`，可选 `evidenceEventIds`、`confidence`、`visibility`、`source`、`severity`、`expiresAt`。确认过敏/忌口须显式传 `confirmedByUser: true`；待确认过敏/忌口从简报的 `pendingConfirmations` 读取。
- 事实 PATCH 使用 `action: 'confirm' | 'retract' | 'update'`。`confirm` 同时传 `confirmedByUser: true`；`update` 可改软偏好的 `object`、`confidence`、`visibility` 和 `expiresAt`。`cook_only` 事实仅掌勺者可直接查询，周计划仍应用这些事实中的已确认硬约束。
- 生成周计划传周一 `weekStart`、可选 `theme` 与 `days: DayRequest[]`，省略日期使用默认安排。GET 可用 `weekStart` 筛选，返回最近创建的周计划在前（跨周按 `weekStart` 倒序）。生成、调整和重排返回 `WeeklyPlan` 与数据库元数据；数据库 `WeeklyTable.days` 保存日期请求、日期结果、食材快照和预览，客户端读取的 `days` 是七天数组。
- 周计划 PATCH 传 `date` 和要改的 `DayRequest` 字段。`locked: true` 锁住该日现有菜单；`locked: false` 解锁，可同时传 `enabled: false` 等调整。重排传 `affectedDates`，跳过锁定和已确认日。确认传 `date`，返回 `{mealPlan, shoppingList, weekly}`。已确认日在 `weekly.days` 中带 `confirmedMealPlanId` 与 `shoppingListId`，重复确认返回同一菜单与采购清单。周计划修改可带当前 `version`，过期版本返回 409。
- 重排时也会复核已有的未确认菜单。新硬约束与已排菜品冲突时，从菜单和采购预览中移除冲突项，保留提示；历史已确认菜单可通过原单回查。确认日菜单的食材与份量取自原周计划快照，确认前复核最新硬约束。
- `presentMemberNames` 最多 20 个名字，去掉首尾空白后保存。锁定、确认与固定日重排按已保存的名单复核硬约束，采购预览也按各日用餐名单校验。
- 近期烹饪次数按记忆简报的时间窗口累计 `CookingLog` 和带菜谱 ID 的 `cook` 事件。标记为未确认的烹饪事件不计入次数。
- 周引擎集成使用 `@cooking-atlas/weekly-planner` 的 `planWeek(input)` 与 `replanWeek(input, previous, affectedDates)`，签名见 §2。工作区尚未安装该包时，生成、调整和重排返回 `503 WEEKLY_PLANNER_UNAVAILABLE`，已保存计划仍可查询和确认。

### 3.3 本地测试数据库

当前机器没有 Docker/Postgres。已在本机验证可用的隔离方案：

```bash
# 一次性依赖（仓库外）
cd D:/tmp/work/atlas-pglite
npm install @electric-sql/pglite@0.6.2 @electric-sql/pglite-socket@0.3.2
npx pglite-server -d D:/tmp/work/atlas-pglite/data -p 55432 -m 5
```

```bash
# 迁移与测试（只在 127.0.0.1:55432）
cd D:/_projects/cooking-atlas/apps/api
DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:55432/postgres?schema=public' npx prisma migrate deploy
```

API 启动时至少需要：

```bash
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/postgres?schema=public
JWT_SECRET=local-dev-secret-at-least-32-characters
S3_ENDPOINT=http://127.0.0.1:9000
S3_ACCESS_KEY_ID=dummy
S3_SECRET_ACCESS_KEY=dummy
AUTH_TEST_MODE=true
AUTH_TEST_SECRET=local-test-secret-at-least-16
NODE_ENV=development
```

- 迁移/测试前必须打印并确认 `DATABASE_URL` 主机是 `127.0.0.1:55432`，不是生产/参赛库。
- PGlite socket 的多连接会共用 prepared statement 名称；API 测试的 URL 加 `&pgbouncer=true&connection_limit=1`，Vitest 加 `--no-file-parallelism`。
- 不提交 `.env`、PGlite 数据目录或 token。
- 如果 PGlite 对某个 Prisma 查询不兼容，记录具体 SQL/错误，改用契约级 fake 或缩小测试范围；不要切到生产库。

## 4. Agent 与产品体验

### 4.1 Agent

- 多日安排使用 `plan_week` 工具，传入周一 `weekStart`、可选的全周 `theme` 和最多 7 个 `DayRequest`。`planWeek` 从图鉴生成草稿，工具向模型返回逐日摘要和提醒，`FamilyAgentRun.weeklyPlan` 提供完整结果。无效周起始日或空图鉴返回工具错误。
- 记忆工具保持 `get_family_memory`；硬约束只读档案/确认事实。
- 工具面控制在 8 个以内；检测入口步数仍 ≤10。
- 没有模型预算时，UI 可直接调用 `/api/weekly/plan` 或本地 `planWeek`；不伪装成模型结果。

### 4.2 产品体验

不新增第五个 tab。复用四个 tab：图鉴 / 今日点菜 / 买菜清单 / 我的家庭。

- **今日点菜页顶部**：一条“本周怎么吃”卡（7 天条），显示周一至周日状态：已排/锁定/出去吃/待排；点击打开周计划抽屉。
- **周计划抽屉**：
  - “帮我排一周”主按钮；生成后显示 7 天卡。
  - 每天可“换一天/锁定/这天出去吃/改人数或时间”；调整只影响该天。
  - “确认这天”生成当日菜单与采购；已确认日显示勾。
- **我的家庭**：
  - “家庭记忆”卡：已确认硬约束、软偏好、待确认建议；可确认/删除。
  - 待确认项用明确文案“这只是推测，确认后才会影响推荐”。
- **做饭后**：现有记录入口增加“好吃吗/剩多少”一键反馈，写回事件；不新增复杂表单。
- **空状态/冷启动**：3 个问题建立最小记忆（几口人、谁不能吃什么、工作日能花多久），之后不再重复问。
- **文案**：不展示“FoodEvent/FamilyFact/MemoryBrief”等技术词；用“家里记得”“本周安排”“还需买”。
- **视觉**：沿用 cream/sage/terracotta、圆角卡牌、真实照片、诚实缺图；不引入 AI 星光/游戏化。

### 4.3 本地体验模式

- `TARO_APP_DEMO_MODE=true` 时，使用 `state/demo.ts` 的样例家庭 + 4 周记忆 fixture + 本地 `planWeek`，无需后端即可演示完整闭环。
- 真实模式走 API；API 未配置时明确降级，不伪造保存成功。
- 体验入口：H5 构建（`npm --workspace @cooking-atlas/miniprogram run build:h5` 或 `dev:h5`），不部署公网。

## 5. 固定评估集

目录：`eval/`。使用离线 fixture + 确定性断言；可选本地 Magpie/本地模型，不调用付费 API。

至少 10 个场景：

1. 无记忆 vs 有记忆：同一请求，有记忆时排除已确认过敏、优先近期未做。
2. 家庭偏好变化：最近多次换掉某菜 → 排序下降/不再优先。
3. 未确认过敏：只进入待确认，不进硬约束，推荐可出现该食材但需提示。
4. 已确认过敏：任何计划/采购都不得出现。
5. 撤销旧事实：撤销后下一次推荐恢复候选。
6. 连续多日不重复：7 天内同一菜不重复（池足够时）。
7. 临时加班：只重排受影响日，其他日不变。
8. 家人点菜：合规纳入；不合规给出警告。
9. 锁定菜单：重排不覆盖锁定日。
10. 无合规菜谱：如实提示，不硬凑。
11. 每日菜单与采购一致：确认日快照的食材与采购项对应。
12. 采购不把库存推测当确定：冰箱提示只加 note，不扣数量。

评估输出：`eval/report.json` + 可读 `eval/report.md`，包含场景、输入摘要、断言、通过/失败、失败原因。不能只报测试数量。

## 6. 验收命令

```bash
# 引擎与 Agent
npx vitest run packages/weekly-planner packages/family-memory packages/family-agent

# 评估集（离线）
npm run eval:champion

# API（PGlite 已启动并迁移）
cd apps/api && npx vitest run test/memory.test.ts test/weekly.test.ts --no-file-parallelism

# 小程序
npx vitest run apps/miniprogram

# 全量离线
npx vitest run packages apps/miniprogram arena
```

最终报告必须包含：测试/评估实际输出、H5 体验入口、GitHub 提交、独立审查结论。

## 7. 完成定义

- 本地 H5 可完成：积累记忆 → 排一周 → 改一天 → 确认一天 → 看采购 → 记录做饭 → 记忆更新。
- 固定评估集全部通过，或有明确、可解释的失败项。
- API 在 PGlite 隔离库上迁移成功，记忆/周计划契约测试通过，跨空间隔离通过。
- 参赛基线/PR #9/0.1.5/`.arena-out`/公网服务零改动。
- 独立审查（Claude Code）给出结论，重要问题修复后才算完成。
