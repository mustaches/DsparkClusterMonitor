# DGX Spark Cluster 控制面接口文档

前端通过 `ClusterAdapter` 适配层（`src/api/`）与集群控制面交互。
`VITE_CLUSTER_API_MODE=mock`（默认）走内置模拟引擎；`=http` 时按下述契约
轮询/调用真实控制面网关，前端代码零改动。

## 节点命名约定

节点显示名格式：`<hostname>(<两位序号>)`，例如 `spark-0001(01)`。

- 主机名清单维护在 `config/cluster.config.json`（前端模拟引擎与
  `server/gateway.mjs` 共用同一份）。接真实集群时只需把 `hostname`
  改为实际主机名；`seq` 为 1–99 的整数，显示时补零为两位。
- `EngineState.nodes[].name` 必须遵循该格式，`nodes[].id` 为配置数组下标（从 0 开始）。

## 引擎部署拓扑

不同节点可能部署不同推理引擎（vLLM / SGLang / Llama.cpp）。部署清单
同样维护在 `config/cluster.config.json` 每个节点的 `engines` 字段：

```jsonc
{
  "nodes": [
    {
      "hostname": "spark-0001",
      "seq": 1,
      "engines": [
        { "type": "vllm",   "port": 8000,  "modelId": "qwen3-32b" },
        { "type": "sglang", "port": 30000, "modelId": "qwen25-72b" }
      ]
    }
  ]
}
```

- `type`：`vllm` | `sglang` | `llamacpp`
- `port`：引擎 HTTP 端口（缺省：vllm 8000 / sglang 30000 / llamacpp 8080）
- `modelId`：该实例服务的模型 ID；同一模型多节点部署（张量并行）时，
  在多个节点各声明一条，采集速率自动求和

## 真实采集模式（网关）

网关支持两种数据模式，由环境变量 `GATEWAY_DATA_MODE` 控制：

| 模式 | 说明 |
| --- | --- |
| `sim`（默认） | 内置模拟器产生全部数据，用于前端开发 |
| `real` | 模型吞吐由 `server/collectors/` 按部署清单抓取各引擎 `/metrics`，对 token counter 差分折算 tok/s（1Hz 采样 + EMA 平滑） |

```bash
GATEWAY_DATA_MODE=real npm run gateway
```

采集行为：

- 单个实例抓不到（连接失败 / 超时 1500ms / 缺指标）时**仅该实例降级为离线**，
  事件日志记录一次告警，其余实例不受影响；某模型所有实例离线时其吞吐归 0
- 引擎不区分「预填充」与「提示输入」，两者来自同一 counter，
  归一化后 prefill 与 input 速率相等
- counter 因引擎重启回退时，当次差分按 0 处理
- 节点 CPU/GPU/温度/进程采集（DCGM、node-exporter）暂未接入，real 模式下仍为模拟数据
- 配置路径可用 `CLUSTER_CONFIG` 环境变量覆盖（测试用）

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
| 吞吐（预填充/输入/输出） | vLLM `/metrics` → `vllm:prompt_tokens_total`、`vllm:generation_tokens_total`；SGLang `/metrics` → `sglang:prompt_tokens_total` 等；Llama.cpp `/metrics` → `llamacpp:prompt_tokens_total`，由 Prometheus 折算 rate |
| 节点 CPU/内存 | node-exporter |
| GPU 利用率/显存/温度 | DCGM exporter，或 Redfish `/redfish/v1/Chassis/{id}/Thermal`、`/Power` |
| 电源控制 | Redfish `/redfish/v1/Systems/{id}/Actions/ComputerSystem.Reset`，`{ "ResetType": "On" \| "ForceOff" \| "GracefulRestart" }` |
| 进程/线程 | 节点 agent 读 `/proc` 或 nvitop，汇总为 `nodes[].procs` |

## 参考实现

`server/gateway.mjs` 是零依赖的最小网关（`npm run gateway`，默认端口 9000），
完整实现了上述契约：sim 模式内置轻量模拟器；real 模式通过
`server/collectors/`（Prometheus 解析器 + vLLM/SGLang/Llama.cpp 指标映射 +
采样调度器）抓取真实引擎吞吐，可作为真实网关开发的起点。
