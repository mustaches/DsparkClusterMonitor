/**
 * 引擎采集调度器：按部署清单周期性抓取各引擎 /metrics，
 * 对 token counter 做差分得到 tok/s 速率，并按模型聚合
 * （同一模型多节点部署时速率求和）。
 *
 * 降级策略：单个实例抓不到（连接失败 / 超时 / 缺指标）时，仅该实例
 * 标记离线，其余实例不受影响；某模型所有实例都离线时其吞吐归 0。
 * 状态翻转（上线↔离线）通过 onEvent 回调上报一次，不刷屏。
 */
import { parsePrometheusText, counterSum } from './prometheus.mjs';
import { getEngineCollector } from './engines.mjs';

const EMA = 0.4; // 速率指数平滑系数，抑制单次采样毛刺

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
      const col = getEngineCollector(d.type);
      if (!col) {
        this.onEvent('warn', `未知引擎类型 "${d.type}"（${d.hostname} · ${d.modelId}），已跳过`);
        continue;
      }
      const port = d.port ?? col.defaultPort;
      this.targets.push({
        ...d,
        port,
        url: `http://${d.hostname}:${port}${col.metricsPath}`,
        counters: col.counters,
        prevPrompt: null,
        prevGen: null,
        prevAt: 0,
        rates: null, // { prefill, input, output }
        online: null, // null=未采样 true/false
      });
    }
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
    } catch (err) {
      this.setOnline(t, false, err);
    } finally {
      clearTimeout(killer);
    }
  }

  setOnline(t, online, err) {
    if (t.online === online) return;
    t.online = online;
    const addr = `${t.hostname}:${t.port} (${t.type} · ${t.modelId})`;
    if (online) this.onEvent('ok', `采集器已连接 ${addr}`);
    else this.onEvent('warn', `采集器无法连接 ${addr} — ${err?.message ?? '未知错误'}，该实例按离线处理`);
  }

  aggregate() {
    const byModel = new Map();
    for (const t of this.targets) {
      if (!byModel.has(t.modelId)) {
        byModel.set(t.modelId, { prefill: 0, input: 0, output: 0, online: 0, total: 0 });
      }
      const agg = byModel.get(t.modelId);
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
