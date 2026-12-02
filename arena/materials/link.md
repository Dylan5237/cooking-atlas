# 料理图鉴 · 家庭料理智能体

## 作品可访问链接

**HTTPS 体验入口（推荐，可经代理访问）：** <https://printable-indicate-subsection-claire.trycloudflare.com/>

**HTTP 备用入口（直连网络）：** <http://atlas-arena.43.139.159.100.nip.io/>

- 两个入口都无需登录，使用样例家庭与 14 道样例菜谱；不含真实家庭数据、个人照片或任何密钥。
- HTTPS 入口是 Cloudflare Quick Tunnel，便于经代理访问；无可用性保证，若失效请使用 HTTP 备用入口。
- HTTP 入口是 nip.io 样例入口，部分代理会拦截通配域名；直连网络可用。
- 两者都是样例体验入口，不是支付宝正式小程序域名。

## 体验步骤

1. 打开链接，底部选择「点菜」。
2. 在「一句话配餐」输入，或点一条示例：
   - 今晚 4 个人，清淡一点，孩子不能吃辣也不能碰花生，冰箱里有番茄、鸡蛋和青菜，希望每道菜的烹饪时间不超过半小时。
3. 点「让智能体配一桌」，等待千问模型调用业务工具；结果卡片会显示模型名、调用次数、菜单、搭配理由与提醒。
4. 点「确认菜单 →」，可在弹层中逐项调整份数；再点「确认菜单，生成采购清单 →」。
5. 在「采购」页点状态格切换「待购 / 家中已有 / 已购买」。

## 智能体与模型

- 模型：`qwen-plus`，通过 DashScope OpenAI 兼容接口真实调用；结果卡片显示 `qwen-plus · N 次调用`。
- 工具：`get_family_profile` / `search_recipes` / `get_recipe_detail` / `propose_menu` / `confirm_menu` / `build_shopping_list`。
- 配餐规则：本地引擎排除过敏原和忌口。时间条件只用于按菜谱标注的烹饪时长逐道筛选，整桌完工时间取决于实际备料和做菜安排。采购金额以实际价格为准。
- 随包演示后端保护：按 IP 限流，每次模型请求尝试前持久化预扣用量。成功且返回有效用量时按返回值结算，其余保留预扣。额度不足时返回提示。

## 支付宝小程序状态

- 当前为 **待发布体验版**：完整支付宝小程序工程、源码和构建产物都在 `agent.zip` 的 `miniprogram/` 内。
- **未正式发布**：尚未使用参赛者支付宝账号上传、生成体验版二维码或提审，因此本文件不提供小程序码。
- 发布步骤：
  1. 在支付宝开放平台创建小程序，取得 AppID。
  2. 用支付宝开发者工具导入 `agent.zip` 解压后的 `miniprogram/`（根目录含 `mini.project.json`、`app.json`、`app.acss`）。
  3. 填入自己的 AppID；把 `source/.env` 中的 `TARO_APP_AGENT_API_URL` 改为已备案 HTTPS 域名。
  4. 在小程序后台配置服务器域名白名单（正式环境要求 HTTPS + 已备案域名）。
  5. 上传、生成体验版二维码、提审。
- 限制：公网演示提供 HTTPS Quick Tunnel 与 HTTP nip.io 两个样例入口，都不是支付宝正式小程序请求域名；正式发布需 HTTPS + 已备案域名。

## 独立检测入口

- 入口：`agent.zip` 根目录 `agent.js`（Node.js 22，单文件打包，无外部运行依赖）。
- 版本：`node agent.js --version` → `1.0.0`。
- 运行：`node agent.js --prompt "..."`；结果写入 `/home/user/ws/output/result.json`（或 `OUTPUT_DIR`），日志写入 `AGENT_LOG_DIR/agent.log`。
- 环境变量：`DASHSCOPE_API_KEY`（必填）、`OPENAI_BASE_URL`、`AGENT_MODEL`（默认 `qwen-plus`）。
- 样例数据：`agent/data/demo-recipes.json`、`demo-profile.json`、`demo-request.json`。
- 2026-12-02 运行验证记录：
  - Node.js 22.22.2 原生运行 + DashScope `qwen-plus`：8 次调用，18,337 tokens，退出码 0，菜单 5 项，采购清单 11 项，无兜底。
  - 公网演示 `/api/agent` + `qwen-plus`：6 次调用，10,789 tokens，12.9 秒，菜单 5 项，无兜底。
  - 官方 Docker（node:22-bookworm-slim + Squid）自动模式：10 次调用，25,011 tokens，退出码 0，菜单 4 项，采购 11 项，无兜底。
- 官方 Docker 检测使用相同的 `agent.js` 入口和环境变量，运行参数见 `description.pdf` 的「独立功能检测入口」。
