import type { ClusterAdapter } from './types';
import {
  NODE_MEM_GB,
  NODE_NAMES,
  type EngineState,
  type LogEntry,
  type NodeRuntime,
} from '../sim/engine';

export interface HttpAdapterConfig {
  /** 集群控制面网关地址，如 http://spark-master:9000 */
  baseUrl: string;
  /** 状态轮询间隔，默认 1000ms */
  pollIntervalMs?: number;
  /** 可选鉴权 Token（Authorization: Bearer <token>） */
  token?: string;
  /** 集群标识（多集群模式下由管理器传入，网关下发前用于占位显示） */
  clusterHint?: { id: string; name: string };
  /** 占位节点名（首次轮询前的空态显示） */
  nodeNames?: string[];
  /** 占位内存规格 */
  memGB?: number[];
}

/**
 * 真实集群 HTTP 适配器。
 *
 * 通过环境变量启用：
 *   VITE_CLUSTER_API_MODE=http
 *   VITE_CLUSTER_API_BASE=http://spark-master:9000
 *
 * 完整接口文档见 docs/API.md；节点主机名清单见 config/cluster.config.json。
 *
 * ── 端点约定（由自研控制面网关实现）──────────────────────────────
 *   GET  {base}/api/cluster/state
 *        → 200 EngineState JSON（字段与模拟引擎快照一致：
 *          power / models / nodes[].cpu,gpu,mem,cpuTemp,gpuTemp,procs /
 *          history[] / logs[]）
 *
 *   POST {base}/api/cluster/power     { "action": "on" | "off" | "reboot" }
 *   POST {base}/api/models/start      { "modelId": "qwen3-32b" }
 *   POST {base}/api/models/stop       { "modelId": "qwen3-32b" }
 *   POST {base}/api/models/restart    { "modelId": "qwen3-32b" }
 *
 * ── 真实数据来源建议 ────────────────────────────────────────────
 *   吞吐:  vLLM   /metrics → vllm:prompt_tokens_total（预填充/输入速率）
 *                           vllm:generation_tokens_total（输出速率）
 *          SGLang /metrics → sglang:prompt_tokens_total 等，Prometheus 折算 rate
 *          Llama.cpp /metrics → llamacpp:prompt_tokens_total
 *   节点:  CPU/内存 → node-exporter；GPU 利用率/显存/温度 → DCGM exporter
 *          或 Redfish /redfish/v1/Chassis/{id}/Thermal、/Power
 *   电源:  Redfish /redfish/v1/Systems/{id}/Actions/ComputerSystem.Reset
 *          { "ResetType": "On" | "ForceOff" | "GracefulRestart" }
 *   进程:  节点 agent 读 /proc 或 nvitop，汇总为 nodes[].procs
 * ────────────────────────────────────────────────────────────────
 */
export class HttpAdapter implements ClusterAdapter {
  private state: EngineState;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval>;
  private lastErrorAt = 0;

  constructor(private cfg: HttpAdapterConfig) {
    this.state = this.initialState();
    this.timer = setInterval(() => void this.poll(), cfg.pollIntervalMs ?? 1000);
    void this.poll();
  }

  // ---------- 订阅 ----------
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  getState = () => this.state;

  private emit() {
    this.state.tickCount++;
    this.listeners.forEach((l) => l());
  }

  private log(level: LogEntry['level'], msg: string) {
    this.state.logs.unshift({ t: Date.now(), level, msg });
    if (this.state.logs.length > 60) this.state.logs.length = 60;
  }

  private headers(): HeadersInit {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.cfg.token) h.Authorization = `Bearer ${this.cfg.token}`;
    return h;
  }

  // ---------- 轮询真实集群状态 ----------
  private async poll() {
    if (this.state.paused) return;
    try {
      const res = await fetch(`${this.cfg.baseUrl}/api/cluster/state`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as Partial<EngineState>;
      // 保留本地日志与 UI 状态，其余以网关数据为准
      this.state = {
        ...this.state,
        ...data,
        logs: this.state.logs,
        paused: this.state.paused,
        selectedModel: this.state.selectedModel,
      };
      this.lastErrorAt = 0;
      this.emit();
    } catch (e) {
      // 错误日志限流：每 10s 最多一条
      if (Date.now() - this.lastErrorAt > 10_000) {
        this.lastErrorAt = Date.now();
        this.log('err', `控制面网关不可达：${e instanceof Error ? e.message : String(e)}`);
        this.emit();
      }
    }
  }

  // ---------- 控制指令 ----------
  private async post(path: string, body: unknown, okMsg: string) {
    try {
      const res = await fetch(`${this.cfg.baseUrl}${path}`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000), // 电源/模型操作可能耗时较长
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.log('info', okMsg);
    } catch (e) {
      this.log('err', `指令失败 ${path}：${e instanceof Error ? e.message : String(e)}`);
    }
    this.emit();
  }

  startModel(modelId: string) {
    void this.post('/api/models/start', { modelId }, `已下发启动指令：${modelId}`);
  }
  stopModel(modelId: string) {
    void this.post('/api/models/stop', { modelId }, `已下发停止指令：${modelId}`);
  }
  restartModel(modelId: string) {
    void this.post('/api/models/restart', { modelId }, `已下发重启指令：${modelId}`);
  }
  powerOn() {
    void this.post('/api/cluster/power', { action: 'on' }, '已下发电机指令');
  }
  shutdown() {
    void this.post('/api/cluster/power', { action: 'off' }, '已下发电机指令');
  }
  reboot() {
    void this.post('/api/cluster/power', { action: 'reboot' }, '已下发集群重启指令');
  }

  togglePause() {
    this.state.paused = !this.state.paused;
    this.emit();
  }

  dispose() {
    clearInterval(this.timer);
  }

  // ---------- 初始空状态（等待首次轮询填充；目录与模型清单以网关下发为准）----------
  private initialState(): EngineState {
    const names = this.cfg.nodeNames ?? NODE_NAMES;
    const nodes: NodeRuntime[] = names.map((name, id) => ({
      id, name, online: false,
      cpu: 0, gpu: 0, mem: 0, memTotalGB: this.cfg.memGB?.[id] ?? NODE_MEM_GB[id] ?? 128,
      cpuTemp: 0, gpuTemp: 0, upSecs: 0, procs: [],
    }));
    return {
      power: 'off',
      cluster: this.cfg.clusterHint ?? { id: 'default', name: 'DGX Spark Cluster' },
      catalog: [],
      models: {},
      nodes,
      history: [],
      logs: [{ t: Date.now(), level: 'info', msg: `HTTP 模式：正在连接 ${this.cfg.baseUrl} …` }],
      paused: false,
      selectedModel: '',
      tickCount: 0,
    };
  }
}
