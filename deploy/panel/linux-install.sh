#!/usr/bin/env bash
# ============================================================================
# DGX Spark 监控面板 · Linux 一键部署（x86_64 / ARM64 通用）
#
# 部署内容（面板侧，全在本机）：
#   1. 前端生产构建（dist/）+ 零依赖静态服务器 :$WEB_PORT
#   2. 控制面网关 :$GATEWAY_PORT（GATEWAY_DATA_MODE / CLUSTER_ID 可配）
# 常驻方式：systemd 用户无感知的系统级单元（spark-gateway / spark-web）。
#
# 用法（项目根目录执行，需要 sudo 与 Node.js >= 18）：
#   sudo bash deploy/panel/linux-install.sh
#   sudo CLUSTER_ID=spark-solo DATA_MODE=real WEB_PORT=80 bash deploy/panel/linux-install.sh
#   sudo API_MODE=mock bash deploy/panel/linux-install.sh      # 前端用内置模拟数据
#
# 可配环境变量：
#   CLUSTER_ID    本机网关服务的集群（默认 spark-quad，对应 config/cluster.config.json）
#   DATA_MODE     real | sim（默认 real）
#   GATEWAY_PORT  网关端口（默认 9000）
#   WEB_PORT      前端端口（默认 8080）
#   API_MODE      http | mock（默认 http，写入前端 .env.local）
#   INSTALL_DIR   部署目录（默认 /opt/dspark-monitor，源码会被 rsync 过去）
#   NO_AUTOSTART  设为 1 时只部署不 enable/启动服务
# ============================================================================
set -euo pipefail

CLUSTER_ID="${CLUSTER_ID:-spark-quad}"
DATA_MODE="${DATA_MODE:-real}"
GATEWAY_PORT="${GATEWAY_PORT:-9000}"
WEB_PORT="${WEB_PORT:-8080}"
API_MODE="${API_MODE:-http}"
INSTALL_DIR="${INSTALL_DIR:-/opt/dspark-monitor}"
NO_AUTOSTART="${NO_AUTOSTART:-0}"

info() { printf '\033[32m[+]\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[!]\033[0m %s\n' "$*"; }
die()  { printf '\033[31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

# ---------- 0. 平台识别 ----------
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64)        PLAT="Linux x86_64" ;;
  aarch64|arm64)       PLAT="Linux ARM64" ;;
  *) die "不支持的架构：$ARCH（支持 x86_64 / aarch64）" ;;
esac
info "平台：$PLAT"

SRC_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
[ "$(id -u)" -eq 0 ] || die "请以 root 或 sudo 运行（需要写 systemd 单元）"
command -v node >/dev/null || die "未找到 Node.js，请安装 >= 18（ARM64/x64 官方二进制均可）"
NODE_MAJOR="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
[ "$NODE_MAJOR" -ge 18 ] || die "Node.js 版本过低（v$NODE_MAJOR），需要 >= 18"
NODE_BIN="$(command -v node)"
info "Node.js $(node -v) ✓ ($NODE_BIN)"

# ---------- 1. 同步源码到部署目录 ----------
mkdir -p "$INSTALL_DIR"
if [ "$SRC_ROOT" != "$INSTALL_DIR" ]; then
  info "同步源码 → $INSTALL_DIR"
  rsync -a --delete --exclude node_modules --exclude dist --exclude .git \
    "$SRC_ROOT/" "$INSTALL_DIR/" 2>/dev/null || {
      # 无 rsync 时退化为 cp
      rm -rf "$INSTALL_DIR.bak" && [ -d "$INSTALL_DIR" ] && mv "$INSTALL_DIR" "$INSTALL_DIR.bak" || true
      mkdir -p "$INSTALL_DIR"
      (cd "$SRC_ROOT" && tar cf - --exclude=node_modules --exclude=dist --exclude=.git .) | (cd "$INSTALL_DIR" && tar xf -)
    }
fi
cd "$INSTALL_DIR"

# ---------- 2. 依赖与构建 ----------
info "安装依赖（npm ci）…"
npm ci --no-audit --no-fund
info "构建前端（npm run build）…"
npm run build
[ -f dist/index.html ] || die "构建失败：dist/index.html 不存在"

# ---------- 3. 前端数据源配置 ----------
printf 'VITE_CLUSTER_API_MODE=%s\n' "$API_MODE" > .env.local
info ".env.local → VITE_CLUSTER_API_MODE=$API_MODE"

# ---------- 4. 写入 systemd 单元 ----------
cat > /etc/systemd/system/spark-gateway.service <<EOF
[Unit]
Description=DGX Spark Cluster 控制面网关（集群 $CLUSTER_ID）
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$INSTALL_DIR
Environment=GATEWAY_DATA_MODE=$DATA_MODE
Environment=CLUSTER_ID=$CLUSTER_ID
Environment=PORT=$GATEWAY_PORT
ExecStart=$NODE_BIN server/gateway.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/spark-web.service <<EOF
[Unit]
Description=DGX Spark 监控面板前端（静态托管）
After=network.target

[Service]
Type=simple
WorkingDirectory=$INSTALL_DIR
Environment=PORT=$WEB_PORT
ExecStart=$NODE_BIN server/static.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
info "systemd 单元已写入：spark-gateway.service / spark-web.service"

# ---------- 5. 启用并启动 ----------
systemctl daemon-reload
if [ "$NO_AUTOSTART" = "1" ]; then
  warn "已跳过开机自启（NO_AUTOSTART=1）。手动启动：systemctl start spark-gateway spark-web"
else
  systemctl enable --now spark-gateway spark-web
  info "服务已启用并启动"
fi

# ---------- 6. 健康检查 ----------
sleep 3
if curl -fsS -m 5 "http://localhost:${WEB_PORT}/" >/dev/null 2>&1; then
  info "前端就绪：http://localhost:${WEB_PORT}/"
else
  warn "前端尚未响应，稍后 curl http://localhost:${WEB_PORT}/ 确认"
fi
if curl -fsS -m 5 "http://localhost:${GATEWAY_PORT}/api/cluster/state" >/dev/null 2>&1; then
  info "网关就绪：http://localhost:${GATEWAY_PORT}/ （集群 $CLUSTER_ID · 模式 $DATA_MODE）"
else
  warn "网关尚未响应（real 模式下若节点不可达属正常，journalctl -u spark-gateway 看日志）"
fi

info "部署完成。卸载：sudo bash deploy/panel/linux-uninstall.sh"
