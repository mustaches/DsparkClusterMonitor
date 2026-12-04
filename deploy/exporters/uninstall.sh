#!/usr/bin/env bash
# 卸载本脚本部署的 exporter（Docker 与 systemd 两种方式都会尝试清理）
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
info() { echo -e "\033[32m[+]\033[0m $*"; }

if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
  (cd "$SCRIPT_DIR" && docker compose down -v) && info "Docker 容器已移除"
fi

for svc in node-exporter process-exporter dcgm-exporter; do
  if systemctl list-unit-files | grep -q "^${svc}.service"; then
    systemctl disable --now "$svc" 2>/dev/null
    rm -f "/etc/systemd/system/${svc}.service"
    info "已移除 systemd 服务 ${svc}"
  fi
done
systemctl daemon-reload 2>/dev/null || true
rm -f /usr/local/bin/node_exporter /usr/local/bin/process-exporter /usr/local/etc/process-exporter.yml
info "清理完成"
