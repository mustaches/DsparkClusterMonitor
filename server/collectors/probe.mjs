/**
 * 引擎指标探测工具 —— 接真实集群时用来验证某台机器的引擎指标能否采集。
 *
 * 用法：
 *   node server/collectors/probe.mjs --type vllm --host spark-0001 --port 8000
 *   node server/collectors/probe.mjs --type llamacpp --host 192.168.1.20
 *
 * 输出：连续 3 次采样的 token 计数与折算速率（tok/s）。
 */
import { parsePrometheusText, counterSum } from './prometheus.mjs';
import { getEngineCollector } from './engines.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a, i, arr) => (a.startsWith('--') ? [a.slice(2), arr[i + 1]] : null)).filter(Boolean),
);
const type = args.type;
const host = args.host ?? 'localhost';

const col = type ? getEngineCollector(type) : null;
if (!col) {
  console.error('用法: node server/collectors/probe.mjs --type <vllm|sglang|llamacpp> --host <主机> [--port <端口>]');
  process.exit(1);
}
const port = Number(args.port ?? col.defaultPort);
const url = `http://${host}:${port}${col.metricsPath}`;

console.log(`探测 ${url}`);
console.log(`期望指标: ${col.counters.prompt} / ${col.counters.generation}\n`);

let prev = null;
for (let i = 0; i < 3; i++) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const samples = parsePrometheusText(await res.text());
    const prompt = counterSum(samples, col.counters.prompt);
    const gen = counterSum(samples, col.counters.generation);
    const now = Date.now();
    if (prompt === null || gen === null) {
      console.log(`#${i + 1} 连接成功，但缺少 token 计数指标（该版本指标名可能不同）`);
      console.log(`  实际暴露的指标名: ${[...samples.keys()].slice(0, 20).join(', ')}${samples.size > 20 ? ' …' : ''}`);
      process.exit(2);
    }
    let rate = '';
    if (prev) {
      const dt = (now - prev.at) / 1000;
      rate = ` | 速率: prompt ${(Math.max(0, prompt - prev.prompt) / dt).toFixed(1)} tok/s, generation ${(Math.max(0, gen - prev.gen) / dt).toFixed(1)} tok/s`;
    }
    console.log(`#${i + 1} prompt=${prompt} generation=${gen}${rate}`);
    prev = { prompt, gen, at: now };
  } catch (err) {
    console.log(`#${i + 1} 连接失败: ${err.message}`);
    process.exit(2);
  }
  if (i < 2) await new Promise((r) => setTimeout(r, 2000));
}
console.log('\n✓ 指标可采集，网关真实模式可读取该实例');
