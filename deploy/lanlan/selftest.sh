#!/usr/bin/env bash
# 离线自测：用临时 HOME 与桩命令验证 deploy/lanlan/lanlan-v1.sh
# 不启动真实服务、不访问网络、不读写真实 $HOME/lanlan-v1 或 systemd。
set -euo pipefail
umask 022

case "$(uname -s)" in
  MINGW*|MSYS*) export MSYS=winsymlinks:nativestrict ;;
esac

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$HERE/lanlan-v1.sh"
BASE_PATH="$PATH"
unset XDG_CONFIG_HOME || true
unset MOCK_NODE_OLD || true
export LANLAN_V1_HEALTH_TRIES=1

TESTROOT=$(mktemp -d "${TMPDIR:-/tmp}/lanlan-v1-selftest.XXXXXX")
MOCKBIN="$TESTROOT/mockbin"
mkdir -p "$MOCKBIN"
cleanup() {
  local rc=$?
  trap - EXIT
  rm -rf -- "$TESTROOT" || true
  exit "$rc"
}
trap cleanup EXIT

PASS=0
FAIL=0
OUT_NO=0
LOG=""

ok() { PASS=$((PASS + 1)); printf 'ok - %s\n' "$1"; }
not_ok() { FAIL=$((FAIL + 1)); printf 'FAIL - %s\n' "$1"; }
assert_eq() {
  local desc="$1" exp="$2" got="$3"
  if [ "$exp" = "$got" ]; then ok "$desc"; else not_ok "$desc (expected '$exp', got '$got')"; fi
}
assert_file() {
  if [ -f "$2" ] && [ ! -L "$2" ]; then ok "$1"; else not_ok "$1 (missing $2)"; fi
}
assert_missing() {
  if [ ! -e "$2" ] && [ ! -L "$2" ]; then ok "$1"; else not_ok "$1 (exists $2)"; fi
}
assert_link() {
  if [ -L "$2" ] && [ "$(readlink "$2")" = "$3" ]; then ok "$1"; else not_ok "$1 (link $2 -> '$(readlink "$2" 2>/dev/null || true)', want '$3')"; fi
}
assert_contains() {
  if grep -Fq -- "$2" "$3"; then ok "$1"; else not_ok "$1 (missing '$2')"; fi
}
assert_not_contains() {
  if grep -Fq -- "$2" "$3"; then not_ok "$1 (found '$2')"; else ok "$1"; fi
}

run_script() {
  local expect="$1" desc="$2"
  shift 2
  OUT_NO=$((OUT_NO + 1))
  LOG="$TESTROOT/out.$OUT_NO.log"
  local rc=0
  if "$@" >"$LOG" 2>&1; then rc=0; else rc=$?; fi
  if [ "$expect" = "ok" ]; then
    if [ "$rc" -eq 0 ]; then
      ok "$desc"
    else
      not_ok "$desc (rc=$rc)"
      sed 's/^/    /' "$LOG" || true
    fi
  else
    if [ "$rc" -ne 0 ]; then
      ok "$desc"
    else
      not_ok "$desc (expected non-zero, rc=0)"
      sed 's/^/    /' "$LOG" || true
    fi
  fi
}

cat > "$MOCKBIN/flock" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat > "$MOCKBIN/sleep" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat > "$MOCKBIN/systemctl" <<'EOF'
#!/usr/bin/env bash
set -u
STATE="$HOME/.mock"
[ "${1:-}" = "--user" ] && shift
cmd="${1:-}"
shift || true
case "$cmd" in
  show-environment) exit 0 ;;
  is-active)
    [ -f "$STATE/active" ] && exit 0 || exit 3
    ;;
  is-enabled)
    [ -f "$STATE/enabled" ] && exit 0 || exit 1
    ;;
  daemon-reload) exit 0 ;;
  enable) mkdir -p "$STATE"; : > "$STATE/enabled"; exit 0 ;;
  disable) rm -f "$STATE/enabled" "$STATE/active"; exit 0 ;;
  start|restart)
    if [ "$cmd" = "restart" ] && [ -f "$STATE/restart-fail-once" ]; then
      rm -f "$STATE/restart-fail-once"
      exit 1
    fi
    if [ "$cmd" = "start" ] && [ -f "$STATE/start-fail" ]; then
      exit 1
    fi
    target=$(readlink "$HOME/lanlan-v1/current" 2>/dev/null || true)
    [ -n "$target" ] || exit 1
    mkdir -p "$STATE"
    printf '%s' "${target#releases/}" > "$STATE/active"
    printf '%s' "$target" > "$STATE/active_target"
    exit 0
    ;;
  stop) rm -f "$STATE/active"; exit 0 ;;
  *) exit 0 ;;
esac
EOF
cat > "$MOCKBIN/ss" <<'EOF'
#!/usr/bin/env bash
STATE="$HOME/.mock"
if [ -f "$STATE/active" ]; then
  if [ -f "$STATE/bind-all" ]; then
    echo "LISTEN 0 128 0.0.0.0:4318 0.0.0.0:*"
  else
    echo "LISTEN 0 128 127.0.0.1:4318 0.0.0.0:*"
  fi
fi
if [ -f "$STATE/extra-listener" ]; then
  cat "$STATE/extra-listener"
fi
exit 0
EOF
cat > "$MOCKBIN/curl" <<'EOF'
#!/usr/bin/env bash
set -u
out=""
url=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="${2:-}"; shift 2 ;;
    --max-time) shift 2 ;;
    -w) shift 2 ;;
    -sS|-fS|-fsS|-s) shift ;;
    http://*) url="$1"; shift ;;
    *) shift ;;
  esac
done
STATE="$HOME/.mock"
[ -f "$STATE/active" ] || exit 7
active_rev=$(cat "$STATE/active")
target=$(readlink "$HOME/lanlan-v1/current" 2>/dev/null || true)
[ -n "$target" ] || target="releases/$active_rev"
path="${url#http://127.0.0.1:4318}"
if [ "$path" = "/health" ]; then
  if [ -f "$STATE/health-fail-rev" ] && [ "$(cat "$STATE/health-fail-rev")" = "$active_rev" ]; then
    printf '{"error":"down"}' > "$out"
    printf '500'
    exit 0
  fi
  printf '{"ok":true}' > "$out"
  printf '200'
  exit 0
fi
dist="$HOME/lanlan-v1/$target/apps/lanlan/dist"
if [ "$path" = "/" ] || [ "$path" = "/index.html" ]; then
  [ -f "$dist/index.html" ] || { printf '404'; exit 0; }
  if [ -f "$STATE/index-mismatch-rev" ] && [ "$(cat "$STATE/index-mismatch-rev")" = "$active_rev" ]; then
    { cat "$dist/index.html"; printf '<!--mutated-->'; } > "$out"
    printf '200'
    exit 0
  fi
  cp "$dist/index.html" "$out"
  printf '200'
  exit 0
fi
rel="${path#/}"
f="$dist/$rel"
if [ -f "$f" ]; then
  cp "$f" "$out"
  printf '200'
else
  : > "$out"
  printf '404'
fi
exit 0
EOF
cat > "$MOCKBIN/sqlite3" <<'EOF'
#!/usr/bin/env bash
set -u
STATE="$HOME/.mock"
[ "$#" -eq 2 ] || exit 2
db="$1"
sql="$2"
case "$sql" in
  ".backup "*)
    [ -f "$STATE/backup-fail" ] && exit 1
    [ -f "$db" ] || exit 1
    target="${sql#.backup }"
    target="${target#\'}"
    target="${target%\'}"
    cp "$db" "$target" || exit 1
    exit 0
    ;;
  "PRAGMA quick_check;")
    if [ -f "$STATE/quickcheck-fail" ]; then
      echo "*** in database main ***"
      exit 0
    fi
    [ -f "$db" ] || exit 1
    echo ok
    exit 0
    ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$MOCKBIN/flock" "$MOCKBIN/sleep" "$MOCKBIN/systemctl" "$MOCKBIN/ss" "$MOCKBIN/curl" "$MOCKBIN/sqlite3"

REV1=$(printf 'a%.0s' {1..40})
REV2=$(printf 'b%.0s' {1..40})
REV3=$(printf 'c%.0s' {1..40})
SECRET_LINE="LANLAN_SETUP_CODE=SELFTEST_SECRET_VALUE"
DB_TEXT="fake-sqlite-before\n"

new_case() {
  local base="$TESTROOT/case-$1"
  mkdir -p "$base/home/lanlan-v1/runtime/bin" "$base/home/lanlan-v1/data" "$base/home/.mock" "$base/tmp"
  export HOME="$base/home"
  export TMPDIR="$base/tmp"
  export XDG_CONFIG_HOME="$HOME/.config"
  export PATH="$MOCKBIN:$BASE_PATH"
  unset MOCK_NODE_OLD || true
  cat > "$HOME/lanlan-v1/runtime/bin/node" <<'NODE'
#!/usr/bin/env bash
if [ "${MOCK_NODE_OLD:-}" = "1" ]; then
  echo v22.1.0
else
  echo v24.11.1
fi
NODE
  chmod +x "$HOME/lanlan-v1/runtime/bin/node"
  printf '%s\n' "$SECRET_LINE" > "$HOME/lanlan-v1/runtime.env"
  chmod 600 "$HOME/lanlan-v1/runtime.env"
}

artifact_sha() {
  sha256sum "$1" | awk '{print $1}'
}

db_sha() {
  sha256sum "$HOME/lanlan-v1/data/restaurant.sqlite" | awk '{print $1}'
}

cnt_backups() {
  if [ -d "$HOME/lanlan-v1/backups" ]; then
    find "$HOME/lanlan-v1/backups" -mindepth 2 -maxdepth 2 -name restaurant.sqlite -type f | wc -l | tr -d ' '
  else
    echo 0
  fi
}

state_write() {
  mkdir -p "$HOME/.mock"
  printf '%s' "$2" > "$HOME/.mock/$1"
}

build_archive() {
  local out="$1" rev="$2" variant="${3:-normal}"
  local tmp entry
  tmp=$(mktemp -d "$TESTROOT/build.XXXXXX")
  entry="assets/index-${rev:0:8}.js"
  mkdir -p "$tmp/apps/lanlan/dist/assets" "$tmp/apps/lanlan/server" "$tmp/apps/lanlan/shared" \
    "$tmp/packages/shared" "$tmp/packages/meal-engine" "$tmp/packages/shopping-engine" \
    "$tmp/node_modules/tsx" "$tmp/node_modules/@cooking-atlas" "$tmp/node_modules/.bin"
  printf '%s\n' "$rev" > "$tmp/.revision"
  printf 'export {};\n' > "$tmp/apps/lanlan/server/start.ts"
  for p in foods energy mealConditions; do
    if [ "$variant" = "no-conditions" ] && [ "$p" = "mealConditions" ]; then continue; fi
    printf 'export {};\n' > "$tmp/apps/lanlan/shared/$p.ts"
  done
  printf 'export {};\n' > "$tmp/apps/lanlan/contract.ts"
  printf '{"name":"@cooking-atlas/lanlan","type":"module"}\n' > "$tmp/apps/lanlan/package.json"
  for p in shared meal-engine shopping-engine; do
    printf '{"name":"@cooking-atlas/%s","version":"0.1.0"}\n' "$p" > "$tmp/packages/$p/package.json"
  done
  printf '{"name":"tsx"}\n' > "$tmp/node_modules/tsx/package.json"
  ln -s ../../packages/shared "$tmp/node_modules/@cooking-atlas/shared"
  ln -s ../tsx/package.json "$tmp/node_modules/.bin/tsx"
  if [ "$variant" = "bad-entry" ]; then
    printf '<!doctype html><script type="module" src="/assets/missing.js"></script>\n' > "$tmp/apps/lanlan/dist/index.html"
  else
    printf '<!doctype html><html><body><div id="root"></div><script type="module" crossorigin src="/%s"></script><p>%s</p></body></html>\n' "$entry" "$rev" > "$tmp/apps/lanlan/dist/index.html"
    printf 'console.log("%s");\n' "$rev" > "$tmp/apps/lanlan/dist/$entry"
  fi
  if [ "$variant" = "escape-link" ]; then
    ln -s ../../../outside "$tmp/node_modules/evil"
  fi
  tar -czf "$out" -C "$tmp" .
  rm -rf -- "$tmp"
}

build_traversal_archive() {
  local out="$1" tmp
  tmp=$(mktemp -d "$TESTROOT/bad.XXXXXX")
  printf 'x\n' > "$tmp/x"
  (cd "$tmp" && tar -czf "$out" --transform='s|^x$|../escape.txt|' x >/dev/null 2>&1) || true
  rm -rf -- "$tmp"
}

build_absolute_archive() {
  local out="$1" tmp
  tmp=$(mktemp -d "$TESTROOT/abs.XXXXXX")
  printf 'x\n' > "$tmp/x"
  tar -czf "$out" -P "$tmp/x" >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}

test_happy_flow() {
  echo "== 首次安装 / 升级 / 回退 =="
  new_case happy
  local art1="$TESTROOT/happy-1.tar.gz" art2="$TESTROOT/happy-2.tar.gz"
  build_archive "$art1" "$REV1"
  build_archive "$art2" "$REV2"
  local db="$HOME/lanlan-v1/data/restaurant.sqlite"
  printf "$DB_TEXT" > "$db"
  local db_before env_before
  db_before=$(db_sha)
  env_before=$(sha256sum "$HOME/lanlan-v1/runtime.env" | awk '{print $1}')

  run_script ok "首次安装成功" "$SCRIPT" install "$art1" "$(artifact_sha "$art1")" "$REV1"
  assert_link "current 指向新 release" "$HOME/lanlan-v1/current" "releases/$REV1"
  assert_eq "release .revision 正确" "$REV1" "$(cat "$HOME/lanlan-v1/releases/$REV1/.revision")"
  assert_eq "首次安装有数据库时备份 1 份" "1" "$(cnt_backups)"
  local backup
  backup=$(find "$HOME/lanlan-v1/backups" -name restaurant.sqlite -type f | head -1)
  assert_eq "备份内容与发布前数据库一致" "$db_before" "$(sha256sum "$backup" | awk '{print $1}')"
  assert_eq "数据库未被修改" "$db_before" "$(db_sha)"
  local unit="$HOME/.config/systemd/user/lanlan-v1.service"
  assert_file "用户单元已创建" "$unit"
  assert_contains "单元工作目录 current/apps/lanlan" "WorkingDirectory=$HOME/lanlan-v1/current/apps/lanlan" "$unit"
  assert_contains "单元读取 runtime.env" "EnvironmentFile=$HOME/lanlan-v1/runtime.env" "$unit"
  assert_contains "单元固定回环绑定与数据库/配置" "ExecStart=/usr/bin/env LANLAN_HOST=127.0.0.1 LANLAN_PORT=4318 LANLAN_DB=$HOME/lanlan-v1/data/restaurant.sqlite LANLAN_SECURE_COOKIE=true $HOME/lanlan-v1/runtime/bin/node --import tsx server/start.ts" "$unit"
  assert_eq "模拟服务运行于新版本" "$REV1" "$(cat "$HOME/.mock/active")"
  assert_not_contains "安装输出不含 runtime.env 内容" "SELFTEST_SECRET_VALUE" "$LOG"
  assert_eq "runtime.env 未被改写" "$env_before" "$(sha256sum "$HOME/lanlan-v1/runtime.env" | awk '{print $1}')"

  run_script fail "已有相同 release 时拒绝覆盖" "$SCRIPT" install "$art1" "$(artifact_sha "$art1")" "$REV1"
  assert_link "拒绝覆盖后 current 不变" "$HOME/lanlan-v1/current" "releases/$REV1"
  assert_eq "拒绝覆盖未新增备份" "1" "$(cnt_backups)"

  run_script ok "升级到新版本成功" "$SCRIPT" install "$art2" "$(artifact_sha "$art2")" "$REV2"
  assert_link "升级后 current 指向新版本" "$HOME/lanlan-v1/current" "releases/$REV2"
  assert_eq "升级后模拟服务运行新版本" "$REV2" "$(cat "$HOME/.mock/active")"
  assert_eq "升级前备份数据库" "2" "$(cnt_backups)"
  assert_eq "升级未修改数据库" "$db_before" "$(db_sha)"

  run_script ok "回退到已存在指定 SHA 成功" "$SCRIPT" rollback "$REV1"
  assert_link "回退后 current 指回旧版本" "$HOME/lanlan-v1/current" "releases/$REV1"
  assert_eq "回退后模拟服务运行旧版本" "$REV1" "$(cat "$HOME/.mock/active")"
  assert_eq "回退不新增数据库备份" "2" "$(cnt_backups)"
  assert_eq "回退不改数据库" "$db_before" "$(db_sha)"
  assert_contains "回退输出提示协议兼容前提" "协议兼容" "$LOG"

  run_script ok "回退到当前版本为幂等空操作" "$SCRIPT" rollback "$REV1"
  assert_link "幂等回退 current 不变" "$HOME/lanlan-v1/current" "releases/$REV1"
  run_script fail "回退到不存在的 SHA 被拒绝" "$SCRIPT" rollback "$REV3"
  assert_link "拒绝回退后 current 不变" "$HOME/lanlan-v1/current" "releases/$REV1"
}

test_bad_inputs() {
  echo "== 输入与归档校验 =="
  new_case badsha
  local art="$TESTROOT/badsha.tar.gz"
  build_archive "$art" "$REV1"
  local zero
  zero=$(printf '0%.0s' {1..64})
  run_script fail "归档 sha256 不匹配时拒绝" "$SCRIPT" install "$art" "$zero" "$REV1"
  assert_missing "sha 不匹配未创建 current" "$HOME/lanlan-v1/current"
  assert_missing "sha 不匹配未创建 release" "$HOME/lanlan-v1/releases/$REV1"
  assert_missing "sha 不匹配未创建单元" "$HOME/.config/systemd/user/lanlan-v1.service"

  new_case badrevfmt
  art="$TESTROOT/badrevfmt.tar.gz"
  build_archive "$art" "$REV1"
  run_script fail "revision 非 40 位小写十六进制时拒绝" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "abc"
  assert_missing "坏 revision 未创建 release" "$HOME/lanlan-v1/releases/$REV1"

  new_case badrevcontent
  art="$TESTROOT/badrevcontent.tar.gz"
  build_archive "$art" "$REV1"
  run_script fail ".revision 与参数不一致时拒绝" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV2"
  assert_missing ".revision 不一致未创建 release" "$HOME/lanlan-v1/releases/$REV1"
  assert_missing ".revision 不一致未创建 current" "$HOME/lanlan-v1/current"

  new_case badentry
  art="$TESTROOT/badentry.tar.gz"
  build_archive "$art" "$REV1" bad-entry
  run_script fail "index.html 入口脚本缺失时拒绝" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV1"
  assert_missing "缺入口未创建 release" "$HOME/lanlan-v1/releases/$REV1"
  assert_missing "缺入口未创建 current" "$HOME/lanlan-v1/current"

  new_case missing_conditions
  art="$TESTROOT/missing_conditions.tar.gz"
  build_archive "$art" "$REV1" no-conditions
  run_script fail "缺少配餐规则时拒绝安装" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV1"
  assert_missing "缺少配餐规则未创建 release" "$HOME/lanlan-v1/releases/$REV1"
  assert_missing "缺少配餐规则未切换 current" "$HOME/lanlan-v1/current"

  new_case traversal
  art="$TESTROOT/traversal.tar.gz"
  build_traversal_archive "$art"
  run_script fail "归档路径穿越 ../ 被拒绝" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV1"
  assert_missing "路径穿越未创建 release" "$HOME/lanlan-v1/releases/$REV1"
  assert_missing "路径穿越未创建 current" "$HOME/lanlan-v1/current"

  new_case absolute
  art="$TESTROOT/absolute.tar.gz"
  build_absolute_archive "$art"
  run_script fail "归档绝对路径被拒绝" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV1"
  assert_missing "绝对路径未创建 release" "$HOME/lanlan-v1/releases/$REV1"

  new_case escapelink
  printf 'outside\n' > "$HOME/lanlan-v1/outside"
  art="$TESTROOT/escapelink.tar.gz"
  build_archive "$art" "$REV1" escape-link
  run_script fail "归档软链接指向 release 外被拒绝" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV1"
  assert_missing "越界软链未创建 release" "$HOME/lanlan-v1/releases/$REV1"
  assert_missing "越界软链未创建 current" "$HOME/lanlan-v1/current"

  new_case oldnode
  art="$TESTROOT/oldnode.tar.gz"
  build_archive "$art" "$REV1"
  export MOCK_NODE_OLD=1
  run_script fail "Node 非 24.11+ 时拒绝" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV1"
  unset MOCK_NODE_OLD
  assert_missing "旧 Node 未创建 release" "$HOME/lanlan-v1/releases/$REV1"
}

test_first_install_guards() {
  echo "== 首次安装保护 =="
  new_case busyport
  local art="$TESTROOT/busyport.tar.gz"
  build_archive "$art" "$REV1"
  state_write extra-listener $'LISTEN 0 128 0.0.0.0:4318 0.0.0.0:*\n'
  run_script fail "首次安装端口 4318 被占用时拒绝" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV1"
  assert_missing "端口占用未创建 current" "$HOME/lanlan-v1/current"
  assert_missing "端口占用未创建 release" "$HOME/lanlan-v1/releases/$REV1"
  assert_missing "端口占用未创建单元" "$HOME/.config/systemd/user/lanlan-v1.service"

  new_case foreignunit
  art="$TESTROOT/foreignunit.tar.gz"
  build_archive "$art" "$REV1"
  mkdir -p "$HOME/.config/systemd/user"
  printf '[Service]\nExecStart=/bin/foreign\n' > "$HOME/.config/systemd/user/lanlan-v1.service"
  local foreign_before
  foreign_before=$(sha256sum "$HOME/.config/systemd/user/lanlan-v1.service" | awk '{print $1}')
  run_script fail "首次安装遇既有用户单元时拒绝" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV1"
  assert_eq "既有用户单元未被覆盖" "$foreign_before" "$(sha256sum "$HOME/.config/systemd/user/lanlan-v1.service" | awk '{print $1}')"
  assert_missing "既有单元未创建 current" "$HOME/lanlan-v1/current"

  new_case backupfail
  art="$TESTROOT/backupfail.tar.gz"
  build_archive "$art" "$REV1"
  printf "$DB_TEXT" > "$HOME/lanlan-v1/data/restaurant.sqlite"
  local db_before
  db_before=$(db_sha)
  state_write backup-fail ""
  run_script fail "sqlite3 .backup 失败时不切换" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV1"
  assert_missing "备份失败未创建 current" "$HOME/lanlan-v1/current"
  assert_missing "备份失败未落位 release" "$HOME/lanlan-v1/releases/$REV1"
  assert_missing "备份失败未创建单元" "$HOME/.config/systemd/user/lanlan-v1.service"
  assert_eq "备份失败未改数据库" "$db_before" "$(db_sha)"

  new_case quickcheckfail
  art="$TESTROOT/quickcheckfail.tar.gz"
  build_archive "$art" "$REV1"
  printf "$DB_TEXT" > "$HOME/lanlan-v1/data/restaurant.sqlite"
  db_before=$(db_sha)
  state_write quickcheck-fail ""
  run_script fail "备份 quick_check 未通过时不切换" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV1"
  assert_missing "quick_check 失败未创建 current" "$HOME/lanlan-v1/current"
  assert_missing "quick_check 失败未落位 release" "$HOME/lanlan-v1/releases/$REV1"
  assert_eq "quick_check 失败未改数据库" "$db_before" "$(db_sha)"
}

test_health_failures() {
  echo "== 健康/静态/绑定校验失败回退 =="
  new_case firsthealth
  local art="$TESTROOT/firsthealth.tar.gz"
  build_archive "$art" "$REV1"
  printf "$DB_TEXT" > "$HOME/lanlan-v1/data/restaurant.sqlite"
  local db_before
  db_before=$(db_sha)
  state_write health-fail-rev "$REV1"
  run_script fail "首次安装健康校验失败时撤销" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV1"
  assert_missing "首次失败撤销 current" "$HOME/lanlan-v1/current"
  assert_missing "首次失败移除用户单元" "$HOME/.config/systemd/user/lanlan-v1.service"
  assert_missing "首次失败停止服务" "$HOME/.mock/active"
  assert_eq "首次失败不改数据库" "$db_before" "$(db_sha)"
  assert_file "首次失败保留新 release 供排查" "$HOME/lanlan-v1/releases/$REV1/.revision"

  new_case firstindex
  art="$TESTROOT/firstindex.tar.gz"
  build_archive "$art" "$REV1"
  state_write index-mismatch-rev "$REV1"
  run_script fail "首次安装静态 index 哈希不匹配时撤销" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV1"
  assert_missing "index 不匹配撤销 current" "$HOME/lanlan-v1/current"
  assert_missing "index 不匹配移除用户单元" "$HOME/.config/systemd/user/lanlan-v1.service"

  new_case bindall
  art="$TESTROOT/bindall.tar.gz"
  build_archive "$art" "$REV1"
  state_write bind-all ""
  run_script fail "监听非 127.0.0.1:4318 时判定失败" "$SCRIPT" install "$art" "$(artifact_sha "$art")" "$REV1"
  assert_missing "非回环监听撤销 current" "$HOME/lanlan-v1/current"

  new_case upgradefail
  local art1="$TESTROOT/upgradefail-1.tar.gz" art2="$TESTROOT/upgradefail-2.tar.gz"
  build_archive "$art1" "$REV1"
  build_archive "$art2" "$REV2"
  printf "$DB_TEXT" > "$HOME/lanlan-v1/data/restaurant.sqlite"
  db_before=$(db_sha)
  run_script ok "升级回滚用例准备: 安装基线" "$SCRIPT" install "$art1" "$(artifact_sha "$art1")" "$REV1"
  state_write health-fail-rev "$REV2"
  run_script fail "升级健康校验失败时回到旧版本" "$SCRIPT" install "$art2" "$(artifact_sha "$art2")" "$REV2"
  assert_link "升级失败恢复原 current" "$HOME/lanlan-v1/current" "releases/$REV1"
  assert_eq "升级失败恢复原服务" "$REV1" "$(cat "$HOME/.mock/active")"
  assert_eq "升级失败不改数据库" "$db_before" "$(db_sha)"
  assert_eq "升级前已做数据库备份" "2" "$(cnt_backups)"
  assert_file "升级失败保留新 release 供排查" "$HOME/lanlan-v1/releases/$REV2/.revision"
  assert_contains "升级失败输出恢复信息" "恢复原指针" "$LOG"

  new_case upgradeidx
  art1="$TESTROOT/upgradeidx-1.tar.gz"
  art2="$TESTROOT/upgradeidx-2.tar.gz"
  build_archive "$art1" "$REV1"
  build_archive "$art2" "$REV2"
  run_script ok "升级 index 回滚用例准备" "$SCRIPT" install "$art1" "$(artifact_sha "$art1")" "$REV1"
  state_write index-mismatch-rev "$REV2"
  run_script fail "升级静态 index 哈希不匹配时回到旧版本" "$SCRIPT" install "$art2" "$(artifact_sha "$art2")" "$REV2"
  assert_link "index 失败恢复原 current" "$HOME/lanlan-v1/current" "releases/$REV1"
  assert_eq "index 失败恢复原服务" "$REV1" "$(cat "$HOME/.mock/active")"

  new_case restartfail
  art1="$TESTROOT/restartfail-1.tar.gz"
  art2="$TESTROOT/restartfail-2.tar.gz"
  build_archive "$art1" "$REV1"
  build_archive "$art2" "$REV2"
  run_script ok "重启失败回滚用例准备" "$SCRIPT" install "$art1" "$(artifact_sha "$art1")" "$REV1"
  state_write restart-fail-once ""
  run_script fail "服务重启失败时恢复原版本" "$SCRIPT" install "$art2" "$(artifact_sha "$art2")" "$REV2"
  assert_link "重启失败恢复原 current" "$HOME/lanlan-v1/current" "releases/$REV1"
  assert_eq "重启失败恢复原服务" "$REV1" "$(cat "$HOME/.mock/active")"

  new_case rollbackfail
  art1="$TESTROOT/rollbackfail-1.tar.gz"
  art2="$TESTROOT/rollbackfail-2.tar.gz"
  build_archive "$art1" "$REV1"
  build_archive "$art2" "$REV2"
  printf "$DB_TEXT" > "$HOME/lanlan-v1/data/restaurant.sqlite"
  db_before=$(db_sha)
  run_script ok "回退失败用例准备 1" "$SCRIPT" install "$art1" "$(artifact_sha "$art1")" "$REV1"
  run_script ok "回退失败用例准备 2" "$SCRIPT" install "$art2" "$(artifact_sha "$art2")" "$REV2"
  state_write health-fail-rev "$REV1"
  run_script fail "回退目标健康校验失败时恢复回退前版本" "$SCRIPT" rollback "$REV1"
  assert_link "回退失败恢复原 current" "$HOME/lanlan-v1/current" "releases/$REV2"
  assert_eq "回退失败恢复原服务" "$REV2" "$(cat "$HOME/.mock/active")"
  assert_eq "回退失败不改数据库" "$db_before" "$(db_sha)"
  assert_eq "回退不新增备份" "2" "$(cnt_backups)"
}

test_happy_flow
test_bad_inputs
test_first_install_guards
test_health_failures

printf '\n通过 %d 项，失败 %d 项\n' "$PASS" "$FAIL"
if [ "$FAIL" -ne 0 ]; then
  exit 1
fi
