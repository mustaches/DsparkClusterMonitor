#!/usr/bin/env bash
# DGX Spark 监控面板 · Linux 卸载
#   sudo bash deploy/panel/linux-uninstall.sh            # 停服务 + 删单元
#   sudo PURGE=1 bash deploy/panel/linux-uninstall.sh    # 另删除部署目录 /opt/dspark-monitor
set -euo pipefail
INSTALL_DIR="${INSTALL_DIR:-/opt/dspark-monitor}"
PURGE="${PURGE:-0}"
info() { printf '\033[32m[+]\033[0m %s\n' "$*"; }

[ "$(id -u)" -eq 0 ] || { echo "[x] 请以 root 或 sudo 运行" >&2; exit 1; }

for unit in spark-gateway spark-web; do
  systemctl disable --now "$unit" 2>/dev/null || true
  rm -f "/etc/systemd/system/${unit}.service"
  info "服务 $unit 已移除"
done
systemctl daemon-reload

if [ "$PURGE" = "1" ] && [ -d "$INSTALL_DIR" ]; then
  rm -rf "$INSTALL_DIR"
  info "已删除 $INSTALL_DIR"
fi
info "卸载完成。"
