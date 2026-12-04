#!/usr/bin/env bash
# ============================================================
# DGX Spark 监控 exporter 一键部署
#
# 在每台 Spark 节点上执行：
#   sudo bash install.sh              # 自动选择：有 Docker 用 Docker，否则 systemd
#   sudo bash install.sh --docker     # 强制 Docker 方式
#   sudo bash install.sh --systemd    # 强制 systemd（二进制）方式
#
# 部署内容（端口与 config/cluster.config.json 的 exporters 缺省一致）：
#   node-exporter     :9100   CPU / 内存 / CPU 温度 / 运行时长
#   dcgm-exporter     :9400   GPU 利用率 / GPU 温度
#   process-exporter  :9256   进程列表
# ============================================================
set -euo pipefail

MODE="${1:-auto}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

info() { echo -e "\033[32m[+]\033[0m $*"; }
warn() { echo -e "\033[33m[!]\033[0m $*"; }
die()  { echo -e "\033[31m[x]\033[0m $*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "请用 sudo 运行（需要写 systemd 单元 / 操作 Docker）"
[[ "$(uname -m)" == "aarch64" || "$(uname -m)" == "x86_64" ]] || warn "未测试的架构：$(uname -m)"

# ------------------------------------------------------------ Docker 方式
install_docker() {
  info "使用 Docker Compose 部署三个 exporter …"
  command -v docker >/dev/null || die "未找到 docker"
  docker compose version >/dev/null 2>&1 || die "未找到 docker compose 插件（请升级 Docker 或安装 docker-compose-plugin）"

  # NVIDIA Container Toolkit 检查（dcgm-exporter 需要 --gpus）
  docker info 2>/dev/null | grep -qi nvidia \
    || warn "Docker 未检测到 nvidia runtime，dcgm-exporter 可能无法启动（需 nvidia-container-toolkit）"

  cd "$SCRIPT_DIR"
  docker compose up -d
  info "容器已启动："
  docker compose ps
}

# ------------------------------------------------------------ systemd 方式
latest_tag() { # 从 GitHub API 取最新 release tag，失败回退到固定版本
  local repo="$1" fallback="$2"
  curl -fsSL --max-time 10 "https://api.github.com/repos/${repo}/releases/latest" 2>/dev/null \
    | grep -oP '"tag_name":\s*"\K[^"]+' || echo "$fallback"
}

install_bin() { # $1=仓库 $2=回退版本 $3=tarball 名模板（含 %s=版本号） $4=二进制名 $5=安装路径
  local repo="$1" fallback="$2" tpl="$3" bin="$4" dest="$5"
  local ver; ver="$(latest_tag "$repo" "$fallback")"
  local file; file="$(printf "$tpl" "${ver#v}")"
  local url="https://github.com/${repo}/releases/download/${ver}/${file}"
  info "下载 ${bin} ${ver} …"
  curl -fsSL --max-time 120 "$url" -o "/tmp/${file}" || die "下载失败：$url"
  tar -xzf "/tmp/${file}" -C /tmp
  install -m 0755 "$(find /tmp -maxdepth 2 -name "$bin" -type f | head -1)" "$dest"
  rm -f "/tmp/${file}"
}

install_systemd() {
  info "使用 systemd 二进制方式部署 …"
  command -v curl >/dev/null || die "未找到 curl"
  local arch; arch="$(uname -m)"

  # node-exporter
  install_bin "prometheus/node_exporter" "v1.8.2" "node_exporter-%s.linux-${arch}.tar.gz" "node_exporter" "/usr/local/bin/node_exporter"
  cat > /etc/systemd/system/node-exporter.service <<'EOF'
[Unit]
Description=Prometheus Node Exporter
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/node_exporter --collector.hwmon --web.listen-address=0.0.0.0:9100
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

  # process-exporter
  install_bin "ncabatoff/process-exporter" "v0.8.7" "process-exporter-%s.linux-${arch}.tar.gz" "process-exporter" "/usr/local/bin/process-exporter"
  install -m 0644 "$SCRIPT_DIR/process-exporter.yml" /usr/local/etc/process-exporter.yml 2>/dev/null \
    || { mkdir -p /usr/local/etc && install -m 0644 "$SCRIPT_DIR/process-exporter.yml" /usr/local/etc/process-exporter.yml; }
  cat > /etc/systemd/system/process-exporter.service <<'EOF'
[Unit]
Description=Prometheus Process Exporter
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/process-exporter --config.path=/usr/local/etc/process-exporter.yml
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

  # dcgm-exporter（NVIDIA 官方仓库 deb 包）
  if apt-cache show dcgm-exporter >/dev/null 2>&1; then
    info "通过 apt 安装 dcgm-exporter …"
    apt-get update -qq && apt-get install -y -qq dcgm-exporter
  else
    warn "apt 源中没有 dcgm-exporter 包。"
    warn "请先添加 NVIDIA datacenter 仓库（见 deploy/README.md），或改用 Docker 方式只装 DCGM："
    warn "  docker run -d --gpus all --cap-add SYS_ADMIN --network host --restart unless-stopped \\"
    warn "    --name dcgm-exporter nvcr.io/nvidia/k8s/dcgm-exporter:4.2.3-4.2.0-ubuntu22.04"
  fi

  systemctl daemon-reload
  systemctl enable --now node-exporter process-exporter
  systemctl enable --now dcgm-exporter 2>/dev/null || true
  info "systemd 服务状态："
  systemctl --no-pager --full status node-exporter process-exporter dcgm-exporter 2>/dev/null | grep -E "●|Active:" || true
}

# ------------------------------------------------------------ 健康检查
health() {
  info "健康检查（最多等 20 秒）…"
  local ok=0
  for item in "node-exporter:9100:node_cpu_seconds_total" "dcgm-exporter:9400:DCGM_FI_DEV_GPU_UTIL" "process-exporter:9256:namedprocess_namegroup_cpu_seconds_total"; do
    IFS=: read -r name port metric <<< "$item"
    local good=""
    for _ in $(seq 1 10); do
      if curl -fsS --max-time 2 "http://localhost:${port}/metrics" 2>/dev/null | grep -q "$metric"; then good=1; break; fi
      sleep 2
    done
    if [[ -n "$good" ]]; then info "${name} :${port} ✓（含指标 ${metric}）"; ok=$((ok+1));
    else warn "${name} :${port} 未就绪或未暴露 ${metric}"; fi
  done
  [[ $ok -eq 3 ]] && info "全部 exporter 就绪，网关 real 模式可以采集本节点。" \
                  || warn "有 exporter 未就绪：对应字段在面板上会保持离线/空值，不影响其他数据。"
}

case "$MODE" in
  --docker)  install_docker ;;
  --systemd) install_systemd ;;
  auto)
    if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
      install_docker
    else
      warn "未检测到可用的 Docker Compose，回退到 systemd 方式"
      install_systemd
    fi
    ;;
  *) die "未知参数 $MODE（用法：install.sh [--docker|--systemd]）" ;;
esac
health
