/**
 * 节点 vitals 采集器：CPU / GPU / 内存 / 温度 / 运行时长 / 进程列表，
 * 全部来自节点上的标准 Prometheus exporter，不产生任何模拟数据。
 *
 * 每个节点期望三个 exporter（端口可在 config/cluster.config.json 的
 * 节点 exporters 字段覆盖）：
 *
 *   node-exporter    （默认 9100）CPU 利用率、内存、CPU 温度、运行时长
 *   dcgm-exporter    （默认 9400）GPU 利用率、GPU 温度
 *   process-exporter （默认 9256）进程列表（按进程组聚合）
 *
 * 指标映射：
 *   CPU%    = 100 × (1 − Δidle+iowait / Δtotal)     node_cpu_seconds_total
 *   内存%   = 100 × (1 − MemAvailable / MemTotal)
 *   CPU温度 = node_hwmon_temp_celsius 中剔除 nvme/gpu/wifi 后的最大值（best-effort）
 *   运行时长 = node_time_seconds − node_boot_time_seconds
 *   GPU%    = avg(DCGM_FI_DEV_GPU_UTIL)
 *   GPU温度 = avg(DCGM_FI_DEV_GPU_TEMP)
 *   进程    = namedprocess_namegroup_cpu_seconds_total 差分 + memory_bytes
 *
 * 降级策略：
 *   node-exporter 抓不到 → 节点判离线（online=false），告警一次
 *   dcgm / process 抓不到 → 对应字段保持 null（前端维持上一帧），告警一次
 */
import { parsePrometheusText, sumWhere, selectWhere } from './prometheus.mjs';

export const DEFAULT_EXPORTER_PORTS = { node: 9100, dcgm: 9400, process: 9256 };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 进程组名 → 稳定伪 PID（process-exporter 按组聚合、不暴露真实 PID） */
function stablePid(name) {
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h << 5) + h + name.charCodeAt(i)) >>> 0;
  return 20000 + (h % 40000);
}

export class NodeVitalsSampler {
  /**
   * @param {Array<{ nodeId: number, hostname: string, exporters?: object }>} nodes
   * @param {{ intervalMs?: number, timeoutMs?: number, onEvent?: (level: string, msg: string) => void }} opts
   */
  constructor(nodes, { intervalMs = 1000, timeoutMs = 1500, onEvent = () => {} } = {}) {
    this.intervalMs = intervalMs;
    this.timeoutMs = timeoutMs;
    this.onEvent = onEvent;
    this.timer = null;
    /** nodeId → vitals */
    this.byNode = new Map();

    this.targets = nodes.map((n) => {
      const ports = { ...DEFAULT_EXPORTER_PORTS, ...(n.exporters ?? {}) };
      const host = n.address ?? n.hostname; // 无 DNS 环境用 address（IP）连接，显示仍用 hostname
      return {
        nodeId: n.nodeId,
        hostname: n.hostname,
        urls: {
          node: `http://${host}:${ports.node}/metrics`,
          dcgm: `http://${host}:${ports.dcgm}/metrics`,
          process: `http://${host}:${ports.process}/metrics`,
        },
        prevCpu: null, // { idle, total, at }
        prevProcs: null, // Map<group, { cpuSec, at }>
        reach: { node: null, dcgm: null, process: null },
        vitals: { online: false },
      };
    });
  }

  start() {
    if (this.timer) return;
    void this.sampleAll();
    this.timer = setInterval(() => void this.sampleAll(), this.intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  getNode(nodeId) {
    return this.byNode.get(nodeId) ?? { online: false };
  }

  async sampleAll() {
    await Promise.allSettled(this.targets.map((t) => this.sampleNode(t)));
  }

  async fetchMetrics(url) {
    const ctrl = new AbortController();
    const killer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return parsePrometheusText(await res.text());
    } finally {
      clearTimeout(killer);
    }
  }

  setReach(t, kind, ok, err) {
    if (t.reach[kind] === ok) return;
    t.reach[kind] = ok;
    const label = { node: 'node-exporter', dcgm: 'dcgm-exporter', process: 'process-exporter' }[kind];
    const addr = new URL(t.urls[kind]).host; // hostname:port，多节点同主机名时可区分
    if (ok) this.onEvent('ok', `已连接 ${addr} 的 ${label}`);
    else this.onEvent('warn', `无法连接 ${addr} 的 ${label} — ${err?.message ?? '未知错误'}`);
  }

  async sampleNode(t) {
    // node-exporter 是节点在线的判据
    let ne;
    try {
      ne = await this.fetchMetrics(t.urls.node);
      this.setReach(t, 'node', true);
    } catch (err) {
      this.setReach(t, 'node', false, err);
      t.vitals = { online: false };
      this.byNode.set(t.nodeId, t.vitals);
      return;
    }

    const v = { online: true };
    const now = Date.now();

    // CPU%：counter 差分，busy = 1 − (idle + iowait) / total
    const idle = sumWhere(ne, 'node_cpu_seconds_total', /mode="(idle|iowait)"/);
    const total = sumWhere(ne, 'node_cpu_seconds_total');
    if (idle !== null && total !== null) {
      if (t.prevCpu && now > t.prevCpu.at) {
        const dTotal = total - t.prevCpu.total;
        const dIdle = idle - t.prevCpu.idle;
        if (dTotal > 0) v.cpu = clamp(100 * (1 - dIdle / dTotal), 0, 100);
      }
      t.prevCpu = { idle, total, at: now };
    }

    // 内存%（统一内存：CPU/GPU 共享，以 node-exporter 为准）
    const memTotal = sumWhere(ne, 'node_memory_MemTotal_bytes');
    const memAvail = sumWhere(ne, 'node_memory_MemAvailable_bytes');
    if (memTotal > 0 && memAvail !== null) {
      v.mem = clamp(100 * (1 - memAvail / memTotal), 0, 100);
      v.memTotalGB = Math.round(memTotal / 1073741824); // 实测统一内存总量
    }

    // CPU 温度（best-effort：hwmon 传感器剔除明显非 CPU 来源后取最大值）
    const temps = selectWhere(ne, 'node_hwmon_temp_celsius', /^(?!.*(nvme|gpu|wifi|wlan)).*/i);
    if (temps.length > 0) v.cpuTemp = Math.max(...temps);

    // 运行时长
    const timeSec = sumWhere(ne, 'node_time_seconds');
    const bootSec = sumWhere(ne, 'node_boot_time_seconds');
    if (timeSec !== null && bootSec !== null) v.upSecs = Math.max(0, Math.round(timeSec - bootSec));

    // DCGM：GPU 利用率 / 温度（抓不到只告警，不影响节点在线判定）
    try {
      const dcgm = await this.fetchMetrics(t.urls.dcgm);
      this.setReach(t, 'dcgm', true);
      const utils = selectWhere(dcgm, 'DCGM_FI_DEV_GPU_UTIL');
      if (utils.length > 0) v.gpu = utils.reduce((a, x) => a + x, 0) / utils.length;
      const gpuTemps = selectWhere(dcgm, 'DCGM_FI_DEV_GPU_TEMP');
      if (gpuTemps.length > 0) v.gpuTemp = gpuTemps.reduce((a, x) => a + x, 0) / gpuTemps.length;
    } catch (err) {
      this.setReach(t, 'dcgm', false, err);
    }

    // process-exporter：进程列表（可选，抓不到进程列表为空）
    try {
      const pe = await this.fetchMetrics(t.urls.process);
      this.setReach(t, 'process', true);
      const cpuSamples = pe.get('namedprocess_namegroup_cpu_seconds_total') ?? [];
      const memNames = (pe.get('namedprocess_namegroup_memory_bytes') ?? [])
        .filter((s) => /memtype="resident"/.test(s.labels));
      const prevProcs = t.prevProcs ?? new Map();
      const nextProcs = new Map();
      const procs = [];
      cpuSamples.forEach((s, i) => {
        const gm = s.labels.match(/groupname="([^"]*)"/);
        const name = gm ? gm[1] : `proc-${i}`;
        const prev = prevProcs.get(name);
        let cpu = 0;
        if (prev && now > prev.at) cpu = clamp(100 * (s.value - prev.cpuSec) / ((now - prev.at) / 1000), 0, 6400);
        nextProcs.set(name, { cpuSec: s.value, at: now });
        const memIdx = memNames.findIndex((m) => m.labels.includes(`groupname="${name}"`));
        procs.push({
          pid: stablePid(name),
          name,
          threads: 0, // process-exporter 不暴露线程数
          cpu,
          gpu: 0,
          mem: memIdx >= 0 ? memNames[memIdx].value / 1048576 : 0,
        });
      });
      t.prevProcs = nextProcs;
      v.procs = procs.sort((a, b) => b.cpu - a.cpu);
    } catch (err) {
      this.setReach(t, 'process', false, err);
    }

    t.vitals = v;
    this.byNode.set(t.nodeId, v);
  }
}
