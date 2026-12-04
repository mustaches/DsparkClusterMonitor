# DGX Spark Cluster 监控面板 · 部署指南

把面板接到真实集群共三步：**每台 Spark 装 exporter → 每个集群起网关 → 前端指向网关**。

## 支持平台矩阵

| 组件 | Windows x86_64 | Linux x86_64 | Linux ARM64（含 DGX Spark 本机） |
| --- | --- | --- | --- |
| 前端 + 网关（面板侧） | ✅ 计划任务常驻 | ✅ systemd 常驻 | ✅ systemd 常驻 |
| 监控 exporter（节点侧） | —（不适用） | ✅ Docker / systemd | ✅ Docker / systemd |

- 面板侧是纯 Node.js + Web，三个平台共用同一套代码；**Linux x64 与 ARM64 使用同一个脚本**（`linux-install.sh` 内自动识别架构），区别只在 Node.js 安装包选对应架构
- 节点侧 exporter 只部署在 Spark 上（永远是 Linux ARM64），DCGM 没有 Windows 版，故无影响
- Windows 常驻用「计划任务」（当前用户登录自启）；若需无人登录也运行，可自行改用 NSSM 或 PM2（`pm2-windows-service`）托管 `run-gateway.cmd` / `run-web.cmd`

## 0. 面板侧一键部署（前端 + 网关）

**Windows x86_64**（项目根目录，PowerShell）：

```powershell
powershell -ExecutionPolicy Bypass -File deploy\panel\windows-install.ps1
# 自定义：-ClusterId spark-solo -DataMode real -GatewayPort 9000 -WebPort 8080 -ApiMode http -NoAutostart
# 卸载：  powershell -ExecutionPolicy Bypass -File deploy\panel\windows-uninstall.ps1
```

**Linux x86_64 / ARM64**（同一脚本，自动识别架构）：

```bash
sudo bash deploy/panel/linux-install.sh
# 自定义：sudo CLUSTER_ID=spark-solo DATA_MODE=real WEB_PORT=80 bash deploy/panel/linux-install.sh
# 卸载：  sudo bash deploy/panel/linux-uninstall.sh
```

两个脚本做同样的事：检查 Node ≥ 18 → `npm ci` → `npm run build` → 写 `.env.local`
→ 注册常驻服务（Windows 计划任务 / Linux systemd）→ 健康检查。
前端由零依赖静态服务器 `server/static.mjs` 托管（默认 :8080），网关默认 :9000。

## 1. 每台 Spark：一键安装监控 exporter

把 `deploy/exporters/` 目录拷到节点上，然后：

```bash
sudo bash install.sh            # 自动：有 Docker 用 Docker，否则 systemd 二进制
sudo bash install.sh --docker   # 强制 Docker 方式
sudo bash install.sh --systemd  # 强制 systemd 方式
```

装三个组件（端口与 `config/cluster.config.json` 的 `exporters` 缺省一致，改端口两边同步改）：

| 组件 | 端口 | 提供数据 |
| --- | --- | --- |
| node-exporter | 9100 | CPU / 内存 / CPU 温度 / 运行时长（节点在线判定依据） |
| dcgm-exporter | 9400 | GPU 利用率 / GPU 温度 |
| process-exporter | 9256 | 进程列表 |

- **Docker 方式**（推荐）：三个组件都是官方多架构镜像（支持 Spark 的 arm64），
  需要 Docker + compose 插件 + nvidia-container-toolkit（DGX OS 自带）
- **systemd 方式**：node/process-exporter 自动从 GitHub 拉最新 release（arm64 二进制）；
  dcgm-exporter 走 apt（若源里没有，先添加 NVIDIA datacenter 仓库：
  <https://docs.nvidia.com/datacenter/dcgm/latest/installation/install-dcgm-exporter.html>，
  或单独用 Docker 跑 dcgm-exporter 一个容器）
- 卸载：`sudo bash uninstall.sh`

## 2. 每个集群：启动控制面网关

网关跑在哪台机器都行（集群 master、或你的 PC），一个集群一个实例：

```bash
GATEWAY_DATA_MODE=real CLUSTER_ID=spark-quad PORT=9000 npm run gateway
```

`CLUSTER_ID` 对应 `config/cluster.config.json` 里的集群 `id`。**电源/模型指令只作用于该集群**。
常驻运行可用 systemd 单元 `deploy/gateway/spark-gateway.service`（文件内有安装说明）。

## 3. 前端：指向各集群网关

`config/cluster.config.json` 每个集群的 `baseUrl` 填对应网关地址，然后：

```bash
# 项目根目录创建 .env.local
VITE_CLUSTER_API_MODE=http
VITE_CLUSTER_API_TOKEN=        # 可选
npm run dev
```

顶栏切换器即可在集群间切换；切到哪个集群，控制指令就发到哪个集群。

## 4. 验证

在跑网关的机器上：

```bash
bash deploy/verify.sh     # 按配置逐节点查 exporter、逐引擎查 /metrics 与模型发现
```

全绿即说明 real 模式采集链路完整；个别项红色时面板按降级规则显示离线，不影响其他数据。
单引擎可用探测工具细查：`node server/collectors/probe.mjs --type vllm --host spark-0001`。

## 注意事项

- DCGM 对 GB10（Grace Blackwell）的指标覆盖以驱动/DCGM 版本为准；若 `DCGM_FI_DEV_GPU_UTIL`
  不存在，GPU 字段会保持空值并告警——用 `curl spark-xxxx:9400/metrics | grep DCGM` 自查
- CPU 温度依赖 hwmon 传感器（node-exporter 默认开启）；个别机型传感器名不同，
  面板取剔除 nvme/gpu 后的最大值
- 引擎版本差异导致指标名不同时，`probe.mjs` 会列出实际暴露的指标名，改
  `server/collectors/engines.mjs` 里对应映射即可
