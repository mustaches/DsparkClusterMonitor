// DGX Spark Cluster 模拟数据引擎
// 1Hz 采样，120s 滑动窗口，驱动整个控制台

export type EngineId = 'vllm' | 'sglang' | 'llamacpp';
export type ModelState = 'running' | 'starting' | 'stopping' | 'stopped';
export type PowerState = 'on' | 'booting' | 'off' | 'shutting' | 'rebooting';

export interface EngineMeta {
  id: EngineId;
  label: string;
  version: string;
}

export interface ModelDef {
  id: string;
  engine: EngineId;
  name: string;
  size: string;      // 参数量
  quant: string;     // 量化
  ctx: string;       // 上下文
  nodeIds: number[]; // 部署到哪些节点（0-based）
  basePrefill: number;
  baseOutput: number;
}

export interface ModelEndpoints {
  api?: string | null;        // OpenAI 兼容接口
  webui?: string | null;      // Web UI
  gateway?: string | null;    // 网关接口（上下文预算 / 思考档位等增强）
  sillytavern?: string | null; // 应用入口（如 SillyTavern）
}

export interface ModelRuntime {
  state: ModelState;
  prefill: number;   // tok/s
  input: number;     // tok/s
  output: number;    // tok/s
  startedAt: number | null;
  autoRestart: boolean; // 集群重启后自动拉起
  endpoints?: ModelEndpoints | null; // 调用接口信息（real 模式由网关下发）
}

export interface ProcInfo {
  pid: number;
  name: string;
  threads: number;
  cpu: number;   // %
  gpu: number;   // %
  mem: number;   // MB
}

export interface NodeRuntime {
  id: number;
  name: string;
  online: boolean;
  cpu: number;      // %
  gpu: number;      // %
  mem: number;      // %
  memTotalGB: number; // 统一内存总量（GB）
  cpuTemp: number;  // °C
  gpuTemp: number;  // °C
  upSecs: number;
  procs: ProcInfo[];
}

export interface Sample {
  t: number;
  prefill: number;
  input: number;
  output: number;
}

export interface LogEntry {
  t: number;
  level: 'info' | 'warn' | 'ok' | 'err';
  msg: string;
}

export const ENGINES: EngineMeta[] = [
  { id: 'vllm', label: 'vLLM', version: 'v0.11.2' },
  { id: 'sglang', label: 'SGLang', version: 'v0.5.6' },
  { id: 'llamacpp', label: 'Llama.cpp', version: 'b7266' },
];

import clusterConfig from '../../config/cluster.config.json';

// ---------- 多集群配置 ----------

export interface ClusterNodeConfig {
  hostname: string;
  seq: number;
  memTotalGB?: number;
  engines?: Array<{ type: string; port?: number; modelId?: string }>;
  exporters?: { node?: number; dcgm?: number; process?: number };
}
export interface ClusterModelConfig {
  id: string; name: string; engine: string;
  size?: string; quant?: string; ctx?: string;
  basePrefill?: number; baseOutput?: number;
}
export interface ClusterConfig {
  id: string;
  name: string;
  /** 该集群控制面网关地址（http 模式前端直连） */
  baseUrl?: string;
  models: ClusterModelConfig[];
  nodes: ClusterNodeConfig[];
}

/** 兼容旧版扁平格式：顶层 models/nodes 自动包装为单个 cluster */
function normalizeClusters(raw: unknown): ClusterConfig[] {
  const r = raw as { clusters?: ClusterConfig[]; models?: ClusterModelConfig[]; nodes?: ClusterNodeConfig[] };
  if (Array.isArray(r.clusters) && r.clusters.length > 0) return r.clusters;
  return [{ id: 'default', name: 'DGX Spark Cluster', models: r.models ?? [], nodes: r.nodes ?? [] }];
}

/** 全部集群声明（唯一真相来源：config/cluster.config.json）。单台 Spark = 1 节点的 cluster */
export const CLUSTERS: ClusterConfig[] = normalizeClusters(clusterConfig);

export interface ClusterDerived {
  nodeNames: string[];
  memGB: number[];
  models: ModelDef[];
}

/** 从集群配置推导显示数据：节点显示名 / 内存规格 / 模型目录（部署节点由 engines 反推） */
export function deriveCluster(c: ClusterConfig): ClusterDerived {
  const nodeNames = c.nodes.map((n) => `${n.hostname}(${String(n.seq).padStart(2, '0')})`);
  const memGB = c.nodes.map((n) => n.memTotalGB ?? 128);
  const models: ModelDef[] = c.models.map((m) => ({
    id: m.id,
    engine: m.engine as EngineId,
    name: m.name,
    size: m.size ?? '—',
    quant: m.quant ?? '—',
    ctx: m.ctx ?? '—',
    nodeIds: c.nodes.flatMap((n, i) => ((n.engines ?? []).some((e) => e.modelId === m.id) ? [i] : [])),
    basePrefill: m.basePrefill ?? 1500,
    baseOutput: m.baseOutput ?? 80,
  }));
  return { nodeNames, memGB, models };
}

// 兼容导出（首个集群）；组件应优先使用 state.catalog / state.nodes
const FIRST = deriveCluster(CLUSTERS[0]);
export const NODE_NAMES: string[] = FIRST.nodeNames;
export const NODE_MEM_GB: number[] = FIRST.memGB;
export const MODELS: ModelDef[] = FIRST.models;
export const HISTORY_LEN = 120; // 秒
const AMBIENT_TEMP = 27;

function rand(scale = 1) { return (Math.random() - 0.5) * 2 * scale; }
function clamp(v: number, lo: number, hi: number) { return Math.min(hi, Math.max(lo, v)); }

export interface EngineState {
  power: PowerState;
  /** 当前集群标识 */
  cluster: { id: string; name: string };
  /** 模型目录（拓扑相关元数据），由数据源下发，前端不写死 */
  catalog: ModelDef[];
  models: Record<string, ModelRuntime>;
  nodes: NodeRuntime[];
  history: Sample[];
  logs: LogEntry[];
  paused: boolean;
  selectedModel: string;
  tickCount: number;
}

type Listener = () => void;

export class SimEngine {
  private state: EngineState;
  private listeners = new Set<Listener>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private phase = 0; // 慢变负载相位
  private readonly derived: ClusterDerived;

  /** @param clusterCfg 本引擎模拟的集群（默认第一个集群） */
  constructor(private clusterCfg: ClusterConfig = CLUSTERS[0]) {
    this.derived = deriveCluster(clusterCfg);
    const { nodeNames, memGB, models: modelDefs } = this.derived;
    const models: Record<string, ModelRuntime> = {};
    for (const m of modelDefs) {
      models[m.id] = { state: 'stopped', prefill: 0, input: 0, output: 0, startedAt: null, autoRestart: false };
    }
    this.state = {
      power: 'on',
      cluster: { id: clusterCfg.id, name: clusterCfg.name },
      catalog: modelDefs,
      models,
      nodes: nodeNames.map((name, id) => ({
        id, name, online: true,
        cpu: 12 + Math.random() * 8, gpu: 4 + Math.random() * 4,
        mem: 22 + Math.random() * 6, memTotalGB: memGB[id] ?? 128,
        cpuTemp: 38 + Math.random() * 3, gpuTemp: 36 + Math.random() * 3,
        upSecs: 86400 * 3 + id * 3777,
        procs: [],
      })),
      history: [],
      logs: [],
      paused: false,
      selectedModel: modelDefs[0]?.id ?? '',
      tickCount: 0,
    };
    this.log('ok', `${clusterCfg.name} 已上线 · ${nodeNames.length} 节点`);
    // 默认启动一个模型，让首屏有数据
    if (modelDefs.length > 0) this.startModel(modelDefs[0].id, true);
    this.timer = setInterval(() => this.tick(), 1000);
  }

  /** 停止模拟时钟（集群切换时由管理器调用，避免后台空转） */
  dispose() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  subscribe = (fn: Listener) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getState = () => this.state;
  private emit() {
    this.state.tickCount++;
    this.listeners.forEach((l) => l());
  }

  private log(level: LogEntry['level'], msg: string) {
    this.state.logs.unshift({ t: Date.now(), level, msg });
    if (this.state.logs.length > 60) this.state.logs.length = 60;
  }

  // ---------- 控制动作 ----------
  selectModel(id: string) { this.state.selectedModel = id; this.emit(); }

  startModel(id: string, silent = false) {
    const m = this.state.models[id];
    const def = this.derived.models.find((d) => d.id === id)!;
    if (this.state.power !== 'on') { this.log('err', `集群未开机，无法启动 ${def.name}`); this.emit(); return; }
    if (m.state === 'running' || m.state === 'starting') return;
    m.state = 'starting';
    m.autoRestart = true;
    const eng = ENGINES.find((e) => e.id === def.engine)!;
    if (!silent) this.log('info', `${eng.label} 正在加载 ${def.name} (${def.quant}) …`);
    this.emit();
    setTimeout(() => {
      if (m.state !== 'starting') return;
      if (this.state.power !== 'on') { m.state = 'stopped'; this.emit(); return; }
      m.state = 'running';
      m.startedAt = Date.now();
      this.log('ok', `${def.name} 已就绪 · 部署于 ${def.nodeIds.map((i) => this.derived.nodeNames[i]).join(', ')}`);
      this.emit();
    }, 3500 + Math.random() * 2500);
  }

  stopModel(id: string) {
    const m = this.state.models[id];
    const def = this.derived.models.find((d) => d.id === id)!;
    if (m.state === 'stopped' || m.state === 'stopping') return;
    m.state = 'stopping';
    m.autoRestart = false;
    this.log('info', `正在停止 ${def.name}，释放显存 …`);
    this.emit();
    setTimeout(() => {
      m.state = 'stopped';
      m.prefill = m.input = m.output = 0;
      m.startedAt = null;
      this.log('warn', `${def.name} 已停止`);
      this.emit();
    }, 1800);
  }

  restartModel(id: string) {
    const m = this.state.models[id];
    const def = this.derived.models.find((d) => d.id === id)!;
    if (this.state.power !== 'on') { this.log('err', `集群未开机，无法重启 ${def.name}`); this.emit(); return; }
    if (m.state === 'stopped') { this.startModel(id); return; }
    if (m.state !== 'running') return;
    this.log('info', `重启 ${def.name} …`);
    m.state = 'stopping';
    m.autoRestart = true;
    this.emit();
    setTimeout(() => {
      m.state = 'stopped';
      m.prefill = m.input = m.output = 0;
      this.emit();
      this.startModel(id, true);
    }, 1800);
  }

  powerOn() {
    if (this.state.power === 'on' || this.state.power === 'booting') return;
    this.state.power = 'booting';
    this.log('info', '集群开机中 · 节点逐一自检 …');
    this.emit();
    this.derived.nodeNames.forEach((_, i) => {
      setTimeout(() => {
        const n = this.state.nodes[i];
        n.online = true; n.upSecs = 0;
        this.log('ok', `${n.name} 上线`);
        this.emit();
      }, 1500 + i * 900);
    });
    setTimeout(() => {
      this.state.power = 'on';
      this.log('ok', '集群就绪');
      // 拉起标记了 autoRestart 的模型
      for (const def of this.derived.models) {
        if (this.state.models[def.id].autoRestart) this.startModel(def.id, true);
      }
      this.emit();
    }, 1500 + this.derived.nodeNames.length * 900 + 1200);
  }

  shutdown() {
    if (this.state.power !== 'on') return;
    this.state.power = 'shutting';
    this.log('warn', '集群关机序列启动 · 停止全部推理服务 …');
    for (const def of this.derived.models) {
      const m = this.state.models[def.id];
      if (m.state === 'running' || m.state === 'starting') { m.state = 'stopping'; }
    }
    this.emit();
    setTimeout(() => {
      this.state.power = 'off';
      for (const def of this.derived.models) {
        const m = this.state.models[def.id];
        m.state = 'stopped'; m.prefill = m.input = m.output = 0; m.startedAt = null;
      }
      for (const n of this.state.nodes) n.online = false;
      this.log('err', '集群已关机');
      this.emit();
    }, 3000);
  }

  reboot() {
    if (this.state.power !== 'on') return;
    this.state.power = 'rebooting';
    this.log('warn', '集群重启中 …');
    for (const def of this.derived.models) {
      const m = this.state.models[def.id];
      if (m.state === 'running' || m.state === 'starting') m.state = 'stopping';
    }
    for (const n of this.state.nodes) n.online = false;
    this.emit();
    setTimeout(() => {
      this.state.power = 'off';
      for (const def of this.derived.models) {
        const m = this.state.models[def.id];
        m.state = 'stopped'; m.prefill = m.input = m.output = 0;
      }
      this.emit();
      setTimeout(() => this.powerOn(), 1500);
    }, 2500);
  }

  togglePause() { this.state.paused = !this.state.paused; this.emit(); }

  // ---------- 每秒采样 ----------
  private tick() {
    const s = this.state;
    s.tickCount++;
    this.phase += 0.03;

    const online = s.power === 'on';
    const phaseLoad = 0.75 + 0.25 * Math.sin(this.phase) * Math.sin(this.phase * 0.37 + 1.7);

    // 模型吞吐
    let totPre = 0, totIn = 0, totOut = 0;
    for (const def of this.derived.models) {
      const m = s.models[def.id];
      if (m.state === 'running' && online) {
        const burst = Math.random() < 0.04 ? 1.6 + Math.random() * 0.8 : 1; // 偶发请求突发
        const target = def.basePrefill * phaseLoad * burst;
        m.prefill = clamp(m.prefill + (target - m.prefill) * 0.3 + rand(60), 0, 99999);
        m.input = clamp(m.prefill * (0.82 + rand(0.04)), 0, 99999);
        const outT = def.baseOutput * phaseLoad * burst;
        m.output = clamp(m.output + (outT - m.output) * 0.25 + rand(3), 0, 9999);
        totPre += m.prefill; totIn += m.input; totOut += m.output;
      } else if (m.state === 'starting') {
        m.prefill = m.input = m.output = 0;
      } else {
        m.prefill = Math.max(0, m.prefill * 0.6);
        m.input = Math.max(0, m.input * 0.6);
        m.output = Math.max(0, m.output * 0.6);
      }
    }

    // 节点指标
    for (const n of s.nodes) {
      if (!n.online) {
        n.cpu = Math.max(0, n.cpu * 0.5);
        n.gpu = Math.max(0, n.gpu * 0.5);
        n.mem = Math.max(0, n.mem * 0.7);
        n.cpuTemp += (AMBIENT_TEMP - n.cpuTemp) * 0.02;
        n.gpuTemp += (AMBIENT_TEMP - n.gpuTemp) * 0.02;
        continue;
      }
      n.upSecs++;
      // 该节点上运行中模型贡献的负载
      let gpuT = 6, memT = 24, cpuT = 10;
      for (const def of this.derived.models) {
        const m = s.models[def.id];
        if (!def.nodeIds.includes(n.id)) continue;
        if (m.state === 'running') {
          const share = 1 / def.nodeIds.length;
          const intensity = clamp(m.prefill / def.basePrefill, 0.2, 2.2);
          gpuT += 62 * share * (0.6 + 0.4 * Math.min(intensity, 1.6)) + 18 * share;
          memT += (def.size === '8B' ? 18 : def.size === '24B' ? 34 : def.size === '32B' ? 48 : 78) * share;
          cpuT += 14 * share * Math.min(intensity, 1.5);
        } else if (m.state === 'starting') {
          gpuT += 30 * (1 / def.nodeIds.length);
          memT += 20 * (1 / def.nodeIds.length);
          cpuT += 35 * (1 / def.nodeIds.length);
        }
      }
      gpuT = clamp(gpuT, 3, 99); memT = clamp(memT, 12, 97); cpuT = clamp(cpuT, 5, 98);
      n.gpu = clamp(n.gpu + (gpuT - n.gpu) * 0.2 + rand(2.5), 0, 100);
      n.mem = clamp(n.mem + (memT - n.mem) * 0.1 + rand(0.6), 0, 100);
      n.cpu = clamp(n.cpu + (cpuT - n.cpu) * 0.15 + rand(2), 0, 100);
      const gpuTempT = 34 + n.gpu * 0.52;
      const cpuTempT = 33 + n.cpu * 0.42;
      n.gpuTemp = clamp(n.gpuTemp + (gpuTempT - n.gpuTemp) * 0.05 + rand(0.3), 20, 105);
      n.cpuTemp = clamp(n.cpuTemp + (cpuTempT - n.cpuTemp) * 0.05 + rand(0.3), 20, 105);
    }

    // 进程/线程列表
    for (const n of s.nodes) {
      n.procs = n.online ? buildProcs(n, s.models, this.derived.models) : [];
    }

    if (!s.paused) {
      s.history.push({ t: Date.now(), prefill: Math.round(totPre), input: Math.round(totIn), output: Math.round(totOut) });
      if (s.history.length > HISTORY_LEN) s.history.shift();
    }
    this.emit();
  }
}

/** 生成节点的进程/线程列表（top 风格） */
function buildProcs(n: NodeRuntime, models: Record<string, ModelRuntime>, modelDefs: ModelDef[]): ProcInfo[] {
  if (!n.online) return [];
  const procs: ProcInfo[] = [
    { pid: 1, name: 'systemd', threads: 1, cpu: 0.2 + Math.random() * 0.3, gpu: 0, mem: 12 + rand(2) },
    { pid: 812, name: 'sshd', threads: 2, cpu: 0.1 + Math.random() * 0.2, gpu: 0, mem: 8 + rand(1) },
    { pid: 1024, name: 'containerd', threads: 18, cpu: 0.5 + Math.random() * 1.2, gpu: 0, mem: 220 + rand(30) },
    { pid: 1450, name: 'nvidia-persistenced', threads: 4, cpu: 0.1 + Math.random() * 0.2, gpu: 0.5 + Math.random(), mem: 96 + rand(8) },
    { pid: 3100, name: 'node-exporter', threads: 8, cpu: 0.8 + Math.random() * 1.5, gpu: 0, mem: 48 + rand(6) },
    { pid: 3200, name: 'dcgm-exporter', threads: 12, cpu: 1.0 + Math.random() * 2.0, gpu: 0, mem: 132 + rand(15) },
  ];

  // 系统后台进程池
  const bgPool: Array<[string, number, number, number]> = [
    ['kthreadd', 2, 0.05, 0], ['kworker/u48:0', 1, 0.1, 0], ['kworker/u48:1', 1, 0.08, 0],
    ['rcu_sched', 1, 0.06, 0], ['systemd-journald', 3, 0.3, 40], ['systemd-udevd', 2, 0.1, 18],
    ['cron', 1, 0.02, 6], ['dbus-daemon', 2, 0.05, 10], ['networkd-dispatcher', 2, 0.04, 14],
    ['irq/166-nvidia', 1, 0.4, 0], ['nvme0_wq', 1, 0.05, 0], ['jbd2/nvme0n1p2', 1, 0.03, 0],
    ['dockerd', 22, 0.6, 380], ['docker-proxy', 4, 0.05, 22], ['tailscaled', 10, 0.2, 64],
    ['vector-agent', 6, 0.4, 96], ['python3:otel-collector', 14, 1.2, 240], ['prometheus', 16, 0.8, 512],
    ['grafana-agent', 8, 0.3, 88], ['cuda-mps-server', 6, 0.3, 150], ['nv-hostengine', 5, 0.2, 110],
    ['kswapd0', 1, 0.02, 0], ['kcompactd0', 1, 0.01, 0], ['watchdogd', 1, 0.01, 4],
    ['chronyd', 2, 0.03, 9], ['rsyslogd', 4, 0.1, 30], ['multipathd', 6, 0.05, 26],
    ['polkitd', 3, 0.02, 12], ['udisksd', 5, 0.04, 20], ['fwupd', 4, 0.02, 34],
    ['snapd', 8, 0.06, 58], [' ModemManager', 3, 0.02, 16],
  ];
  bgPool.forEach(([name, threads, baseCpu, mem], i) => {
    const spike = Math.random() < 0.03 ? 2 + Math.random() * 4 : 1;
    procs.push({
      pid: 100 + i * 37 + n.id,
      name: name.trim(),
      threads,
      cpu: baseCpu * spike * (0.6 + Math.random() * 0.8),
      gpu: 0,
      mem: mem > 0 ? mem * (0.85 + Math.random() * 0.3) : 0,
    });
  });

  modelDefs.forEach((def, mi) => {
    const m = models[def.id];
    if (!def.nodeIds.includes(n.id)) return;
    if (m.state !== 'running' && m.state !== 'starting') return;
    const loading = m.state === 'starting';
    const share = 1 / def.nodeIds.length;
    const intensity = loading ? 0.4 : clamp(m.prefill / def.basePrefill, 0.2, 2.2);
    const modelMemMB = ((def.size === '8B' ? 18 : def.size === '24B' ? 34 : def.size === '32B' ? 48 : 78) / 100) * n.memTotalGB * 1024 * share;
    const base = 20000 + mi * 1000 + n.id * 100;
    const gpu = loading ? 30 * share : n.gpu * 0.86 * (intensity > 1.2 ? 1 : 0.9 + rand(0.05));
    const cpuW = loading ? 30 * share : (10 + 14 * share * Math.min(intensity, 1.5)) * (0.9 + rand(0.1));

    if (def.engine === 'vllm') {
      procs.push({ pid: base + 1, name: 'vllm-api-server', threads: 24, cpu: cpuW * 0.3, gpu: 0, mem: 1800 + rand(120) });
      procs.push({ pid: base + 2, name: `vllm-worker:${def.name.split('-')[0].toLowerCase()}`, threads: 96, cpu: cpuW * 0.7, gpu: Math.max(0, gpu + rand(1.5)), mem: modelMemMB * (loading ? 0.4 : 1) + rand(300) });
    } else if (def.engine === 'sglang') {
      procs.push({ pid: base + 1, name: 'sglang-router', threads: 16, cpu: cpuW * 0.2, gpu: 0, mem: 900 + rand(80) });
      procs.push({ pid: base + 2, name: `sglang-scheduler:${def.name.split('-')[0].toLowerCase()}`, threads: 88, cpu: cpuW * 0.65, gpu: Math.max(0, gpu + rand(1.5)), mem: modelMemMB * (loading ? 0.4 : 1) + rand(300) });
      procs.push({ pid: base + 3, name: 'sglang-detokenizer', threads: 8, cpu: cpuW * 0.15, gpu: 0, mem: 400 + rand(40) });
    } else {
      procs.push({ pid: base + 1, name: `llama-server:${def.name.split('-')[0].toLowerCase()}`, threads: 40, cpu: cpuW, gpu: Math.max(0, gpu + rand(1.5)), mem: modelMemMB * (loading ? 0.4 : 1) + rand(200) });
    }
  });

  for (const p of procs) {
    p.cpu = clamp(p.cpu, 0, 100);
    p.gpu = clamp(p.gpu, 0, 100);
    p.mem = Math.max(4, p.mem);
  }
  return procs;
}

export function fmtNum(n: number): string {
  if (n >= 10000) return (n / 1000).toFixed(1) + 'k';
  return n >= 100 ? Math.round(n).toString() : n.toFixed(n >= 10 ? 0 : 1);
}

export function fmtUptime(secs: number): string {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${secs % 60}s`;
}

export function fmtTime(t: number): string {
  const d = new Date(t);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
