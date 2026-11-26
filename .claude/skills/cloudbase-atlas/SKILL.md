---
name: cloudbase-atlas
agent_created: true
description: 我的料理图鉴（cooking-atlas）在 CloudBase（微信云开发）上的开发约定。改本仓库的云函数、小程序的 wx.cloud 调用层、云存储上传链路、数据库表或迁移、部署与联调脚本，或排查云函数报错、上传失败、越权、域名问题时使用。给出本项目的硬约定、动手前必须核实的环境事实、常见故障入口，以及对官方技能的取舍；全部事实与出处见 references/cloudbase-knowledge.md。
---

# CloudBase 开发约定 · 我的料理图鉴

本仓库的后端正在从自建 Fastify + PostgreSQL + MinIO 重写为 CloudBase 原生：小程序经 `wx.cloud.callFunction` 调用云函数，身份取自微信上下文，不再有 JWT 和试用码。

## 何时使用

- 改云函数代码、小程序的数据层（`apps/miniprogram/src/services/`）、数据库迁移、部署脚本。
- 排查云函数报错、图片或录音上传失败、权限或越权、域名与合法域名问题、资源点或额度问题。
- 评估要不要引入某项 CloudBase 能力（数据库后端、存储方式、AI 模型、语音转写）。

## 动手前先做三件事

1. **读需求与设计**：`specs/cloudbase-native/requirements.md` 和 `design.md`。验收标准在需求文档里按 R1–R14 编号，改动要能对应回去。
2. **查环境，再定方案**：`auth(action="status")` 确认已登录，`queryEnv(action="info", envId=…)` 看三个字段——`RuntimeMode`、`RuntimeBackends`、`PostgreSQL[].TenantType`。PostgreSQL 模式和传统模式在数据库、存储、权限上完全不同，见知识库第 0 节。开发环境的实测值在第 15 节：它是传统文档型模式，里面已经有另一套应用的函数和集合。
3. **查事实，不凭记忆**：不确定的 API、限制、行为先查 `references/cloudbase-knowledge.md`。标注 **[待实测]** 的条目不能当事实用，先在环境里验证。

## 本项目的硬约定

以下来自已确认的需求，改动前必须回到需求文档。

1. **身份只有一个来源**：云函数开头的 `cloud.getWXContext().OPENID`。`event` 里的 openid、userId、role 一律丢弃。（R1.1、R11.1）
2. **客户端不直接读写数据库**。数据库和云存储对客户端的默认权限是拒绝。（R11.2）
3. **每个云函数入口先校验**调用者是该空间的 active 成员；owner 专属操作再校验角色。（R11.1）
4. **云函数只供小程序调用**，不挂 HTTP 触发器，不供网页端或服务端调用。实例复用会让 `getWXContext()` 读到别人的 openid。
5. **上传必须服务端校验**：按文件头判断真实类型，不信任客户端声明；校验成员权限；文件路径以 `spaces/{spaceId}/` 开头。（R9）
6. **配餐和采购只用确定性引擎**（`packages/meal-engine`、`shopping-engine`、`recipe-engine`），不交给 LLM；这三个引擎不重写。（R11.3）
7. **AI 的 system 提示和注入过滤留在云函数**，用户文本先过滤再进模型。（R10.2）
8. **不回显** `event`、`context`、完整 `headers`、`process.env`、`x-cloudbase-context`。（SEC001）
9. **不改 UI、视觉和文案**，以已验收的 H5 为基线。

## 工作方式

- 遵循插件规定的三条协议（知识库第 12 节）：变更安全协议、部署门禁、敏感运行时数据保护。
- 建函数、改规则、建表、改环境变量、部署，都属于变更：先声明影响范围，取得确认，改完做类型检查和一个最小验证。
- 同一根因的症状出现 3 次就停下，写根因、影响面和整体修法，不再打补丁。
- 提交前跑：三个引擎的单测、云函数契约测试、`tsc --noEmit`、小程序构建。

## 常见故障入口

| 现象 | 先看 |
|---|---|
| `OPENID` 是 `undefined` | 没有先 `cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })` |
| 报「非法的 env」 | 小程序 appid 没有关联到这个环境（知识库第 1 节） |
| 调用不报错但什么都没发生 | 在 H5 构建里用了 `Taro.cloud`，它是空壳（第 6.1 节） |
| 云函数里找不到 `@cooking-atlas/*` | workspace 包没有在构建期打进函数目录（第 3.4 节） |
| 图片临时链接过期或 403 | 私有读的链接是限时的，进页面重取，不要缓存（第 5.3 节） |
| AI 调用 429 | 每个环境默认 10 个并发（第 7 节） |
| AI 报模型不存在 | `cloudbase` 分组默认一个模型都没启用，要走两步预检（第 7 节） |
| 函数报 `InsufficientBalance` | 耗尽的是环境资源点，不是账号余额（第 8 节） |
| Canvas 画不出封面 | 远程图片的域名规则没有定论，走 `wx.cloud.downloadFile` 取本地路径（第 5.3 节） |

## 官方技能怎么用

需要深入某个主题时加载对应的官方技能，知识库第 13 节有索引。

本项目用不到的：`auth-web-cloudbase`、`web-development`、`cloudbase-document-database-web-sdk`、`relational-database-*`、`cloudrun-development`。插件钩子会按关键词推荐技能，命中这些时不必加载。

## 参考

- `references/cloudbase-knowledge.md`：全部事实、出处和矛盾清单。
- `specs/cloudbase-native/`：需求、设计、任务。
