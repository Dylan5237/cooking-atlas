# 兰兰餐厅 V1.0 · 同源接口与责任分界

[完整类型](../../apps/lanlan/contract.ts) 是前后端共用契约。客户端只接收本人餐厅，不能指定身份或空间。流程时区 Asia/Shanghai。数据目录独立于参赛工程，不导入旧试用账号、演示菜和照片。

## 浏览器与服务端

同源根路径部署。写请求都带 `X-Lanlan: 1`，JSON 用 application/json，图片除外。浏览器用有效期 30 天的 HttpOnly、SameSite=Lax 会话 Cookie 认证，Path 限于 /lanlan-api/。HTTPS 环境开启 Secure。装入本人成员后，前端请求带上 X-Lanlan-Member，旧标签与当前登录不一致时拒绝操作。200 返回下列 JSON，异常统一为非 2xx 的 ApiFailure，message 是直接可读的中文。401 回到登录并保留可重试提示，403 越权，409 数据已变动，413/415 文件不合规，429 过快。

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| GET /lanlan-api/config | 无 | PublicConfig 含 setupRequired。单店开张后还会返回 registrationClosed 为 true |
| POST /lanlan-api/auth | AuthInput，账号 3–32 位英文、数字、下划线或短横线，口令 8–128 字符，昵称可省 | State，创建为主厨，加入为品鉴官，登录不自动开店 |
| POST /lanlan-api/logout | {} | {ok:true}，服务端注销 |
| GET /lanlan-api/state | 无 | 登录后返回 State。首次打开未登录且未带成员头时，401 在 ApiFailure.config 中附上 PublicConfig，省一次往返。若缺失或格式错误，客户端再读 config。已有成员头的会话变更仍独立处理 |
| GET /lanlan-api/revision | 无 | {revision:number}，前台约 5 秒一次，回前台立即核对，采购成功约 0.9 秒后合并核对一次 |
| POST /lanlan-api/command | Mutation，requestId 使用每次意图唯一的随机串，同一次网络重试复用 | 最新 State，冲突先回读，禁止无提示覆盖 |
| POST /lanlan-api/photo | FormData，file 单图 JPEG、PNG 或 WebP，最大 10 MiB | {id:string} |
| GET /lanlan-api/photo/:id | 可加 ?size=thumb | 仅本店可读的图片，不在 URL 放令牌 |
| POST /lanlan-api/ai | AiInput，明确授权才发外部模型 | AiResult，本地降级必须显式标记 |
| GET /lanlan-api/export | 已登录主厨 | 下载脱敏家庭 JSON，不含凭据；全量含照片用运维备份 |
| GET /health | 无 | {ok:true} |

双人均已入座且 `invite` 为空的餐厅，`/state` 与 `/command` 仅对达到 32 KiB 的成功状态按请求协商 Brotli 或 gzip。每个响应均以本次登录成员生成，保留 `no-store`。身份验证、邀请码、私有照片、导出、模型响应和异常不参与该压缩。

## 业务规则

- 通过启动入口设置 LANLAN_SETUP_CODE 后，整套部署只可开一家店。主厨创建时生成 24 小时内可用的单次邀请码，只有主厨可看及重置，第二人加入后失效，不能再加第三人。默认兰兰餐厅、主厨下班后、森几和晓兰。昵称、照片均可改，餐厅名称、营业时间仅主厨改。
- 仅主厨维护菜。仅菜名即可存，照片可替换、移除。归档不删，活跃菜单关联菜禁止归档。添加菜时关联 wishId 原子解锁。双方均可许愿、收藏、更新家中食材。
- 双方可点餐，同一天同餐期只能有一份未结束安排。主厨接单，接单后可调整，确认时自动按 2 人合并采购并快照。点菜者可撤回未接单，主厨可取消未完成餐。已确认仍可调整并差量更新，保留可复用的采购状态和手添项。双方可操作采购，只有主厨能完成。每人每道菜每餐一条可更新记忆，仅已完成餐可写，保留首做、评价、下次还想吃、照片、经验。
- 图鉴内推荐仅能使用有效本店菜 ID，学习建议独立呈现。不得虚构库存、历史和精确用量，AI 失败或不授权仍能按规则配餐、手工录入。外发前说明具体范围，口令、昵称、邀请码、原始评价及其作者、家庭 ID 均不得外发。用户自行写入输入文本的内容会随本次授权发送。
- 已确认餐单在图鉴首次修改相关备料、份数、耗时或步骤前，按需保留 `snapshots[].cook` 作为做饭副本。再调菜会按当时图鉴重算采购、做法与热量。完成或取消后清除备料副本，保留已确认的名称、照片和热量。旧餐单不反推此前的做法。
- 每道菜可选填原菜谱所有份数的总热量 manualKcal，保留 0，null 清空。确认或确认后调菜时服务端将两人份估算写入该餐 snapshots[].energy。未覆盖的食材会列在 missing 中。老记录无快照时不以今天的菜谱回算。
- 两人同时采购时，服务端按整店与餐单版本校验。收到明确的版本冲突后，客户端只对同一身份、同一已确认餐、同一食材和未变的来源、用量、状态自动重试一次。其他分歧保留未保存提示。网络失联时不会盲目重发。
- 把未来计划提前到今天开饭时，服务端将原计划记为 `scheduledDate`，按北京时间把 `date` 记到今天。昨天做的菜今天补记仍属于昨天。

## 服务端模块协作

目录均相对 apps/lanlan。核心库用 Node 24 SQLite。领域文档按餐厅隔离，身份、会话、幂等记录和照片分别存表。revision 为每店单调递增整数，更新以事务和版本校验保护，重复 requestId 绑定操作者及请求内容，重放早于版本校验。

1. 运行服务负责人拥有 server 下除 domain.ts、ai.ts 之外的文件，负责 Fastify、DB、认证、媒体、版本、校验、静态文件、启动备份、test/server*.test.ts。提供 server/app.ts 的 `export function buildApp(options:{dbPath:string; setupCode?:string; secureCookie?:boolean; singleRestaurant?:boolean; distDir?:string}): Promise<FastifyInstance>`，关闭 app 关闭 DB。运行读 LANLAN_DB、LANLAN_HOST（默认 127.0.0.1）、LANLAN_PORT（默认 4318）、LANLAN_SETUP_CODE、LANLAN_SECURE_COOKIE。静态文件只来自 dist。
2. 领域负责人拥有 server/domain.ts 和 test/domain*.test.ts。导出 `applyCommand(store: Restaurant, actor: Person, input: unknown, ownsPhoto: (id:string)=>boolean): void`，同步校验和修改事务内已加载的对象，失败 throw Object.assign(new Error(中文), {statusCode: 400|403|404|409, code: '机器码'})。仅 invite 经运行服务单独校验处理，邀请、创建、加入和默认字段由运行服务实现。所有其他命令包含 profile 均由 domain 完成，成员信息以 store.members 为准。服务端从已认证用户 ID 定位 actor，调用前验证 revision，通过后才能提交。
3. AI 负责人拥有 server/ai.ts 和 test/ai*.test.ts。导出 `aiCapabilities(): State['ai']` 与 `async function assist(store: Restaurant, actor: Person, input: unknown, readPhoto:(id:string)=>Buffer | undefined): Promise<AiResult>`。照片取已鉴权、去元数据后的 JPEG。错误格式同上。读取 LANLAN_AI_URL（OpenAI 兼容 /v1）、LANLAN_AI_KEY、LANLAN_AI_MODEL、LANLAN_VISION_MODEL，缺省不外发。
4. 前端负责人拥有 index.html、public、src，使用 React 18 + Vite，直接按 contract.ts 实现，不引入模拟数据。集成负责人维护 contract.ts、工作区依赖和 CI，执行跨模块验收及独立复核。
