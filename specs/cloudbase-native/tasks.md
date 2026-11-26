# CloudBase 原生重写 · 任务

> 依据：`requirements.md`（R1–R14）、`design.md`、`backend-map.md`
>
> 勾选状态在执行过程中更新。每个任务都写了验证方式；「验收」指 `docs/ACCEPTANCE.md` 里对应的条目。

## 0. 需要你确认或操作的（不在代码里）

- [ ] **确认云资源变更清单**（`design.md` 第 12 节）：建探针函数和集合、建业务集合和索引、建 3 个生产函数、启用 AI 模型、配 STT 环境变量。每一项动手前我会再单独确认一次。
- [ ] **微信开发者工具登录**到拥有 `wx164a10c483dac36b` 的账号。
- [ ] **体验版测试成员**：加一位家人的微信号为体验成员，用于验证「另一个账号能否看云函数签发的临时链接」和双角色主流程。
- [ ] **平台事项**（`design.md` 第 14 节）：类目、小程序备案、用户隐私保护指引。备案是正式发布的前置，可以先并行办。

## 1. 工程骨架

- [ ] 新建 workspace 包 `apps/cloudfunctions`：`package.json`、`tsconfig.json`、`vitest.config.ts`、`build.mjs`（esbuild）。
- [ ] 根 `package.json` 增加 `test:functions`、`build:functions`；`.gitignore` 增加 `apps/miniprogram/cloudfunctions/`。
- [ ] CI 增加 `test:functions` 和 `build:functions` 两步。
- 验证：`npm run build:functions` 产出三个目录，每个目录有 `index.js` 和 `package.json`；`npm run test:functions` 能跑（此时用例为空）。
- _Requirement: R11_

## 2. 运行时、信封与守卫

- [ ] `runtime/`：从 `wx-server-sdk` 组装 `{ openid, db, storage, ai, now }`；业务代码不直接引入 SDK。
- [ ] `envelope.ts`：成功与失败信封，错误码常量。
- [ ] `guard.ts`：`requireUser`、`requireMember`、`requireOwner`、`rateLimit`。
- [ ] `test/fakeDb.ts`：内存版文档数据库子集（`doc/get/set/update/remove`、`where`、`orderBy`、`limit`、`add`、`command.inc`、`_id` 重复抛错）。
- 验证：单测覆盖 openid 缺失、非成员、非 owner、限流窗口过期与超限。
- _Requirement: R1.1、R2.4、R11.1_

## 3. 会话与家庭空间

- [ ] 集合 `atlas_users`、`atlas_spaces`、`atlas_memberships`、`atlas_rate_limits` 的读写模块。
- [ ] `session`：按 openid 查或建用户；返回用户与成员关系；没有空间时建「我们的餐桌」并成为 owner；owner 时一并返回邀请码。
- [ ] `joinSpace`、`inviteCode` 两个动作与各自的限流。
- 验证：契约用例——自动建空间、重复加入幂等、错误邀请码统一 `INVITE_NOT_FOUND`、member 取邀请码 403、非成员访问 403、并发首调用不产生重复用户。
- _Requirement: R1、R2_

## 4. 菜谱与收藏

- [ ] `atlas_recipes`、`atlas_favorites` 读写模块。
- [ ] `createRecipe`、`updateRecipe`、`deleteRecipe`、`toggleFavorite`。
- [ ] `bootstrap` 的菜谱、收藏、封面链接三部分（临时链接按 50 个一批签发）。
- 验证：版本加一、软删除后不出现在列表、创建者与创建时间保留、跨空间读写 404/403、**收藏别的空间的菜谱被拒**（补上现有缺口）、封面临时链接只发给成员。
- _Requirement: R3、R4、R9.3_

## 5. 点菜与配餐推荐

- [ ] `atlas_meal_requests` 读写模块。
- [ ] `submitMealRequest`（校验菜谱属于本空间）、`recommend`（调 `recommendMeal`）。
- [ ] `bootstrap` 的 owner 点菜汇总。
- 验证：member 可点菜、owner 才看得到汇总、推荐结果字段与现有契约一致、排除项不复活、主食三态生效。
- _Requirement: R5_

## 6. 菜单与采购

- [ ] `atlas_meal_plans`、`atlas_shopping_lists` 读写模块。
- [ ] `confirmPlan`、`updatePlan`、`generateShopping`、`updateShoppingItem`。
- [ ] 采购差异同步 `mergeShoppingItems` 从 `server.ts` 原样迁移。
- 验证：按 `recipeId` 去重、快照字段、未带 `portions` 沿用旧计划份数、差异同步保留同名同单位项的状态、幂等生成、数量置空显示回退为单位、已确认菜单编辑后清单同步。
- _Requirement: R6、R7_

## 7. 烹饪记录与诊断

- [ ] `atlas_cooking_logs` 读写模块。
- [ ] `addCookingLog`（菜谱、菜单、照片归属校验）、`reportClientError`（`DIAGNOSTICS_ENABLED` 开关）。
- [ ] `bootstrap` 的烹饪记录（按烹饪时间倒序，最多 100 条）。
- 验证：评分越界、照片跨空间 403、跨空间菜谱 404、诊断开关关闭时忽略。
- _Requirement: R8、R13_

## 8. 上传链路

- [ ] `atlas-upload`：`commitImage`、`commitAudio`；文件头判断从 `server.ts` 原样迁移；重传正式路径并删除临时文件。
- [ ] 客户端：`uploadImage`、`uploadAudio` 改为「直传 inbox → 调 commit」。
- 验证：伪装图片 415 语义的 `IMAGE_ONLY`、伪装音频 `AUDIO_ONLY`、超大文件拒绝、跨空间 fileID `IMAGE_FORBIDDEN`、非成员拒绝、临时文件被删除。
- 依赖：第 13 节的探针确认「函数能读私有文件并重传」。
- _Requirement: R9_

## 9. AI 与语音

- [ ] `atlas-ai`：`recipeDraft`、`transcribe`；system 提示与注入过滤原样迁移。
- [ ] 模型调用用 `cloud.ai().createModel('cloudbase')`，模型名读环境变量；输出容错解析。
- [ ] STT 走 OpenAI 兼容 provider，未配置时返回 `STT_PROVIDER_NOT_CONFIGURED`。
- 验证：未启用模型 → `AI_PROVIDER_NOT_CONFIGURED`；上游失败 → `AI_PROVIDER_ERROR`；超长文本 400；跨空间 imageKey 拒绝；转写文本截断 4000 字。
- _Requirement: R10_

## 10. 客户端传输层与数据层

- [ ] 新建 `services/cloud.ts`：模块加载时初始化、`callCloud` 拆信封与超时兜底。
- [ ] 重写 `services/api.ts`：会话、加入空间、上传、转写、封面解析；删除 REST、JWT、试用码、微信登录、H5 专用函数。
- [ ] `services/repository.ts` 非演示分支改调新动作，`refresh` 用 `bootstrap`；映射函数不动。
- [ ] 封面缓存改成带过期时间；`card.ts` 的封面加载走 `loadCoverForCanvas`；`diagnostics.ts` 改调云函数。
- 验证：`npm --workspace @cooking-atlas/miniprogram test` 全部通过（`trial-login.test.ts` 删除，`repository.test.ts`、`a6.test.ts` 适配）。
- _Requirement: R1–R11_

## 11. 小程序工程配置

- [ ] `project.config.json`：appid 改为 `wx164a10c483dac36b`；加 `cloudfunctionRoot`。
- [ ] 新建 `.env.example`，本地 `.env` 写入环境 ID。
- [ ] 删除 H5：`dev:h5`、`build:h5` 脚本、H5 平台依赖、`config/index.ts` 的 `h5` 段、`src/index.html`、`index.tsx` 里的 `isH5` 分支。
- [ ] 对齐 `@tarojs/taro` 的声明版本与实际安装版本。
- 验证：开发者工具能识别 `cloudfunctions/` 目录；上传时小程序包体不含云函数目录；`npm run build:weapp` 通过。
- _Requirement: R12_

## 12. 端到端验收

- [ ] 开发者工具本地调试：`atlas-api` 的 `session`、`bootstrap` 通。
- [ ] 上传体验版，两个账号（掌勺者、家人）真机走通：录入 → 点菜 → 推荐与调整主食 → 确认菜单 → 采购清单。
- [ ] 抽查：选图、录音转写降级、导出菜谱卡到相册、分享。
- [ ] 对照 `docs/ACCEPTANCE.md` 逐条记录结果，未覆盖项写明原因。
- _Requirement: 全部_

## 13. 探针验证（云资源变更，需确认）

- [ ] 建 `atlas-probe` 函数和 `atlas_probe` 集合（`ADMINONLY`），验证后删除。
- [ ] 验证清单见 `design.md` 第 13 节九项：openid 有值、函数在 `ADMINONLY` 集合可读写、私有文件读取与重传、临时链接有效期与跨账号可用性、Canvas 取图域名、可选的运行时、上传大小、平台限频配置、单次查询条数。
- [ ] 结果回写 `.claude/skills/cloudbase-atlas/references/cloudbase-knowledge.md` 第 15 节。
- 依赖：`design.md` 第 12 节第 1 项确认。

## 14. 收尾

- [ ] 删除 `apps/api`、`deploy/` 里 CVM 相关配置、根脚本里的 `dev:api`、`build:api`、`db:*` 和 CI 对应步骤。
- [ ] 改写 `docs/ARCHITECTURE.md`、`README.md`、`docs/A7_DEPLOY_RUNBOOK.md`、两份 WorkBuddy 文档：去掉「不重新引入 CloudBase」，写清新架构。
- [ ] 提交 PR。
- 验证：CI 全绿；`grep -rn "不重新引入 CloudBase\|TARO_APP_API_BASE_URL" docs README.md apps` 无残留。
- _Requirement: R14_

## 依赖关系

- 第 1–7、9、10 节可以离线做，用内存版数据库测，不需要任何云资源。
- 第 8 节和第 12 节依赖第 13 节探针的结论。
- 第 11 节的 appid 改动要让第 12 节的真机验收生效。
- 第 14 节在验收通过后做。
