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

**桌面版（自带浏览器内核，双击即用）**：

与 NetServerWebUI（Flutter + webview_cef）同样的思路——打包一个内嵌 Chromium 的
桌面应用，**不需要装 Node、不需要跑部署脚本**：主进程内同时拉起网关（:9000）和
静态服务器（:8080），窗口直接加载页面。

```bash
npm install                       # 首次
npm run build                     # 编译前端
npm run desktop                   # 开发：直接运行桌面应用
npm run pack:win                  # 打包：release/dspark-monitor-win32-x64/dspark-monitor.exe
```

打包脚本是免下载手工装配（`scripts/pack-win.cjs`，拷贝 Chromium 内核 + 装配
`resources/app`），秒级完成、不依赖 GitHub 下载。双击
`release/dspark-monitor-win32-x64/start.bat` 即可（或直接双击 dspark-monitor.exe）；
整个目录约 358MB
（含 Chromium 内核），可整体拷贝到其他 Windows x64 机器，免装 Node。
端口可用环境变量 `GATEWAY_PORT` / `WEB_PORT` 覆盖。桌面版已实现的细节：

- 单实例：重复双击只聚焦已有窗口
- 环境自愈：宿主注入 `ELECTRON_RUN_AS_NODE=1` 时自动以 GUI 模式重新拉起自己
- 外链（面板里的 WebUI / SillyTavern 地址）交给系统浏览器打开
- 应用根目录区分开发/打包：打包后从 `resources/app` 读取 server/config/dist

**Linux 桌面版（x64 / ARM64，同一脚本打两个架构）**：

```bash
npm run pack:linux              # 双架构；或 npm run pack:linux:arm64 只打 ARM64
# 产物：release/dspark-monitor-linux-{x64,arm64}/dspark-monitor
```

Linux 版内核从 npmmirror 镜像下载对应架构 zip 后手工装配，与 Windows 版同样的
`resources/app` 结构。ARM64 版可直接跑在 DGX Spark 本机（GB10）；需要桌面环境
（X11/Wayland），无桌面服务器请沿用 systemd 网关方案 + 浏览器访问。启动：

```bash
cd dspark-monitor-linux-arm64
chmod +x dspark-monitor start.sh
./start.sh        # 已内置 --no-sandbox；无图形环境时给出明确提示
```

**端口自适应（三平台桌面版通用）**：网关（默认 9000）与页面（默认 8080）端口
被占用时自动向后顺延（最多 20 个），并在启动日志中报告实际端口；网关端口偏离
9000 时通过 `?gw=` 查询参数把真实地址交给前端，无需手工指定。在 Spark 本机
直接 `./dspark-monitor` 即可——8080 被写作台占用时会自动落到 8081。

**版本归档**：`npm run archive`（或 `node scripts/archive-release.cjs`）把三包
压缩到 `release/archive/`，文件名带版本号与提交哈希
（如 `dspark-monitor-v1.1.0-e20ff18-win32-x64.zip`），附 manifest 清单，
随时可回溯每个包对应哪次提交。发新版本前先改 `package.json` 的 `version`。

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

### 已验证平台

以下端到端验证均使用「干净副本」（排除 `node_modules`/`dist` 的全新拷贝）实跑通过：

| 平台 | 环境 | 验证内容 | 结果 |
| --- | --- | --- | --- |
| Windows 11 x86_64 | Node v24 · PowerShell 5.1 | install → build → 网关/前端启动 → 状态/模型启停/电源接口 → uninstall | ✅ |
| Linux x86_64 | WSL2 Ubuntu · Node v22 · systemd 255 | install → systemd 双单元 → 全部接口 → `systemctl kill` 自愈 → uninstall | ✅ |
| Linux ARM64 | 与 x64 共用同一脚本（`uname -m` 自动识别），行为一致 | — | 待真机验证 |

### 常见坑

- **EPERM / 文件被占用（Windows）**：`npm ci` 会先删整个 `node_modules`，若本机正在运行
  dev server（或任何 node 进程占用了 `esbuild.exe` 等文件），删除会失败并报
  `EPERM: operation not permitted, unlink`。先停止 dev server 再部署；或换一台机器 /
  一份新拷贝部署。依赖被删坏时在项目根目录跑一次 `npm install` 即可修复
- **PowerShell 5.1 不拦截原生命令失败**：`$ErrorActionPreference = 'Stop'` 对 npm 这类
  外部进程无效，脚本内已显式检查 `$LASTEXITCODE`；改写脚本时注意不要回退掉这些检查
- **`pkill -f` 自匹配（Linux）**：在包含 `node server/gateway.mjs` 字样的命令行里执行
  `pkill -f 'node server/gateway.mjs'` 会把执行者自己杀掉。调试服务时用
  `systemctl kill spark-gateway` 代替
- **脚本换行符**：`.sh` 必须 LF。仓库已用 `.gitattributes` 锁定，Windows 检出后可直接
  拷到 Linux 执行；若绕过 Git 拷贝（如某些编辑器另存），注意保持 LF

## 集群配置：模板 + 本地覆盖（开始前先读）

仓库里的 `config/cluster.config.json` 是**脱敏模板**（节点地址、hostname、SSH 用户均为
占位示例），可直接照抄改。你的真实内网配置**不要改这个文件入库**，而是放到
`config/cluster.config.local.json`：

```bash
cp config/cluster.config.json config/cluster.config.local.json
# 编辑 local.json：填真实节点 hostname / IP / SSH 目标 / 模型目录
```

网关（`server/gateway.mjs`）与前端构建（`vite.config.ts` 别名）遵循同一读取优先级
（高→低）：

1. `CLUSTER_CONFIG` 环境变量显式指定的路径（仅网关）
2. `config/cluster.config.local.json`（存在即优先，已被 .gitignore 忽略）
3. `config/cluster.config.json`（脱敏模板）

注意：集群声明（顶栏切换用的 baseUrl 等）在前端构建时内联进产物，改完配置需重新
`npm run build`（`npm run dev` 热更新即可）。这样仓库可以安全公开 / 分享，真实拓扑
只留在本机。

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
