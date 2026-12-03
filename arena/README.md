# 料理图鉴 · 参赛交付说明

千问 AI Arena「支付宝｜智能体涌现奖」参赛作品：家庭料理智能体。本目录是参赛新增代码、样例数据、演示服务与材料；产品主代码仍在 `apps/`、`packages/`。

## 目录

| 路径 | 作用 |
| --- | --- |
| `arena/agent/` | 独立检测入口源码、`agent.json`、14 道样例菜谱与 4 人样例家庭 |
| `packages/family-agent/` | 模型工具协议、编排、OpenAI 兼容客户端、预算/约束逻辑与回归测试 |
| `apps/miniprogram/` | Taro + React 小程序；`build:alipay` 输出 `dist-alipay/` |
| `arena/demo-server/` | 公网 H5 + `/api/agent` 演示服务（单文件 Node，无外部依赖） |
| `arena/materials/` | `link.md`、`description.pdf`、`demo.mp4`、`cover.png` 及生成源 |
| `arena/build-agent.mjs` | esbuild 打包 `agent.js`（含 `undici`，单文件、无运行依赖） |
| `arena/build-demo-server.mjs` | 打包演示服务（server.js + data + h5 + Dockerfile） |
| `arena/build-package.mjs` | 组装 `agent.zip` / `product.zip`，做结构、体积、密钥扫描 |
| `arena/deploy-demo.sh` | 部署演示服务到 CVM（systemd + nginx，独立站点） |
| `arena/sync-demo-data.mjs` | 把样例数据同步到小程序演示态，避免两套菜谱 |

## 从源码构建

在仓库根目录执行。支付宝构建读取环境变量或 `apps/miniprogram/.env` 的 `TARO_APP_AGENT_API_URL`。重编 `dist-alipay/` 时设置 `TARO_APP_AGENT_API_URL=https://cooking.hithot.com.cn`。`build:alipay` 会启用 `TARO_APP_DEMO_MODE=true`。H5 参赛构建使用同源的 `/api/agent`。

```sh
npm ci
npm --workspace @cooking-atlas/miniprogram run build:h5:arena
npm --workspace @cooking-atlas/miniprogram run build:alipay
node arena/build-agent.mjs
node arena/build-demo-server.mjs
node arena/build-package.mjs
```

修改封面或作品说明后，用 `node arena/render-materials.mjs` 从仓库中的 HTML 和图片重生成 PDF 与封面，再运行打包命令。

`.arena-out/product.zip` 包含 `agent.zip`、`link.md`、`description.pdf`、`demo.mp4` 和 `cover.png`。支付宝开发者工具导入内包的 `miniprogram/`；可单独重建的工程位于 `miniprogram/source/`，见随包 README。

## 运行和验证

日常模型联调用 Magpie 的 OpenAI 兼容端点。正式检测通过平台注入的 `DASHSCOPE_API_KEY` 和 `OPENAI_BASE_URL` 访问 DashScope，默认模型为 `qwen-plus`。结果写入 `/home/user/ws/output/result.json`，日志目录由 `AGENT_LOG_DIR` 指定。

使用主办方《Agent 本地验证指南》的原版 Dockerfile 和 Compose。该镜像在 `python:3.12-slim-bookworm` 上安装 Node 22.16.0，智能体接入 internal 网络，通过 Squid 域名白名单访问模型。在 Compose 目录将 `AGENT_DIR` 指向从本次作品包解出的内包根目录，设置输入、输出和日志挂载目录。将验证 Key 注入进程环境。

```sh
docker compose build agent
docker compose run --rm agent node agent.js --version
docker compose run --rm agent node agent.js --prompt "请基于你已配置的角色和能力，使用代码包中预置的业务样例，执行所提交智能体支持的一次完整业务处理流程，并展示处理结果。处理过程中，请使用平台提供的模型服务配置，完成至少一次真实模型调用。如果处理需要额外的业务参数或素材，请使用代码包中为本次测试准备的示例数据，不等待用户继续输入或操作小程序页面。必要条件不满足时，请记录原因并结束执行。本次执行不得触发真实下单、支付、对外发送消息等业务操作。"
docker compose down
```

每个交付版本的测试、模型调用数、tokens、包哈希和验证结果见 [PR #9](https://github.com/Dylan5237/cooking-atlas/pull/9)。应用按返回用量或保守预扣记账，实际费用以平台分项账单为准。

## 演示入口和额度

- [主 HTTPS 网页演示](https://cooking.hithot.com.cn/) 与支付宝体验版共用演示后端。公网 H5 前端仍运行较早版本，待统一同步决策。最新 0.1.5 交互可在支付宝体验版、随包工程和演示视频中查看。
- [备用 HTTPS 网页演示](https://printable-indicate-subsection-claire.trycloudflare.com/) 通过 Cloudflare Quick Tunnel 提供，隧道重启后 URL 可能变化。
- [HTTP 网页演示](http://atlas-arena.43.139.159.100.nip.io/) 通过 Nginx 提供，部分代理会返回 503。
- 参赛演示的 Node 服务在 `127.0.0.1:8093` 监听。普通 HTTP 入口由 Nginx 覆盖客户端地址。Quick Tunnel 保留原地址，连接专用 Nginx 入口 `127.0.0.1:8091`，该入口读取 Cloudflare 设置的来访地址。两条 Nginx 路径均使用 `127.0.0.2` 连接应用。部署脚本从已验证的作品包取出服务和 H5，核对哈希后更新服务目录的 `current` 链接。密钥和用量账本保存在版本目录之外。
- CVM 上的 Tailscale Funnel 8443 直连应用，按隧道来源共享限额。关闭 8443 会撤下入口。恢复早期 8090 服务需重新设置原映射。
- 默认每个来源每分钟 3 次、每天 20 次。单次交互最多 6 轮模型调用，每轮最多重试两次，每次输出上限 900 tokens。每次模型 HTTP 尝试前将输入和输出预算预扣到磁盘，成功时按有效用量结算。每日限额 80,000、累计 200,000 tokens，同时只接受一个模型运行。

正式验证与公网演示使用独立 Key，仅通过本地忽略文件或部署环境注入。

## 支付宝体验与赛事提交

支付宝小程序「吃什么呢」体验版 `0.1.5` 已上传，并已通过手机支付宝真机体验确认，未办理正式提审与上架。体验版的 HTTPS 请求域名为 `https://cooking.hithot.com.cn`，构建开启 `TARO_APP_DEMO_MODE=true`，仅使用 14 道样例菜谱和 4 人样例家庭数据。评审可通过赛事提交信息联系参赛者开通体验权限，也可用支付宝开发者工具打开随包工程。具体步骤见 [体验说明](materials/link.md)。

赛事入口为千问 AI Arena 的“任务台 → 我的作品 → 提交作品”，上传文件为 `.arena-out/product.zip`。
