# DGX Spark Cluster 监控控制台

面向 NVIDIA DGX Spark（GB10）集群的一体化监控面板：模型生命周期控制 + 节点资源
监视 + 三平台桌面版。适配任意拓扑——单机、双机、四机乃至多集群，全部通过配置
驱动，不写死任何节点或模型。

![stack](https://img.shields.io/badge/stack-Vite%206%20%C2%B7%20React%2019%20%C2%B7%20Electron%2045%20%C2%B7%20Node%20%E2%89%A518-76b900)

## 功能总览

**控制**
- 按引擎（vLLM / SGLang / llama.cpp）切换，启停、重启该引擎下部署的模型
- 集群电源管理：开机 / 重启 / 关机，按集群隔离下发（多集群互不干扰）
- 模型卡片下方实时显示调用接口：OpenAI 兼容 API、WebUI、网关 API、SillyTavern
  （经 ai-endpoint 服务发现自动获取，支持 profile 切换自动跟随）

**监视（real 模式全部来自真实采集，绝不虚构）**
- 预填充 / 输入 / 输出吞吐 tok/s：实时、均值、峰值、120s 窗口
- 每节点 CPU / GPU / 统一内存 / 温度（node-exporter + DCGM exporter）
- 每节点进程/线程列表：Top10 / Top20 / 全部，支持按 PID、名称排序
- 事件日志与集群健康总览

## 三种运行形态

| 形态 | 适用 | 启动方式 |
|---|---|---|
| **桌面版（推荐）** | Windows / Linux 桌面 | 双击 `start.bat` 或 `./start.sh`，免装 Node |
| 网关 + 浏览器 | 服务器、无桌面环境 | systemd / 计划任务托管，见 `deploy/README.md` |
| 开发调试 | 本机开发 | `npm run dev`（前端 7100）+ `npm run gateway` |

桌面版内嵌 Chromium 内核（与 NetServerWebUI 的 webview_cef 同思路），单 exe 包含
UI + 网关 + 配置；端口被占用自动顺延（默认 9000/8080，≤20）；网关端口漂移时经
`?gw=` 参数自动告知前端。

## 快速开始

```bash
npm install

# 开发
npm run dev                 # 前端 http://localhost:7100
npm run gateway             # 网关  :9000（real 模式需先配置 config/cluster.config.json）

# 桌面版
npm run desktop             # 直接运行
npm run pack:win            # Windows x64 → release/dspark-monitor-win32-x64/
npm run pack:linux          # Linux x64 + ARM64 → release/dspark-monitor-linux-{x64,arm64}/
npm run archive             # 版本归档（文件名带版本号与提交哈希）
```

ARM64 桌面版可直接运行在 DGX Spark 本机（GB10）。

## 接入真实集群

三步：**每台 Spark 装 exporter → 配置 `config/cluster.config.json` → 起面板**。
节点 hostname、引擎部署、模型目录全部从配置读取，新节点/新模型只改配置。
详细步骤、平台矩阵与踩坑记录见 [deploy/README.md](deploy/README.md)，
控制面接口契约见 [docs/API.md](docs/API.md) 与 `public/api-doc.html`。

服务发现：节点上跑有控制网关（写作台等）时，面板按 ai-endpoint 协议
（`/.well-known/ai-endpoint.json` 等三个等价端点）自动对齐引擎地址、模型名与
上下文长度，profile 切换 30s 内自动跟随。

## 真实数据来源

| 数据 | 来源 |
|---|---|
| 模型吞吐 tok/s | 引擎 `/metrics` counter 差分（vllm:/sglang:/llamacpp: 前缀），1Hz + EMA |
| CPU / 内存 / CPU 温度 | node-exporter :9100 |
| GPU 利用率 / 温度 | DCGM exporter :9400 |
| 进程 / 线程 | process-exporter :9256 |
| 模型启停 | SSH 免密下发节点配置的执行命令 |
| 电源 | pkexec 弹窗 / sudoers 白名单双通道（开机依赖智能插座，Spark 不支持 WoL） |

## 目录结构

```
config/            集群配置（节点 / 引擎 / 模型目录，唯一事实来源）
server/            控制面网关（真实采集 + SSH 执行层）与零依赖静态服务器
  collectors/      Prometheus 文本解析、引擎采样、节点 vitals、ai-endpoint 发现
electron/          桌面壳（主进程内置网关 + 静态服务器）
src/               React 前端（适配器模式：SimEngine / HttpAdapter 可互换）
scripts/           三平台打包与版本归档
deploy/            部署指南与 exporter / 面板安装脚本
docs/  public/     接口文档
```

## 已知限制

- DGX Spark 硬件不支持 Wake-on-LAN，远程开机需智能插座 + BIOS 断电自启（社区方案）
- 三种引擎都不区分「预填充」与「提示输入」counter，两者速率同源相等
- 无桌面环境的机器请使用网关 + 浏览器形态
