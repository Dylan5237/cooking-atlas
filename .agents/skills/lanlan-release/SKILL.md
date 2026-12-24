---
name: lanlan-release
description: 在 cooking-atlas 工作区打包兰兰餐厅 Ubuntu x64 离线发布包、排查包体膨胀、部署或回滚体验服、核验 HTTPS 与静态资源时使用。仅打包时不切换服务。
---

# 兰兰餐厅发布

从仓库根目录执行。先读 deploy/lanlan/README.md 与当前版本的 pack.py、lanlan-v1.sh。区分本地打包、部署、推送 GitHub 和清理请求。仅执行已授权部分。主机别名和 HTTPS 入口取自本次交付环境，不写入仓库。禁止打印 runtime.env、数据库内容、开店码和 Cookie。

## 构建和打包

1. 检查 git status -sb、git diff --check 与 git rev-parse HEAD。只打包已提交的干净源码，保护无关改动。使用 Node 24.11+、npm、Python 3.11+、Git。全新构建目录先执行 npm ci --workspace @cooking-atlas/lanlan，已有完整依赖时跳过。不要在共享检出中用 npm ci 清空依赖。
2. 依次执行以下 PowerShell 命令，任一步退出非零即停止。$work 是本次独立、已存在的临时目录。打包会重建 apps/lanlan/dist。

~~~powershell
npm --workspace @cooking-atlas/lanlan run typecheck
if ($LASTEXITCODE) { throw 'typecheck' }
npm --workspace @cooking-atlas/lanlan test
if ($LASTEXITCODE) { throw 'test' }
$rev = git rev-parse HEAD
$file = Join-Path $work "release-$rev.tar.gz"
python deploy/lanlan/pack.py --output $file
if ($LASTEXITCODE) { throw 'pack' }
$sha = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
~~~

3. 对照输出中的 revision、sha256、size、members。脚本从 Git 原始字节准备清单并隔离安装 Linux x64 glibc 生产依赖，避免 PowerShell 重编码或 Windows 原生模块混入。可复用同提交、同平台、已验证的 --deps 目录。不得直接复制主仓 node_modules。React、Ionic、Motion 由 Vite 编译，服务端保留 tsx、sharp、libvips、esbuild 和工作区引擎。异常变大时按归档成员大小核查依赖分类，禁止在发布目录手删包。
4. 改动依赖时，在 Linux 私有临时目录校验摘要、解包，从 apps/lanlan 用独立 Node 24 和 LANLAN_DB=:memory:、LANLAN_HOST=127.0.0.1、空闲 LANLAN_PORT 执行 node --import tsx server/start.ts。验证 /health、/ 和匿名 /lanlan-api/state，结束本次进程并清理临时副本。不要加载线上环境文件。

## 经授权发布

- SSH/SCP 使用 BatchMode=yes 和 StrictHostKeyChecking=yes。先查 df -h /、readlink ~/lanlan-v1/current、systemctl --user is-active lanlan-v1.service 和回环健康状态。记录 previous_revision，确认有空间同时容纳归档、解包、数据库备份和回滚版。首次安装按部署文档初始化。
- 上传归档与同提交 LF 安装脚本至专用 incoming，防止覆盖其他发布。核对两者 SHA-256，确认 current 未变化。登录后在 ~/lanlan-v1 执行下列 Bash 命令，rev 和 sha256 使用可信构建端记录。不要手切软链或跳过备份。

~~~bash
bash incoming/lanlan-v1.sh install "$PWD/incoming/release-$rev.tar.gz" "$sha256" "$rev"
~~~

- 核对备份 quick_check、current 指向、用户服务 active、回环 /health。通过 HTTPS 检查首页和带哈希的入口 JS/CSS 与 dist 解压后摘要一致、/sw.js 返回 200 和 no-cache、匿名 /lanlan-api/state 返回 401。不要把 HTTP 核验写成微信真机验收。
- 失败先查 current 是否自动恢复。获准回滚且数据兼容时用 bash incoming/lanlan-v1.sh rollback "$previous_revision" 并重复核验。回滚代码不回滚数据库。恢复演练只用 vault.ps1 RestoreCopy。
- 汇报提交、归档摘要和大小、部署与回读结果、回滚基线。清理本次临时件。历史清理须另有授权，保留现役、回滚版、数据库、备份、运行环境及其他项目数据。
