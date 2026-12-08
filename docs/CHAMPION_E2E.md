# 真实 API + H5 端到端验收记录

- 日期：2026-12-09
- 环境：本机隔离，非生产
- 数据库：PGlite socket `127.0.0.1:55432`
- API：`http://127.0.0.1:3001`
- H5 真实模式：`http://127.0.0.1:10088/`
- 样例登录：试用码 `champion2026`，设备标识 `h5-live-device-001`

## 1. 启动方式

```bash
# 1) PGlite（仓库外）
cd D:/tmp/work/atlas-pglite
npx pglite-server -d D:/tmp/work/atlas-pglite/data -p 55432 -m 5

# 2) 迁移与 API
cd D:/_projects/cooking-atlas/apps/api
DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:55432/postgres?schema=public' \
  npx prisma migrate deploy

DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:55432/postgres?schema=public&pgbouncer=true&connection_limit=1' \
JWT_SECRET='local-dev-secret-at-least-32-characters' \
S3_ENDPOINT='http://127.0.0.1:9000' S3_REGION='us-east-1' S3_BUCKET='cooking-atlas' \
S3_ACCESS_KEY_ID='dummy' S3_SECRET_ACCESS_KEY='dummy' S3_FORCE_PATH_STYLE='true' \
TRIAL_LOGIN_CODE='champion2026' NODE_ENV='development' PORT='3001' \
  npx tsx src/server.ts

# 3) H5 真实模式构建与静态服务
cd D:/_projects/cooking-atlas
TARO_OUTPUT_ROOT=dist-h5-live TARO_APP_DEMO_MODE=false \
TARO_APP_API_BASE_URL=http://127.0.0.1:3001 \
  npm --workspace @cooking-atlas/miniprogram run build:h5

cd apps/miniprogram/dist-h5-live
python -I -m http.server 10088 --bind 127.0.0.1
```

浏览器首次打开 10088 时，在 localStorage 写入 Taro 存储信封：

```js
localStorage.setItem('cooking-atlas-trial-code', JSON.stringify({data: 'champion2026'}))
localStorage.setItem('cooking-atlas-device-id', JSON.stringify({data: 'h5-live-device-001'}))
location.reload()
```

这样 H5 试用登录与种子数据使用同一账号/家庭。

## 2. 种子数据

通过真实 API 创建，不使用数据库直写：

- 1 个家庭空间「暖阳小馆」
- 14 道样例菜谱（来自 `arena/agent/data/demo-recipes.json`）
- 已确认硬约束：小满花生过敏、奶奶不吃辣椒
- 家庭事实：4 人、工作日 30 分钟、喜欢清蒸鲈鱼（未确认软偏好）
- 待确认建议：小满牛奶过敏
- 近期事件：4 次做饭、1 次评分、1 次剩菜、1 次换菜
- 软偏好（由事件编译）：番茄炒蛋、蒜蓉西兰花、麻婆豆腐（不喜欢）、清蒸鲈鱼

## 3. 实际浏览器流程与结果

以下均在 `http://127.0.0.1:10088/` 实际执行，API 返回 200：

1. **试用登录 + 空间恢复**
   - `POST /api/auth/trial` 200
   - `GET /api/spaces` 200
   - `GET /api/recipes?spaceId=...` 200，页面显示 14 道菜

2. **生成一周计划**
   - `POST /api/weekly/plan` 200
   - 页面 7 天全部「已排」，工作日 30 分钟/周末 60 分钟
   - 因样例只有 14 道菜，页面如实提示“可用菜谱不足…重复”，没有隐藏

3. **逐日用餐成员**
   - 周一编辑为“小满、妈妈”，`PATCH /api/weekly/:id` 200
   - 页面显示“在家吃 · 小满、妈妈”
   - 因为奶奶不在家，周一菜单允许出现含辣椒的麻婆豆腐；同时小满的花生过敏仍被校验
   - 重排预览、采购预览同步更新

4. **确认每日菜单 + 采购**
   - `POST /api/weekly/:id/confirm-day` 200
   - 自动切到「采购」页，显示该日菜单对应的 15 项采购
   - 数量来自菜单快照，未被库存推测扣减

5. **刷新后持久化**
   - 浏览器刷新
   - `GET /api/weekly?...`、`GET /api/shopping-lists?...` 200
   - 周一显示「✓ 已确认 / ✓ 锁定」，出勤“小满、妈妈”保留，采购清单保留

6. **做饭反馈写回记忆**
   - 在采购页勾选实际做过的菜并点 5 星评分（自动化点击会重复产生记录，界面本身不重复）
   - `POST /api/cooking-logs` 200
   - `POST /api/memory/events` 200
   - 回到「我的」：做菜记录出现、评分事件写回、最近做过更新、软偏好更新
   - 待确认牛奶建议仍只显示为推测，未进入硬约束

## 4. 结论

真实 API + H5 浏览器端到端已跑通：

```
试用登录 → 家庭/菜谱读取 → 记忆简报读取 → 一周计划生成
→ 逐日成员调整 → 确认日菜单 → 采购清单持久化
→ 做饭反馈写回 → 记忆简报刷新
```

本轮不再是 mock/单元级验证；页面与 API、隔离数据库均为真实链路。

## 5. 仍未验证

- Docker 镜像构建（本机无 Docker）
- 真实家庭/真实用户试用
- 生产级并发、限流压测、隐私合规审计
- 待确认建议的跨设备共享移除（当前仅本设备 localStorage）
