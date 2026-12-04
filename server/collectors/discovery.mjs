/**
 * 服务发现：节点上跑有控制网关（写作台等）时，通过 ai-endpoint 发现协议
 * 自动对齐引擎地址 / 模型名 / 上下文长度。profile 切换（如 27B 1M ↔ 35B 128K）
 * 后无需改监控配置，下一次发现周期自动跟随。
 *
 * 节点配置：cluster.config.json 的 nodes[] 加 "discovery": "http://<网关>:8080"
 */

/** 三个等价发现端点，任一可用即可 */
const ENDPOINT_PATHS = [
  '/.well-known/ai-endpoint.json',
  '/v1/endpoints',
  '/endpoints.json',
];

/** 131072 → "128K"；1048576 → "1M" */
export function formatCtx(n) {
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 1048576) return `${Math.round(n / 1048576)}M`;
  return `${Math.round(n / 1024)}K`;
}

/**
 * 查询节点的服务发现信息。
 * @param {string} base 发现服务根地址，如 "http://192.168.1.10:8080"
 * @returns {Promise<{ host: string, port: number, backend: string|null,
 *   model: string|null, maxContext: number|null, via: string, raw: object } | null>}
 */
export async function fetchEndpointInfo(base, timeoutMs = 3000) {
  for (const p of ENDPOINT_PATHS) {
    try {
      const res = await fetch(`${base}${p}`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) continue;
      const d = await res.json();
      const m = /^https?:\/\/([^:/]+):(\d+)/.exec(d?.openai_base_url ?? '');
      if (!m) continue; // 端点存在但内容不符合协议，试下一个
      return {
        host: m[1],
        port: Number(m[2]),
        backend: d.backend ?? null,
        model: d.model ?? null,
        maxContext: typeof d.max_context === 'number' ? d.max_context : null,
        via: p,
        raw: d,
      };
    } catch { /* 网络失败，尝试下一个端点 */ }
  }
  return null;
}

/**
 * 节点的持续发现器：周期查询并把变化通过 onChange 回调出去。
 * 状态翻转（成功↔失败）各上报一次，不刷屏。
 */
export class DiscoveryWatcher {
  /**
   * @param {Array<{ nodeId: number, hostname: string, url: string }>} nodes
   * @param {{ intervalMs?: number, onEvent?: Function,
     *   onChange?: (nodeId: number, info: object) => void }} opts
   */
  constructor(nodes, { intervalMs = 30000, onEvent = () => {}, onChange = () => {} } = {}) {
    this.nodes = nodes;
    this.intervalMs = intervalMs;
    this.onEvent = onEvent;
    this.onChange = onChange;
    this.timer = null;
    /** nodeId → 上一次结果的签名（host:port|backend|model|maxContext） */
    this.lastSig = new Map();
    /** nodeId → 上次是否成功（避免失败告警刷屏） */
    this.lastOk = new Map();
  }

  static sigOf(info) {
    return `${info.host}:${info.port}|${info.backend}|${info.model}|${info.maxContext}`;
  }

  /** 执行一轮发现；返回 { nodeId → info|null } */
  async poll() {
    const out = new Map();
    for (const n of this.nodes) {
      const info = await fetchEndpointInfo(n.url);
      out.set(n.nodeId, info);
      const ok = info !== null;
      if (this.lastOk.get(n.nodeId) !== ok) {
        this.lastOk.set(n.nodeId, ok);
        if (ok) this.onEvent('ok', `服务发现成功：${n.hostname} 经 ${n.url}${info.via}（${info.backend} · ${info.model}）`);
        else this.onEvent('warn', `服务发现失败：${n.hostname} 的 ${n.url} 三个端点均无响应，沿用当前配置`);
      }
      if (ok) {
        const sig = DiscoveryWatcher.sigOf(info);
        if (this.lastSig.get(n.nodeId) !== sig) {
          this.lastSig.set(n.nodeId, sig);
          this.onChange(n.nodeId, info);
        }
      }
    }
    return out;
  }

  start() {
    if (this.timer) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
