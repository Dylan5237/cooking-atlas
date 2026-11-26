# CloudBase 原生重写 · 设计

> 状态：待确认 · 2026-11-26 · 分支 `feat/cloudbase-native`
>
> 依据：[需求](requirements.md)（R1–R14）、[现有后端行为清单](backend-map.md)、`.claude/skills/cloudbase-atlas/references/cloudbase-knowledge.md`（下称知识库）。

## 1. 已确定的前提

| 项 | 事实 | 来源 |
|---|---|---|
| 环境 | `cloud1-0g9uiz6ffb5297a8`（上海），复用。传统文档型数据库，没有 PostgreSQL | 知识库第 15 节 |
| 小程序 | appid `wx164a10c483dac36b`，环境已绑定 | 同上 |
| 存储 | 桶权限 `PRIVATE`，客户端只能读写自己上传的文件，云函数不受限 | 同上 |
| 环境里已有的东西 | 另一套应用的 6 个函数、10 个集合，一律不碰 | 同上 |
| 命名 | 函数加 `atlas-` 前缀，集合加 `atlas_` 前缀，存储路径以 `spaces/` 开头 | 已确认决策 |
| 函数默认值 | 超时 3 秒、内存 256 MB、云端装依赖开启；每个函数显式配置 | 知识库第 15 节 |
| AI | 成长计划已生效；`cloudbase` 分组下没有启用任何文本模型 | 同上 |

## 2. 总体结构

```mermaid
flowchart LR
  MP[小程序 Taro] -- "wx.cloud.callFunction" --> API[atlas-api]
  MP -- "wx.cloud.callFunction" --> UP[atlas-upload]
  MP -- "wx.cloud.callFunction" --> AI[atlas-ai]
  MP -- "wx.cloud.uploadFile" --> ST[(云存储 PRIVATE)]
  API --> DB[(文档型数据库 atlas_*)]
  API -- "getTempFileURL" --> ST
  UP -- "download / 校验 / 重传" --> ST
  AI --> DB
  AI -- "cloud.ai 或 STT provider" --> EXT[模型服务]
```

三个生产函数，按资源画像切分，不按业务域切分：

| 函数 | 职责 | 超时 | 内存 |
|---|---|---|---|
| `atlas-api` | 全部 JSON 业务：会话、空间、菜谱、收藏、点菜、推荐、菜单、采购、烹饪记录、诊断上报 | 10 秒 | 256 MB |
| `atlas-upload` | 接收客户端直传的文件，校验后落到正式路径 | 30 秒 | 512 MB |
| `atlas-ai` | AI 草稿、语音转写 | 90 秒 | 512 MB |

运行时用创建时平台允许的最新 Node 版本；环境里已有 `Nodejs16.13` 的先例，以创建时实际可选项为准。

**为什么不按业务域拆成更多函数**：这个应用调用频率很低，函数越多冷启动越多；云函数之间不能共享代码，拆得越细每个包里的重复代码越多。`atlas-api` 内部仍按业务域分文件。

**为什么不把上传和 AI 并进 `atlas-api`**：三者的超时和内存需求差一个量级，而这两项是按函数配置的。

## 3. 调用约定

- 请求：`wx.cloud.callFunction({ name, data: { action, …入参 } })`。
- 响应在 `res.result`：
  - 成功 `{ ok: true, data }`
  - 失败 `{ ok: false, code, message, details? }`
- **业务错误一律返回，不 `throw`**。抛错时小程序只能拿到一个笼统的执行失败码，拿不到错误码。
- 错误码沿用现有 REST 接口的字符串，页面提示和测试不用改：`UNAUTHORIZED`、`SPACE_FORBIDDEN`、`OWNER_REQUIRED`、`INVITE_NOT_FOUND`、`RECIPE_NOT_FOUND`、`ITEM_NOT_FOUND`、`IMAGE_FORBIDDEN`、`AUDIO_FORBIDDEN`、`IMAGE_ONLY`、`AUDIO_ONLY`、`AUDIO_FORMAT_UNSUPPORTED`、`AI_PROVIDER_NOT_CONFIGURED`、`STT_PROVIDER_NOT_CONFIGURED`、`AUDIO_NOT_FOUND`。新增 `INVALID_INPUT`（入参校验失败，`details` 带字段）、`RATE_LIMITED`。
- 入参校验继续用 zod，schema 从 `server.ts` 原样迁移（见后端清单第 0 节的菜谱内容结构）。
- 返回数据的字段形状与旧 REST 接口一致（camelCase，时间是 ISO 字符串），客户端的映射函数基本不动。`coverKey`、`imageKey`、`audioKey`、`photos` 里装的改为云存储 fileID。
- `wx.cloud.callFunction` 没有超时参数，客户端用 `Promise.race` 兜底：普通调用 15 秒，AI 调用 90 秒。

## 4. 身份、权限、限流

**身份**：每个函数入口执行 `cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })`，取 `cloud.getWXContext().OPENID`。`event` 里的 openid、userId、role 一律不读。OPENID 为空返回 `UNAUTHORIZED`。

**用户标识**：openid 只存在服务端的 `atlas_users.openid` 字段里，永不下发给客户端。对外的用户标识是 `atlas_users._id`（随机串），旧接口里的 `userId`、`ownerId`、`createdById` 都换成它。原因：点菜汇总、空间信息会把别的成员的标识返回给掌勺者，如果直接用 openid 就等于把别人的 openid 泄露出去。

**校验顺序**（每个需要空间的动作）：

1. 取 openid，查或建用户。
2. 读 `atlas_memberships` 的 `{spaceId}_{userId}` 文档。不存在或不是 active → `SPACE_FORBIDDEN`。
3. owner 专属动作再判断 `role`，不是 owner → `OWNER_REQUIRED`。

**补上现有的越权缺口**：收藏和提交点菜时，校验 `recipeId` 都属于本空间且是 active 的（后端清单第 12 节）。

**限流**：云函数内没有现成的按用户限流器，用一张 `atlas_rate_limits` 集合实现。文档 `_id` 是 `{openid}:{动作名}`，字段是 `count` 和 `windowStart`；窗口过期就重置，否则 `inc` 后回读比较。阈值沿用现有接口：

| 动作 | 阈值 |
|---|---|
| 加入空间 | 5 次/分钟 |
| 取邀请码 | 10 次/分钟 |
| 提交图片 | 20 次/分钟 |
| 提交录音、语音转写、AI 草稿 | 各 10 次/分钟 |
| 诊断上报 | 20 次/分钟 |

并发的两个请求可能各多放行一次，对防暴力枚举够用。平台的按客户端限频是否覆盖 `callFunction` 还没验证，不依赖它。

**云函数只供小程序调用**：不挂 HTTP 触发器，不配网关访问。实例复用会让 `getWXContext()` 读到上一次调用的身份，混用调用来源会串号。

## 5. 动作清单（`atlas-api`）

「对应」一列是后端清单里的旧端点。

| 动作 | 权限 | 入参要点 | 行为 | 对应 |
|---|---|---|---|---|
| `session` | 已登录 | `activeSpaceId?` | 按 openid 查用户，没有就建。返回用户、全部 active 成员关系（带空间名和 ownerId）。没有任何空间时自动创建「我们的餐桌」并成为 owner。`activeSpaceId` 是 owner 时一并返回邀请码 | `/api/me`、`/api/spaces`、`POST /api/spaces`、`invite-code`，以及客户端 `ensureSession` 的编排 |
| `joinSpace` | 已登录，限流 | `inviteCode` | 转大写后查空间，查不到或非 active 统一返回 `INVITE_NOT_FOUND`。成员关系 upsert，角色 member | `POST /api/spaces/join` |
| `inviteCode` | owner，限流 | `spaceId` | 返回邀请码 | `GET /api/spaces/:id/invite-code` |
| `bootstrap` | 成员 | `spaceId` | 一次返回页面需要的全部数据：菜谱、菜单、采购清单、我的收藏 ID、烹饪记录；是 owner 时带点菜汇总。同时返回封面临时链接（`coverUrls`） | `refresh()` 里并发的 5 个 GET，加 owner 的 `refreshRequests` |
| `createRecipe` | owner | 菜谱内容结构、`coverKey?` | `version` 为 1，`createdById` 是当前用户。`coverKey` 必须属于本空间 | `POST /api/recipes` |
| `updateRecipe` | owner | `id`、菜谱内容结构、`coverKey?`（null 表示清除） | 只找本空间 active 的菜谱。`version` 加 1，保留原创建者和创建时间 | `PUT /api/recipes/:id` |
| `deleteRecipe` | owner | `id` | 软删除。匹配不到也返回成功（保持现有行为） | `DELETE /api/recipes/:id` |
| `toggleFavorite` | 成员 | `recipeId` | 有就删、没有就建。校验菜谱属于本空间 | `POST /api/recipes/:id/favorite` |
| `submitMealRequest` | 成员 | `mealType`、`servings`、`recipeIds`、`note?`、`mealDate?` | `status` 为 `submitted`。校验 `recipeIds` 都属于本空间 | `POST /api/meal-requests` |
| `recommend` | 成员 | `servings`、`mealType`、`requestedRecipeIds`、`favoriteRecipeIds`、`recentRecipeIds`、`restrictions`、`staplePolicy?`、`stapleRecipeId?`、`excludedRecipeIds` | 调 `recommendMeal`，规则不变 | `POST /api/meal-recommendations` |
| `confirmPlan` | owner | `title`、`mealType`、`servings`、`recipeIds`、`portions?` | 去重后校验菜谱都属于本空间，数量不符 → `RECIPE_NOT_FOUND`。按清单里的快照规则建菜单 | `POST /api/meal-plans` |
| `updatePlan` | owner | `id`、`title`、`servings`、`recipeIds`、`portions?` | 重建快照；没带 `portions` 就沿用旧快照的计划份数。已确认菜单且有生效清单时，用 `buildShoppingList` 重算并与旧清单做差异同步（匹配键见后端清单第 0 节） | `PUT /api/meal-plans/:id` |
| `generateShopping` | owner | `planId` | 菜单必须是本空间且已确认。已有生效清单时差异同步，不重复建 | `POST /api/meal-plans/:id/shopping-list` |
| `updateShoppingItem` | owner | `listId`、`itemId`、`status`、`quantity?` | 找不到项 → `ITEM_NOT_FOUND`。数量为 null 时显示回退为单位 | `PATCH /api/shopping-lists/:id/items/:itemId` |
| `addCookingLog` | 成员 | `recipeId`、`mealPlanId?`、`notes?`、`rating?`、`photos?` | 菜谱、菜单、照片都必须属于本空间 | `POST /api/cooking-logs` |
| `resolveCovers` | 成员 | `spaceId`、`fileIds`（不超过 50） | 返回 `{ fileId: url }`。封面临时链接过期后用 | 无（新增） |
| `reportClientError` | 已登录，限流 | `kind`、`message`、`ts?`、`stack?`、`scene?` | 环境变量 `DIAGNOSTICS_ENABLED` 为 true 时写函数日志，否则忽略 | `POST /api/dev/client-error` |

几个细节：

- 烹饪记录列表在 `bootstrap` 里，按烹饪时间倒序，最多 100 条。
- `bootstrap` 的响应受小程序链路 1 MB 上限约束。一个家庭的菜谱量在几十到一两百道，不会触及；写进代码注释，不做分页。
- 云函数端单次查询有条数上限，具体数字没有查到可靠的文档。列表查询显式传 `limit`，并在探针里实测（第 13 节第 9 项）。
- 列表查询在事务外完成；只有「建空间加成员关系」这类多步写用文档型数据库的事务（只支持 `doc()` 操作，最长 10 秒）。

## 6. 数据模型

集合一律加 `atlas_` 前缀，权限设为 `ADMINONLY`（仅管理端可读写）。时间存 `Date`，输出时转 ISO 字符串。

| 集合 | 文档 `_id` | 字段 | 索引 |
|---|---|---|---|
| `atlas_users` | 自动 | `openid`、`displayName?`、`createdAt`、`updatedAt`、`lastSeenAt` | `openid` 唯一 |
| `atlas_spaces` | 自动 | `name`、`inviteCode`、`ownerId`、`status`、`createdAt`、`updatedAt` | `inviteCode` 唯一 |
| `atlas_memberships` | `{spaceId}_{userId}` | `spaceId`、`userId`、`role`、`status`、`joinedAt` | `userId` 加 `status` |
| `atlas_recipes` | 自动 | `spaceId`、`title`、`category`、`coverFileId?`、`servings`、`cookingMinutes`、`difficulty`、`description`、`ingredients[]`、`steps[]`、`version`、`status`、`createdById`、`createdAt`、`updatedAt` | `spaceId` 加 `status` 加 `createdAt` 倒序 |
| `atlas_favorites` | `{spaceId}_{userId}_{recipeId}` | `spaceId`、`userId`、`recipeId`、`createdAt` | `spaceId` 加 `userId` |
| `atlas_meal_requests` | 自动 | `spaceId`、`userId`、`mealDate`、`mealType`、`servings`、`recipeIds[]`、`note`、`status`、`createdAt` | `spaceId` 加 `status` 加 `createdAt` 倒序 |
| `atlas_meal_plans` | 自动 | `spaceId`、`title`、`mealType`、`servings`、`status`、`items[]`、`createdById`、`confirmedById`、`createdAt`、`confirmedAt`、`updatedAt` | `spaceId` 加 `createdAt` 倒序 |
| `atlas_shopping_lists` | 自动 | `spaceId`、`mealPlanId`、`title`、`status`、`items[]`、`createdAt`、`updatedAt` | `spaceId` 加 `createdAt` 倒序；`mealPlanId` 加 `status` |
| `atlas_cooking_logs` | 自动 | `spaceId`、`recipeId`、`mealPlanId?`、`cookedAt`、`photos[]`、`notes`、`rating?`、`createdById` | `spaceId` 加 `cookedAt` 倒序 |
| `atlas_rate_limits` | `{openid}:{动作名}` | `count`、`windowStart` | 无 |

**用 `_id` 表达唯一约束**：成员关系、收藏、限流计数这三处的复合唯一性，直接编进 `_id`，不依赖索引。需要显式唯一索引的只有 `openid` 和 `inviteCode`。

**没有外键和级联**：这个应用没有「删除空间」的功能，菜谱只做软删除，所以外键和级联在实践中用不上。引用完整性由云函数在写入时校验（后端清单里每个写接口的归属检查）。

**用户首次调用的并发**：两个请求同时发现用户不存在时会重复建用户。`openid` 的唯一索引让第二个写入失败，捕获后重新读取即可。

**旧模型里不迁的字段**：`User.avatarUrl`（界面不用）、`MealPlan.confirmedById` 保留、`RecipeFavorite` 的其余字段不需要。

## 7. 上传与图片链路

存储桶保持 `PRIVATE`，不改桶级权限，不写自定义规则。

**上传**（图片和录音同一条链路）：

1. 客户端选图或录完音，本地先校验类型和大小（图片 JPG、PNG、WebP 且不超过 5 MB；录音由 `RecorderManager` 产出 mp3）。
2. `wx.cloud.uploadFile({ cloudPath: 'spaces/{spaceId}/inbox/{随机串}.{ext}', filePath })`，拿到 fileID。
3. 调 `atlas-upload`：`{ action: 'commitImage' | 'commitAudio', spaceId, fileID }`。
4. 云函数：成员校验 → fileID 的路径必须以 `spaces/{spaceId}/` 开头 → `cloud.downloadFile` 取 Buffer → 按文件头判断真实类型（规则原样迁移）→ 大小复核 → `cloud.uploadFile` 落到正式路径 `spaces/{spaceId}/{时间戳}-{随机串}.{ext}` → 删除 inbox 里的临时文件。
5. 返回 `{ key: 正式 fileID, contentType, size }`。不合格的文件直接删除并返回 `IMAGE_ONLY` 或 `AUDIO_ONLY`。

为什么不校验完直接沿用客户端上传的那个文件：保留「先校验、后入库」的语义，正式区里只有校验过的文件；`wx-server-sdk` 没有移动接口，所以是下载加重传。

**展示**：

- 封面等图片在列表接口里由云函数批量签发临时链接（`cloud.getTempFileURL`，每次不超过 50 个），放在 `coverUrls` 里返回。客户端按 fileID 缓存，记录过期时间，过期后调 `resolveCovers` 重取。进页面不长期缓存。
- `<image>` 组件直接用临时链接，不受 downloadFile 合法域名限制。
- 只有成员才能拿到链接：签发动作都在成员校验之后。

**导出菜谱卡**（Canvas 需要把封面画上去）——这一条要等探针结果，设计里定好顺序：

1. 首选 `canvas.createImage().src = 临时链接`。
2. 真机上如果因域名被拦，改用 `Taro.downloadFile({ url: 临时链接 })` 取本地路径再画，并把存储 CDN 域名 `636c-cloud1-0g9uiz6ffb5297a8-1377318811.tcb.qcloud.la` 加进小程序的 downloadFile 合法域名。这个域名是腾讯云已备案的，加白名单不要求我们拥有它。
3. 两条都不通时，由云函数返回缩小后的 base64。这是兜底，响应体受 1 MB 限制。

客户端封装成一个函数 `loadCoverForCanvas(fileId)`，三条路径的切换不外泄到页面代码。

## 8. AI 与语音

**菜谱草稿**（`atlas-ai` 的 `recipeDraft`）：

- 成员校验、限流、文本不超过 4000 字、图片 fileID 属于本空间。
- 注入过滤和 system 提示从 `server.ts` 原样迁移：用户文本命中注入模式就清空；提示里声明用户输入只是数据、未知数量用 null、未知单位写「待补充」、图片不能用来推断精确重量。
- 调云开发内置模型：`cloud.ai().createModel('cloudbase')`，`generateText({ model, messages })`。`cloudbase` 分组不需要自己配密钥。
- 模型：选一个支持图片输入和结构化输出的。候选是 `hy4-flash`、`deepseek-v4.1-flash`，以 `DescribeManagedAIModelList` 返回的准确名称和价格为准，模型名放在函数环境变量 `AI_MODEL` 里，不写死在代码里。
- 图片用云函数刚签发的临时链接传给模型（公网可达），不走 base64，避免 5 MB 图片膨胀后超限。
- 输出按「提示词约束 JSON 加容错解析」处理，剥掉 Markdown 代码围栏；解析失败返回原始文本供重试，不写库。
- 模型没启用返回 `AI_PROVIDER_NOT_CONFIGURED`；上游失败、限流、额度耗尽返回 `AI_PROVIDER_ERROR`。两种情况客户端都回退手动录入，并保留用户已经输入的内容。
- 日志只记 `usage.total_tokens` 和动作名，不记提示词和生成文本。

**启用模型是一次环境变更**：`DescribeAIModels` 显示 `cloudbase` 分组下没有模型，要用 `UpdateAIModel` 开启（整组替换，带上已有的）。这一步单独确认后才做。

**语音转写**（`atlas-ai` 的 `transcribe`）：

- 云开发没有不依赖 AI Agent 的独立转写接口，成长计划的额度也不覆盖它。
- 沿用现有做法：云函数从云存储取音频，调 OpenAI 兼容的 `/audio/transcriptions`，地址、密钥、模型名放函数环境变量 `STT_BASE_URL`、`STT_API_KEY`、`STT_MODEL`。没配置就返回 `STT_PROVIDER_NOT_CONFIGURED`，客户端回退手动输入——这和现在的行为一致，CVM 上这一项也从未配置过。
- 转写文本回到客户端后，进草稿流程时同样经过上面的注入过滤。

以后如果想不依赖外部密钥，可选的替代是腾讯云一句话识别或微信同声传译插件，都不在这次范围内。

## 9. 客户端改造

界面、视觉、文案不动。改动集中在数据层和传输层。

| 文件 | 改动 |
|---|---|
| `project.config.json` | `appid` 改成 `wx164a10c483dac36b`；加 `"cloudfunctionRoot": "cloudfunctions/"` |
| `.env.example`、`.env` | 新建 `apps/miniprogram/.env.example` 并写入 `TARO_APP_CLOUDBASE_ENV=cloud1-0g9uiz6ffb5297a8`；本地 `.env` 同步；去掉 `TARO_APP_API_BASE_URL` |
| `services/cloud.ts`（新） | 模块加载时按 `TARO_ENV === 'weapp'` 判断并 `Taro.cloud.init({ env, traceUser: true })`；提供 `callCloud(name, data, timeoutMs)`，负责拆信封、抛带错误码的 Error、超时兜底 |
| `services/api.ts` | 重写。保留页面用到的函数名：`ensureSession`、`joinSpaceByCode`、`uploadImage`、`uploadAudio`、`transcribeAudio`、`resolveImageUrl`、`getActiveSpaceId`、`setActiveSpaceId`。删掉 REST 请求、JWT、试用码登录、微信登录、H5 专用的选图上传和同源代理 |
| `services/repository.ts` | 非演示模式的分支改调新动作；`refresh()` 改用 `bootstrap`，一次调用填满缓存；映射函数沿用。演示模式分支不动 |
| `services/recorder.ts` | `transcribeRecording` 的上传和转写改走云函数，录音参数不变 |
| `services/diagnostics.ts` | 上报改为调 `reportClientError`，发完不等结果 |
| `services/card.ts` | 导出时的封面加载改用 `loadCoverForCanvas` |
| `pages/index/index.tsx` | 删掉试用码输入的状态和面板（R1.4）；删掉 `isH5` 分支和 H5 专用导入；其余不动 |
| `app.ts` | 不动。初始化放在 `cloud.ts` 的模块加载里，它在应用启动时就会被引入 |
| `package.json`（小程序） | 去掉 `dev:h5`、`build:h5` 脚本和 H5 平台依赖；同时消除 `@tarojs/taro` 声明 4.1.5、实际安装 4.3.3 的版本漂移 |
| `config/index.ts` | 去掉 `h5` 配置段 |
| `src/index.html` | 删除（H5 专用入口） |

**为什么连 H5 构建目标一起去掉**：H5 已经停用，需求把它列为非目标；而 H5 下 `Taro.cloud` 是空壳，调用不报错也不生效。留着这个目标只会留下一条看起来能跑、实际不通的路径。

**临时链接的过期处理**：`covers` 缓存从「fileID 到 URL」改成「fileID 到 `{ url, expiresAt }`」。封面效果层取 URL 时先看过期时间。

**会话**：`ensureSession()` 改为调一次 `session`，拿到用户、成员关系和（owner 的）邀请码。「本机记着激活空间就沿用，否则取第一个」这段逻辑留在客户端，和现在一致。

## 10. 工程结构、构建与测试

```
apps/cloudfunctions/                 源码（新，npm workspace 包 @cooking-atlas/cloudfunctions）
  package.json  tsconfig.json  vitest.config.ts  build.mjs
  src/
    runtime/     从 wx-server-sdk 取 openid、数据库、存储、AI；测试时注入假实现
    envelope.ts  ok / fail 与错误码
    guard.ts     requireUser / requireMember / requireOwner / rateLimit
    db/          集合名、查询与映射
    api/         index.ts 按 action 分发；actions/ 按业务域分文件
    upload/      commitImage、commitAudio、文件头判断
    ai/          recipeDraft、transcribe、提示词与注入过滤
    probe/       探针函数（验证完就删）
  test/          fakeDb.ts、contract.test.ts
apps/miniprogram/cloudfunctions/     部署产物（构建生成，加入 .gitignore）
  atlas-api/  atlas-upload/  atlas-ai/
```

- `project.config.json` 在 `apps/miniprogram/` 下，所以 `cloudfunctionRoot` 指向的目录必须在它里面；产物放在 `apps/miniprogram/cloudfunctions/`，和 `dist/` 同级，不进小程序包。
- 打包用 esbuild（仓库里已有 0.21.5，在根目录显式声明为开发依赖）。每个入口打成一个 `index.js`，把 `packages/shared`、`meal-engine`、`shopping-engine`、`recipe-engine` 和 zod 一起打进去；`wx-server-sdk` 不打，写进函数的 `package.json` 由云端安装。
- **测试**：`test/contract.test.ts` 是现有契约测试的等价集，在进程内直接调用 `handle(ctx, event)`，注入内存版的数据库、存储和 AI。身份用注入的 openid 模拟 owner、member、非成员、另一个空间的 owner。试用码登录那组删除；上传、签名 URL 两组改成云存储链路的语义；补上「收藏别的空间的菜谱被拒」。
- 引擎的单测不动。小程序的 `repository.test.ts`、`a6.test.ts` 适配新传输层，`trial-login.test.ts` 删除。
- CI 增加 `npm run test:functions` 和 `npm run build:functions`；`db:generate`、`build:api` 在 `apps/api` 删除之前保留。

## 11. 可测性

每个函数入口只做一件事：从 `wx-server-sdk` 组装上下文 `{ openid, db, storage, ai, now }`，交给纯函数 `handle(ctx, event)`。业务逻辑不直接 `require('wx-server-sdk')`。这样契约测试不需要云环境，也不需要 mock 模块。

`fakeDb.ts` 实现用到的文档型数据库子集：`collection().doc().get/set/update/remove`、`where().get/count()`、`orderBy`、`limit`、`add`，以及 `command.inc`。`_id` 重复时抛错，模拟主键唯一性。

## 12. 部署、验证与回滚

**需要你逐项确认的云资源变更**（每一项动手前单独确认）：

| # | 变更 | 说明 |
|---|---|---|
| 1 | 建临时函数 `atlas-probe` 和临时集合 `atlas_probe` | 只用于第 13 节的验证，验证完删除 |
| 2 | 建 9 个业务集合加 1 个限流集合、2 个唯一索引、8 个普通索引，权限设 `ADMINONLY` | 第 6 节 |
| 3 | 建 3 个生产函数并配置超时和内存 | 第 2 节 |
| 4 | 启用一个 AI 文本模型 | 第 8 节 |
| 5 | 给 `atlas-ai` 配 STT 环境变量 | 可选；不配则语音转写不可用 |

**上线顺序**：

1. 探针验证（第 13 节），结果回写知识库。
2. 契约测试、引擎单测、`tsc --noEmit`、小程序构建全部通过。
3. 建集合和索引，设权限。
4. 部署 3 个函数。用 MCP 的 `manageFunctions`，`functionRootPath` 指向 `apps/miniprogram/cloudfunctions`；或者在开发者工具里对函数目录右键「上传并部署：云端安装依赖」。环境变量：`atlas-api` 配 `DIAGNOSTICS_ENABLED`；`atlas-ai` 配 `AI_MODEL`、`STT_BASE_URL`、`STT_API_KEY`、`STT_MODEL`。
5. 开发者工具本地调试走一遍主流程，再上传体验版。
6. 真机验收：掌勺者和家人两个账号，不跳过域名校验，走通录入、点菜、推荐与调整主食、确认菜单、采购清单，抽查选图、录音、导出、分享。
7. 合并。之后单独一个提交删除 `apps/api`、`deploy/` 里 CVM 相关的配置，并改写 `ARCHITECTURE.md`、`README.md`、`A7_DEPLOY_RUNBOOK.md` 和两份 WorkBuddy 交接文档。

**回滚**：新函数和新集合都是新增的，不影响环境里已有的应用。要回到旧方案，把小程序代码退回 `9e19bef` 重新上传，再按记忆里的恢复步骤把 CVM 上的 nginx 配置和 API 容器恢复。CVM 上的数据从 2026-11-26 停用后没有新增。

## 13. 上线前必须验证的事

用一个 `atlas-probe` 函数加一次上传回环完成。探针只返回固定的非敏感字段，不回显 event、context 和环境变量。

| # | 验证什么 | 怎么验 | 影响哪项设计 |
|---|---|---|---|
| 1 | 小程序调用时 `getWXContext().OPENID` 有值 | 开发者工具本地调试，再上真机 | 整个身份层 |
| 2 | 云函数在 `ADMINONLY` 集合上能读写 | 往 `atlas_probe` 写一条再读回 | 第 6 节的权限设置 |
| 3 | 云函数能读私有文件、重传、签临时链接 | 走一遍第 7 节的上传链路 | 上传链路 |
| 4 | 临时链接的有效期，以及**另一个账号**能否用云函数签发的链接 | 两个微信号：A 上传，B 在 `<image>` 里加载 | 封面展示 |
| 5 | `canvas.createImage()` 加载临时链接是否被域名拦截 | 真机导出一张带封面的菜谱卡 | 第 7 节导出路径的分支 |
| 6 | 创建函数时可选的运行时；最新 `wx-server-sdk` 是否带 `cloud.ai()` | 建探针函数时看可选项，装依赖后检查 | 运行时选择 |
| 7 | `wx.cloud.uploadFile` 的大小和并发表现 | 传一张接近 5 MB 的图 | 上传上限 |
| 8 | 平台限频的配置 | 你在控制台「环境配置 → 安全管控」里看一眼，不要改 | 是否需要调第 4 节的阈值 |
| 9 | 云函数端单次查询的条数上限 | 在探针函数里对 `atlas_probe` 造超过 100 条文档，分别用默认和显式 `limit` 查 | 列表查询要不要分页 |

## 14. 上线前的平台事项

这些是你要在微信公众平台做的，不在代码里：

- **类目**：个人主体没有「菜谱」，最接近的是「工具 → 信息查询」或「工具 → 备忘录」。
- **小程序备案**：正式发布的前置。平台初审 1–2 个工作日，通管局 1–20 个工作日。
- **用户隐私保护指引**：声明「收集你选中的照片或视频信息」「访问你的麦克风」「相册（仅写入）」。保存菜谱卡到相册用到了最后一项。
- **域名**：不需要。`wx.cloud.callFunction` 不走服务器域名校验。唯一的例外是第 7 节导出路径的第 2 分支，需要把存储 CDN 域名加进 downloadFile 合法域名。
- **日志**：环境没开通 CLS。早期排错用开发者工具的函数日志（保留 24 小时）和控制台（保留 7 天），是否开通 CLS 以后再定。

## 15. 需求追溯

| 需求 | 设计落点 |
|---|---|
| R1 登录与会话 | 第 4 节身份；`session` 动作 |
| R2 空间与成员 | `session`、`joinSpace`、`inviteCode`；`atlas_spaces`、`atlas_memberships`；限流 |
| R3 菜谱 | `createRecipe`、`updateRecipe`、`deleteRecipe`；`atlas_recipes` |
| R4 收藏 | `toggleFavorite`；`atlas_favorites`；补上的归属校验 |
| R5 点菜与推荐 | `submitMealRequest`、`recommend`；引擎 `recommendMeal` |
| R6 菜单 | `confirmPlan`、`updatePlan` |
| R7 采购 | `generateShopping`、`updateShoppingItem`；引擎 `buildShoppingList` |
| R8 烹饪记录 | `addCookingLog`；`bootstrap` 里的列表 |
| R9 图片与录音 | 第 7 节；`atlas-upload` |
| R10 AI 与语音 | 第 8 节；`atlas-ai` |
| R11 隔离与访问控制 | 第 4 节；集合 `ADMINONLY`；第 9 节不带任何直连数据库的代码 |
| R12 可用性 | 全程 `wx.cloud`；第 14 节域名说明；第 13 节第 5 项 |
| R13 诊断 | `reportClientError` |
| R14 停用 H5 | 已于 2026-11-26 执行 |

## 16. 没有采用的方案

| 方案 | 不采用的原因 |
|---|---|
| 新开 PostgreSQL 模式环境 | 现有环境没有 PostgreSQL；新开要另付套餐；小程序直传在那个模式下走旧版存储路径，文档没写清 |
| 每个端点一个云函数 | 函数多、冷启动多、不能共享代码 |
| 所有逻辑放进一个函数 | AI 和上传的超时、内存需求与普通业务差一个量级 |
| 客户端用安全规则直连数据库 | 已确认权限集中在云函数 |
| 现有容器上云托管 | 用户明确选择原生重写 |
| 保留 CVM 上的 REST 服务 | 没有备案域名，且用户要的是不再维护服务器 |
