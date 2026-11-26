# 现有后端行为清单（重写的输入）

> 来源：逐端点读取 `apps/api/src/server.ts`（基线 `9e19bef`），2026-11-26。配套测试是 `apps/api/test/contract.test.ts`。
>
> 用途：设计云函数时的输入，以及契约测试的追溯表。「去向」按已确认的需求归类；具体划分成哪些云函数留给设计文档。

## 0. 横切规则

| 规则 | 现状 |
|---|---|
| 身份 | JWT（`@fastify/jwt`）。`user(req)` 取 `{ id, openid }`；没有 token 或伪造 → 401 `UNAUTHORIZED` |
| 成员校验 | `member(spaceId, userId)`：查 `FamilyMembership`，不存在或 status 不是 active → 403 `SPACE_FORBIDDEN` |
| owner 校验 | `owner(spaceId, userId)`：先过成员校验，role 不是 owner → 403 `OWNER_REQUIRED` |
| 文件归属 | 所有文件 key 必须以 `spaces/{spaceId}/` 开头，否则 403（`IMAGE_FORBIDDEN` 或 `AUDIO_FORBIDDEN`） |
| 入参校验 | zod `parse`，失败经统一错误处理返回 400 |
| 未找到 | Prisma `P2025` → 404 `NOT_FOUND`；业务代码显式抛出的错误带自己的 `statusCode` |
| 限流 | 全局 120 次/分钟，按 Authorization 头分桶，没有则按 IP；端点可以覆盖 |
| 错误体 | `{ error: 代码或消息 }` |
| 对象键 | `spaces/{spaceId}/{毫秒时间戳}-{uuid}-{清洗后的文件名}` |
| 图片类型 | 按文件头判断：JPEG `FF D8 FF`；PNG 8 字节签名；GIF87a / GIF89a；WebP `RIFF….WEBP`。不采信客户端声明 |
| 音频类型 | 按文件头判断：mp3（`ID3` 或帧同步字）、wav（`RIFF….WAVE`）、m4a（`….ftyp`）、aac（ADTS 同步字） |
| AI 防注入 | 用户文本命中 5 个注入正则之一就整体清空；system 提示声明用户输入只是数据，图片不能用来推断精确重量 |

**菜谱内容结构**（创建和编辑共用）

| 字段 | 约束 | 默认值 |
|---|---|---|
| `title` | 1–60 字 | 必填 |
| `category` | 不超过 20 字 | 「家常菜」 |
| `servings` | 1–50 的整数 | 2 |
| `cookingMinutes` | 0–2880 的整数 | 0 |
| `difficulty` | 不超过 20 字 | 「待补充」 |
| `description` | 不超过 5000 字 | 空 |
| `ingredients` | 1–100 项；每项 `name` 1–40 字、`quantity` 非负数或 null、`unit` 不超过 20 字、`note` 不超过 120 字可选 | 必填 |
| `steps` | 不超过 60 项；每项 `content` 1–2000 字 | 可为空数组 |

**采购差异同步** `mergeShoppingItems(oldItems, freshItems)`

- 匹配键：食材名称去空白转小写，加竖线，加单位去空白转小写。
- 新快照里的项若在旧清单里命中：沿用旧项的 `id` 和 `status`，数量取新快照。
- 旧清单里没被命中的项直接移除。

## 1. 登录与会话

### `POST /api/auth/wechat`
- 校验：`code` 必填，`displayName` 可选。
- 规则：没配 AppID 或 AppSecret → 503 `WECHAT_AUTH_NOT_CONFIGURED`。调微信 `jscode2session`，失败 → 401 `WECHAT_LOGIN_FAILED`。按 openid upsert 用户，签发 30 天 token。
- 去向：**由微信身份替代**。云函数从 `getWXContext()` 拿 openid，不再有 code 换取这一步。

### `POST /api/auth/trial`
- 限流：10 次/分钟，按「试用码 + deviceId」或 IP 分桶。
- 规则：没配试用码 → 503。试用码用摘要做常量时间比较，错误 → 403 `TRIAL_CODE_INVALID`。openid 由「试用码 + deviceId」哈希得出。签发 7 天 token。
- 去向：**删除**（R1.4）。

### `POST /api/auth/test`
- 仅在 `AUTH_TEST_MODE` 开启、非 production、且配了测试密钥时存在。
- 去向：**删除**。云函数测试改为注入 openid。

### `GET /api/me`
- 返回当前用户的 `id`、`displayName`、`avatarUrl`、`createdAt`。
- 去向：迁移。

### 客户端的会话编排（`services/api.ts` 的 `ensureSession`）
1. 调 `/api/me`，401 则先登录。
2. 调 `/api/spaces` 取成员关系。
3. 本机记着的激活空间仍在成员列表里就用它；否则取第一个；一个都没有就自动创建名为「我们的餐桌」的空间。
4. 是 owner 时再取一次邀请码，失败不阻塞。
- 去向：迁移。这段编排放到云函数里还是留在客户端，由设计决定。

## 2. 家庭空间与成员

### `POST /api/spaces`
- 鉴权：已登录。
- 校验：`name` 1–40 字。
- 规则：创建空间，`ownerId` 是当前用户，`inviteCode` 是 10 位大写十六进制随机串；同时在事务里创建 owner 成员关系。
- 数据：写 `FamilySpace`、`FamilyMembership`。
- 去向：迁移。

### `POST /api/spaces/join`
- 限流：5 次/分钟。
- 校验：`inviteCode` 4–32 字。
- 规则：转大写后查空间。查不到或空间不是 active → 404 `INVITE_NOT_FOUND`（统一回复，不区分两种情况）。成员关系存在则把 status 改回 active，不存在则创建 member。重复加入幂等。
- 数据：读 `FamilySpace`；写 `FamilyMembership`。
- 去向：迁移。

### `GET /api/spaces`
- 返回当前用户所有 active 成员关系，带空间的 `id`、`name`、`ownerId`。
- 去向：迁移。

### `GET /api/spaces/:id/invite-code`
- 鉴权：owner。
- 限流：10 次/分钟。
- 规则：返回邀请码。member 和非成员都是 403。
- 去向：迁移。

## 3. 菜谱

### `GET /api/recipes`
- 鉴权：成员。校验：`spaceId`。
- 规则：只取本空间 `status = active` 的菜谱，按创建时间倒序。
- 去向：迁移。

### `POST /api/recipes`
- 鉴权：owner。校验：`spaceId`、`coverKey` 不超过 512 字可选，加菜谱内容结构。
- 规则：创建菜谱，`version` 为 1，`createdById` 是当前用户，`status` 为 active。
- 去向：迁移。`coverKey` 换成云存储的 fileID。

### `PUT /api/recipes/:id`
- 鉴权：owner（按请求体里的 `spaceId` 判断）。
- 校验：同创建，`coverKey` 可为 null（表示清除封面）。
- 规则：只找本空间 active 的菜谱，找不到 → 404。`version` 加 1。保留原 `createdById` 和 `createdAt`。
- 去向：迁移。

### `DELETE /api/recipes/:id`
- 鉴权：owner（按 query 里的 `spaceId` 判断）。
- 规则：软删除，把 `status` 改成 `deleted`。匹配不到任何行也返回成功。
- 去向：迁移。

## 4. 收藏

### `POST /api/recipes/:id/favorite`
- 鉴权：成员。校验：`spaceId`。
- 规则：已有收藏就删除并返回 `{ favorite: false }`，否则创建并返回 `{ favorite: true }`。唯一键是 `spaceId + userId + recipeId`。
- 去向：迁移。见第 12 节的越权缺口。

### `GET /api/favorites`
- 鉴权：成员。规则：当前用户在本空间的收藏，连菜谱整行一起返回。
- 去向：迁移。见第 12 节的越权缺口。

## 5. 点菜与配餐推荐

### `POST /api/meal-requests`
- 鉴权：成员。
- 校验：`spaceId`；`mealDate` 可选；`mealType` 是 `lunch` 或 `dinner`；`servings` 正整数；`recipeIds` 字符串数组；`note` 不超过 500 字，默认空。
- 规则：创建点菜，`status` 为 `submitted`，`userId` 是当前用户，`mealDate` 缺省为当前时间。**不校验 `recipeIds` 是否属于本空间。**
- 去向：迁移。

### `GET /api/meal-requests`
- 鉴权：**owner**。
- 规则：本空间 `status = submitted` 的点菜，带提交人的 `id` 和 `displayName`，按创建时间倒序。
- 去向：迁移。

### `POST /api/meal-recommendations`
- 鉴权：成员。
- 校验：`spaceId`、`servings`、`mealType`；`requestedRecipeIds`、`favoriteRecipeIds`、`recentRecipeIds`、`restrictions`、`excludedRecipeIds` 默认空数组；`staplePolicy` 是 `auto` 或 `none`，可选；`stapleRecipeId` 可为 null，可选。
- 引擎：`recommendMeal`（`packages/meal-engine`）。入参是本空间全部 active 菜谱，`allowNewSuggestions` 为 true。
- 规则：返回 `items`（每项含 `recipeId`、`title`、`source`、`servings`、`snapshotIngredients`、`recipeVersion`、`reason`）、`warnings`、`newDishSuggestions`、`servings`、`mealType`。
- 数据：读 `Recipe`。
- 去向：迁移。引擎原样在云函数里调用。
- 备注：客户端的「换一组」不走这个端点，是在本地用同一个引擎算的（`repository.reroll`，`allowNewSuggestions` 为 false）。

## 6. 菜单

### `POST /api/meal-plans`
- 鉴权：**owner**。
- 校验：`spaceId`；`title` 必填；`mealType`；`servings` 正整数；`recipeIds` 至少一项；`portions` 可选，每项 `recipeId` 加正整数 `servings`。
- 规则：按 `recipeId` 去重后查本空间 active 菜谱，数量对不上 → 400 `RECIPE_NOT_FOUND`。每项快照：`servings` 是菜谱原配方份数，`plannedServings` 是本项计划份数（没给就是整桌人数），`source` 为 `library`，带 `recipeVersion` 和 `snapshotIngredients`。`status` 为 `confirmed`，记 `confirmedById` 和 `confirmedAt`。
- 数据：读 `Recipe`；写 `MealPlan`。
- 去向：迁移。

### `GET /api/meal-plans`
- 鉴权：成员。规则：本空间全部菜单，按创建时间倒序。
- 去向：迁移。客户端取第一个 `confirmed` 的，没有就取第一个。

### `PUT /api/meal-plans/:id`
- 鉴权：**owner**。校验：`spaceId`、`title`、`servings`、`recipeIds` 至少一项、`portions` 可选。
- 规则：
  1. 找本空间的菜单，重建快照，校验同创建。
  2. `plannedServings`：请求带了 `portions` 就按请求（缺的项用整桌人数）；没带就沿用旧快照里该项的值。
  3. 旧菜单是 `confirmed` 且已有 active 采购清单时，用新快照重算采购清单并与旧清单做差异同步，就地更新。
- 引擎：差异同步后调 `buildShoppingList`（`packages/shopping-engine`）。
- 数据：读 `MealPlan`、`Recipe`、`ShoppingList`；写 `MealPlan`、`ShoppingList`。
- 去向：迁移。

## 7. 采购清单

### `POST /api/meal-plans/:id/shopping-list`
- 鉴权：**owner**。校验：`spaceId`。
- 规则：菜单必须是本空间且 `confirmed`。用 `buildShoppingList` 按快照算清单。已有 active 清单时做差异同步并更新标题，不新建；否则创建。
- 数据：读 `MealPlan`、`ShoppingList`；写 `ShoppingList`。
- 去向：迁移。

### `GET /api/shopping-lists`
- 鉴权：成员。规则：本空间全部清单，按创建时间倒序。
- 去向：迁移。客户端用第一个。

### `PATCH /api/shopping-lists/:id/items/:itemId`
- 鉴权：**owner**。
- 校验：`spaceId`；`status` 是 `needed`、`have`、`purchased` 之一；`quantity` 非负数或 null，可选。
- 规则：找本空间的清单，在 `items` 里按 `itemId` 找项，找不到 → 404 `ITEM_NOT_FOUND`。改状态。带了 `quantity` 时同时改数量和显示文案：数量为 null 就显示单位，否则显示数字加单位。
- 去向：迁移。

## 8. 烹饪记录

### `POST /api/cooking-logs`
- 鉴权：成员。
- 校验：`spaceId`、`recipeId`；`mealPlanId` 可选；`notes` 不超过 1000 字，默认空；`rating` 1–5 的整数，可选；`photos` 不超过 9 个，默认空。
- 规则：菜谱必须是本空间 active 的。每张照片的 key 必须属于本空间。带了 `mealPlanId` 时菜单必须属于本空间。
- 数据：读 `Recipe`、`MealPlan`；写 `CookingLog`。
- 去向：迁移。

### `GET /api/cooking-logs`
- 鉴权：成员。校验：`spaceId`，`recipeId` 可选。
- 规则：按烹饪时间倒序，**最多 100 条**，可按菜谱过滤。
- 去向：迁移。

## 9. 上传与文件读取

### `POST /api/uploads`
- 鉴权：成员（`spaceId` 来自 multipart 表单字段）。限流：20 次/分钟。
- 规则：只收一个文件，大小上限 `MAX_UPLOAD_MB`。按文件头判断图片类型，不是图片 → 415 `IMAGE_ONLY`。按对象键规则落存储。返回 `key`、`contentType`、`size`。
- 去向：迁移，链路改变。小程序直传云存储后，由云函数校验并登记。

### `POST /api/uploads/audio`
- 鉴权：成员。限流：10 次/分钟。
- 规则：按文件头判断音频类型，不是音频 → 415 `AUDIO_ONLY`。保留真实扩展名，文件名做清洗。
- 去向：迁移，链路同上。

### `GET /api/uploads/read-url`
- 鉴权：成员。规则：key 必须属于本空间。返回 300 秒有效的签名读地址。
- 去向：迁移，换成云函数签发的临时链接。

### `GET /api/uploads/content`
- 同源内容代理，供小程序经 API 域名回源读取对象存储。
- 去向：**删除**。云存储的临时链接可以直接给图片组件用。

## 10. AI 草稿与语音转写

### `POST /api/ai/recipe-draft`
- 鉴权：成员。限流：10 次/分钟。
- 校验：`spaceId`；`text` 不超过 4000 字，默认空；`imageKey` 可选，必须属于本空间。
- 规则：没配 AI → 503 `AI_PROVIDER_NOT_CONFIGURED`。用户文本先过注入过滤，被清空时用「请根据图片识别菜品并整理菜谱」占位。调多模态接口，`temperature` 0.2，要求 JSON 输出。system 提示规定输出字段、未知数量用 null、未知单位写「待补充」。上游失败 → 502。返回 `{ draft }`。
- 数据：不读写数据库；取图片的签名读地址。
- 去向：迁移。模型接口换成云开发内置模型，提示词和过滤原样保留。

### `POST /api/ai/transcribe`
- 鉴权：成员。限流：10 次/分钟。
- 校验：`spaceId`、`audioKey` 必填。
- 规则：key 必须属于本空间；扩展名必须是 mp3、aac、wav、m4a 之一；没配语音识别 → 503 `STT_PROVIDER_NOT_CONFIGURED`；对象不存在 → 404；上游失败 → 502。返回不超过 4000 字的文本。
- 去向：迁移，接入方式待设计。云开发没有独立的内置转写接口。

## 11. 运维

### `GET /health`
- 无需鉴权，返回 `{ ok: true, service }`。去向：迁移为一个最小的探活函数。

### `POST /api/dev/client-error`
- 无需鉴权。限流：20 次/分钟。
- 校验：`kind` 不超过 40 字；`message` 1–2000 字；`ts`、`stack`、`scene` 可选且有长度上限。
- 规则：诊断开关没开 → 返回 `{ ignored: true }`。开关开着时只写服务端日志，带 IP 和截断后的 UA，不入库。
- 去向：迁移（R13）。

## 12. 现有缺口（重写时要处理，不在原实现上改）

- **收藏可以跨空间读到别的空间的菜谱**：`POST /api/recipes/:id/favorite` 不校验 `recipeId` 属于本空间，而 `GET /api/favorites` 把关联菜谱的整行一起返回。知道别的空间菜谱 ID 的成员，收藏它之后就能读到那道菜的完整内容。ID 是随机串，不容易猜到，但这是真实的越权路径。契约测试里没有覆盖这一条。重写时收藏必须校验菜谱属于本空间。
- `POST /api/meal-requests` 同样不校验 `recipeIds`。读取时只回 ID，不会泄露内容，但重写时一并校验。
- `DELETE /api/recipes/:id` 匹配不到行也返回成功。重写时保持这个行为还是返回未找到，由设计决定。

## 13. 契约测试分组对照

| `describe` | 覆盖的端点 | 重写后 |
|---|---|---|
| 鉴权基线 | health、测试登录、`/api/me` | 改为用注入的 openid；伪造 token 的用例不再适用 |
| 家庭空间与成员 | spaces 的增、查、加入、邀请码 | 保留，含跨空间 IDOR |
| 菜谱 CRUD 与权限 | recipes 的增删改查 | 保留 |
| 收藏 | favorite、favorites | 保留，并补上跨空间菜谱的用例 |
| 点菜与菜单 | meal-requests、meal-recommendations、meal-plans | 保留 |
| 采购清单 | shopping-list、shopping-lists、菜单编辑的联动 | 保留，含幂等和差异同步 |
| 逐项计划份数 | meal-plans 的 portions 契约 | 保留 |
| 烹饪记录 | cooking-logs | 保留 |
| 上传与签名 URL | uploads、read-url | 保留语义； multipart 和签名 URL 的细节改成云存储链路 |
| 试用码登录 | auth/trial | **删除** |
| AI 草稿 | recipe-draft | 保留未配置降级、非成员、超长文本 |
| 语音上传与转写 | uploads/audio、transcribe | 保留语义 |
| 安全加固 | 魔数校验、超大文件、邀请码限流、结构校验、默认值 | 保留 |
