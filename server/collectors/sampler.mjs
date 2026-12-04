/**
 * 引擎采集调度器：按部署清单周期性抓取各引擎 /metrics，
 * 对 token counter 做差分得到 tok/s 速率，并按模型聚合
 * （同一模型多节点部署时速率求和）。
 *
 * 模型名自动发现：部署条目可省略 modelId，首次连通后通过
 * OpenAI 兼容接口 GET /v1/models 询问引擎实际服务的模型名
 * （三种引擎都支持），归一化为模型 ID 后参与聚合。
 *
 * 降级策略：单个实例抓不到（连接失败 / 超时 / 缺指标）时，仅该实例
 * 标记离线，其余实例不受影响；某模型所有实例都离线时其吞吐归 0。
 * 状态翻转（上线↔离线）通过 onEvent 回调上报一次，不刷屏。
 */
import { parsePrometheusText, counterSum } from './prometheus.mjs';
import { getEngineCollector } from './engines.mjs';

const EMA = 0.4; // 速率指数平滑系数，抑制单次采样毛刺

/** "Qwen/Qwen3-32B" → { id: "qwen3-32b", name: "Qwen3-32B" } */
export function normalizeServedModel(raw) {
  const name = String(raw).split('/').pop().trim() || String(raw);
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return { id, name };
}

export class EngineSampler {
  /**
   * @param {Array<{ nodeId: number, hostname: string, type: string, port?: number, modelId: string }>} deployments
   * @param {{ intervalMs?: number, timeoutMs?: number, onEvent?: (level: string, msg: string) => void }} opts
   */
  constructor(deployments, { intervalMs = 1000, timeoutMs = 1500, onEvent = () => {} } = {}) {
    this.intervalMs = intervalMs;
    this.timeoutMs = timeoutMs;
    this.onEvent = onEvent;
    this.timer = null;
    /** 模型聚合结果：modelId → { prefill, input, output, online, total } */
    this.byModel = new Map();

    this.targets = [];
    for (const d of deployments) {
      const t = this.makeTarget(d);
      if (t) this.targets.push(t);
    }
  }

  /** 由部署条目构建采集目标；引擎类型未知时告警并返回 null */
  makeTarget(d) {
    const col = getEngineCollector(d.type);
    if (!col) {
      this.onEvent('warn', `未知引擎类型 "${d.type}"（${d.hostname} · ${d.modelId}），已跳过`);
      return null;
    }
    const port = d.port ?? col.defaultPort;
    const host = d.address ?? d.hostname; // 无 DNS 环境用 address（IP）连接，显示仍用 hostname
    return {
      ...d,
      port,
      origin: `http://${host}:${port}`,
      url: `http://${host}:${port}${col.metricsPath}`,
      counters: col.counters,
      metricsPath: col.metricsPath,
      servedModel: null, // /v1/models 自动发现结果 { id, name }
      discoveryTried: false,
      prevPrompt: null,
      prevGen: null,
      prevAt: 0,
      rates: null, // { prefill, input, output }
      online: null, // null=未采样 true/false
    };
  }

  /**
   * 热更新部署清单（服务发现对齐地址、profile 切换后跟随）。
   * 以 nodeId|type|modelId 为键对账：地址/端口变化的目标重置采样基线，
   * 新增目标即时生效，清单外目标移除。
   */
  updateDeployments(deployments) {
    const keyOf = (d) => `${d.nodeId}|${d.type}|${d.modelId ?? ''}`;
    const wanted = new Map(deployments.map((d) => [keyOf(d), d]));
    this.targets = this.targets.filter((t) => wanted.has(keyOf(t)));
    for (const d of deployments) {
      const t = this.targets.find((x) => keyOf(x) === keyOf(d));
      if (!t) {
        const nt = this.makeTarget(d);
        if (nt) this.targets.push(nt);
        continue;
      }
      const host = d.address ?? d.hostname;
      const col = getEngineCollector(d.type);
      const port = d.port ?? col?.defaultPort;
      const origin = `http://${host}:${port}`;
      if (t.origin !== origin) {
        t.port = port;
        t.origin = origin;
        t.url = `${origin}${t.metricsPath}`;
        // 地址变了，旧的 counter 基线与在线判定全部作废
        t.prevPrompt = t.prevGen = null;
        t.prevAt = 0;
        t.rates = null;
        t.online = null;
        t.servedModel = null;
        t.discoveryTried = false;
      }
    }
  }

  /** 目标的有效模型 ID：配置优先，其次 /v1/models 自动发现 */
  modelKeyOf(t) {
    return t.modelId ?? t.servedModel?.id ?? null;
  }

  /** 自动发现到的模型清单（供网关补全目录）：[{ modelId, name, type, nodeId }] */
  discovered() {
    const out = [];
    for (const t of this.targets) {
      const key = this.modelKeyOf(t);
      if (key && t.servedModel) {
        out.push({ modelId: key, name: t.servedModel.name, type: t.type, nodeId: t.nodeId });
      }
    }
    return out;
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

  /** 最新聚合结果（采样间隙读取，不阻塞） */
  getModel(modelId) {
    return this.byModel.get(modelId) ?? { prefill: 0, input: 0, output: 0, online: 0, total: 0 };
  }

  async sampleAll() {
    await Promise.allSettled(this.targets.map((t) => this.sampleOne(t)));
    this.aggregate();
  }

  async sampleOne(t) {
    const ctrl = new AbortController();
    const killer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await fetch(t.url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const samples = parsePrometheusText(await res.text());
      const prompt = counterSum(samples, t.counters.prompt);
      const gen = counterSum(samples, t.counters.generation);
      if (prompt === null || gen === null) throw new Error('缺少 token 计数指标');

      const now = Date.now();
      if (t.prevAt > 0 && now > t.prevAt) {
        const dt = (now - t.prevAt) / 1000;
        // counter 可能因引擎重启而回退，负差分按 0 处理
        const promptRate = Math.max(0, (prompt - t.prevPrompt) / dt);
        const genRate = Math.max(0, (gen - t.prevGen) / dt);
        const smooth = (prev, cur) => (prev == null ? cur : prev + (cur - prev) * EMA);
        t.rates = {
          // 引擎不区分预填充与提示输入，两者同源（见 engines.mjs 注释）
          prefill: smooth(t.rates?.prefill, promptRate),
          input: smooth(t.rates?.input, promptRate),
          output: smooth(t.rates?.output, genRate),
        };
      }
      t.prevPrompt = prompt;
      t.prevGen = gen;
      t.prevAt = now;
      this.setOnline(t, true);
      if (!t.discoveryTried) {
        t.discoveryTried = true;
        void this.discoverModel(t);
      }
    } catch (err) {
      this.setOnline(t, false, err);
    } finally {
      clearTimeout(killer);
    }
  }

  /** 首次连通后询问引擎实际服务的模型名（OpenAI 兼容接口，三种引擎均支持） */
  async discoverModel(t) {
    try {
      const res = await fetch(`${t.origin}/v1/models`, { signal: AbortSignal.timeout(this.timeoutMs) });
      if (!res.ok) return;
      const body = await res.json();
      const raw = body?.data?.[0]?.id;
      if (!raw) return;
      t.servedModel = normalizeServedModel(raw);
      if (!t.modelId) {
        this.onEvent('info', `自动发现模型 ${t.servedModel.name}（${t.hostname}:${t.port} ${t.type}）→ ${t.servedModel.id}`);
      } else if (t.servedModel.id !== t.modelId) {
        this.onEvent('warn', `${t.hostname}:${t.port} 实际服务 ${t.servedModel.name}，与配置 modelId=${t.modelId} 不一致，以配置为准`);
      }
    } catch { /* 发现失败不影响指标采集 */ }
  }

  setOnline(t, online, err) {
    if (t.online === online) return;
    t.online = online;
    const addr = `${t.hostname}:${t.port} (${t.type} · ${t.modelId ?? t.servedModel?.id ?? '待发现'})`;
    if (online) this.onEvent('ok', `采集器已连接 ${addr}`);
    else this.onEvent('warn', `采集器无法连接 ${addr} — ${err?.message ?? '未知错误'}，该实例按离线处理`);
  }

  aggregate() {
    const byModel = new Map();
    for (const t of this.targets) {
      const key = this.modelKeyOf(t);
      if (!key) continue; // 未配置 modelId 且尚未发现，暂不参与聚合
      if (!byModel.has(key)) {
        byModel.set(key, { prefill: 0, input: 0, output: 0, online: 0, total: 0 });
      }
      const agg = byModel.get(key);
      agg.total++;
      if (t.online && t.rates) {
        agg.online++;
        agg.prefill += t.rates.prefill;
        agg.input += t.rates.input;
        agg.output += t.rates.output;
      }
    }
    this.byModel = byModel;
  }
}
