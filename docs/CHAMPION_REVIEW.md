# 冠军闭环独立审查结论

- 审查对象：`feat/champion-loop`（从 `feat/champion-memory` / PR #12 继续，最终集成）
- 审查日期：2026-12-09
- 审查角色：Claude Code（业务规则、架构、交付质量独立审查）
- 实施角色：Codex（weekly / API / UX / eval / agent 工作流）
- 参赛基线：`feat/arena-alipay-agent` = `5709006`，本轮未改动

## 1. 结论

**本地隔离体验验收通过，真实 API + H5 浏览器端到端也通过；生产验收未通过，也不应现在宣称生产可用。**

已跑通：

```
家庭记忆积累 → 生成一周计划 → 用户局部调整 → 确认每日菜单
→ 采购清单 → 做饭/评分/剩菜反馈 → 更新家庭记忆
```

真实链路（不是 mock）：试用登录 → 读取家庭/菜谱/记忆 → `POST /api/weekly/plan` → `PATCH /api/weekly/:id` → `POST /api/weekly/:id/confirm-day` → 采购持久化 → 刷新后恢复 → 做饭反馈写回 `/api/cooking-logs` 与 `/api/memory/events`。详见 [CHAMPION_E2E.md](CHAMPION_E2E.md)。

体验入口（本机静态服务）：

```
http://127.0.0.1:10087/   纯本地 demo（localStorage）
http://127.0.0.1:10088/   真实 API + H5（PGlite 隔离库）
```

对应构建：

```bash
# 纯本地 demo
npm --workspace @cooking-atlas/miniprogram run build:h5:arena
python -I -m http.server 10087 --directory apps/miniprogram/dist-h5

# 真实 API 模式
TARO_OUTPUT_ROOT=dist-h5-live TARO_APP_DEMO_MODE=false \
TARO_APP_API_BASE_URL=http://127.0.0.1:3001 \
  npm --workspace @cooking-atlas/miniprogram run build:h5
python -I -m http.server 10088 --directory apps/miniprogram/dist-h5-live
```

真实 API 的数据库/种子/逐步验收见 [CHAMPION_E2E.md](CHAMPION_E2E.md)。

## 2. 交付内容

| 层 | 交付 | 证据 |
|---|---|---|
| 记忆引擎 | `@cooking-atlas/family-memory`：事件→事实→简报，硬约束只认确认/档案 | 13 条测试 |
| 周计划引擎 | `@cooking-atlas/weekly-planner`：逐日成员/餐次/时间、点菜、锁定、局部重排、整周去重、采购预览 | 36 条测试 |
| Agent | `get_family_memory` + `plan_week`；单餐流程不回归 | 34 条测试 |
| 持久化 | Prisma `FoodEvent/FamilyFact/MemoryAuditLog/WeeklyTable/PantryItem` + migration；`/api/memory/*`、`/api/weekly/*` | PGlite 迁移 + 11 条契约测试 |
| UX | 四个 tab 内加“本周怎么吃”7 天条、周计划抽屉、家庭记忆卡、做饭反馈回写 | 88 条小程序测试 + H5 构建 |
| 评估 | 12 个固定业务场景、离线 fixture、确定性断言、JSON/MD 报告 | 12/12 通过 |

## 3. 独立审查发现与处理

### P0 已修复：整周重复

首轮评估发现：35 道菜、7 天晚餐、无锁定时，葱油鸡腿在 11-30 和 12-04 重复，而 4 道合规主菜未用。3 天窗口通过，但 §5 要求池足够时整周不重复。

处理：weekly 引擎改为三级降级：整周不重复 → 允许间隔 >3 天的重复并提示 → 允许近距离重复并提示；固定日/点菜重复单独提示。评估从 11/12 变为 12/12，场景 6 现在 28 道菜 0 重复。

### P0 已修复：逐日用餐成员被 API 安全复核忽略

引擎已支持 `presentMemberNames`，但 API 的锁定/重排/确认日仍用全家限制复核，可能把“当天不在家的过敏成员”的菜误删。

处理：`meal-engine` 导出 `restrictionsForDay`，weekly/API 共用；API 锁定、重排、确认、采购预览均按当日名单过滤；新增 API 测试覆盖“孩子在家/不在家”和 `null` 清空名单。

### P1 已修复：API adapter/Zod 漂移

API 自带的 weekly 类型缺少 `presentMemberNames`、`recentRecipeFrequency`，会静默丢字段。处理：改为从 `@cooking-atlas/weekly-planner` 重导出类型，Zod 增加字段，Dockerfile 复制 weekly manifest，API 依赖显式声明。

### P1 已修复：未确认软偏好被隐藏

API 首版只把 `confirmedByUser=true` 的事实送进简报，导致成员记录的一条“喜欢土豆”在确认前完全不可见。按方案，只有**硬约束**必须确认；软偏好可以未确认、低置信参与排序。处理：简报读取全部事实，未确认 likes/dislikes 置信度压到 ≤0.5；未确认的过敏/忌口仍只进 `pendingConfirmations`，永不进硬约束。

### P1 已修复：同一顿饭在日志与事件里重复计数

UX 做饭反馈同时写 `CookingLog` 和 `FoodEvent`，API 规划上下文把两者相加，导致同一顿饭被计两次。处理：按两种来源的较大值合并，保留任一来源单独可用，避免重复惩罚。

### P2 已知限制（未在代码中伪装解决）

| 限制 | 影响 | 处理建议 |
|---|---|---|
| 待确认建议“在此设备移除”只存本机 | 换设备会再次出现 | Phase 1 增加共享 dismissal 路由或审计事件 |
| H5 演示用 14 道样例菜 | 7 天必然出现重复并如实提示 | 演示真实感足够；真实家庭导入更多菜谱后自然缓解 |
| Docker 镜像未构建 | 本机无 Docker | 发布前在 CI/目标机验证 `apps/api/Dockerfile` |
| 真实家庭试用未开始 | 没有真实留存/浪费数据 | 另行招募 6–8 户，签同意书，按方案 §8 执行 |

## 4. 验证记录

```text
离线全量（17 个测试文件）             248 passed
API 记忆/周计划（PGlite，2 个文件）    11 passed
固定评估集                            12/12 passed
小程序                                88 passed
family-memory                         13 passed
weekly-planner                        36 passed
family-agent                          34 passed
meal-engine                           17 passed
shopping-engine                        9 passed
recipe-engine                          2 passed
```

类型检查：

```text
apps/api                 exit 0
packages/family-agent    exit 0
packages/weekly-planner  exit 0
apps/miniprogram         exit 0
```

H5：

```text
webpack 5.91.0 compiled with 4 warnings
（4 个 Sass @import 弃用/体积警告，无错误）
```

真实 API + H5 浏览器端到端：

```text
PGlite 127.0.0.1:55432
API    127.0.0.1:3001
H5     127.0.0.1:10088

POST /api/auth/trial                       200
GET  /api/recipes?spaceId=...              200（14 道）
POST /api/weekly/plan                      200
PATCH /api/weekly/:id（小满、妈妈出勤）      200
POST /api/weekly/:id/confirm-day           200
GET  /api/weekly?...（刷新后）              200，周一已确认/锁定
POST /api/cooking-logs（多条）              200
POST /api/memory/events（多条）             200
GET  /api/memory/brief（更新后）            200
```

关键业务断言：奶奶不在家时含辣椒菜可入选；小满在场时花生仍被校验；采购数量未被库存推测扣减；刷新后计划、出勤、采购、做菜记录均保留。

检测入口 bundle（输出到临时目录，未覆盖 `.arena-out`）：

```text
900.6 KB，--version = 1.0.0
```

评估报告：[eval/report.md](../eval/report.md)、[eval/report.json](../eval/report.json)

## 5. 业务判断

### 值得继续的方向

- **记忆 → 周计划 → 采购 → 反馈** 的闭环已经成立，且每一环都有确定性引擎兜底。
- 逐日成员、锁定、局部重排、整周去重是真实家庭会遇到的约束，不是演示花活。
- “不做第七次 recommendMeal”已经落实为周上下文排序、预留、重复替换和三级降级。

### 不应现在宣称的

- 不应宣称“真实家庭已在使用”：本轮只有样例家庭、离线评估和本机真实 API 端到端。
- 不应宣称“生产可用”：真实 API + H5 只在本机隔离库验证，未构建 Docker，未做真实并发/隐私评审。
- 不应把 H5 演示的 14 道菜重复提示当成产品缺陷；它是引擎如实提示菜谱不足。

### 下一步优先级

1. **端到端联调**：独立 PGlite API + H5 真实模式，走完记忆/周计划/确认/采购。
2. **真实家庭试用**：6–8 户、4 周、North Star 与安全红队按方案 §8。
3. **体验细节**：共享待确认 dismissal、库存/临期、订阅消息；再评估阿宝卡片/买菜深链。
4. **发布工程**：Docker 构建、迁移回滚、审计保留期、隐私导出/删除。

## 6. 边界声明

- `feat/arena-alipay-agent` 仍为 `5709006`；PR #9、0.1.5、`.arena-out`、`cooking.hithot.com.cn` 未改。
- 未合并参赛主线、未更新公网、未提交赛事、未办理上架、未连接生产数据库。
- 未调用付费模型；评估与体验使用本地 fixture、确定性引擎和本地 H5。
- 本轮新增代码只在 `feat/champion-loop` 及其上游功能分支；Draft PR #12 仅覆盖记忆地基。
