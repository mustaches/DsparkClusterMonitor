/**
 * DGX Spark Cluster 最小控制面网关（端到端验证 HttpAdapter 用）
 *
 * 纯 Node.js 实现，零依赖。内置一个轻量模拟器，通过 HTTP 协议提供与
 * 真实控制面相同的端点契约：
 *
 *   GET  /api/cluster/state          → EngineState JSON（1Hz 更新）
 *   POST /api/cluster/power          { action: 'on' | 'off' | 'reboot' }
 *   POST /api/models/start           { modelId }
 *   POST /api/models/stop            { modelId }
 *   POST /api/models/restart         { modelId }
 *
 * 运行：npm run gateway   （默认端口 9000，PORT 环境变量可改）
 * 前端：.env.local 中设置 VITE_CLUSTER_API_MODE=http
 *       VITE_CLUSTER_API_BASE=http://localhost:9000
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const PORT = Number(process.env.PORT ?? 9000);

// 节点主机名清单与前端共用同一份配置：config/cluster.config.json
const __dirname = dirname(fileURLToPath(import.meta.url));
const clusterConfig = JSON.parse(
  readFileSync(join(__dirname, '..', 'config', 'cluster.config.json'), 'utf8'),
);
const NODE_NAMES = clusterConfig.nodes.map(
  (n) => `${n.hostname}(${String(n.seq).padStart(2, '0')})`,
);
const MODELS = [
  { id: 'qwen3-32b', name: 'Qwen3-32B', engine: 'vllm', nodeIds: [0, 1], basePrefill: 2850, baseOutput: 128 },
  { id: 'llama33-70b', name: 'Llama-3.3-70B-Instruct', engine: 'vllm', nodeIds: [0, 1, 2, 3], basePrefill: 1720, baseOutput: 76 },
  { id: 'ds-r1-32b', name: 'DeepSeek-R1-Distill-Qwen-32B', engine: 'sglang', nodeIds: [1, 2], basePrefill: 2620, baseOutput: 118 },
  { id: 'qwen25-72b', name: 'Qwen2.5-72B-Instruct', engine: 'sglang', nodeIds: [0, 1, 2, 3], basePrefill: 1580, baseOutput: 68 },
  { id: 'llama31-8b', name: 'Llama-3.1-8B-Instruct', engine: 'llamacpp', nodeIds: [2], basePrefill: 980, baseOutput: 52 },
  { id: 'mistral-24b', name: 'Mistral-Small-3.2-24B', engine: 'llamacpp', nodeIds: [3], basePrefill: 1240, baseOutput: 61 },
];

const rand = (s = 1) => (Math.random() - 0.5) * 2 * s;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---------- 状态 ----------
let power = 'on';
const models = {};
for (const m of MODELS) models[m.id] = { state: 'stopped', prefill: 0, input: 0, output: 0, startedAt: null, autoRestart: false };
const nodes = NODE_NAMES.map((name, id) => ({
  id, name, online: true,
  cpu: 12, gpu: 5, mem: 24, cpuTemp: 39, gpuTemp: 37, upSecs: 3600 + id * 600, procs: [],
}));
const history = [];
const logs = [];
let phase = 0;

function log(level, msg) {
  logs.unshift({ t: Date.now(), level, msg });
  if (logs.length > 60) logs.length = 60;
  console.log(`[gateway] ${level}: ${msg}`);
}

// ---------- 模型控制 ----------
function startModel(id) {
  const m = models[id];
  const def = MODELS.find((d) => d.id === id);
  if (!m || !def || power !== 'on' || m.state === 'running' || m.state === 'starting') return;
  m.state = 'starting';
  m.autoRestart = true;
  log('info', `${def.engine} 启动 ${def.name} …`);
  setTimeout(() => {
    if (m.state === 'starting' && power === 'on') {
      m.state = 'running';
      m.startedAt = Date.now();
      log('ok', `${def.name} 已就绪`);
    }
  }, 3000);
}
function stopModel(id) {
  const m = models[id];
  const def = MODELS.find((d) => d.id === id);
  if (!m || !def) return;
  m.state = 'stopping';
  m.autoRestart = false;
  setTimeout(() => {
    m.state = 'stopped';
    m.prefill = m.input = m.output = 0;
    m.startedAt = null;
    log('warn', `${def.name} 已停止`);
  }, 1500);
}

// ---------- 电源 ----------
function powerOff() {
  power = 'shutting';
  log('warn', '网关：集群关机序列');
  setTimeout(() => {
    power = 'off';
    for (const m of Object.values(models)) { m.state = 'stopped'; m.prefill = m.input = m.output = 0; }
    for (const n of nodes) n.online = false;
  }, 2000);
}
function powerOn() {
  if (power === 'on' || power === 'booting') return;
  power = 'booting';
  log('info', '网关：集群开机');
  setTimeout(() => {
    power = 'on';
    for (const n of nodes) { n.online = true; n.upSecs = 0; }
    for (const def of MODELS) if (models[def.id].autoRestart) startModel(def.id);
    log('ok', '网关：集群就绪');
  }, 4000);
}

// ---------- 1Hz 模拟 ----------
function buildProcs(n) {
  const procs = [
    { pid: 1, name: 'systemd', threads: 1, cpu: 0.3, gpu: 0, mem: 12 },
    { pid: 3200, name: 'dcgm-exporter', threads: 12, cpu: 1.5, gpu: 0, mem: 132 },
    { pid: 3100, name: 'node-exporter', threads: 8, cpu: 1.1, gpu: 0, mem: 48 },
  ];
  MODELS.forEach((def, mi) => {
    const m = models[def.id];
    if (!def.nodeIds.includes(n.id) || m.state !== 'running') return;
    procs.push({
      pid: 20000 + mi * 1000 + n.id * 100,
      name: `${def.engine}-worker:${def.name.split('-')[0].toLowerCase()}`,
      threads: 96,
      cpu: clamp(n.cpu * 0.7 + rand(1), 0, 100),
      gpu: clamp(n.gpu * 0.9 + rand(1), 0, 100),
      mem: 24000 + rand(500),
    });
  });
  return procs;
}

setInterval(() => {
  phase += 0.03;
  const online = power === 'on';
  const phaseLoad = 0.75 + 0.25 * Math.sin(phase);

  let tp = 0, ti = 0, to = 0;
  for (const def of MODELS) {
    const m = models[def.id];
    if (m.state === 'running' && online) {
      const t = def.basePrefill * phaseLoad;
      m.prefill = clamp(m.prefill + (t - m.prefill) * 0.3 + rand(60), 0, 99999);
      m.input = m.prefill * 0.82;
      m.output = clamp(m.output + (def.baseOutput * phaseLoad - m.output) * 0.25 + rand(3), 0, 9999);
      tp += m.prefill; ti += m.input; to += m.output;
    } else {
      m.prefill *= 0.6; m.input *= 0.6; m.output *= 0.6;
    }
  }
  for (const n of nodes) {
    if (!n.online) { n.cpu *= 0.5; n.gpu *= 0.5; n.mem *= 0.7; n.procs = []; continue; }
    n.upSecs++;
    let gpuT = 6, cpuT = 10, memT = 24;
    for (const def of MODELS) {
      const m = models[def.id];
      if (!def.nodeIds.includes(n.id)) continue;
      if (m.state === 'running') { const s = 1 / def.nodeIds.length; gpuT += 80 * s; cpuT += 14 * s; memT += 46 * s; }
      else if (m.state === 'starting') { const s = 1 / def.nodeIds.length; gpuT += 30 * s; cpuT += 35 * s; memT += 20 * s; }
    }
    n.gpu = clamp(n.gpu + (gpuT - n.gpu) * 0.2 + rand(2), 0, 100);
    n.cpu = clamp(n.cpu + (cpuT - n.cpu) * 0.15 + rand(2), 0, 100);
    n.mem = clamp(n.mem + (memT - n.mem) * 0.1 + rand(0.5), 0, 100);
    n.gpuTemp = clamp(n.gpuTemp + (34 + n.gpu * 0.52 - n.gpuTemp) * 0.05, 20, 105);
    n.cpuTemp = clamp(n.cpuTemp + (33 + n.cpu * 0.42 - n.cpuTemp) * 0.05, 20, 105);
    n.procs = buildProcs(n);
  }
  history.push({ t: Date.now(), prefill: Math.round(tp), input: Math.round(ti), output: Math.round(to) });
  if (history.length > 120) history.shift();
}, 1000);

// ---------- HTTP ----------
function send(res, code, body) {
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
  });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { send(res, 204, {}); return; }
  const url = new URL(req.url, 'http://x');

  if (req.method === 'GET' && url.pathname === '/api/cluster/state') {
    send(res, 200, { power, models, nodes, history, logs });
    return;
  }
  if (req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let p = {};
      try { p = JSON.parse(body || '{}'); } catch { /* ignore */ }
      console.log(`[gateway] POST ${url.pathname}`, p);
      if (url.pathname === '/api/cluster/power') {
        if (p.action === 'on') powerOn();
        else if (p.action === 'off') powerOff();
        else if (p.action === 'reboot') { powerOff(); setTimeout(powerOn, 2500); }
        send(res, 200, { ok: true });
      } else if (url.pathname === '/api/models/start') { startModel(p.modelId); send(res, 200, { ok: true }); }
      else if (url.pathname === '/api/models/stop') { stopModel(p.modelId); send(res, 200, { ok: true }); }
      else if (url.pathname === '/api/models/restart') { stopModel(p.modelId); setTimeout(() => startModel(p.modelId), 1800); send(res, 200, { ok: true }); }
      else send(res, 404, { error: 'unknown endpoint' });
    });
    return;
  }
  send(res, 404, { error: 'unknown endpoint' });
});

server.listen(PORT, () => {
  console.log(`[gateway] DGX Spark 控制面网关已启动: http://localhost:${PORT}`);
  startModel('qwen3-32b'); // 默认拉起一个模型
});
