# 兰兰餐厅 V1.0 的部署与维护

日常用法见[两人入店说明](../../apps/lanlan/README.md)。网页与 API 由同一个进程提供，餐厅数据、照片和登录信息保存在一份 SQLite 数据库中。备份时要把两人账号和照片一起保存。以下路径均以仓库根目录或服务器上的普通用户主目录为准。

## 已部署时先做什么

1. 用浏览器打开你们的 HTTPS 入口。首次开店在可信的管理电脑运行开店助手，码只会进入剪贴板。粘贴后清理剪贴板历史，避免分享屏幕。开过店后直接登录，第二个账号只用店内的一次性邀请。
2. 电脑关机不影响点餐、照片、日记、按规则配餐和文字整理。若使用电脑上的模型连接，在电脑重启、休眠或断网后重新运行 Connect。照片识别需要已启用的视觉模型。
3. 常用操作包括备份、升级和恢复演练。升级前先做一份可离线打开的备份，隔一段时间和积累一批新照片后也做一次。开店码不能找回个人口令，请用密码管理器保存自己的账号和口令。

## Windows 管理电脑

使用 Windows PowerShell 5.1、系统 OpenSSH、Python 3 和 Node.js 24。先确认 SSH 别名使用本人已有授权、主机的 Ed25519 密钥已核对、非交互方式可用。以下示例将 `my-host` 替换为你的别名。私钥、服务地址和账号信息放在仓库外。

```powershell
$remote = 'my-host'
$tool = '.\deploy\lanlan\kitchen.ps1'
& $tool -Action CopySetup -SshHost $remote
& $tool -Action Connect -SshHost $remote
& $tool -Action Status
# 只在准备断开外部模型连接时使用
# & $tool -Action Stop
```

[开店和 AI 助手](kitchen.ps1)只读取所需的单个远程配置项。CopySetup 适用于 16 位小写十六进制随机码。Connect 读取本机已配置的回环网关，在 127.0.0.1:44319 启动[限定用途的桥接进程](../../apps/lanlan/scripts/kitchen-ai.mjs)，经 SSH 反向转发至服务器同一回环端口。本机网关需监听 127.0.0.1:3425，支持 `auto/deepseek-flash`。不将网关密钥放到服务器或网页中。状态文件只记录进程和主机标识。Status 能确认本机进程，实际端到端可用性需在餐厅点一次授权整理并确认结果标明在线来源。密钥更换后先 Stop 再 Connect。公网代理只连接餐厅的 4318 端口。

## 完整备份与恢复

```powershell
$vault = '.\deploy\lanlan\vault.ps1'
$dir = Join-Path $env:LOCALAPPDATA 'CookingAtlas\Lanlan\Backups'
& $vault -Action Backup -SshHost $remote -Directory $dir
# 选定需要验证的那一份，使用 Backup 输出的真实路径
$source = Join-Path $dir '<备份文件名>.sqlite'
& $vault -Action Verify -Source $source
$trial = Join-Path $env:LOCALAPPDATA ('CookingAtlas\Lanlan\Restore-' + [guid]::NewGuid())
& $vault -Action RestoreCopy -Source $source -Directory $trial
```

- [备份助手](vault.ps1)用 SQLite 在线备份生成一致副本，通过 SSH 下载。在本地核对远端 SHA-256、数据库完整性、外键和必要字段后才生成最终文件。请成对保留 `.sqlite` 及其 `.sqlite.sha256`。备份含照片、口令散列和邀请码等私密内容，文件没有单独加密。放在受保护的本机账户或加密磁盘上，避免同步到公共目录。餐厅内 JSON 导出便于阅读，缺少照片文件和身份数据，不能用它还原整家店。
- Verify 和 RestoreCopy 均可断网运行。RestoreCopy 只在指定目录创建新文件，清除所有登录会话及未使用的邀请码，保留账号、菜品、历史、照片和操作去重记录。之后请重新登录，需要时由主厨重新生成邀请。
- 演练时，先用已构建的独立工作目录，将 `LANLAN_DB` 指向恢复副本，绑定 `127.0.0.1` 和独立端口，使用独立浏览器配置文件。关闭外部 AI，核对两人能登录、最近一餐和照片完整、旧会话失效。不要将恢复副本放在网页静态目录或真实服务库目录。演练完关闭进程，再清除临时环境变量。
- 真正切换数据库前，取得数据所有人确认并停止写入。保留服务原库及其同名 WAL、SHM 文件所在目录，另存一份可校验的备份。将已验过的副本通过安全通道传至同一文件系统下全新的私有数据目录，设置目录 0700、文件 0600。停服务后切换整个目录，确保新库旁没有旧的 WAL 和 SHM。启动后先验证登录、近期日记、实拍与业务写入。验收不通过就停服务，保留新目录并复原旧目录。此流程不自动执行。
- 服务每次启动前为存在的库创建独立备份，部署脚本升级前也会做快照。备份失败会阻止启动或升级，先检查磁盘。备份占用随照片增长，无自动定期异地备份或自动清理。每次升级前检查可用空间，至少预留解包空间、两份完整数据库和正常写入余量。确认有离机恢复件、回滚窗口结束后，再按保留策略处置旧快照。

## 构建离线包

下列命令在干净的提交上运行，要求 Git、tar、Python 3、Node 24.11+、npm 和独立临时目录。新建目录后再安装 Linux x64 glibc 生产依赖，避免混入 Windows 原生模块。示例适用于 Bash。

```bash
set -eu
npm ci --workspace @cooking-atlas/lanlan
npm --workspace @cooking-atlas/lanlan run typecheck
npm --workspace @cooking-atlas/lanlan test
work=$(mktemp -d)
mkdir "$work/deps"
git archive HEAD -- package.json package-lock.json 'apps/*/package.json' 'packages/*/package.json' > "$work/manifests.tar"
tar -xf "$work/manifests.tar" -C "$work/deps"
(
  cd "$work/deps"
  npm ci --os=linux --cpu=x64 --libc=glibc --omit=dev --workspace @cooking-atlas/lanlan --ignore-scripts --no-audit --no-fund
)
rev=$(git rev-parse HEAD)
file="$work/release-$rev.tar.gz"
python3 deploy/lanlan/pack.py --deps "$work/deps" --output "$file"
sha256sum "$file"
```

[打包脚本](pack.py)校验锁文件与本次提交、原生依赖平台和文件白名单，重新构建前端。归档只包含 `.revision`、应用静态资源、服务端及共用模块、契约、必要的工作区包和生产依赖。脚本拒绝覆盖同名文件。通过已核对主机身份的通道将归档和当前版本[安装脚本](lanlan-v1.sh)上传至服务器专用目录。保留可信端的完整提交号和摘要，用于安装时比对。

## 独立 Ubuntu 实例

使用支持 `systemd --user` 且已启用 linger 的普通用户，备齐 Bash、coreutils、tar、sqlite3、curl、flock、ss 和 openssl。为新实例准备 `$HOME/lanlan-v1` 私有目录和 `runtime/bin/node` 可执行文件。目标平台为 Ubuntu x64，验证用 Node 24.22.3。保留旧实例和已有入口，按新的服务目录独立部署。

首次创建运行配置可使用下列命令。首次安装前把 Node 放到下方检查的路径，确保归档和安装脚本放进 `incoming`。环境文件不入 Git，避免输出到终端、日志或聊天。只需餐厅内置规则时，省略 AI 相关行。

```bash
set -eu
umask 077
mkdir -p "$HOME/lanlan-v1/incoming" "$HOME/lanlan-v1/backups"
cd "$HOME/lanlan-v1"
test -x runtime/bin/node
test ! -e runtime.env
set -C
{
  printf 'LANLAN_SETUP_CODE=%s\n' "$(openssl rand -hex 8)"
  printf 'LANLAN_AI_KEY=%s\n' "$(openssl rand -hex 32)"
  printf '%s\n' LANLAN_AI_URL=http://127.0.0.1:44319/v1 LANLAN_AI_MODEL=auto/deepseek-flash LANLAN_VISION_MODEL=auto/deepseek-flash LANLAN_AI_TIMEOUT_MS=35000
  printf 'LANLAN_BACKUP_DIR=%s/lanlan-v1/backups\n' "$HOME"
} > runtime.env
chmod 600 runtime.env
```

桌面助手只支持所述回环网关。若直连其他兼容模型，务必使用独立的服务端密钥与可信 HTTPS 地址。对外服务必须配置随机开店码和持久化库。已设置开店码时只允许建立一家餐厅，第二人使用限时邀请加入。

```bash
cd "$HOME/lanlan-v1"
bash incoming/lanlan-v1.sh install "incoming/release-$rev.tar.gz" "$sha256" "$rev"
systemctl --user is-active lanlan-v1.service
systemctl --user is-enabled lanlan-v1.service
curl -fsS http://127.0.0.1:4318/health
curl -fsS http://127.0.0.1:4318/lanlan-api/config
ss -ltn 'sport = :4318'
df -h .
du -sh backups data releases
```

安装前在服务器终端把 `rev` 和 `sha256` 设为可信端保存的 40 位提交号和 64 位摘要。安装脚本只管理本实例及对应的用户单元。解包、校验清单、SQLite 备份和快速检查成功后，脚本才会把 `current` 原子切换到新目录并重启。应用只监听 127.0.0.1:4318，使用安全 Cookie，库固定在 `$HOME/lanlan-v1/data/restaurant.sqlite`。验证包括服务状态、监听地址、首页和入口脚本哈希。失败时尝试恢复原指针和原服务。未使用过的首次安装失败会撤销新建单元，不删除数据。

手机入口由单独授权的 HTTPS 代理提供，同源转发页面、静态资源和 `/lanlan-api/`。避免与不受信任的应用共用主机名。浏览器 Cookie 不按端口隔离，API 路径隔离只能减少误发。保持本应用专用的接口路径，先用未登录会话检查首页 200、配置需开店码、私人状态返回 401。公网可达意味着任何人都能看见登录页，不能泄露开店码或邀请码。出口服务、手机运营商和网络策略都可能影响打开速度。

## 回退版本与排查

在 `$HOME/lanlan-v1` 下执行 `bash incoming/lanlan-v1.sh rollback "$previous_revision"` 切回已安装的兼容提交。先检查数据库版本、字段语义、接口和 Cookie 路径。回退只切换代码和重启，启动时应用仍会备份。它不会把历史数据倒回过去。新旧版本不兼容时，停止切换并按上面的恢复流程核验。

| 症状 | 先核对 |
| --- | --- |
| 页面打不开 | 先检查回环健康接口，再检查 HTTPS 代理及手机网络。确认旧站未受影响。 |
| 登录不持久 | 检查手机是否在同一个浏览器、使用 HTTPS 且接受 Cookie。切换系统浏览器或添加桌面后可能需要重新登录。 |
| AI 降级 | 查看是否授权、模型是否配置、管理电脑的网关与 SSH 连接是否可用。普通操作仍可继续。 |
| 升级失败 | 查看 `systemctl --user status lanlan-v1.service` 和 `journalctl --user -u lanlan-v1.service -n 50`，先核对剩余空间和备份状态。不要把配置或日志全文发给第三方。 |

离线自测使用 `bash deploy/lanlan/selftest.sh`、`deploy/lanlan/kitchen-selftest.ps1` 和 `deploy/lanlan/vault-selftest.ps1`。这些脚本使用隔离目录或替身验证异常分支。实际环境和恢复演练另记在[交付记录](../../docs/lanlan/delivery.md)。
