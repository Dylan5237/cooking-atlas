# 料理图鉴 · 参赛交付说明

千问 AI Arena「支付宝｜智能体涌现奖」参赛作品：家庭料理智能体。本目录是参赛新增代码、样例数据、演示服务与材料；产品主代码仍在 `apps/`、`packages/`。

## 目录

| 路径 | 作用 |
| --- | --- |
| `arena/agent/` | 独立检测入口源码、`agent.json`、14 道样例菜谱与 4 人样例家庭 |
| `packages/family-agent/` | 模型工具协议、编排、OpenAI 兼容客户端、预算/约束逻辑与 19 个单测 |
| `apps/miniprogram/` | Taro + React 小程序；`build:alipay` 输出 `dist-alipay/` |
| `arena/demo-server/` | 公网 H5 + `/api/agent` 演示服务（单文件 Node，无外部依赖） |
| `arena/materials/` | `link.md`、`description.pdf`、`demo.mp4`、`cover.png` 及生成源 |
| `arena/build-agent.mjs` | esbuild 打包 `agent.js`（含 `undici`，单文件、无运行依赖） |
| `arena/build-demo-server.mjs` | 打包演示服务（server.js + data + h5 + Dockerfile） |
| `arena/build-package.mjs` | 组装 `agent.zip` / `product.zip`，做结构、体积、密钥扫描 |
| `arena/deploy-demo.sh` | 部署演示服务到 CVM（systemd + nginx，独立站点） |
| `arena/sync-demo-data.mjs` | 把样例数据同步到小程序演示态，避免两套菜谱 |

## 构建与运行

```bash
node arena/build-agent.mjs          # -> .arena-out/agent
node arena/build-demo-server.mjs    # -> .arena-out/demo-server
node arena/build-package.mjs        # -> .arena-out/product.zip
```

检测入口：

```bash
node agent.js --version             # 1.0.0
node agent.js --prompt "..."        # 结果 OUTPUT_DIR/result.json，日志 AGENT_LOG_DIR/agent.log
```

环境变量：`DASHSCOPE_API_KEY`（必填）、`OPENAI_BASE_URL`、`AGENT_MODEL`（默认 `qwen-plus`）、`OUTPUT_DIR`、`AGENT_LOG_DIR`。Node 22；`agent.js` 自带全部运行依赖（含 `undici`，用于官方 Squid 代理）。

## 运行验证（2026-12-02）

| 验证 | 模型 | 调用 | tokens | 结果 |
| --- | --- | --- | --- | --- |
| CVM Node 22.22.2 自动模式 `--prompt` | qwen-plus | 8 | 18,337 | 退出码 0，菜单 5 项，确认后采购 11 项，无兜底 |
| 本地代理路径（`HTTPS_PROXY` + undici）自动模式 | qwen-plus | 6 | 13,309 | 退出码 0，菜单 5 项，采购 11 项，无兜底 |
| 官方 Docker（node:22-bookworm-slim + Squid）自动模式 | qwen-plus | 10 | 25,011 | 退出码 0，菜单 4 项，采购 11 项，无兜底 |
| 公网 `/api/agent` 交互模式 | qwen-plus | 6 | 10,789 | 200，12.9 秒，菜单 5 项，无兜底 |
| 单元测试 | — | — | — | 19/19 |
| `agent.zip` 解压后 `--version` | — | — | — | 1.0.0，退出码 0 |

千问累计约 **18.2 万 tokens**（含早期旧 Key、失败复跑与多轮验证）；平台账单最后一次查看 ¥0.00（免费额度覆盖，最终以平台结算为准），5 元本地验证预算未触及。公网演示独立 Key 当前累计 31,946 / 200,000 tokens，今日 19,270 / 80,000。

官方 Docker 隔离校验：已在 `node:22-bookworm-slim` + Squid 环境执行通过（2026-12-02，10 次调用 / 25,011 tokens / 退出码 0）；工具在 `.arena-docs/local-test-tool/`（含 agent、`.env`、Dockerfile、docker-compose），可复现：

```bash
cd .arena-docs/local-test-tool
docker compose build
docker compose run --rm agent node agent.js --version
docker compose run --rm agent node agent.js --prompt "请执行一次完整的家庭配餐业务处理流程"
```

## 公网入口

- **HTTPS（推荐，可经代理）：** <https://printable-indicate-subsection-claire.trycloudflare.com/>
- **HTTP 备用（直连网络）：** <http://atlas-arena.43.139.159.100.nip.io/>

HTTPS 入口是 CVM 上的 Cloudflare Quick Tunnel（systemd `cloudflared-arena`，指向 `127.0.0.1:8091`）；无可用性保证，重启可能换 URL。HTTP 入口是 nginx 独立 vhost（`atlas-arena.43.139.159.100.nip.io`）指向同一服务。两者都只含样例数据。

服务器上另有可选的 Tailscale Funnel：`https://review-svc.tail16fd19.ts.net:8443/` → `127.0.0.1:8091`（原 8443→8090 规则已改；可执行 `tailscale funnel --https=8443 off` 关闭）。

演示服务保护：单 IP 3 次/分钟、20 次/天；单次最多 6 次模型调用、每次输出 ≤900 tokens；每次模型请求尝试前按完整 UTF-8 请求体 + 模板开销 + 输出上限持久化预扣，成功按实际用量结算，失败保留预扣；每日 80,000、累计 200,000 tokens 上限；并发请求直接 429。

## 密钥

- 本地验证 Key：`.arena-docs/dashscope.key`（gitignore，仅本地/官方校验使用）。
- 公网演示专用 Key：`.arena-docs/demo-key.key`（gitignore，仅部署到演示服务环境变量）。
- 两个 Key 都不进入仓库、zip、PDF 或小程序源码；`arena/build-package.mjs` 会扫描 `sk-`、私钥等模式。

## 已知边界

- 支付宝小程序为「待发布体验版」：源码、构建产物、检测入口齐全，但未使用参赛者支付宝账号上传/提审，没有体验版二维码。
- 正式 Alipay 发布需要 AppID、HTTPS + 已备案域名；当前两个 H5 入口都不是正式小程序请求域名。
- 官方 Docker 隔离校验已在 node:22-bookworm-slim + Squid 环境执行通过（2026-12-02，10 次调用 / 25,011 tokens / 退出码 0）。
- Quick Tunnel 无可用性保证；失效时使用 HTTP 备用入口。

## 提交

- 分支：`feat/arena-alipay-agent`
- PR：<https://github.com/Dylan5237/cooking-atlas/pull/9>
- 正式提交：千问 AI Arena「任务台 → 我的作品 → 提交作品」，上传 `.arena-out/product.zip`。
