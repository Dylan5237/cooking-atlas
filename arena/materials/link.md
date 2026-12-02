# 料理图鉴 · 家庭料理智能体

## 支付宝小程序体验

支付宝小程序已提供源码和构建产物，尚未关联参赛 AppID、配置支付宝请求域名或生成体验码。

取得参赛 AppID 和已在支付宝小程序后台配置的 HTTPS 请求域名后，解压 `agent.zip`，进入 `miniprogram/source/`，按该目录的 `README.md` 配置 `TARO_APP_AGENT_API_URL`，执行 `npm ci` 和 `npm run build:alipay`。用支付宝开发者工具导入生成的 `dist-alipay/`，关联 AppID 后上传体验版，生成体验码并设置评审访问权限。

## 浏览器备用演示

**HTTPS 样例入口** <https://printable-indicate-subsection-claire.trycloudflare.com/>

**HTTP 备用入口（直连网络）** <http://atlas-arena.43.139.159.100.nip.io/>

两个入口都无需登录，使用样例家庭与 14 道样例菜谱。HTTPS 入口使用 Cloudflare Quick Tunnel，可用于开发者工具联调。若入口失效，可用浏览器直连 HTTP 备用入口。支付宝请求域名须在小程序后台单独配置。

## 体验步骤

1. 打开链接，底部选择「点菜」。
2. 在「一句话配餐」输入，或点一条示例：
   - 今晚 4 个人，清淡一点，孩子不能吃辣也不能碰花生，冰箱里有番茄、鸡蛋和青菜，希望每道菜的烹饪时间不超过半小时。
3. 点「让智能体配一桌」，等待千问模型调用业务工具；结果卡片会显示模型名、调用次数、菜单、搭配理由与提醒。
4. 点「确认菜单 →」，可在弹层中逐项调整份数；再点「确认菜单，生成采购清单 →」。
5. 在「采购」页点状态格切换「待购 / 家中已有 / 已购买」。

## 智能体与模型

- 模型为 `qwen-plus`，通过 DashScope OpenAI 兼容接口调用，结果卡片显示模型名和调用次数。
- 工具：`get_family_profile` / `search_recipes` / `get_recipe_detail` / `propose_menu` / `confirm_menu` / `build_shopping_list`。
- 本地引擎按图鉴标注的食材和常见别名筛选菜单。遇到无法识别的过敏要求时，智能体会请用户澄清。时间条件按菜谱标注的烹饪时长逐道筛选，整桌完工时间取决于备料和做菜安排。采购金额以实际价格为准。
- 随包演示后端按 IP 限流，并在每次模型请求前预扣用量。成功且返回有效用量时按返回值结算，其余保留预扣。额度不足时返回提示。

## 独立检测入口

- `agent.zip` 根目录的 `agent.js` 可在 Node.js 22 运行，`node agent.js --version` 返回 `1.0.0`。
- 用 `node agent.js --prompt "..."` 运行。结果写入 `OUTPUT_DIR/result.json`（默认 `/home/user/ws/output/result.json`），日志写入 `AGENT_LOG_DIR/agent.log`。
- 运行需配置 `DASHSCOPE_API_KEY`，可选 `OPENAI_BASE_URL` 和 `AGENT_MODEL`。默认模型为 `qwen-plus`，样例数据在 `data/`。
- 2026-12-02，`bd9ca35` 版本在 Node.js 22 与 Squid 的本地适配环境中完成检测。工具调用与历史运行记录见作品说明。 [PR #9](https://github.com/Dylan5237/cooking-atlas/pull/9)
