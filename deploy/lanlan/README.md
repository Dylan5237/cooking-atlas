# 兰兰餐厅 V1.0 · Linux 独立体验环境部署脚本

面向 Ubuntu 普通用户（已有 `systemd --user` 与 linger）的离线安装/回滚工具。只操作 `$HOME/lanlan-v1` 与用户单元 `lanlan-v1.service`；不安装依赖、不调用 sudo、不改 tailnet/nginx/其他应用、不创建计划任务。

## 文件

- `lanlan-v1.sh`：安装、升级、回滚。
- `selftest.sh`：纯离线自测；在临时 HOME 中用桩命令模拟 `systemctl`/`sqlite3`/`curl`/`ss`，不启动真实服务、不访问网络。

## 调用方式

```bash
# 首次安装或升级（归档 SHA 与完整 40 位小写 git revision 由制品负责人提供）
bash deploy/lanlan/lanlan-v1.sh install <archive> <archive-sha256> <revision>

# 回退到已存在的 release（不修改数据库）
bash deploy/lanlan/lanlan-v1.sh rollback <revision>

# 离线自测（Git Bash / Ubuntu 均可）
bash deploy/lanlan/selftest.sh
```

## 负责人需预置的前提

- `$HOME/lanlan-v1/runtime/bin/node`：Node 24（`package.json` 要求 `>=24.11`），可执行。
- `$HOME/lanlan-v1/runtime.env`：仅由负责人提前准备。脚本只检查其存在且可读，不读取内容、不回显、不重写。建议 `chmod 600`。
- 目标机需有 `bash`、coreutils（`sha256sum`/`mv`/`ln`/`mktemp` 等）、`tar`、`sqlite3`、`curl`、`flock`、`ss` 与可用的 `systemctl --user`。
- 归档为相对根的压缩包，须包含：
  `apps/lanlan/{dist,server,contract.ts,package.json}`、`packages/{shared,meal-engine,shopping-engine}`、`node_modules`（生产依赖，含 `tsx`）、`.revision`。
- `apps/lanlan/server/start.ts` 由运行服务负责人提供，需读取 `runtime.env` 中的业务配置并支持 `LANLAN_HOST`/`LANLAN_PORT`/`LANLAN_DB`/`LANLAN_SECURE_COOKIE`。

## 目录、软链与单元

```text
$HOME/lanlan-v1/
  releases/<完整40位revision>/   # 每次安装独占，拒绝覆盖已有目录
  current -> releases/<revision> # 软链，先建临时链接再 mv -Tf 原子替换
  data/restaurant.sqlite         # 运行数据库；安装/回滚脚本不覆盖、不删除
  backups/restaurant-<UTC时间>-<sha前12位>-XXXXXX/restaurant.sqlite
  runtime/ runtime.env           # 负责人预置
$HOME/.config/systemd/user/lanlan-v1.service  # 尊重 XDG_CONFIG_HOME
```

单元内容由脚本固定生成（升级时不重写；若现有单元与预期不一致则拒绝接管）：

- `WorkingDirectory=$HOME/lanlan-v1/current/apps/lanlan`
- `EnvironmentFile=$HOME/lanlan-v1/runtime.env`
- `ExecStart=/usr/bin/env LANLAN_HOST=127.0.0.1 LANLAN_PORT=4318 LANLAN_DB=$HOME/lanlan-v1/data/restaurant.sqlite LANLAN_SECURE_COOKIE=true $HOME/lanlan-v1/runtime/bin/node --import tsx server/start.ts`
- `/usr/bin/env` 前缀保证绑定地址、端口、数据库路径、Secure Cookie 不受 `runtime.env` 同名项影响；其余配置仍只来自 `runtime.env`。

## 安装/升级的安全检查

1. 校验参数格式、归档 SHA-256、`.revision` 与参数一致；远程不执行 `npm install`。
2. 解包前检查 tar 条目：仅允许白名单路径、普通文件/目录/软链接；拒绝绝对路径、`../`、硬链接/设备/FIFO；解包到 `releases/.staging-*`，检查必需文件、`node_modules/tsx`、所有软链接解析后仍在本次 release 内、`index.html` 的本地入口脚本真实存在。
3. 目标 `releases/<revision>` 已存在则拒绝覆盖；任何前提缺失都在切换前退出。
4. 首次安装（无 `current`）：若已有同名用户单元/自启链接/活动服务或 4318 端口已被监听，直接拒绝。
5. 升级：要求 `current` 指向有效 release、用户单元与预期完全一致、现有服务活动。
6. 发布前若存在数据库：用 `sqlite3 "$DB" ".backup '<唯一路径>'"` 备份到独立不重名目录，并对备份执行 `PRAGMA quick_check;`，必须返回 `ok` 才继续。备份或 `quick_check` 失败即中止且不切换（已创建的备份目录保留供排查）。
7. 原子切换 `current`，重启/启动 `lanlan-v1.service`，最多轮询 15 秒校验：服务 active、`GET /health` 恰为 `{"ok":true}`、监听 4318 的地址仅为 `127.0.0.1:4318`、`GET /` 与本次 release 的 `dist/index.html` SHA-256 一致、入口脚本 URL 返回 200 且 SHA-256 与本地一致。
8. 失败回退：
   - 升级/回退失败：先原子恢复原 `current` 指针并重启原服务，校验原服务后返回非零；不覆盖/删除数据库。
   - 首次安装失败：停止并 disable 服务、移除本次生成的单元与 `current`、执行 `daemon-reload`；保留数据库与备份。
   - 本次新落位的 release 保留不删以便排查；如需重试同一 SHA，人工确认后删除对应 `releases/<sha>` 或换新 SHA。

## 回滚与协议兼容前提

`rollback <revision>` 仅切换到 `releases/<revision>` 并重启服务；不备份、不读写、不迁移、不删除数据库，也不回滚数据。失败时同样恢复回滚前的 `current` 与服务。

**协议兼容前提**：回滚前必须人工确认现有数据库/数据格式与目标版本的数据与接口协议兼容（例如旧版本能理解当前数据，或本次发布未做不兼容 schema/语义变更）。脚本无法判断业务协议兼容性；若已发生不兼容迁移，应先按数据恢复方案处理，而不是仅切回旧代码。

## 离线自测覆盖

`selftest.sh` 覆盖：正常首次安装（含数据库备份/quick_check/单元与不回显 `runtime.env`）、重复 release 拒绝、归档 SHA/revision/`.revision`/入口缺失、路径穿越/绝对路径/越界软链接、旧 Node、首次安装端口占用与既有单元拒绝、备份失败与 quick_check 失败不切换、健康/index 哈希/非回环绑定失败（首次撤销、升级回退、回退恢复）、重启失败回退、回退不改数据库等。

自测只验证脚本编排与离线判断；真实 Ubuntu 的 `systemd --user`、linger、`sqlite3` CLI、Node 24 运行时、`server/start.ts` 与静态产物未在本地真实拉起验证。
