# Phase 0 实施记录：家庭记忆地基

- 分支：`feat/champion-memory`（从参赛基线 `5709006` 起）
- 日期：2026-12-08
- 状态：独立分支、未 push、未部署、未提交赛事
- 对应方案：[CHAMPION_PLAN.md](CHAMPION_PLAN.md) §6.1、§7.3、§7.4、§7.7

## 1. 这一支证明了什么

### 1.1 记忆可以确定性编译

新增 `packages/family-memory`：

```
FoodEvent（只追加） → FamilyFact（可查询、可撤回） → MemoryBrief（≤800 token）
```

- 换菜、评分 → 软偏好；带 `evidenceEventIds`、置信度、过期时间。
- 过敏/忌口 → 只认家庭档案和 `confirmedByUser=true` 的事实。
- 模型/语音/照片的候选 → 只进入 `pendingConfirmations`，不能自动升级为硬约束。
- 用户确认取消 → `retracted` 事实保留审计，但不再进入简报或硬约束。
- token 超预算时先裁软偏好、近期、库存、待确认；硬约束永不裁剪，并标记 `overBudget`。
- 简报被裁剪时显示“另有 N 条记忆未展示”，模型不会误以为这就是全部。

### 1.2 Agent 可以按需读取记忆

`FamilyAgentData` 新增可选 `memoryBrief`，现有调用方不传就保持原行为。

- 新增工具 `get_family_memory`，交互模式自动可用；`confirm_menu` / `build_shopping_list` 仍只在自动模式可用。
- 提示词顺序：先读家庭档案，再读记忆；硬约束只认档案和用户确认。
- 工具返回紧凑 `prompt`、`tokenEstimate`、`truncated`、`overBudget`，不返回其他家庭数据。

### 1.3 检测入口能演示长期记忆

- 新增 `arena/agent/data/demo-memory.json`（4 周事件/事实/档案）与 `demo-pantry.json`。
- `agent-entry.ts` 在本地调用 `compileFamilyMemory`，把简报放进 `runFamilyAgent` 入参。
- `result.json` 增加 `input.memory`（硬约束、待确认、软偏好数量、token）与 `memoryUsed`。
- 不增加外部网络调用；不做图片识别；模型调用预算不变。

## 2. 这一支故意没有做什么

| 没做 | 原因 |
|---|---|
| 修改 `apps/api/prisma/schema.prisma` / 新增 `/api/memory/*` | 需要独立数据库和 API 部署；不能在冻结期碰生产 |
| 修改小程序页面 / 0.1.5 体验版 | 评审窗口保持版本一致 |
| 修改 PR #9 / `.arena-out` / 公网服务 | 正式参赛基线只读 |
| 推送或开 PR | 等方向确认后统一处理 |
| 调用付费模型 / 跑真实检测 | 本轮只跑本地假模型测试 |
| 做 `plan_week` / 一周饭桌 | 独立工作流，放到 `feat/champion-weekly`，避免记忆分支膨胀 |
| 向量数据库/黑盒记忆 | 家庭场景需要可解释、可纠正；先用结构化事件/事实 |

## 3. 验证记录

在本机 `D:\_projects\cooking-atlas` 执行：

```bash
npx vitest run packages/family-memory packages/recipe-engine packages/meal-engine \
  packages/shopping-engine packages/family-agent arena apps/miniprogram apps/cloudfunctions
```

结果：**15 个测试文件、195 条测试全部通过**。其中：

- `packages/family-memory`：13 条（推导、确认、撤回、预算、库存、冲突、确定性、非法输入）
- `packages/family-agent`：27 条（含记忆工具集成）
- `arena/agent`：10 条（含随包记忆样例与检测入口 `memoryUsed`）

类型检查：

```bash
npx tsc -p packages/family-memory/tsconfig.json --noEmit
npx tsc -p packages/family-agent/tsconfig.json --noEmit
```

独立打包校验（输出到 `D:\tmp\work`，不覆盖 `.arena-out`）：

```bash
npx esbuild arena/agent/agent-entry.ts --bundle --platform=node --format=cjs \
  --target=node22 --outfile=D:/tmp/work/cooking-atlas-champion-memory/agent-check.js
node D:/tmp/work/cooking-atlas-champion-memory/agent-check.js --version
```

结果：bundle 869.2 KB，`--version` 输出 `1.0.0`。

## 4. 从基线到本分支的改动

```
arena/agent/agent-entry.test.ts          +15
arena/agent/agent-entry.ts               +22/-3
arena/agent/data/demo-memory.json        +215
arena/agent/data/demo-pantry.json        +46
arena/agent/memory-fixture.test.ts       +35
package-lock.json                        +9
packages/family-agent/package.json       +3/-1
packages/family-agent/src/index.test.ts  +48
packages/family-agent/src/index.ts       +31/-2
packages/family-memory/README.md         +39
packages/family-memory/package.json      +11
packages/family-memory/src/index.test.ts +286
packages/family-memory/src/index.ts      +915
packages/family-memory/tsconfig.json     +1
```

`feat/arena-alipay-agent` 仍指向 `5709006`；PR #9、0.1.5、`.arena-out`、公网服务均未改动。

## 5. 下一支的入口

1. `feat/champion-weekly`：新建 `@cooking-atlas/weekly-planner`，调用 `recommendMeal` 生成 7 天计划；不塞进 `family-agent`，控制工具面与检测步数。
2. API 记忆路由：先在独立测试库确认 `DATABASE_URL` 指向非生产，再加 Prisma 模型和 `/api/memory/*`。
3. 小程序记忆卡/本周条：复用暖色卡牌，不改四个 tab 的信息架构。
4. 真实家庭试用：6–8 户招募、同意书、埋点 schema、40 条黄金用例、100 条红队用例——需要人工/运营推进。
