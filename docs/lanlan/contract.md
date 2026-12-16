# 兰兰餐厅 V1.0 · 同源接口与责任分界

[完整类型](../../apps/lanlan/contract.ts) 是前后端共用契约。客户端只接收本人餐厅，不能指定身份或空间。流程时区 Asia/Shanghai。数据目录独立于参赛工程，不导入旧试用账号、演示菜和照片。

## 浏览器与服务端

同源根路径部署。写请求都带 `X-Lanlan: 1`，JSON 用 application/json，图片除外。浏览器通过 HttpOnly 会话 Cookie 认证。200 返回下列 JSON，异常统一为非 2xx 的 ApiFailure，message 是直接可读的中文。401 回到登录并保留可重试提示，403 越权，409 数据已变动，413/415 文件不合规，429 过快。

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| GET /api/config | 无 | {setupRequired:boolean}，开店是否需要部署者设置的开店码 |
| POST /api/auth | AuthInput，账号 3–32 位英文、数字、下划线或短横线，口令 8–128 字符，昵称可省 | State，创建为主厨，加入为品鉴官，登录不自动开店 |
| POST /api/logout | {} | {ok:true}，服务端注销 |
| GET /api/state | 无 | State |
| GET /api/revision | 无 | {revision:number}，可见时约 5 秒一次，回前台立即同步，不抹掉未提交输入 |
| POST /api/command | Mutation，requestId 使用每次意图唯一的随机串，同一次网络重试复用 | 最新 State，冲突先回读，禁止无提示覆盖 |
| POST /api/photo | FormData，file 单图 JPEG、PNG 或 WebP，最大 10 MiB | {id:string} |
| GET /api/photo/:id | 可加 ?size=thumb | 仅本店可读的图片，不在 URL 放令牌 |
| POST /api/ai | AiInput，明确授权才发外部模型 | AiResult，本地降级必须显式标记 |
| GET /api/export | 已登录主厨 | 下载脱敏家庭 JSON，不含凭据；全量含照片用运维备份 |
| GET /health | 无 | {ok:true} |

## 业务规则

- 主厨创建时生成限时单次邀请码，只有主厨可看及重置，第二人加入后失效，不能再加第三人。默认兰兰餐厅、主厨下班后、森几和晓兰。昵称、照片均可改，餐厅名称、营业时间仅主厨改。
- 仅主厨维护菜。仅菜名即可存，照片可替换、移除。归档不删，活跃菜单关联菜禁止归档。添加菜时关联 wishId 原子解锁。双方均可许愿、收藏、更新家中食材。
- 双方可点餐，同一天同餐期只能有一份未结束安排。主厨接单，接单后可调整，确认时自动按 2 人合并采购并快照。点菜者可撤回未接单，主厨可取消未完成餐。已确认仍可调整并差量更新，保留可复用的采购状态和手添项。双方可操作采购，只有主厨能完成。每人每道菜每餐一条可更新记忆，仅已完成餐可写，保留首做、评价、下次还想吃、照片、经验。
- 图鉴内推荐仅能使用有效本店菜 ID，学习建议独立呈现。不得虚构库存、历史和精确用量，AI 失败或不授权仍能按规则配餐、手工录入。外发前说明具体范围，口令、昵称、邀请码、原始评价及其作者、家庭 ID 均不得外发。

## 服务端模块协作

目录均相对 apps/lanlan。核心库用 Node 24 SQLite。领域文档按餐厅隔离，身份、会话、幂等记录和照片分别存表。revision 为每店单调递增整数，更新以事务和版本校验保护，重复 requestId 绑定操作者及请求内容，重放早于版本校验。

1. 运行服务负责人拥有 server 下除 domain.ts、ai.ts 之外的文件，负责 Fastify、DB、认证、媒体、版本、校验、静态文件、启动备份、test/server*.test.ts。提供 server/app.ts 的 `export function buildApp(options:{dbPath:string; setupCode?:string; secureCookie?:boolean; distDir?:string}): Promise<FastifyInstance>`，关闭 app 关闭 DB。运行读 LANLAN_DB、LANLAN_HOST（默认 127.0.0.1）、LANLAN_PORT（默认 4318）、LANLAN_SETUP_CODE、LANLAN_SECURE_COOKIE。静态文件只来自 dist。
2. 领域负责人拥有 server/domain.ts 和 test/domain*.test.ts。导出 `applyCommand(store: Restaurant, actor: Person, input: unknown, ownsPhoto: (id:string)=>boolean): void`，同步校验和修改事务内已加载的对象，失败 throw Object.assign(new Error(中文), {statusCode: 400|403|404|409, code: '机器码'})。仅 invite 经运行服务单独校验处理，邀请、创建、加入和默认字段由运行服务实现。所有其他命令包含 profile 均由 domain 完成，成员信息以 store.members 为准。服务端从已认证用户 ID 定位 actor，调用前验证 revision，通过后才能提交。
3. AI 负责人拥有 server/ai.ts 和 test/ai*.test.ts。导出 `aiCapabilities(): State['ai']` 与 `async function assist(store: Restaurant, actor: Person, input: unknown, readPhoto:(id:string)=>Buffer | undefined): Promise<AiResult>`。照片取已鉴权、去元数据后的 JPEG。错误格式同上。读取 LANLAN_AI_URL（OpenAI 兼容 /v1）、LANLAN_AI_KEY、LANLAN_AI_MODEL、LANLAN_VISION_MODEL，缺省不外发。
4. 前端负责人拥有 index.html、public、src，使用 React 18 + Vite，直接按 contract.ts 实现，不引入模拟数据。集成负责人维护 contract.ts、工作区依赖和 CI，执行跨模块验收及独立复核。
