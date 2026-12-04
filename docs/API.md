# DGX Spark Cluster 控制面接口文档

前端通过 `ClusterAdapter` 适配层（`src/api/`）与集群控制面交互。
`VITE_CLUSTER_API_MODE=mock`（默认）走内置模拟引擎；`=http` 时按下述契约
轮询/调用真实控制面网关，前端代码零改动。

## 多集群模型

网络里可以存在多个独立的 Spark Cluster（也可以是单台独立工作的 Spark）：

- **配置**：`config/cluster.config.json` 的 `clusters` 数组，每个元素是一个
  完整集群（`id` / `name` / `baseUrl` / `models` / `nodes`）。
  **单台 Spark 独立工作 = 只有 1 个节点的 cluster**，无需特殊处理。
  旧版扁平格式（顶层 `models` / `nodes`）自动包装为单个集群，向后兼容。
- **电源隔离**：每个集群跑一个网关实例，用环境变量 `CLUSTER_ID` 选择服务哪个
  集群（缺省第一个）。电源与模型指令只作用于本集群节点，天然不会广播到
  网络里的其他 Spark。
- **前端**：顶栏集群切换器直连当前集群的网关（`baseUrl`）；切换不销毁其他
  集群的适配器，各集群状态在后台保持。
- `GET /api/cluster/state` 返回体含 `cluster: { id, name }`，前端以此确认
  网关身份，避免连错集群。

## 节点命名约定

节点显示名格式：`<hostname>(<两位序号>)`，例如 `spark-0001(01)`。

- 主机名清单维护在 `config/cluster.config.json`（前端模拟引擎与
  `server/gateway.mjs` 共用同一份）。接真实集群时只需把 `hostname`
  改为实际主机名；`seq` 为 1–99 的整数，显示时补零为两位。
- `EngineState.nodes[].name` 必须遵循该格式，`nodes[].id` 为配置数组下标（从 0 开始）。

## 集群拓扑与模型目录

面板不写死任何拓扑假设：节点数、主机名、引擎部署、模型目录、内存规格
全部声明在 `config/cluster.config.json`（唯一真相来源），任意拓扑的
Spark 集群只需改这一个文件：

```jsonc
{
  "models": [   // 模型目录：sim 模式完整使用；real 模式可留空，由网关自动发现
    { "id": "qwen3-32b", "name": "Qwen3-32B", "engine": "vllm",
      "size": "32B", "quant": "FP8", "ctx": "128K",
      "basePrefill": 2850, "baseOutput": 128 }
  ],
  "nodes": [
    {
      "hostname": "spark-0001",
      "address": "192.168.1.10",   // 可选：连接用地址；无 DNS 环境填 IP，缺省用 hostname 连接
      "seq": 1,
      "memTotalGB": 128,          // 统一内存总量；real 模式以 node-exporter 实测为准
      "engines": [
        { "type": "vllm",   "port": 8000,  "modelId": "qwen3-32b" },
        { "type": "sglang", "port": 30000 } // modelId 可省略 → 自动发现
      ],
      "exporters": { "node": 9100, "dcgm": 9400, "process": 9256 }
    }
  ]
}
```

- `type`：`vllm` | `sglang` | `llamacpp`；`port` 缺省：vllm 8000 / sglang 30000 / llamacpp 8080
- `modelId`：该实例服务的模型 ID，**可省略**——real 模式网关首次连通后通过
  OpenAI 兼容接口 `GET /v1/models` 自动发现实际模型名（三种引擎均支持），
  归一化为 ID 并自动加入目录；与配置不一致时以配置为准并告警
- 模型部署节点不写死：由所有节点 `engines` 清单中的 `modelId` 反推；
  同一模型多节点部署（张量并行）时速率自动求和
- `EngineState.catalog` 随每次状态下发，前端按目录动态渲染模型卡片

## 真实采集模式（网关）

网关支持两种数据模式，由环境变量 `GATEWAY_DATA_MODE` 控制：

| 模式 | 说明 |
| --- | --- |
| `sim`（默认） | 内置模拟器产生全部数据，用于前端开发 |
| `real` | 所有监控数据均来自真实采集：模型吞吐抓引擎 `/metrics`，节点 vitals 抓各节点 exporter。抓不到的源降级为离线，不显示模拟数据 |

```bash
GATEWAY_DATA_MODE=real npm run gateway
```

### 节点 exporter 要求

real 模式下每个节点需运行三个标准 exporter（端口可在节点 `exporters` 字段覆盖）：

| exporter | 默认端口 | 提供的数据 |
| --- | --- | --- |
| node-exporter | 9100 | CPU 利用率、统一内存占用、CPU 温度（hwmon）、运行时长；**节点在线判定依据** |
| dcgm-exporter | 9400 | GPU 利用率、GPU 温度 |
| process-exporter | 9256 | 进程列表（按进程组聚合的 CPU / 常驻内存） |

指标映射：

| 面板字段 | 来源 |
| --- | --- |
| CPU % | `node_cpu_seconds_total` 差分：100 × (1 − Δ(idle+iowait) / Δtotal) |
| 内存 % | 100 × (1 − `node_memory_MemAvailable_bytes` / `node_memory_MemTotal_bytes`)（统一内存，含 GPU 占用） |
| CPU 温度 | `node_hwmon_temp_celsius` 剔除 nvme/gpu/wifi 传感器后取最大值（best-effort） |
| GPU % / GPU 温度 | `DCGM_FI_DEV_GPU_UTIL` / `DCGM_FI_DEV_GPU_TEMP`（多 GPU 取平均） |
| 运行时长 | `node_time_seconds` − `node_boot_time_seconds` |
| 进程列表 | `namedprocess_namegroup_cpu_seconds_total` 差分 + `namedprocess_namegroup_memory_bytes{memtype="resident"}` |

已知限制：process-exporter 按进程组聚合，不暴露真实 PID 与线程数——
面板 PID 列显示由组名生成的稳定标识，线程数为 0。

### 采集行为

- 采样 1Hz + EMA 平滑；counter 差分折算速率，counter 回退（引擎重启）当次按 0 处理
- 单个引擎实例抓不到：**仅该实例降级离线**，其余实例不受影响；模型所有实例离线时吞吐归 0
- node-exporter 抓不到：**节点判离线**（online=false），事件日志告警一次
- dcgm / process-exporter 抓不到：对应字段保持上一帧，事件日志告警一次，不影响节点在线判定
- 引擎不区分「预填充」与「提示输入」，两者来自同一 counter，归一化后 prefill 与 input 速率相等
- 配置路径可用 `CLUSTER_CONFIG` 环境变量覆盖（测试用）

### real 模式的状态语义（不造假原则）

- **模型状态完全由采集推导**：任一引擎实例可达即 `running`，全部不可达即 `stopped`。
  网关在 real 模式下不会自行「拉起」任何模型（sim 模式才会默认启动目录第一个模型）
- **控制端点 = 真实执行**：`POST /api/models/*` 经 SSH 在节点上执行该部署
  `engines[].control.start/stop` 配置的命令；执行后状态不立即变化，等采集器
  观察到引擎上线/离线后自动翻转（10–60s，事件日志有全过程）
- 未配置 `control` 命令的模型：按钮按下仅记录 warn 日志，不产生效果
- **电源控制**：`POST /api/cluster/power {action: 'off'|'reboot'}` 优先走
  `pkexec`——节点桌面弹出系统授权窗口，由在场用户点击授权后执行（无常驻特权）；
  弹窗未完成时回退 `sudo -n`（节点 sudoers 配了 NOPASSWD 白名单才可用）。
  `{action: 'on'}` 需要 Wake-on-LAN（节点 MAC 未配置时仅告警）
- 节点连接地址：节点配置支持可选 `address` 字段（IP 或可解析域名），
  无 DNS 的环境下避免依赖主机名解析；显示仍用 `hostname`

### 服务发现（ai-endpoint 协议）

节点上若跑有控制网关（如写作台），节点配置可加 `discovery` 字段指向它：

```jsonc
{ "hostname": "spark-0001", "address": "192.168.1.10",
  "discovery": "http://192.168.1.10:8080", ... }
```

网关启动时与每 30s 依次尝试 `/.well-known/ai-endpoint.json`、`/v1/endpoints`、
`/endpoints.json`（三者等价），用返回的 `openai_base_url` / `backend` / `model` /
`max_context` 自动对齐：

- **引擎地址**：与发现模型匹配的部署条目（目录 ID 与模型名归一化后互为前缀，
  如 `qwen3.6-35b` ↔ `qwen36-35b-a3b`）的 host:port 会被纠正为发现值——
  静态端口写错也能自愈；同节点同引擎的其它备选 profile 不受影响
- **上下文元数据**：目录中该模型的 `ctx` 跟随 `max_context`（131072 → "128K"）
- **目录外模型**：自动追加动态部署，连通后经 /v1/models 发现流程补全目录

profile 切换（如 35B 128K ↔ 27B 1M）后 30s 内面板自动跟随，无需改配置、
无需重启网关。发现服务不可达时沿用静态配置并告警一次（状态翻转时才重复）。

真机验证采集可用探测工具（无需启动网关）：

```bash
node server/collectors/probe.mjs --type vllm --host spark-0001 --port 8000
```

## 端点契约

Base URL 由 `VITE_CLUSTER_API_BASE` 指定，如 `http://spark-master:9000`。
可选鉴权：请求头 `Authorization: Bearer <token>`。

### GET /api/cluster/state

返回 200 `EngineState` JSON，前端默认每 1000ms 轮询一次：

```jsonc
{
  "power": "on",                      // "on" | "off" | "rebooting"
  "cluster": { "id": "spark-quad", "name": "Spark 四机集群" },  // 集群身份（多集群识别）
  "catalog": [                        // 模型目录（拓扑元数据，前端按此渲染）
    { "id": "qwen3-32b", "name": "Qwen3-32B", "engine": "vllm",
      "size": "32B", "quant": "FP8", "ctx": "128K",
      "nodeIds": [0, 1], "basePrefill": 2850, "baseOutput": 128 }
  ],
  "models": {
    "qwen3-32b": {
      "state": "running",             // "stopped" | "starting" | "running" | "stopping" | "error"
      "prefill": 2850,                // 预填充吞吐 tok/s（实时）
      "input": 2120,                  // 输入吞吐 tok/s（实时）
      "output": 128,                  // 输出吞吐 tok/s（实时）
      "startedAt": 1733300000000,     // ms 时间戳，未运行为 null
      "autoRestart": false
    }
  },
  "nodes": [
    {
      "id": 0,
      "name": "spark-0001(01)",       // 见「节点命名约定」
      "online": true,
      "cpu": 14.2,                    // CPU 利用率 %
      "gpu": 44.1,                    // GPU 利用率 %
      "mem": 47.3,                    // 统一内存占用 %
      "memTotalGB": 128,              // 统一内存总量 GB（node-exporter 实测）
      "cpuTemp": 39.2,                // °C
      "gpuTemp": 50.4,                // °C
      "upSecs": 262080,               // 在线时长（秒）
      "procs": [                      // 节点进程/线程列表
        { "pid": 18234, "name": "vllm", "cpu": 31.5, "mem": 12.4, "gpu": 66.0 }
      ]
    }
  ],
  "history": [                        // 吞吐历史，1 秒 1 点，保留 120 点
    { "t": 1733300000000, "prefill": 2850, "input": 2120, "output": 128 }
  ],
  "logs": [
    { "t": 1733300000000, "level": "ok", "msg": "Qwen3-32B 已就绪 · 部署于 spark-0001(01), spark-5712(02)" }
  ]
}
```

### POST /api/cluster/power

请求体：`{ "action": "on" | "off" | "reboot" }`
→ 200 `{ "ok": true }`。关机/重启为异步，状态经轮询反映在 `power` 字段。

### POST /api/models/start · /stop · /restart

请求体：`{ "modelId": "qwen3-32b" }`
→ 200 `{ "ok": true }`。模型生命周期为异步，状态经轮询反映在
`models.<id>.state` 字段。

## 真实数据来源建议

| 数据 | 来源 |
| --- | --- |
| 吞吐（预填充/输入/输出） | vLLM `/metrics` → `vllm:prompt_tokens_total`、`vllm:generation_tokens_total`；SGLang `/metrics` → `sglang:prompt_tokens_total` 等；Llama.cpp `/metrics` → `llamacpp:prompt_tokens_total`，由 Prometheus 折算 rate。**注意：llama-server 必须带 `--metrics` 启动**，否则 `/metrics` 返回 501；`--host 0.0.0.0` 也是必需的（默认只监听 127.0.0.1，网关抓不到） |
| 节点 CPU/内存 | node-exporter |
| GPU 利用率/显存/温度 | DCGM exporter，或 Redfish `/redfish/v1/Chassis/{id}/Thermal`、`/Power` |
| 电源控制 | Redfish `/redfish/v1/Systems/{id}/Actions/ComputerSystem.Reset`，`{ "ResetType": "On" \| "ForceOff" \| "GracefulRestart" }` |
| 进程/线程 | 节点 agent 读 `/proc` 或 nvitop，汇总为 `nodes[].procs` |

## 参考实现

`server/gateway.mjs` 是零依赖的最小网关（`npm run gateway`，默认端口 9000），
完整实现了上述契约：sim 模式内置轻量模拟器；real 模式通过
`server/collectors/`（Prometheus 解析器 + vLLM/SGLang/Llama.cpp 指标映射 +
采样调度器）抓取真实引擎吞吐，可作为真实网关开发的起点。
