# CloudBase 知识库 · 我的料理图鉴

> 调研于 2026-11-26。来源是 CloudBase 插件自带的技能和官方文档（插件 cloudbase 0.2.5，cloudbase-mcp 2.37.9），外加对本仓库的核实。
>
> 标注含义：
> **[文档]** 技能或官方文档原文明确。
> **[推断]** 由多处文档合理推出，没有单条原文。
> **[待实测]** 文档缺失或互相矛盾，必须在本项目的环境里验证后才能当事实用。

## 0. 先查环境，再定方案

`queryEnv(action="info", envId=…)` 返回三个决定性字段 **[文档]**（来源：`mcp-tools#queryenv`）：

| 字段 | 含义 |
|---|---|
| `EnvInfo.RuntimeMode` | `postgresql` 或 `nosql`，新业务默认使用的后端 |
| `EnvInfo.RuntimeBackends` | `{postgresql, nosql, mysql}`，环境里实际并存的后端 |
| `EnvInfo.PostgreSQL[].TenantType` | `SHARED`：只能走 SDK 或网关；`DEDICATED`：有私网地址，可 TCP 直连 |

| | PostgreSQL 模式 | 传统模式 |
|---|---|---|
| 数据库 | PostgreSQL：`app.rdb()`、REST、RPC | 文档型数据库：`app.database()` |
| 存储 | 新版 pgstore（存储桶 + 行级策略）与旧版 COS 桶并存 | COS 桶 + JSON 安全规则 |
| 客户端权限 | 表级 GRANT + 行级 RLS，三种数据库角色 | 集合与存储的安全规则 |
| 升级 | 仅新建环境可选，存量传统环境不能升级 **[文档]** | — |

- 新建环境的默认资源是存储、云函数、PostgreSQL，不再创建文档数据库；MySQL 自 2026-10-20 起不能新启用。**[文档]**（`changelog/updates/mysql-disable`、`mcp-tools` manageEnv）
- 小程序侧的身份只有 openid；CloudBase 的网页登录体系（`auth.uid()`）是另一条线。本项目没有网页端，不需要它。**[文档]**（`storage/security-rules`）
- **本项目的开发环境实测是传统文档型模式，没有 PostgreSQL**（第 15 节）。下文关于 PostgreSQL 模式和 pgstore 的内容目前用不上，留着备查。

## 1. 把小程序接到腾讯云环境

1. 账号级绑定：腾讯云账号中心 → 登录方式 → 微信公众平台 → 关联。一个腾讯云账号只能绑定一个小程序。**[文档]**（`faq/account`、`quick-start/create-env`）
2. 环境级关联：CloudBase 控制台 → 环境 → 环境配置 → 安全配置 → 小程序关联，填 AppID。**[文档]**（`recipes/add-cloud-function-wechat-miniprogram`）
3. 两步都完成后，小程序 `wx.cloud.init({ env })` 才可用；缺关联会报「非法的 env」（`INVALID_ENV`）。**[文档]**
4. 要在微信开发者工具里管理这个环境：云开发控制台 → 设置 → 环境设置 → 管理我的环境 → 使用已有腾讯云环境。**[文档]**
5. 微信测试号不支持云开发，开发者工具里「云开发」按钮是灰的。**[文档]**（技能 `miniprogram-development/references/pitfalls.md`；微信官方页未找到直接表述）
6. 插件技能里有一处写「腾讯云侧创建的环境只支持 Web 端」，与官方建环境页矛盾，以官方页为准。**[文档]**

上线前还有类目、备案、隐私指引等平台事项，见第 6.3 节。

## 2. 身份与鉴权

- 小程序调用云函数不需要登录步骤，没有 JWT，没有 token 续期。身份由微信链路注入。**[文档]**（`auth-wechat-miniprogram`、`recipes/add-cloud-function-wechat-miniprogram`）
- 云函数取身份的唯一有文档的路径：`wx-server-sdk` 的 `cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })` 后 `cloud.getWXContext()`，返回 `OPENID`、`APPID`、`UNIONID`。业务代码改不了也伪造不了。**[文档]**
- `@cloudbase/node-sdk` 的等价接口是 `app.auth().getUserInfo()`，返回 `{ openId, appId, uid, customUserId }`。「腾讯云环境 + 小程序调用时 openId 一定有值」是推断。**[文档]**（接口）/ **[推断]**（取值）
- `event.userInfo.openId` 是平台注入的字段，但它不是鉴权通道。全托管授权方式下 `getWXContext()` 取不到 openid，只能读客户端传来的 `event.openid`，可伪造。**本项目不能走全托管。** **[文档]**（`lowcode/practices/miniapp-guide/wx-pay` §2.3）
- **实例复用陷阱**：同一个云函数若同时被小程序和非小程序来源（HTTP、Web、服务端）调用，`getWXContext()` 可能残留上一次小程序调用的环境变量，读到别人的 openid。本项目所有云函数只供小程序调用，不挂 HTTP 触发器。**[文档]**（`cloud-function/instance`）
- 昵称和头像拿不到。合规做法：`button open-type="chooseAvatar"` 加 `input type="nickname"`，基础库 2.21.2 起。**[文档]**（微信 `framework/open-ability/userProfile`）
- `UNIONID` 只在绑定开放平台且有授权时有值，可能为空字符串。`OPENID` 是私有标识，不得暴露给其他用户。**[文档]**
- 小程序端安全规则里判断「本人」用 `auth.openid`（文档集合里对应 `doc._openid`）；`auth.uid` 是网页端字段。**[文档]**（`storage/security-rules`、微信数据库安全规则页）
- 云函数里的数据库操作到底是管理员身份还是继承调用者 openid，官方两处说法相反。**[待实测]**（技能 `cloudbase-document-database-web-sdk` 说云函数完全访问；recipe 说继承调用方 openid）

## 3. 云函数

### 3.1 类型与入口

- `wx.cloud.callFunction` 调用的是 Event 函数：`exports.main = async (event, context) => {}`。`event` 就是小程序传的 `data`，原样透传。返回值在小程序的 `res.result` 里，不在 `res.data`。**[文档]**（`cloud-functions`、`recipes/add-cloud-function-wechat-miniprogram`）
- `result` 可能是 JSON 字符串而不是对象，读取前要归一化。**[文档]**（`cloud-functions/references/event-functions.md`）
- HTTP 函数是另一种形态（监听 9000 端口的 Web 服务，需要 `scf_bootstrap`，依赖必须随包），本项目不用。
- 函数类型和运行时创建后不能改。**[文档]**
- 运行时可选 Node 16.13 到 26.x。技能正文推荐 `Nodejs18.15`，CLI 默认 `Nodejs20.19`，两处不一致。**[文档]**（数值不一致）
- `wx.cloud.callFunction` 没有 timeout 参数，前端会一直等到函数返回。耗时长的调用要么在函数里提前返回，要么前端用 `Promise.race` 兜底。**[文档]**（`recipes/add-cloud-function-wechat-miniprogram`）

### 3.2 限制

| 项 | 值 | 来源 |
|---|---|---|
| Event 函数超时 | 1–900 秒；默认值文档两处不一致（3 秒 / 20 秒），必须显式配置 | `function-configuration/config` |
| 内存 | 64–3072 MB，默认 256 MB | 同上 |
| 入参 `data` | 不超过 5 MB | recipe |
| 响应 | 不超过 6 MB，小程序链路不超过 1 MB | `error-code/EXCEED_MAX_RESPONSE_SIZE` |
| 代码包 | 压缩前含层 500 MB；CLI zip 模式另限 1.5 MB | 腾讯云配额页 |
| 单环境函数数 | 50 | 腾讯云配额页 |
| 函数环境变量 | 4 KB | 腾讯云配额页 |

### 3.3 凭据与 SDK

- Event 函数运行时自动注入临时凭据，调数据库、存储、AI 不需要手配密钥。HTTP 函数必须显式配 `CLOUDBASE_APIKEY` 或腾讯云密钥对。**[文档]**（`cloud-function/resource-integration/cloudbase`、`http-function-credentials.md`）
- 取身份用 `wx-server-sdk`；操作数据库、存储、AI 用 `@cloudbase/node-sdk`。两者可在同一函数共存，但会增加冷启动体积。**[推断]**（分工为推断）
- 云函数访问 CloudBase 原生数据（`app.rdb()`、`app.database()`、存储）不需要绑定 VPC。只有走 TCP 直连数据库才需要 `vpc.vpcId` 和 `vpc.subnetId`，且必须是真实 ID，不能编。**[文档]**（`vpc-and-tcp-database.md`）

### 3.4 工程与构建

- 目录约定 `cloudfunctions/<函数名>/index.js` 加 `package.json`；MCP 的 `functionRootPath` 指向直接包含函数文件夹的目录。**[文档]**
- 云函数之间不能共用代码目录（官方 FAQ：未上线）。共享代码只能各自打包、用 Layer、或部署前复制。Layer 名必须是 `{layerName}_{envId}`，Layer 是账号级共享命名空间。**[文档]**
- Event 函数没有官方的 TypeScript 构建规范，也没有官方打包工具。**[未找到]**
- npm workspaces 的包（本仓库的 `packages/*`，TS 源码加软链）在云端装依赖时解析不到，必须构建期打进每个函数。**[推断]**
- 部署时是否自动执行 `npm install`，三份文档口径不一致。**[待实测]**

### 3.5 限流

- 平台自带按客户端维度的限频，标识可选 UserID（云开发用户 ID 或微信 openid），可配 0–30 QPS；资源维度 100 QPS 到环境上限。入口在环境配置 → 安全管控 → 云函数限频。**[文档]**（`envconfig/ratelimit/intro`）
- 这项限频是否覆盖 `wx.cloud.callFunction` 的调用，文档没有点名。**[待实测]**
- 函数内自建限流没有官方方案。用数据库原子计数器是可行做法，代价是每次调用多一次读写。**[推断]**

### 3.6 本地运行、测试、部署

- **微信开发者工具的本地调试**：右键函数名 → 开启本地调试，模拟器对该函数的请求转到本地实例。`cloud.getWXContext()` 能拿到调用方的 `OPENID`；不支持 `UNIONID`；`getWXContext().env` 恒为 `local`；本地单实例、串行、禁止递归自调。需开发者工具 1.02.1903211 以上。**[文档]**（微信云函数本地调试页）
- CLI 本地运行：`tcb fn run --name <函数名> --params '{…}'`，仅支持 Node.js，登录状态下自动注入云凭据。它的文档里没有 openid 注入说明。**[文档]** / **[未找到]**
- 不依赖开发者工具的单测：mock `wx-server-sdk`，把 `cloud.init` 和业务逻辑解耦，handler 就是普通的 `async (event, context)`。**[推断]**
- 部署有三条路：CLI（`tcb fn deploy <名>`、`tcb fn code update`、`tcb fn publish-version`、`tcb fn config-route`）；MCP（`manageFunctions` 的 `createFunction`、`updateFunctionCode`、`updateFunctionConfig`、`invokeFunction`）；声明式（`cloudbaserc.json` 加 `deployBuild`、`deployPlan`、`deployApply`，顺序 database → functions → app → hosting → gateway）。**[文档]**
- 小程序侧的工具链也能部署云函数：开发者工具里对函数目录右键「上传并部署：云端安装依赖（不上传 node_modules）」；`miniprogram-ci` 的 `ci.cloud.uploadFunction({ project, env, name, path, remoteNpmInstall: true })`。**[文档]**（`recipes/add-cloud-function-wechat-miniprogram`、`miniprogram-development/references/devtools-debug-preview.md`）
- 用 MCP 建函数优于直接调 `CreateFunction` 接口：后者是异步的，失败时 `SCFErrorCode` 可能为空，看起来像成功。**[文档]**（`cloud-functions/SKILL.md`）
- 推环境变量时，CLI 2.12.0 以下是整组覆盖而不是合并。**[文档]**
- 日志：`queryFunctions(action="listFunctionLogs" / "getFunctionLogDetail")`，跨服务检索用 `queryLogs(action="searchLogs")`。**[文档]**
- 函数 `throw` 时小程序端走 `fail`；返回 `{ code }` 对象时算调用成功，由前端判断。**[推断]**
- 冷启动：实例闲置后回收，首次调用慢；日志里有 `Coldstart: xxxms`。按运行时分档的数字没有文档。**[文档]**（定性）/ **[未找到]**（数值）

### 3.7 安全红线

- 不得返回 `event`、`context`、完整 `headers`、`process.env`，不得回显 `x-cloudbase-context`（可能含临时凭据）。**[文档]**（`sensitive-runtime-data-protection.md`）

## 4. 数据库

### 4.1 PostgreSQL 模式

**云函数访问 PG 的四条路**

| 方式 | 网络 | 事务 | 适用 |
|---|---|---|---|
| Node SDK `app.rdb()` | 走网关，免 VPC | 不支持 | 单表读写、列表查询 |
| `pg.Pool`（PG 协议直连） | 要 VPC；仅 `DEDICATED` 有私网地址 | 支持 | 复杂 SQL、多表事务 |
| REST `https://<envId>.api.tcloudbasegateway.com/v1/rdb/rest/<表>` | 走网关 | 单请求内 | 跨语言、服务间 |
| RPC `/v1/rdb/rest/rpc/<函数>` | 走网关 | 函数内可事务 | 原子的多步写 |

以上均 **[文档]**（`database/postgresql/nodejs-cloud-function`、`connecting-to-postgresql`、`connection-management`、`transactions`）。

**`app.rdb()` 的 API 形态**（PostgREST 风格，不是 NoSQL，也不是常见 ORM）**[文档]**（`postgresql-development-cloudbase/SKILL.md`）

- 读：`db.from("表").select("*").eq("字段", 值).in(…).order("字段", { ascending: false }).limit(n).range(from, to).single()`
- 计数：`select("*", { count: "exact", head: true })`，数量在结果的 `count` 上。没有 `.count()`、`.where()`、`.orderBy()`、`.offset()`。
- 写：`.insert(…)`、`.update(…).eq(…)`、`.delete().eq(…)`、`.upsert(行, { onConflict: "主键" })`
- 联表：`select("title, categories(name), created_by:users!约束名(name)")`，靠外键关系
- RPC：`db.rpc("函数名", 参数).select(…)`
- `range(from, to)` 两端都包含。

**角色与权限** **[文档]**（`postgresql-development-cloudbase/references/auth-and-rls.md`）

| 凭据 | 数据库角色 | 说明 |
|---|---|---|
| Publishable Key | `anon` | 可公开，仍受 GRANT 和 RLS 约束 |
| 用户 access token | `authenticated` | CloudBase 登录用户 |
| API Key | `service_role` | 绕过 RLS，只能在服务端 |

- `auth.uid()` 返回 `text`，不是 `uuid`；身份可能是微信 openid。策略里比较身份一律用 `auth.uid()`，不能用 `current_user`（那返回的是数据库角色名）。
- 表级 GRANT 和行级 RLS 是两道闸，都要通过。开了 RLS 又没有策略，等于对非 `service_role` 全拒绝。
- 让客户端完全无法直连：不向 `anon`、`authenticated` 授任何表权限，并 `ENABLE ROW LEVEL SECURITY` 且不建策略。`managePermissions(resourceType="noSqlDatabase")` 对 PG 表无效。**[文档]**

**建表与迁移** **[文档]**

- DDL 必须走版本化迁移：本地 `cloudbase/migrations/<14 位时间戳>_<名>.sql`，再 `managePgDatabase(action="applyMigration")` 或 `tcb db pg migration`。`execute` 留给 DML、GRANT、建策略。
- 不要依赖 `CREATE TABLE IF NOT EXISTS`：表已存在时会静默跳过，即使列名不对。建表前先查 `information_schema.columns`。
- 物理列名用 snake_case，界面字段是 camelCase 时在服务边界显式映射。

**规格与计费** **[文档]**（`database/postgresql/database-management`）

- 微型规格最大存储 500 MB，超出后数据库变只读。计算按 5 分钟窗口计量，每个活跃窗口 0.5 核。
- 标准规格 1 核 2 GiB，每小时 1 CU。

**Prisma**

- CloudBase 没有对 Prisma 的官方支持，只把它列在「存量应用 TCP 迁移」的例外路径里。只有 `DEDICATED` 实例才可能直连，还要绑定 VPC、随包带引擎二进制、自己处理包体和冷启动。**[文档]**（态度）/ **[待实测]**（可行性）

### 4.2 文档型数据库

- 云函数里用 `app.database()`。事务只能在服务端 `node-sdk` 里跑，最长 10 秒，只支持 `doc()`，不支持 `where()`，可跨集合，冲突即终止。**[文档]**（`database/transaction`）
- 没有外键和级联删除，要在应用层维护。**[文档]**
- 唯一索引在控制台建；字段缺失按 null 处理，只允许一条记录缺这个字段。**[文档]**（`database/data-index`）
- 原子更新用 `db.command.inc`、`push`、`pull`、`set`、`remove`。**[文档]**
- `add()` 不会自动建集合。**[文档]**
- 让客户端完全无法直连：集合权限设 `ADMINONLY`，或自定义规则 `{"read":false,"write":false}`。新建集合的默认权限没有明确文档，必须逐个显式设置。**[文档]** / **[未找到]**
- 云函数在 `ADMINONLY` 集合上能否照常读写，取决于云函数的数据库身份，而这一点官方说法相反（见第 2 节）。**[待实测]**
- pgdoc 是「文档型请求由 PostgreSQL 承载」的环境级插件，只用于存量文档库应用不改代码迁移。它只支持基础权限、不支持自定义安全规则。新业务不用。**[文档]**（`postgresql-development-cloudbase/references/pgdoc.md`）

### 4.3 对本项目 8 张关系表的判断

PostgreSQL 更合适：外键、复合唯一、级联删除、JSON 快照列、按时间倒序分页都能直接用 SQL 表达。文档型会把约束和级联推回云函数代码。**[推断]**（基于上面的能力边界）

实例形态决定写法：

- `DEDICATED`：云函数内用 `pg.Pool`，连接池放模块顶层，`max` 取 3–5，事务在同一个 client 上做。
- `SHARED`：没有 TCP 通道，Prisma、Drizzle、Kysely 全部不可用。单表读写用 `app.rdb()`，原子的多步写写成 SQL 函数走 RPC。

## 5. 云存储与图片、录音

### 5.1 传统模式环境

- 上传：`wx.cloud.uploadFile({ cloudPath, filePath })`，返回 `fileID`，形如 `cloud://<envId>.<bucket>/<路径>`。传了任一回调会返回 `UploadTask`，可监听进度、取消。**[文档]**（微信 `wx.cloud.uploadFile`）
- `cloudPath` 不能以 `/` 开头，不能有连续 `/`，编码后不超过 850 字节。同一路径再传是覆盖写，默认不允许 A 覆盖 B 的文件。**[文档]**（`storage/sdk`）
- 单文件大小上限、并发上限：官方页没有数字。**[未找到]**
- 临时链接：`wx.cloud.getTempFileURL` 和云函数端同名接口，一次最多 50 个。公有读的链接不过期，私有读的是限时链接。**[文档]**
- 私有链接的有效期，官方三处说法不一（10 分钟 / 2 小时 / 由 SDK 的 `maxAge` 决定）。按 10 分钟设计，并显式传 `maxAge`。**[待实测]**
- 默认权限是「所有用户可读，仅创建者可读写」，必须改。**[文档]**（微信存储安全规则页）
- 自定义安全规则形如 `{"read": 表达式, "write": 表达式}`，变量只有 `auth`（`openid`、`uid`、`loginType`）和 `resource`（`openid`、`path`）。**不能把 openid 拼进路径**，只能判断文件归属。例如只许上传者往 `uploads/` 下写、客户端一律不可读：

  ```json
  { "read": false, "write": "/^uploads\\//.test(resource.path) && resource.openid == auth.openid" }
  ```

  **[文档]**（`storage/security-rules`）；路径变量不支持是 **[推断]**
- 微信存储安全规则页写明：云后台和服务端始终有所有文件的读写权限，规则只约束客户端发起的请求；规则改动后 1–3 分钟生效。**[文档]** 但另有一处 recipe 称云函数的执行身份继承调用方 openid（见第 2 节），两种说法并存。首次部署时用一个私有文件实测云函数能否读写。**[待实测]**
- 云函数端：`cloud.downloadFile({ fileID })` 返回 `fileContent`（Buffer）；`cloud.uploadFile({ cloudPath, fileContent })`；`cloud.deleteFile({ fileList })`（一次最多 50 个）。`wx-server-sdk` 的云存储接口只有上传、下载、删除、取临时链接四个，没有复制和移动；要移动只能下载 → 重传 → 删除。**[文档]**（微信云函数端 API 列表）；`@cloudbase/node-sdk` 另有 `copyFile`，但不能改名。**[文档]**（`storage/sdk`）
- 录音格式只支持 mp3、aac、wav、PCM，不支持 m4a；最长 600000 毫秒。**[文档]**（微信 `RecorderManager.start`）

### 5.2 PostgreSQL 模式环境

- 新版存储 pgstore 的文件元数据在 PostgreSQL 的 `storage` schema，权限由 `storage.objects` 上的 RLS 表达。传统模式的权限标签和 JSON 安全规则对它不生效。**[文档]**（`postgresql-development-cloudbase/references/storage-pg.md`）
- 存储桶必须先建再上传；默认 RLS 是全拒绝。建桶和配策略用 `managePgDatabase(action="execute")`。**[文档]**
- 访问方式：`app.storage.from('<桶>').upload('<key>', file)`，或 HTTP API（`https://<envId>.api.tcloudbasegateway.com/v1/storages/…`，共 21 个端点，含签名上传和签名下载）。`service_role` 用 API Key 作 Bearer。**[文档]**
- 桶名放在 `from()` 里，key 不要再带桶名前缀。**[文档]**
- 小程序的 `wx.cloud.uploadFile` 和旧版 `wx-server-sdk` 上传在 PG 环境里仍能工作，但文件不归属任何存储桶，控制台会提示，迁移要人工协助；小程序端上传的文件没有 `owner_id`。**[文档]**（`storage/pg/migrate-legacy-files`）
- 这些「旧版路径」文件在 PG 环境里由哪套权限模型约束，文档没有写清。**[待实测]**
- PG 环境查存储用 `queryPgStorage`，不要用 `queryStorage`。**[文档]**

### 5.3 展示图片与域名

- `<image>` 组件直接显示网络图片不受 downloadFile 合法域名限制。**[文档]**（CloudBase 文档）；微信 `image` 组件文档写明 `src` 支持云文件 ID。**[文档]** 私有读的文件仍受权限约束，没有读权限时直链返回 403。**[文档]**（CloudBase 数据权限页）
- `wx.downloadFile` 和 `wx.getImageInfo` 对网络图必须配置合法域名。**[文档]**
- Canvas 2D 的 `canvas.createImage()` 加载远程图片是否受域名限制，微信文档没有写。**[待实测]**
- 不依赖域名的稳妥路径：`wx.cloud.downloadFile({ fileID })` 得到本地临时路径再画。代价是客户端必须对该文件有读权限。**[文档]**（API）/ **[推断]**（作为方案）
- 临时链接由云函数在成员校验后签发（`cloud.getTempFileURL`），不下发给非成员；前端不要长期缓存，进页面重取。**[推断]**
- 私有链接能否被没有身份的客户端匿名访问，文档没有明说。**[待实测]**

### 5.4 上传前处理

- `wx.chooseMedia` 的 `sizeType` 显式传 `['compressed']` 才压缩。`wx.compressImage` 的 `quality` 范围 0–100，默认 80，只对 jpg 有效；`compressedWidth`、`compressedHeight` 自 2.26.0 起。**[文档]**（微信 API 页）
- 官方没有给压缩或尺寸策略建议。**[未找到]**

## 6. 小程序工程接入与平台约束

### 6.1 Taro 4 与 wx.cloud

- 初始化放 App 入口。Taro React 的类型里有 `useLaunch` 钩子；`componentDidLaunch` 在类型定义里没有找到。当前 `apps/miniprogram/src/app.ts` 是只带 `render` 的 class 组件，需要补一个启动钩子。**[文档]**（Taro 类型 `taro.hooks.d.ts` 有 `useLaunch`）/ **[未找到]**（`componentDidLaunch`）
- 环境 ID 用构建期常量注入：`defineConstants`，或 `.env` 里以 `TARO_APP_` 开头的键（Taro CLI 用 dotenv 读取后经 DefinePlugin 注入 `process.env.*`）。**[文档]**（Taro 源码 `@tarojs/helper/dist/dotenv.js`、`webpack5-runner/MiniWebpackPlugin.js`）
- **H5 下 `Taro.cloud` 是空壳**：taro-h5 把所有 `cloud.*` 方法换成 `temporarilyNotSupport`，生产环境只 `console.warn` 并返回成功。必须按 `TARO_ENV === 'weapp'` 分支，不能按 `Taro.cloud` 是否存在判断。小程序端 `taro.cloud = wx.cloud`。**[文档]**（`@tarojs/taro-h5/dist/index.cjs.js`、`@tarojs/plugin-platform-weapp/dist/runtime.js`）
- 本仓库已核实：`@tarojs/taro` 的类型声明含 `Taro.cloud.init`、`callFunction`（结果在 `res.result`）、`uploadFile`（返回 `fileID`）、`getTempFileURL`（返回 `tempFileURL`、`maxAge`）、`downloadFile`、`database`、`callContainer`。**[文档]**（`node_modules/@tarojs/taro/types/api/cloud/index.d.ts`）
- 版本漂移：`apps/miniprogram/package.json` 写 `@tarojs/taro 4.1.5`，因为 `@tarojs/plugin-platform-h5 ^4.3.3` 被提升，实际安装的是 4.3.3。改入口前先对齐版本。**[文档]**（本机 `node_modules` 实测）
- 云函数目录：`miniprogramRoot` 和 `cloudfunctionRoot` 都是 `project.config.json` 的一级字段，官方只写「需为相对路径」，没有明说相对谁。按项目根理解：`miniprogramRoot: "dist/"` 加 `cloudfunctionRoot: "cloudfunctions/"`（与 `dist` 同级）。开发者工具能否稳定识别、会不会计入小程序包体积，都要实测。**[文档]**（字段定义，微信 `projectconfig.html`）/ **[推断]**（相对基准）

### 6.2 上线前的平台事项

| 事项 | 要求 | 来源 |
|---|---|---|
| AppID | 必须换成正式注册的小程序，测试号不能用云开发 | 见第 1 节 |
| 类目 | 个人主体没有「菜谱」类目，最接近的是「工具 → 信息查询」或「工具 → 备忘录」；餐饮服务只有「餐厅排队」 | 微信类目表 **[文档]**；选哪一类是 **[推断]** |
| 小程序备案 | 发布正式版的前置。平台初审 1–2 个工作日，工信部短信须 24 小时内核验，通管局 1–20 个工作日。体验版是否需要，文档未明说 | 微信备案指引 **[文档]** / **[未找到]** |
| 用户隐私保护指引 | 必须声明「收集你选中的照片或视频信息」（`chooseMedia`）和「访问你的麦克风」（`RecorderManager.start`）；保存菜谱卡到相册还要声明相册写入。提审版本与实际调用不一致会被拦截 | 微信隐私映射页 **[文档]** |
| `requiredPrivateInfos`、`permission` | 只覆盖地理位置接口，相册和录音不用配 | 微信 `app.json` 文档 **[文档]** |
| 服务器域名 | 微信的「服务器域名」约束 `wx.request`、`uploadFile`、`downloadFile`、`connectSocket`。CloudBase 文档明确写小程序调用云函数「不需要 HTTPS 域名」。微信侧没有单独的肯定句，依据是它的约束清单里没有 `callFunction` | CloudBase recipe **[文档]**；微信网络文档 **[推断]** |
| 基础库 | `wx.cloud` 2.2.3 以上；`wx.cloud.extend.AI` 3.7.1 以上；用 `cloudbase` 分组 3.15.1 以上 | `ai/sdk-reference/wxExtendAi` **[文档]** |
| 体积 | 所有分包合计不超过 30M，单个分包或主包不超过 2M。当前小程序产物 620K | 微信分包文档 **[文档]** |

- CloudBase 文档里另有一套「备案准入」（个人版及以上、剩余有效期 6 个月以上、固定 IP），那是在 CloudBase 上做**域名备案**的条件，和小程序备案不是一回事。**[文档]**

## 7. AI 与语音转写

**在云函数里调内置模型**

- `ai.createModel(<分组名>)` 的入参只有四种合法值：`"cloudbase"`（主托管分组，推荐）、`"hunyuan-v3"`（退役中，只有 `hy3`）、`"hunyuan-exp"`（旧）、`"custom-<名>"`。厂商名和模型 ID 都不是合法入参。具体模型放在 `generateText` 的 `model` 字段。**[文档]**（`ai-model-nodejs/SKILL.md`）
- `@cloudbase/node-sdk` 要求 3.16.0 以上：`tcb.init({ env })` 后 `app.ai()`。`wx-server-sdk` 要求 3.0.5-beta.1 以上：`cloud.ai()`。**[文档]**
- `cloudbase` 分组用环境身份鉴权，不需要自己配模型密钥。云函数里返回 `{ text, usage, …}`，和小程序端直接调用返回的 `choices` 结构不同。**[文档]**
- 成长计划的免费额度覆盖小程序端调用和管理员身份调用（含云函数内调用）。**[文档]**（`ai/ai-inspire-plan-rules`）

**写代码前的两步预检** **[文档]**

1. 计费资格：`callCloudApi(service="tcb", action="DescribeEnvPostpayPackage", params={ EnvId })`，需要有 `pkg_tcb_tokencredits_` 开头且状态有效的资源包。
2. 分组就绪：`DescribeAIModels` 看 `cloudbase` 分组里有哪些模型。**默认一个模型都没启用**。缺目标模型时先 `DescribeManagedAIModelList` 查准确名称和价格，再 `UpdateAIModel` 启用（`Models` 是整组替换，要把已启用的带上）。

**多模态与结构化输出**

- 图片输入是 `{ type: "image_url", image_url: { url } }`，`url` 必须是公网链接或 `data:image/…;base64,…`，不能直接传 `cloud://` 的 fileID。图片块要放在文本块前面。base64 建议单张不超过 5 MB。**[文档]**（`ai/model/multimodal`）
- 部分模型支持结构化输出（`response_format` 按 JSON Schema），但 SDK 里的传参写法没有文档。**[文档]**（能力）/ **[未找到]**（写法）。可行做法是提示词约束 JSON 加容错解析，模型常把 JSON 包在 Markdown 代码围栏里。**[文档]**

**超时与限流**

- 调 AI 的函数要把超时显式设到 60–120 秒。默认值太短。**[文档]**
- 每个环境默认 10 个并发，超限报 429；额度耗尽是另一类错误（`EXCEED_TOKEN_QUOTA_LIMIT`）。**[文档]**（`faq/knowledge/ai-429-error-and-token-quota`）

**语音转写**

- CloudBase 有语音转文本，但它绑定 AI Agent：`ai.bot.speechToText({ botId, … })`，一句话识别不超过 60 秒、不超过 3 MB，需要标准版及以上。没有找到不依赖 Agent 的独立转写接口，也没有找到 `wx-server-sdk` 里的对应方法。**[文档]**（`ai/agent/voice`）/ **[未找到]**
- 替代路径：
  - 云函数调 OpenAI 兼容的 `/audio/transcriptions`，密钥放函数环境变量。官方有同类配方。**[文档]**（`recipes/connect-deepgram-speech-to-text-cloud-function`）
  - 腾讯云一句话识别：不超过 60 秒、不超过 3 MB，要在语音识别控制台开通。**[文档]**
  - 微信「同声传译」插件：小程序端、免后端。接口、时长、是否免费都没有查到。**[未找到]**
- 无论哪条路，转写文本要回云函数做注入过滤和截断后才能进草稿流程。**本项目约定**

**密钥**

- 云函数环境变量在控制台以 `key=value` 明文显示。静态是否加密没有文档。**[文档]**（`cloud-function/function-configuration/env`）/ **[未找到]**
- 生产日志只记 `usage.total_tokens` 和短前缀，不记完整提示词和生成文本。**[文档]**

## 8. 计费与配额

| 套餐 | 月费 | 每月资源点 |
|---|---|---|
| 体验版 `baas_trial` | 0 元 | 3000 |
| 个人版 `baas_personal` | 19.9 元 | 40000 |
| 标准版 `baas_pf_standard` | 199 元 | 330000 |
| 企业版 `baas_pf_enterprise` | 999 元 | 1500000 |

以上 **[文档]**（`cloudbase-platform/SKILL.md`）。各站点可售套餐不同，以 `manageEnv(action="listPackages")` 和购买页为准。

- 统一按资源点计量：数据库调用 200 点/万次，云函数调用 13 点/万次，CDN 流量 210 点/GB。超出后 1000 点 = 1 元；扣费顺序是套餐资源点 → 资源包 → 按量付费。**[文档]**（`quick-start/resource-point`）
- AI：开通免费，调用按 token 计费。用 `cloudbase` 分组时，免费额度用尽后从套餐资源点抵扣。语音等 Agent 高级能力需要更高档的套餐，文档里分别写作「标准版及以上」和「团队版及以上」。**[文档]**（`ai/FAQ`、`ai/agent/voice`、`cloudbase-platform/SKILL.md`）
- 云函数报 `InsufficientBalance` 时，耗尽的是环境的资源点，不是账号余额。四种成因（体验点用尽、套餐点用尽、套餐过期、账号欠费）要用 `manageEnv(action="usage")` 区分。**[文档]**（`cloud-functions/SKILL.md`）
- 体验环境的默认有效期没有统一文档，在控制台「套餐用量」看实际到期时间。**[未找到]**
- 各模型的具体单价没有文档，用 `DescribeManagedAIModelList` 查。**[未找到]**

## 9. 运维、日志与备份

- 日志：`queryLogs`（要先开通 CLS，否则失败）；`queryFunctions(action="listFunctionLogs")` 单次最多 1 天 100 条；`manageLogs` 只负责开通 CLS，不查日志。CLI 的 `tcb logs search` 是统一入口。函数日志里 `status_code=202` 是中间态，统计失败时要排除。**[文档]**（`ops-inspector`、`cloudbase-cli/references/logs.md`）
- 指标：`queryEnv(action="metrics", metricName=…)`，覆盖网关 QPS、函数调用与错误、超时、限流。不要用 `callCloudApi` 猜监控接口。**[文档]**
- 告警：指标类在控制台配；日志阈值告警走 CLS，需要腾讯云密钥对，环境 API Key 不够。资源点低于 10% 有邮件和控制台告警。**[文档]**
- 备份：文档型数据库每天 02:00–06:00 自动备份，保留 7 天，回档会生成新集合。PG 走 PostgreSQL 实例自身的备份，没有集合级的回档。云存储的备份和回档没有找到文档，重要文件要自行导出。**[文档]**（`database/backup`）/ **[未找到]**
- 开发者工具里的函数日志只保留 24 小时，CloudBase 控制台保留 7 天。**[文档]**
- `ops-inspector` 的巡检是只读的：先确认已登录并绑定环境，给时间窗，只报新增或恶化的问题。**[文档]**

## 10. MCP 工具与登录

- 登录方式：`auth(action="start_auth", authMode="device")` 设备码，或 `authMode="web"` 浏览器回调，或 `login_by_api_key` 环境级 API Key。**[文档]**（`cloudbase-mcp/SKILL.md`）
- `start_auth(device)` 不阻塞：立即返回 `AUTH_PENDING` 和 `auth_challenge`（含 `user_code`、`verification_uri_complete`、`expires_in`），之后轮询 `auth(action="status")`。**[文档]**（服务端实现文案）/ 本机实测
- 凭据位置：`~/.config/.cloudbase/auth.json`，另有按项目根隔离的槽位；也可用环境变量 `CLOUDBASE_API_KEY` 加 `CLOUDBASE_ENV_ID`，或 `TENCENTCLOUD_SECRETID`、`TENCENTCLOUD_SECRETKEY`。**[文档]**
- 账号级凭据可按地域列环境；环境级 API Key 只能看到绑定的那一个环境。**[文档]**
- 国内站接口 `https://tcb-api.cloud.tencent.com/mcp/v1`，国际站 `https://tcb-api.tencentcloud.com/mcp/v1`。**[文档]**
- 命令行调用：`npx mcporter describe cloudbase --all-parameters`、`npx mcporter call cloudbase.queryEnv action=list --output json`。**[文档]**

## 11. 官方文档自相矛盾处（一律以实测为准）

| # | 事项 | 说法 A | 说法 B |
|---|---|---|---|
| 1 | Event 函数默认超时 | 3 秒（配置页） | 20 秒（AI 技能） |
| 2 | 部署时是否自动装依赖 | 自动（技能正文） | `installDependency` 默认 false（CLI 文档） |
| 3 | 云函数的数据库身份 | 完全访问（文档库技能） | 继承调用方 openid（recipe） |
| 4 | 私有临时链接有效期 | 10 分钟（微信 API 页） | 2 小时（微信指南）；由 `maxAge` 决定（CloudBase SDK 页） |
| 5 | 推荐运行时 | `Nodejs18.15`（技能正文） | `Nodejs20.19`（CLI 默认） |
| 6 | 小程序端 `generateText` 入参 | 直接传对象（接入页、SDK 参考） | 要包在 `data` 里（多模态页示例） |
| 7 | `deepseek-v4-pro` 是否支持图片 | 支持（recipe） | 不支持（模型能力表） |
| 8 | 基础库最低版本 | 3.7.1 | 3.15.1、3.16.1（另有两种口径） |
| 9 | pgdoc 事务时长 | 30 秒（技能文件） | 10 秒（官方页） |
| 10 | 腾讯云侧环境能否被小程序调用 | 只支持 Web（技能 `cloudbase-integration.md`） | 支持（官方建环境页） |
| 11 | 函数代码包上限 | 500 MB（配额页） | zip 1.5 MB（CLI）、base64 50 MB（API） |
| 12 | 存储规则能否按路径里的 openid 判断 | 配方文字说「路径里的 openid 段等于当前用户」 | 配方给出的规则实际判断的是 `resource.openid` 归属 |

## 12. 插件规定的三条强制协议

来源：`cloudbase-platform/references/protocols/`。

- **变更安全协议**：改数据模型、权限、鉴权流程、接口契约、部署配置之前，先用一句话声明影响范围，取得明确确认再动手；改完立即做类型检查和一个最小验证；同一根因的症状出现 3 次以上就停止打补丁，输出根因、影响面和整体修法。
- **部署门禁**：部署、发布、公开暴露、绑定域名、上传或发布小程序之前，按场景逐项核对前置条件并向用户确认缺口。
- **敏感运行时数据保护**：不回显 `x-cloudbase-context`、完整 `headers`、`event`、`context`、`process.env`；不部署 httpbin 一类的反射服务；密钥只在进程内使用。

## 13. 官方技能索引（按场景）

| 场景 | 技能 |
|---|---|
| 身份与登录 | `auth-wechat-miniprogram`、`auth-nodejs-cloudbase`、`auth-tool-cloudbase` |
| 云函数开发与部署 | `cloud-functions`、`cloudbase-declarative-deploy`、`cloudbase-cli` |
| 数据库 | `postgresql-development-cloudbase`、`postgresql-best-practices-cloudbase`、`cloudbase-document-database-in-wechat-miniprogram` |
| 存储 | `cloud-storage-web`（Web 端；PG 存储细节在 `postgresql-development-cloudbase/references/storage-pg.md`） |
| AI | `ai-model-nodejs`（云函数内）、`ai-model-wechat`（小程序端） |
| 小程序工程 | `miniprogram-development` |
| 平台与运维 | `cloudbase-platform`、`ops-inspector`、`cloudbase-mcp` |
| 代码评审 | `cloudbase-code-review`（规则清单在 `references/RULES_INDEX.md`） |
| 规格流程 | `spec-workflow` |

与本项目无关的技能（没有网页端、不用云托管、不用 MySQL、不走文档库的浏览器 SDK）：`auth-web-cloudbase`、`web-development`、`cloudbase-document-database-web-sdk`、`relational-database-*`、`cloudrun-development`。插件的钩子会按关键词推荐技能，命中这些时不必加载。

## 14. 代码评审规则清单（与本项目相关的部分）

来源：`cloudbase-code-review/references/RULES_INDEX.md`。插件自带的 lint 脚本面向 Web 端，在小程序项目上大部分规则会空跑，这几点要靠人工或模型复核。

- `AUTH-WX-001` 不为 `wx.cloud` 小程序生成网页风格的登录页。
- `AUTH-WX-003` 云函数里直接用 `cloud.getWXContext()` 取调用者身份。
- `AUTH-WX-004` 云函数必须用 `cloud.DYNAMIC_CURRENT_ENV`。
- `AUTH-WX-005` 不得把 OPENID 暴露给其他用户。
- `AUTH-WX-006` 小程序鉴权不需要显式的登录接口调用。
- `AUTH-WX-007` 云函数用 `wx-server-sdk`，客户端用 `wx.cloud`。
- `AUTH-WX-008` UNIONID 需要处理 undefined。
- `AUTH-WX-010` 小程序入口要调用 `wx.cloud.init`。
- `AUTH-WX-011` 不为小程序用户生成网页风格的 OAuth 流程。
- `AUTH-NODE-004` 不得仅凭 openId 或 appId 做授权决策（身份以 openid 为准，角色必须查成员关系）。
- `NOSQL-MP-002` 不得手动设置 `_openid`。
- `NOSQL-MP-003` 小程序有内置身份，不等于可以忽略安全规则。
- `NOSQL-MP-004` 全局权限必须走云函数。
- `NOSQL-007` 写入后要检查 `result.updated` 和 `result.deleted`。
- `RDB-WEB-001` PG 模式必须用 `app.rdb()`，查询链是 `.from().select() / insert() / update() / delete()`。
- `PG-CR001` PG 表必须显式建表。
- `PG-CR002` 开了 RLS 就必须配策略。
- `PG-CR005` PG 模式下存储上传必须配 `storage.objects` 的 RLS。
- `SEC001` 不得回显 `x-cloudbase-context`、完整 headers、`process.env`。

## 15. 环境实测（2026-11-26，只读检查）

环境 `cloud1-0g9uiz6ffb5297a8`（别名 `cloud1`，上海）。以下都是接口返回的原值，不是文档推断。

| 项 | 实测值 |
|---|---|
| 来源 | `Source: miniapp`、`EnvChannel: ide`，2025-09-04 从微信开发者工具创建 |
| 绑定的小程序 | `wx164a10c483dac36b` |
| 模式 | `RuntimeMode: nosql`；`RuntimeBackends` 是 postgresql false、nosql true、mysql false。传统文档型环境，没有 PostgreSQL |
| 套餐 | 个人版 `baas_personal`，预付费，自动续费，有效期到 2027-05-26；本周期 40000 资源点，已用 0；`QpsQuota` 500 |
| 数据库 | 文档型实例 `tnt-hl5d9go3a`；现有 10 个集合，属于另一套应用 |
| 云存储 | 桶 `636c-cloud1-0g9uiz6ffb5297a8-1377318811`，CDN 域名 `….tcb.qcloud.la`，0 个文件，权限 `PRIVATE`，没有自定义规则 |
| 云函数 | 6 个：`auth`、`user`、`agent`、`reminders`、`push`、`checkPush`，都是 Event 函数，`Nodejs16.13`，没有触发器 |
| 函数默认配置 | `Timeout: 3`、`MemorySize: 256`、`InstallDependency: TRUE`、`CpuSize: 0.2`，公网出网开启 |
| 静态托管 | 已开通，`cloud1-0g9uiz6ffb5297a8-1377318811.tcloudbaseapp.com` |
| 云托管、CloudBase 应用 | 都没有 |
| 日志服务 | `LogServices` 为空，没有开通 CLS |
| 安全域名 | 只有系统域名和本环境的静态域名 |
| AI 额度 | `Meta.ai_la_inspire_plan` 为 enable。成长计划资源包：10 亿 token（`pkg_hunyuan_token_la_inspire_1b`）和 10 万张生图（`pkg_hunyuan_ai_image_la_inspire_100k`），2026-11-26 14:23 生效，2027-05-25 到期 |
| AI 模型 | `cloudbase` 分组的 `Models` 为空；`hunyuan-v3` 有 `hy3-preview`；`hunyuan-image` 有 4 个模型 |
| 现有数据 | `users` 1 条、`sys_user` 2 条、`reminders` 1 条 |

由实测确定的事：

- 第 11 节矛盾 1（默认超时）：这个环境里是 3 秒。
- 部署时自动装依赖：经开发者工具部署的函数 `InstallDependency` 是 `TRUE`。
- 这个环境可以选 `Nodejs16.13` 运行时。新函数能用哪些运行时，要在创建时确认。
- 文档型数据库的写法有现成参照：现有函数用 `db.collection().where().get()`、`.add()`、`.doc().update()`、`db.serverDate()`；一个函数内按 `event.action` 分发，返回 `{ code, message, data }`。
- 存储桶已是 `PRIVATE`（仅创建者和管理员可读写），客户端读不了别人的文件。本项目需要的隔离方向和它一致，暂时不用改桶级权限。
- **这个环境里已经有一套别的应用**（提醒、推送、部门关系）。函数名 `auth`、`user` 和集合名 `users` 会和本项目的默认命名冲突，复用时必须加前缀。

还没有验证的（需要探针函数和一次上传回环）：

- 云函数在 `ADMINONLY` 集合和私有文件上的读写身份。
- 私有临时链接的有效期，以及没有读权限的客户端能否使用云函数签发的临时链接。
- `canvas.createImage()` 加载临时链接是否受域名限制。
- 平台限频是否覆盖 `wx.cloud.callFunction`。
- `wx.cloud.uploadFile` 的单文件大小上限和并发上限。
