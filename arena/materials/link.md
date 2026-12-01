# 料理图鉴 · 家庭料理智能体

## 作品可访问链接

**H5 样例体验版：** <http://atlas-arena.43.139.159.100.nip.io/>

- 状态：可直接打开，无需登录；使用样例家庭与 14 道样例菜谱。
- 不含任何真实家庭数据、个人照片、服务器密钥或模型密钥。
- 该地址是 **HTTP 样例体验入口**，不是支付宝正式小程序域名。

## 体验步骤

1. 打开链接，底部选择「点菜」。
2. 在「一句话配餐」输入，或点一条示例：
   - 今晚 4 个人，清淡一点，孩子不能吃辣也不能碰花生，冰箱里有番茄、鸡蛋和青菜，希望半小时左右能做好。
3. 点「让智能体配一桌」，等待千问模型调用业务工具；结果卡片会显示模型名、调用次数、菜单、搭配理由与提醒。
4. 点「确认菜单 →」，可在弹层中逐项调整份数；再点「确认菜单，生成采购清单 →」。
5. 在「采购」页点状态格切换「待购 / 家中已有 / 已购买」。

## 智能体与模型

- 模型：`qwen-plus`，通过 DashScope OpenAI 兼容接口真实调用；结果卡片显示 `qwen-plus · N 次调用`。
- 工具：`get_family_profile` / `search_recipes` / `get_recipe_detail` / `propose_menu` / `confirm_menu` / `build_shopping_list`。
- 硬约束：过敏/忌口在本地配餐引擎中排除；时间上限（如「半小时」）会过滤超时菜；菜谱库不含价格，模型不得编造金额。
- 公网演示保护：每个 IP 每分钟最多 3 次、每天最多 20 次；单次最多 6 次模型调用；每日 80,000、累计 200,000 tokens 预算；并发运行会被拒绝；额度不足时返回明确提示。

## 支付宝小程序状态

- 当前为 **待发布体验版**：完整支付宝小程序工程、源码和构建产物都在 `agent.zip` 的 `miniprogram/` 内。
- **未正式发布**：尚未使用参赛者支付宝账号上传、生成体验版二维码或提审，因此本文件不提供小程序码。
- 发布步骤：
  1. 在支付宝开放平台创建小程序，取得 AppID。
  2. 用支付宝开发者工具导入 `agent.zip` 解压后的 `miniprogram/`（根目录含 `mini.project.json`、`app.json`、`app.acss`）。
  3. 填入自己的 AppID；把 `source/.env` 中的 `TARO_APP_AGENT_API_URL` 改为已备案 HTTPS 域名。
  4. 在小程序后台配置服务器域名白名单（正式环境要求 HTTPS + 已备案域名）。
  5. 上传、生成体验版二维码、提审。
- 限制：当前公网演示是 HTTP nip.io 地址，不能直接作为已发布小程序的请求域名；H5 入口仅用于样例体验。

## 独立检测入口

- 入口：`agent.zip` 根目录 `agent.js`（Node.js 22，单文件打包，无外部运行依赖）。
- 版本：`node agent.js --version` → `1.0.0`。
- 运行：`node agent.js --prompt "..."`；结果写入 `/home/user/ws/output/result.json`（或 `OUTPUT_DIR`），日志写入 `AGENT_LOG_DIR/agent.log`。
- 环境变量：`DASHSCOPE_API_KEY`（必填）、`OPENAI_BASE_URL`、`AGENT_MODEL`（默认 `qwen-plus`）。
- 样例数据：`agent/data/demo-recipes.json`、`demo-profile.json`、`demo-request.json`。
- 已完成的运行验证：
  - Node.js 22.22.2 原生运行 + DashScope `qwen-plus`：8 次调用，17,404 tokens，退出码 0，菜单 5 项，采购清单 11 项，无兜底。
  - 公网演示 `/api/agent` + `qwen-plus`：6 次调用，12,676 tokens，23 秒，菜单 5 项。
- 官方 Docker 本地校验：当前开发机的 Docker 构建权限被拒绝，未执行容器隔离校验；`agent.zip`、`.env` 模板和官方命令已准备好，可在 Docker 环境按《Agent 本地验证指南》执行：
  ```bash
  docker compose run --rm agent node agent.js --version
  docker compose run --rm agent node agent.js --prompt "请执行一次完整的家庭配餐业务处理流程"
  ```
  这不影响正式评测环境：评测会注入 `DASHSCOPE_API_KEY` 与 `OPENAI_BASE_URL`，并只放行千问模型服务。
