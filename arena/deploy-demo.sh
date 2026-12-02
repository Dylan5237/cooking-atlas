#!/usr/bin/env bash
# 部署「料理图鉴 · 家庭料理智能体」公开演示（只含样例数据）到 CVM。
# 前置：已生成并验证 .arena-out/product.zip。
# 可选：把公网演示专用 DASHSCOPE_API_KEY 写入 .arena-docs/demo-key.key（已 gitignore），脚本只从该文件读取；绝不使用本地验证 Key。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PACKAGE="$ROOT/.arena-out/product.zip"
HOST="${ARENA_HOST:-atlas-arena.43.139.159.100.nip.io}"
SSH_ALIAS="${ARENA_SSH:-tx}"
REMOTE_DIR="/home/iris-deploy/cooking-atlas-arena"
KEY_FILE="$ROOT/.arena-docs/demo-key.key"  # 仅公网演示专用 Key；不要用本地验证 Key

[ -f "$PACKAGE" ] || { echo "缺少 $PACKAGE"; exit 1; }
STAGE=$(mktemp -d)
trap 'rm -rf -- "$STAGE"' EXIT
unzip -p "$PACKAGE" agent.zip > "$STAGE/agent.zip"
unzip -q "$STAGE/agent.zip" 'miniprogram/server/*' -d "$STAGE"
SRC="$STAGE/miniprogram/server"
PACKAGE_SHA=$(sha256sum "$PACKAGE" | cut -d' ' -f1)
RELEASE="$(git -C "$ROOT" rev-parse --short HEAD)-${PACKAGE_SHA:0:12}"
RELEASE_DIR="$REMOTE_DIR/.releases/$RELEASE"
(cd "$SRC" && find server.js data h5 -type f -print0 | sort -z | xargs -0 sha256sum) > "$SRC/SHA256SUMS"
ssh "$SSH_ALIAS" "sudo install -d -o iris-deploy -g iris-deploy '$REMOTE_DIR/.releases'"
INCOMING=$(ssh "$SSH_ALIAS" "sudo -u iris-deploy mktemp -d '$REMOTE_DIR/.releases/.incoming.XXXXXXXXXX'")
[[ "$INCOMING" =~ ^/home/iris-deploy/cooking-atlas-arena/\.releases/\.incoming\.[a-zA-Z0-9]+$ ]]
tar -C "$SRC" -czf - server.js data h5 SHA256SUMS |
  ssh "$SSH_ALIAS" "sudo -u iris-deploy tar -xzf - -C '$INCOMING'"
ssh "$SSH_ALIAS" "sudo sh -eu -s -- '$INCOMING' '$RELEASE_DIR' '$RELEASE' '$REMOTE_DIR'" <<'ACTIVATE'
incoming=$1
cd "$incoming"
sha256sum -c SHA256SUMS --status
if [ -d "$2" ]; then
  cd "$2"
  sha256sum -c "$incoming/SHA256SUMS" --status
  rm -r -- "$incoming"
else
  mv -T "$incoming" "$2"
fi
ln -s ".releases/$3" "$incoming.link"
mv -Tf "$incoming.link" "$4/current"
ACTIVATE

if ssh "$SSH_ALIAS" "sudo test -s '$REMOTE_DIR/.env'"; then
  echo "==> 保留现有演示环境、专用密钥和用量账本"
elif [ -s "$KEY_FILE" ]; then
  echo "==> 写入模型密钥（从本地文件读取，不回显）"
  KEY="$(tr -d '\r\n' < "$KEY_FILE")"
  printf 'DASHSCOPE_API_KEY=%s\nOPENAI_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1\nAGENT_MODEL=qwen-plus\nPORT=8093\nARENA_CONTAINER_NETWORK=0\nTRUST_LOOPBACK_PROXY=1\nH5_DIR=%s/h5\nAGENT_DATA_DIR=%s/data\nUSAGE_FILE=%s/usage.json\nMAX_TOTAL_TOKENS=200000\nMAX_DAILY_TOKENS=80000\nMAX_TOKENS_PER_CALL=900\nMAX_STEPS=6\nRESERVE_TOKENS_PER_RUN=20000\nRATE_LIMIT_PER_MINUTE=3\nRATE_LIMIT_PER_DAY=20\n' "$KEY" "$REMOTE_DIR" "$REMOTE_DIR" "$REMOTE_DIR" \
    | ssh "$SSH_ALIAS" "sudo tee '$REMOTE_DIR/.env' >/dev/null && sudo chmod 600 '$REMOTE_DIR/.env' && sudo chown iris-deploy:iris-deploy '$REMOTE_DIR/.env'"
  unset KEY
else
  echo "==> 未找到 $KEY_FILE，先以无模型密钥状态部署（/api/agent 返回 503）"
  printf 'DASHSCOPE_API_KEY=\nOPENAI_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1\nAGENT_MODEL=qwen-plus\nPORT=8093\nARENA_CONTAINER_NETWORK=0\nTRUST_LOOPBACK_PROXY=1\nH5_DIR=%s/h5\nAGENT_DATA_DIR=%s/data\nUSAGE_FILE=%s/usage.json\nMAX_TOTAL_TOKENS=200000\nMAX_DAILY_TOKENS=80000\nMAX_TOKENS_PER_CALL=900\nMAX_STEPS=6\nRESERVE_TOKENS_PER_RUN=20000\nRATE_LIMIT_PER_MINUTE=3\nRATE_LIMIT_PER_DAY=20\n' "$REMOTE_DIR" "$REMOTE_DIR" "$REMOTE_DIR" \
    | ssh "$SSH_ALIAS" "sudo tee '$REMOTE_DIR/.env' >/dev/null && sudo chmod 600 '$REMOTE_DIR/.env' && sudo chown iris-deploy:iris-deploy '$REMOTE_DIR/.env'"
fi

echo "==> 安装 systemd 服务"
ssh "$SSH_ALIAS" "set -eu
if ! sudo test -f /etc/systemd/system/cooking-atlas-arena.service; then
sudo tee /etc/systemd/system/cooking-atlas-arena.service >/dev/null <<'UNIT'
[Unit]
Description=Cooking Atlas Arena Demo (sample data only)
After=network.target

[Service]
Type=simple
User=iris-deploy
Group=iris-deploy
WorkingDirectory=$REMOTE_DIR
EnvironmentFile=$REMOTE_DIR/.env
ExecStart=/usr/bin/env PORT=8093 ARENA_CONTAINER_NETWORK=0 TRUST_LOOPBACK_PROXY=1 H5_DIR=$REMOTE_DIR/current/h5 AGENT_DATA_DIR=$REMOTE_DIR/current/data /usr/bin/node $REMOTE_DIR/current/server.js
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
fi
sudo install -d /etc/systemd/system/cooking-atlas-arena.service.d
sudo tee /etc/systemd/system/cooking-atlas-arena.service.d/arena-release.conf >/dev/null <<'OVERRIDE'
[Service]
ExecStart=
ExecStart=/usr/bin/env PORT=8093 ARENA_CONTAINER_NETWORK=0 TRUST_LOOPBACK_PROXY=1 H5_DIR=$REMOTE_DIR/current/h5 AGENT_DATA_DIR=$REMOTE_DIR/current/data /usr/bin/node $REMOTE_DIR/current/server.js
OVERRIDE
sudo systemctl daemon-reload && sudo systemctl enable cooking-atlas-arena >/dev/null && sudo systemctl restart cooking-atlas-arena"

echo "==> 配置 nginx 独立站点 $HOST（不影响现有站点）"
ssh "$SSH_ALIAS" "sudo tee /etc/nginx/sites-available/cooking-atlas-arena >/dev/null <<'CONF'
server {
    listen 80;
    server_name $HOST;

    client_max_body_size 1m;

    location / {
        proxy_pass http://127.0.0.1:8093;
        proxy_bind 127.0.0.2;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;
    }
}

# Cloudflare Quick Tunnel may point to this loopback-only listener. The
# tunnel supplies CF-Connecting-IP; Nginx alone writes the upstream header.
server {
    listen 127.0.0.1:8091;
    set_real_ip_from 127.0.0.1;
    real_ip_header CF-Connecting-IP;
    location / {
        proxy_pass http://127.0.0.1:8093;
        proxy_bind 127.0.0.2;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_read_timeout 120s;
    }
}
CONF
sudo ln -sfn /etc/nginx/sites-available/cooking-atlas-arena /etc/nginx/sites-enabled/cooking-atlas-arena
sudo nginx -t && sudo systemctl reload nginx"

echo "==> 本机健康检查"
ssh "$SSH_ALIAS" "curl -fsS --max-time 5 http://127.0.0.1:8093/api/health; echo; systemctl --no-pager --lines=0 status cooking-atlas-arena | head -5"

echo "==> 公网健康检查"
curl -fsS --noproxy '*' --max-time 10 "http://$HOST/api/health"; echo

echo
echo "体验地址：http://$HOST/"
echo "已配置服务保留原 EnvironmentFile。轮换密钥请通过服务器现有密钥管理流程操作。"
