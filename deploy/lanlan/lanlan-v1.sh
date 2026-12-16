#!/usr/bin/env bash
# 兰兰餐厅 V1.0 Linux 独立体验环境安装/回滚（Ubuntu 普通用户，systemd --user）
# 仅操作 $HOME/lanlan-v1 与 ~/.config/systemd/user/lanlan-v1.service；不改库内容、不联网。
set -euo pipefail
umask 077

SERVICE="lanlan-v1.service"
HOST="127.0.0.1"
PORT="4318"
ROOT="$HOME/lanlan-v1"
RELEASES="$ROOT/releases"
CURRENT="$ROOT/current"
DATA_DIR="$ROOT/data"
DB="$DATA_DIR/restaurant.sqlite"
BACKUP_DIR="$ROOT/backups"
RUNTIME_ENV="$ROOT/runtime.env"
NODE="$ROOT/runtime/bin/node"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT="$UNIT_DIR/$SERVICE"
# 默认最多等待 15 秒；离线自测可用 LANLAN_V1_HEALTH_TRIES=1 缩短失败路径。
HEALTH_TRIES="${LANLAN_V1_HEALTH_TRIES:-30}"
if [[ ! "$HEALTH_TRIES" =~ ^[1-9][0-9]*$ ]]; then
  HEALTH_TRIES=30
fi

STAGE=""
WORK=""
CURRENT_TARGET=""
CURRENT_REV=""
EXPECTED_INDEX_SHA=""
ENTRY_URLS=()
ENTRY_SHAS=()

usage() {
  cat <<'EOF'
用法:
  deploy/lanlan/lanlan-v1.sh install <archive> <archive-sha256> <revision>
  deploy/lanlan/lanlan-v1.sh rollback <revision>

revision 为完整 40 位小写十六进制 SHA；archive-sha256 为归档的 SHA-256。
EOF
}

die() {
  printf '[lanlan-v1] 错误: %s\n' "$*" >&2
  exit 1
}

log() {
  printf '[lanlan-v1] %s\n' "$*"
}

cleanup() {
  local rc=$?
  trap - EXIT
  if [ -n "$STAGE" ] && [ -d "$STAGE" ]; then
    rm -rf -- "$STAGE" || true
  fi
  if [ -n "$WORK" ] && [ -d "$WORK" ]; then
    rm -rf -- "$WORK" || true
  fi
  exit "$rc"
}
trap cleanup EXIT

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "缺少命令: $1"
}

unit_content() {
  cat <<EOF
# Managed by deploy/lanlan/lanlan-v1.sh. Do not edit manually.
[Unit]
Description=Lanlan Restaurant V1 (loopback only)
After=network.target

[Service]
Type=simple
UMask=0077
NoNewPrivileges=true
WorkingDirectory=$ROOT/current/apps/lanlan
EnvironmentFile=$RUNTIME_ENV
ExecStart=/usr/bin/env LANLAN_HOST=$HOST LANLAN_PORT=$PORT LANLAN_DB=$DB LANLAN_SECURE_COOKIE=true $NODE --import tsx server/start.ts
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
EOF
}

validate_common() {
  if [ "$(id -u)" -eq 0 ]; then
    die "请使用普通用户运行，禁止 root/sudo"
  fi
  [ -n "${HOME:-}" ] || die "HOME 未设置"
  [[ "$HOME" =~ ^/[A-Za-z0-9._/+@-]+$ ]] || die "HOME 含脚本不支持的字符: $HOME"

  local c
  for c in sha256sum curl systemctl flock grep sed awk tr find readlink ln mv chmod mktemp realpath ss; do
    require_cmd "$c"
  done
  [ -x /usr/bin/env ] || die "缺少 /usr/bin/env"

  [ -d "$ROOT" ] && [ ! -L "$ROOT" ] || die "缺少目录 $ROOT（应由负责人预置 runtime/ 与 runtime.env）"
  [ -w "$ROOT" ] || die "根目录不可写: $ROOT"
  [ -d "$ROOT/runtime" ] && [ ! -L "$ROOT/runtime" ] || die "缺少目录 $ROOT/runtime"
  [ -x "$NODE" ] && [ -f "$NODE" ] || die "缺少可执行 Node: $NODE"

  local node_ver node_minor
  node_ver=$("$NODE" -v 2>/dev/null) || die "无法执行 Node: $NODE"
  if [[ ! "$node_ver" =~ ^v24\.([0-9]+)\. ]]; then
    die "需要 Node 24 (>=24.11)，实际: $node_ver"
  fi
  node_minor="${BASH_REMATCH[1]}"
  if (( 10#$node_minor < 11 )); then
    die "需要 Node >=24.11，实际: $node_ver"
  fi

  # 只检查存在与可读，不读取、不回显、不重写 runtime.env。
  [ -f "$RUNTIME_ENV" ] && [ -r "$RUNTIME_ENV" ] || die "缺少可读的 $RUNTIME_ENV（由负责人预置）"
  systemctl --user show-environment >/dev/null 2>&1 || die "systemd --user 不可用"
}

ensure_dir_or_absent() {
  local p="$1" label="$2"
  if [ -L "$p" ]; then
    die "$label 不能是软链接: $p"
  fi
  if [ -e "$p" ] && [ ! -d "$p" ]; then
    die "$label 不是目录: $p"
  fi
}

check_root_layout() {
  ensure_dir_or_absent "$RELEASES" "releases"
  ensure_dir_or_absent "$DATA_DIR" "data"
  ensure_dir_or_absent "$BACKUP_DIR" "backups"
  if [ -e "$CURRENT" ] && [ ! -L "$CURRENT" ]; then
    die "current 存在但不是软链接: $CURRENT"
  fi
}

acquire_lock() {
  if ! { exec 9>"$ROOT/.deploy.lock"; } 2>/dev/null; then
    die "无法打开锁文件 $ROOT/.deploy.lock"
  fi
  flock -n 9 || die "已有安装/回滚进程正在运行"
}

init_work() {
  WORK=$(mktemp -d "${TMPDIR:-/tmp}/lanlan-v1.XXXXXX") || die "无法创建临时目录"
}

read_current_link() {
  [ -L "$CURRENT" ] || return 1
  CURRENT_TARGET=$(readlink "$CURRENT") || die "无法读取 current 软链"
  case "$CURRENT_TARGET" in
    releases/*) ;;
    *) die "current 指向异常（必须在 releases/ 下）: $CURRENT_TARGET" ;;
  esac
  CURRENT_REV="${CURRENT_TARGET#releases/}"
  [[ "$CURRENT_REV" =~ ^[0-9a-f]{40}$ ]] || die "current 指向的版本号无效: $CURRENT_TARGET"
  [ -d "$RELEASES/$CURRENT_REV" ] && [ ! -L "$RELEASES/$CURRENT_REV" ] || die "current 指向的 release 不存在: $CURRENT_TARGET"
  return 0
}

point_current() {
  local target="$1" tmp
  tmp="$ROOT/.current.$$.$RANDOM"
  if [ -e "$tmp" ] || [ -L "$tmp" ]; then
    return 1
  fi
  ln -s "$target" "$tmp" || return 1
  if ! mv -Tf "$tmp" "$CURRENT"; then
    rm -f -- "$tmp" || true
    return 1
  fi
  return 0
}

check_unit_matches() {
  [ -f "$UNIT" ] && [ ! -L "$UNIT" ] || die "缺少本工具生成的用户单元: $UNIT"
  if [ "$(cat "$UNIT")" != "$(unit_content)" ]; then
    die "现有用户单元与预期不一致，拒绝接管: $UNIT"
  fi
}

write_unit() {
  local tmp
  mkdir -p "$UNIT_DIR" || die "无法创建单元目录: $UNIT_DIR"
  tmp="$UNIT_DIR/.$SERVICE.$$"
  if [ -e "$tmp" ] || [ -L "$tmp" ]; then
    die "临时单元文件已存在: $tmp"
  fi
  if ! unit_content > "$tmp"; then
    rm -f -- "$tmp" || true
    die "写入用户单元失败"
  fi
  if ! chmod 0644 "$tmp" || ! mv -f -- "$tmp" "$UNIT"; then
    rm -f -- "$tmp" || true
    die "安装用户单元失败"
  fi
}

is_allowed_member() {
  local p="$1"
  if [[ "$p" == /* ]]; then
    return 1
  fi
  while [[ "$p" == ./* ]]; do
    p="${p#./}"
  done
  while [[ "$p" == */ && "$p" != "/" ]]; do
    p="${p%/}"
  done
  if [ -z "$p" ] || [ "$p" = "." ]; then
    return 0
  fi
  case "/$p/" in
    */../*|*/./*) return 1 ;;
  esac
  case "$p" in
    .revision|apps|apps/lanlan|packages|node_modules) return 0 ;;
    apps/lanlan/contract.ts|apps/lanlan/package.json|apps/lanlan/shared) return 0 ;;
    apps/lanlan/shared/foods.ts|apps/lanlan/shared/energy.ts|apps/lanlan/shared/mealConditions.ts) return 0 ;;
    apps/lanlan/dist|apps/lanlan/dist/*|apps/lanlan/server|apps/lanlan/server/*) return 0 ;;
    packages/shared|packages/shared/*|packages/meal-engine|packages/meal-engine/*|packages/shopping-engine|packages/shopping-engine/*) return 0 ;;
    node_modules/*) return 0 ;;
  esac
  return 1
}

validate_archive_list() {
  local archive="$1" verbose names line name
  verbose=$(tar -tvf "$archive") || die "无法读取归档: $archive"
  [ -n "$verbose" ] || die "归档为空: $archive"
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    case "${line:0:1}" in
      -|d|l) ;;
      *) die "归档包含不支持的文件类型(仅允许普通文件/目录/软链接): ${line:0:1}" ;;
    esac
  done <<< "$verbose"

  names=$(tar -tf "$archive") || die "无法列出归档: $archive"
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    is_allowed_member "$name" || die "归档包含不允许的路径: $name"
  done <<< "$names"
}

validate_release_tree() {
  local dir="$1" rev="$2" p got dir_real rp rel
  [ -d "$dir" ] && [ ! -L "$dir" ] || die "release 目录无效: $dir"
  [ -d "$dir/apps/lanlan" ] && [ ! -L "$dir/apps/lanlan" ] || die "release 缺少 apps/lanlan"
  [ -d "$dir/apps/lanlan/dist" ] && [ ! -L "$dir/apps/lanlan/dist" ] || die "release 缺少 apps/lanlan/dist"
  [ -f "$dir/apps/lanlan/dist/index.html" ] && [ ! -L "$dir/apps/lanlan/dist/index.html" ] || die "release 缺少 dist/index.html"
  [ -d "$dir/apps/lanlan/server" ] && [ ! -L "$dir/apps/lanlan/server" ] || die "release 缺少 apps/lanlan/server"
  [ -f "$dir/apps/lanlan/server/start.ts" ] && [ ! -L "$dir/apps/lanlan/server/start.ts" ] || die "release 缺少 server/start.ts"
  [ -f "$dir/apps/lanlan/contract.ts" ] && [ ! -L "$dir/apps/lanlan/contract.ts" ] || die "release 缺少 contract.ts"
  [ -f "$dir/apps/lanlan/package.json" ] && [ ! -L "$dir/apps/lanlan/package.json" ] || die "release 缺少 package.json"

  for p in packages/shared packages/meal-engine packages/shopping-engine; do
    [ -d "$dir/$p" ] && [ ! -L "$dir/$p" ] || die "release 缺少目录 $p"
  done
  [ -d "$dir/node_modules" ] && [ ! -L "$dir/node_modules" ] || die "release 缺少 node_modules"
  [ -f "$dir/node_modules/tsx/package.json" ] || die "release 缺少 node_modules/tsx"

  [ -f "$dir/.revision" ] && [ ! -L "$dir/.revision" ] || die "release 缺少 .revision"
  got=$(cat "$dir/.revision") || die "无法读取 .revision"
  [ "$got" = "$rev" ] || die ".revision 与预期不一致: 实际 '$got'，预期 '$rev'"

  dir_real=$(realpath -e "$dir" 2>/dev/null) || die "无法解析 release 路径: $dir"
  while IFS= read -r -d '' p; do
    if ! rp=$(realpath -e -- "$p" 2>/dev/null); then
      die "归档包含失效软链接: ${p#$dir/}"
    fi
    case "$rp" in
      "$dir_real"/*) ;;
      *) die "归档软链接指向 release 外: ${p#$dir/}" ;;
    esac
  done < <(find "$dir" -type l -print0)
}

load_release_checks() {
  local release="$1" dist index src relpath path rp sha dist_real
  dist="$release/apps/lanlan/dist"
  index="$dist/index.html"
  [ -f "$index" ] && [ ! -L "$index" ] || die "release 缺少静态 index.html: $release"

  EXPECTED_INDEX_SHA=$(sha256sum "$index" | awk '{print $1}')
  ENTRY_URLS=()
  ENTRY_SHAS=()

  local -a srcs=()
  mapfile -t srcs < <(grep -oE '<script[^>]*[[:space:]]src="[^"]+"' "$index" | sed -E 's/.*[[:space:]]src="([^"]+)"/\1/')
  [ "${#srcs[@]}" -gt 0 ] || die "index.html 未找到入口脚本: $release"

  dist_real=$(realpath -e "$dist" 2>/dev/null) || die "无法解析 dist 路径: $dist"
  for src in "${srcs[@]}"; do
    src="${src%%[?#]*}"
    if [[ "$src" =~ ^[A-Za-z][A-Za-z0-9+.-]*: ]] || [[ "$src" == //* ]]; then
      die "入口脚本不支持外部 URL: $src"
    fi
    case "$src" in
      *[[:space:]]*) die "入口脚本路径含空白: $src" ;;
    esac
    relpath="$src"
    while [[ "$relpath" == /* ]]; do
      relpath="${relpath#/}"
    done
    while [[ "$relpath" == ./* ]]; do
      relpath="${relpath#./}"
    done
    [ -n "$relpath" ] || die "入口脚本路径为空: $src"
    case "/$relpath/" in
      */../*|*/./*) die "入口脚本路径非法: $src" ;;
    esac
    path="$dist/$relpath"
    [ -f "$path" ] || die "入口脚本文件不存在: $relpath"
    rp=$(realpath -e -- "$path" 2>/dev/null) || die "无法解析入口脚本: $relpath"
    case "$rp" in
      "$dist_real"/*) ;;
      *) die "入口脚本指向 dist 外: $relpath" ;;
    esac
    sha=$(sha256sum "$path" | awk '{print $1}')
    ENTRY_URLS+=("/$relpath")
    ENTRY_SHAS+=("$sha")
  done
}

backup_database_if_present() {
  local rev="$1"
  if [ ! -e "$DB" ] && [ ! -L "$DB" ]; then
    log "未发现现有数据库，跳过备份"
    return 0
  fi
  [ -f "$DB" ] && [ ! -L "$DB" ] && [ -r "$DB" ] || die "数据库路径不是可读普通文件: $DB"
  ensure_dir_or_absent "$BACKUP_DIR" "备份目录"
  mkdir -p "$BACKUP_DIR" || die "无法创建备份目录: $BACKUP_DIR"

  local stamp bdir backup qc
  stamp=$(date -u +%Y%m%dT%H%M%SZ) || die "无法生成备份时间戳"
  bdir=$(mktemp -d "$BACKUP_DIR/restaurant-${stamp}-${rev:0:12}-XXXXXX") || die "无法创建唯一备份路径"
  backup="$bdir/restaurant.sqlite"
  log "发布前备份数据库 -> $backup"
  sqlite3 "$DB" ".backup '$backup'" || die "sqlite3 .backup 失败，未切换"
  qc=$(sqlite3 "$backup" "PRAGMA quick_check;") || die "数据库备份 quick_check 执行失败，未切换"
  [ "$qc" = "ok" ] || die "数据库备份 quick_check 未通过，未切换"
  log "数据库备份 quick_check 通过"
}

http_get_200() {
  local url="$1" out="$2" code
  code=$(curl -sS --max-time 2 -o "$out" -w '%{http_code}' "$url" 2>/dev/null) || return 1
  [ "$code" = "200" ]
}

listeners_loopback_only() {
  local lines addrs
  lines=$(ss -H -ltn 2>/dev/null) || return 1
  addrs=$(printf '%s\n' "$lines" | awk '$4 ~ /:4318$/ {print $4}')
  [ -n "$addrs" ] || return 1
  if printf '%s\n' "$addrs" | grep -qv '^127\.0\.0\.1:4318$'; then
    return 1
  fi
  return 0
}

verify_served() {
  local attempt ok j
  mkdir -p "$WORK/http" || return 1
  for ((attempt = 1; attempt <= HEALTH_TRIES; attempt++)); do
    if systemctl --user is-active --quiet "$SERVICE" 2>/dev/null \
      && http_get_200 "http://$HOST:$PORT/health" "$WORK/http/health" \
      && [ "$(tr -d '[:space:]' < "$WORK/http/health")" = '{"ok":true}' ] \
      && listeners_loopback_only \
      && http_get_200 "http://$HOST:$PORT/" "$WORK/http/index" \
      && [ "$(sha256sum "$WORK/http/index" | awk '{print $1}')" = "$EXPECTED_INDEX_SHA" ]; then
      ok=1
      for j in "${!ENTRY_URLS[@]}"; do
        if ! http_get_200 "http://$HOST:$PORT${ENTRY_URLS[$j]}" "$WORK/http/entry"; then
          ok=0
          break
        fi
        if [ "$(sha256sum "$WORK/http/entry" | awk '{print $1}')" != "${ENTRY_SHAS[$j]}" ]; then
          ok=0
          break
        fi
      done
      if [ "$ok" = "1" ]; then
        return 0
      fi
    fi
    sleep 0.5
  done
  return 1
}

undo_first_install() {
  local rev="$1" t
  log "首次安装失败，撤销服务、用户单元与 current"
  systemctl --user stop "$SERVICE" >/dev/null 2>&1 || true
  systemctl --user disable "$SERVICE" >/dev/null 2>&1 || true
  if [ -e "$UNIT" ] || [ -L "$UNIT" ]; then
    rm -f -- "$UNIT" || true
    systemctl --user daemon-reload >/dev/null 2>&1 || true
  fi
  if [ -L "$CURRENT" ]; then
    t=$(readlink "$CURRENT" 2>/dev/null || true)
    if [ "$t" = "releases/$rev" ]; then
      rm -f -- "$CURRENT" || true
    fi
  fi
}

restore_old() {
  local old_target="$1" old_rev="$2" old_dir
  old_dir="$RELEASES/$old_rev"
  log "恢复原指针 releases/$old_rev 并重启原服务"
  if ! point_current "$old_target"; then
    log "严重: 无法恢复 current 软链到 $old_target"
    return 1
  fi
  if ! systemctl --user restart "$SERVICE"; then
    log "严重: 原服务重启失败，请人工检查"
    return 1
  fi
  if ( validate_release_tree "$old_dir" "$old_rev" \
      && load_release_checks "$old_dir" \
      && verify_served ); then
    log "已恢复原指针并验证原服务: $old_rev"
  else
    log "警告: 原指针已恢复，但原服务健康/静态校验未通过"
    return 1
  fi
  return 0
}

install_unit_and_start() {
  local rev="$1"
  write_unit
  if ! systemctl --user daemon-reload; then
    undo_first_install "$rev"
    die "systemctl --user daemon-reload 失败，已撤销首次安装"
  fi
  if ! systemctl --user enable "$SERVICE"; then
    undo_first_install "$rev"
    die "systemctl --user enable 失败，已撤销首次安装"
  fi
  if ! point_current "releases/$rev"; then
    undo_first_install "$rev"
    die "切换 current 软链失败，已撤销首次安装"
  fi
  if ! systemctl --user start "$SERVICE"; then
    undo_first_install "$rev"
    die "服务启动失败，已撤销首次安装"
  fi
  if ! verify_served; then
    undo_first_install "$rev"
    die "健康/静态校验失败，已撤销首次安装"
  fi
  log "首次安装成功: $rev"
}

upgrade_service() {
  local rev="$1" old_target="$2" old_rev="$3"
  if ! point_current "releases/$rev"; then
    die "切换 current 软链失败，原服务未动"
  fi
  if ! systemctl --user restart "$SERVICE"; then
    if restore_old "$old_target" "$old_rev"; then
      die "服务重启失败，已恢复原版本 $old_rev"
    fi
    die "服务重启失败，恢复原版本失败，请立即人工检查"
  fi
  if ! verify_served; then
    if restore_old "$old_target" "$old_rev"; then
      die "健康/静态校验失败，已恢复原版本 $old_rev"
    fi
    die "健康/静态校验失败，恢复原版本失败，请立即人工检查"
  fi
  log "发布成功: $old_rev -> $rev"
}

cmd_install() {
  if [ "$#" -ne 3 ]; then
    usage >&2
    exit 2
  fi
  local archive="$1" expected_sha="$2" revision="$3"
  local actual_sha first=0 old_target="" old_rev=""
  local lines addrs

  validate_common
  init_work
  for c in tar sqlite3 date; do require_cmd "$c"; done

  [[ "$expected_sha" =~ ^[0-9a-fA-F]{64}$ ]] || die "archive-sha256 应为 64 位十六进制"
  expected_sha="${expected_sha,,}"
  [[ "$revision" =~ ^[0-9a-f]{40}$ ]] || die "revision 应为完整 40 位小写十六进制 SHA"

  [ -f "$archive" ] && [ -r "$archive" ] || die "归档不存在或不可读: $archive"
  actual_sha=$(sha256sum "$archive" | awk '{print $1}') || die "无法计算归档 sha256"
  [ "$actual_sha" = "$expected_sha" ] || die "归档 sha256 不匹配: 实际 $actual_sha"
  log "归档 sha256 校验通过: $expected_sha"

  validate_archive_list "$archive"
  acquire_lock
  check_root_layout

  if [ -L "$CURRENT" ]; then
    read_current_link || die "无法读取 current"
    old_target="$CURRENT_TARGET"
    old_rev="$CURRENT_REV"
    check_unit_matches
    systemctl --user is-active --quiet "$SERVICE" || die "现有 $SERVICE 未运行，拒绝切换"
  elif [ -e "$CURRENT" ]; then
    die "current 存在但不是软链接: $CURRENT"
  else
    first=1
    if [ -e "$UNIT" ] || [ -L "$UNIT" ]; then
      die "已存在用户单元 $UNIT，拒绝首次安装覆盖"
    fi
    if [ -e "$UNIT_DIR/default.target.wants/$SERVICE" ] || [ -L "$UNIT_DIR/default.target.wants/$SERVICE" ]; then
      die "已存在 $SERVICE 的自启链接，拒绝首次安装覆盖"
    fi
    if systemctl --user is-active --quiet "$SERVICE" 2>/dev/null; then
      die "已存在活动中的 $SERVICE，拒绝首次安装"
    fi
    lines=$(ss -H -ltn 2>/dev/null) || die "无法检查端口占用"
    addrs=$(printf '%s\n' "$lines" | awk '$4 ~ /:4318$/ {print $4}')
    if [ -n "$addrs" ]; then
      die "端口 4318 已被占用($addrs)，拒绝首次安装"
    fi
  fi

  if [ -e "$RELEASES/$revision" ] || [ -L "$RELEASES/$revision" ]; then
    die "release 已存在，拒绝覆盖: releases/$revision"
  fi
  mkdir -p "$RELEASES" || die "无法创建 releases 目录"
  STAGE=$(mktemp -d "$RELEASES/.staging-${revision:0:12}-XXXXXX") || die "无法创建 release 暂存目录"

  tar -xf "$archive" -C "$STAGE" --no-same-owner --no-same-permissions || die "归档解包失败"
  validate_release_tree "$STAGE" "$revision"
  # 仅要求新安装包带齐当前共用模块，保留对较早版本的回退能力。
  local module
  for module in foods energy mealConditions; do
    [ -s "$STAGE/apps/lanlan/shared/$module.ts" ] && [ ! -L "$STAGE/apps/lanlan/shared/$module.ts" ] ||
      die "新版本缺少 shared/$module.ts"
  done
  load_release_checks "$STAGE"

  backup_database_if_present "$revision"
  mkdir -p "$DATA_DIR" || die "无法创建数据目录: $DATA_DIR"

  if [ -e "$RELEASES/$revision" ] || [ -L "$RELEASES/$revision" ]; then
    die "release 已存在，拒绝覆盖: releases/$revision"
  fi
  mv -T "$STAGE" "$RELEASES/$revision" || die "release 落位失败"
  STAGE=""
  log "已落位 release: releases/$revision"

  if [ "$first" = "1" ]; then
    install_unit_and_start "$revision"
  else
    upgrade_service "$revision" "$old_target" "$old_rev"
  fi
}

cmd_rollback() {
  if [ "$#" -ne 1 ]; then
    usage >&2
    exit 2
  fi
  local revision="$1" old_target old_rev release

  validate_common
  init_work
  [[ "$revision" =~ ^[0-9a-f]{40}$ ]] || die "revision 应为完整 40 位小写十六进制 SHA"

  acquire_lock
  check_root_layout
  [ -L "$CURRENT" ] || die "current 不存在，无法回退"
  read_current_link || die "无法读取 current"
  old_target="$CURRENT_TARGET"
  old_rev="$CURRENT_REV"
  check_unit_matches
  systemctl --user is-active --quiet "$SERVICE" || die "现有 $SERVICE 未运行，拒绝切换"

  release="$RELEASES/$revision"
  [ -d "$release" ] && [ ! -L "$release" ] || die "指定 release 不存在: releases/$revision"
  if [ "$revision" = "$old_rev" ]; then
    log "当前已是 $revision，无需回退"
    return 0
  fi
  validate_release_tree "$release" "$revision"
  load_release_checks "$release"

  log "回退提示：不修改数据库；须确认现有数据库与目标版本数据/接口协议兼容"
  if ! point_current "releases/$revision"; then
    die "切换 current 软链失败，原服务未动"
  fi
  if ! systemctl --user restart "$SERVICE"; then
    if restore_old "$old_target" "$old_rev"; then
      die "服务重启失败，已恢复原版本 $old_rev"
    fi
    die "服务重启失败，恢复原版本失败，请立即人工检查"
  fi
  if ! verify_served; then
    if restore_old "$old_target" "$old_rev"; then
      die "健康/静态校验失败，已恢复原版本 $old_rev"
    fi
    die "健康/静态校验失败，恢复原版本失败，请立即人工检查"
  fi
  log "回退成功: $old_rev -> $revision"
}

main() {
  local cmd="${1:-}"
  case "$cmd" in
    install)
      shift
      cmd_install "$@"
      ;;
    rollback)
      shift
      cmd_rollback "$@"
      ;;
    -h|--help)
      usage
      ;;
    "")
      usage >&2
      exit 2
      ;;
    *)
      usage >&2
      die "未知子命令: $cmd"
      ;;
  esac
}

main "$@"
