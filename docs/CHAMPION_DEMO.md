# 冠军闭环本地体验入口

> 隔离演示，不连接公网、不使用真实家庭数据、不调用付费模型。

## 1. 打开体验

本机有两个隔离入口：

| 入口 | 模式 | 说明 |
|---|---|---|
| http://127.0.0.1:10087/ | 纯本地 demo | 样例家庭、14 道菜、4 周记忆都在浏览器 localStorage，不需要 API |
| http://127.0.0.1:10088/ | 真实 API | H5 连本机 API（PGlite 隔离库），已验证登录、周计划、出勤、确认日、采购持久化、做饭反馈写回 |

真实 API 模式的启动命令、种子账号和逐步验收记录见 [CHAMPION_E2E.md](CHAMPION_E2E.md)。试用码 `champion2026`，设备标识 `h5-live-device-001`；首次打开需按 E2E 文档写入 localStorage 信封。

纯本地 demo 的重建命令：

```bash
cd D:/_projects/cooking-atlas
npm --workspace @cooking-atlas/miniprogram run build:h5:arena
python -I -m http.server 10087 --directory apps/miniprogram/dist-h5
```

`build:h5:arena` 会启用 `TARO_APP_DEMO_MODE=true`，样例家庭、菜谱和 4 周记忆都在本地，不需要 API。

## 2. 建议体验路径

1. **点菜 → 本周怎么吃 → 本周安排 → 帮我排一周**
   - 看 7 天逐日菜单、工作日 30 分钟/周末 60 分钟、重复提示和采购预览。
2. **周一 → 调整 → “这天谁在家吃？”**
   - 填 `小满、妈妈` 保存：当天只校验这两位成员的忌口；留空表示全家。
   - 看日卡上的“在家吃 · 小满、妈妈”。
3. **周一 → 确认这天**
   - 自动跳到「采购」tab；清单数量不变，库存只显示“家里可能有 · 请核对”。
4. **我的 → 家里记得**
   - 已确认硬约束（小满花生过敏、奶奶不吃辣椒）；
   - 低置信软偏好；
   - 待确认的“小满可能需要避开牛奶”，可确认/在本设备移除。
5. **采购 → 做完这顿了？记一下心得**
   - 保存评分/剩菜后回到「我的」，最近做过与偏好会更新。
6. **点菜 → 换一天再试**
   - 锁定某天后再重排其他天，锁定菜单保留；安全冲突只移除冲突菜并提示。

## 3. 重置演示

浏览器开发者工具执行：

```js
localStorage.clear()
location.reload()
```

这会清空本地记忆、周计划和已确认菜单，回到首次进入状态。

## 4. 本地 API（可选）

演示模式不需要 API。若要验证真实持久化：

```bash
# 仓库外的一次性 PGlite 服务
cd D:/tmp/work/atlas-pglite
npx pglite-server -d D:/tmp/work/atlas-pglite/data -p 55432 -m 5

# 迁移
cd D:/_projects/cooking-atlas/apps/api
DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:55432/postgres?schema=public' \
  npx prisma migrate deploy

# 启动 API（仅本地）
DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:55432/postgres?schema=public&pgbouncer=true&connection_limit=1' \
JWT_SECRET='local-dev-secret-at-least-32-characters' \
S3_ENDPOINT='http://127.0.0.1:9000' S3_ACCESS_KEY_ID=dummy S3_SECRET_ACCESS_KEY=dummy \
AUTH_TEST_MODE=true AUTH_TEST_SECRET='local-test-secret-at-least-16' NODE_ENV=development \
  npx tsx src/server.ts
```

契约测试：

```bash
cd D:/_projects/cooking-atlas
DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:55432/postgres?schema=public&pgbouncer=true&connection_limit=1' \
  npx vitest run apps/api/test/memory.test.ts apps/api/test/weekly.test.ts --no-file-parallelism
```

## 5. 评估集

```bash
cd D:/_projects/cooking-atlas
npm run eval:champion
```

报告：`eval/report.md`、`eval/report.json`。

## 6. 边界

- 样例家庭「暖阳小馆」是参赛样例，不是真实家庭。
- 本体验不提交赛事、不部署公网、不修改 PR #9/0.1.5/参赛包。
- 演示数据只存在浏览器本地存储；清除站点数据即重置。
