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
 *
 * 数据模式（GATEWAY_DATA_MODE）：
 *   sim  （默认）内置模拟器产生全部数据
 *   real   模型吞吐按 config/cluster.config.json 中每个节点的 engines
 *          部署清单抓取真实引擎 /metrics 折算；节点 CPU/GPU/内存/温度/
 *          进程列表抓取 node-exporter / dcgm-exporter / process-exporter。
 *          抓不到的实例或节点自动降级为离线，不显示模拟数据。
 * 配置路径可用 CLUSTER_CONFIG 环境变量覆盖（测试用）。
 */
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { EngineSampler, normalizeServedModel } from './collectors/sampler.mjs';
import { NodeVitalsSampler } from './collectors/nodeVitals.mjs';
import { DiscoveryWatcher, fetchEndpointInfo, formatCtx } from './collectors/discovery.mjs';

const PORT = Number(process.env.PORT ?? 9000);
const DATA_MODE = process.env.GATEWAY_DATA_MODE ?? 'sim';

// 节点主机名清单与前端共用同一份配置：config/cluster.config.json
// 本地真实集群配置放 cluster.config.local.json（git 忽略，不入库），存在即优先；
// 也可用 CLUSTER_CONFIG 环境变量显式指定。
const __dirname = dirname(fileURLToPath(import.meta.url));
const defaultConfig = join(__dirname, '..', 'config', 'cluster.config.json');
const localConfig = join(__dirname, '..', 'config', 'cluster.config.local.json');
const configPath = process.env.CLUSTER_CONFIG ?? (existsSync(localConfig) ? localConfig : defaultConfig);
const clusterConfig = JSON.parse(readFileSync(configPath, 'utf8'));

// 多集群：每个 Cluster 跑一个网关实例，CLUSTER_ID 选择本实例服务哪个集群。
// 电源/模型指令只作用于本集群节点，天然按集群隔离。
// 旧版扁平格式（顶层 models/nodes）自动包装为单个 cluster。
const clusters = Array.isArray(clusterConfig.clusters) && clusterConfig.clusters.length > 0
  ? clusterConfig.clusters
  : [{ id: 'default', name: 'DGX Spark Cluster', models: clusterConfig.models ?? [], nodes: clusterConfig.nodes ?? [] }];
const CLUSTER_ID = process.env.CLUSTER_ID ?? clusters[0].id;
const clusterCfg = clusters.find((c) => c.id === CLUSTER_ID) ?? clusters[0];
if (!clusters.some((c) => c.id === CLUSTER_ID)) {
  console.warn(`[gateway] CLUSTER_ID="${CLUSTER_ID}" 未在配置中找到，回退到 ${clusterCfg.id}`);
}

const NODE_NAMES = clusterCfg.nodes.map(
  (n) => `${n.hostname}(${String(n.seq).padStart(2, '0')})`,
);
// 引擎部署清单：哪个节点跑哪个引擎、服务哪个模型
const deployments = clusterCfg.nodes.flatMap((n, nodeId) =>
  (n.engines ?? []).map((e) => ({
    nodeId, hostname: n.hostname, address: n.address ?? n.hostname,
    type: e.type, port: e.port, modelId: e.modelId, control: e.control ?? null,
  })),
);
// 模型目录：来自配置文件；部署节点由 engines 清单中的 modelId 反推（单一声明处）。
// real 模式下自动发现的模型会追加进 catalog（见 syncDiscoveredModels）。
const MODELS = (clusterCfg.models ?? []).map((m) => ({
  id: m.id,
  name: m.name,
  engine: m.engine,
  size: m.size ?? '—',
  quant: m.quant ?? '—',
  ctx: m.ctx ?? '—',
  nodeIds: [...new Set(deployments.filter((d) => d.modelId === m.id).map((d) => d.nodeId))],
  basePrefill: m.basePrefill ?? 1500,
  baseOutput: m.baseOutput ?? 80,
}));
const catalog = [...MODELS];

const rand = (s = 1) => (Math.random() - 0.5) * 2 * s;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---------- 状态 ----------
let power = 'on';
const models = {};
for (const m of catalog) models[m.id] = { state: 'stopped', prefill: 0, input: 0, output: 0, startedAt: null, autoRestart: false };
/** modelId → 调用接口信息（服务发现获得，或按部署地址推导）：{ api, webui, gateway, sillytavern } */
const modelEndpoints = new Map();
const nodes = clusterCfg.nodes.map((cfg, id) => ({
  id, name: NODE_NAMES[id], online: true,
  cpu: 12, gpu: 5, mem: 24, memTotalGB: cfg.memTotalGB ?? 128,
  cpuTemp: 39, gpuTemp: 37, upSecs: 3600 + id * 600, procs: [],
}));
const history = [];
const logs = [];
let phase = 0;

function log(level, msg) {
  logs.unshift({ t: Date.now(), level, msg });
  if (logs.length > 60) logs.length = 60;
  console.log(`[gateway] ${level}: ${msg}`);
}

// ---------- 服务发现（节点配了 discovery 时，启动先对齐一次）----------
const discoveryNodes = clusterCfg.nodes
  .map((n, nodeId) => ({ nodeId, hostname: n.hostname, url: n.discovery }))
  .filter((n) => typeof n.url === 'string' && n.url.length > 0);

/** 宽松归一化：仅留小写字母数字，用于发现名与目录 ID 的前缀匹配 */
const normId = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * 把发现结果应用到部署清单与模型目录；返回是否有变化。
 * 关键约束：只对齐「与发现模型匹配」的那一个部署——同节点同引擎的其它
 * 部署是备选 profile，不能被指向当前活跃引擎（否则会重复计数/误报）。
 * 匹配规则：目录 ID 与发现模型名归一化后互为前缀（qwen3.6-35b ↔ qwen36-35b-a3b）。
 */
function applyDiscoveryInfo(nodeId, info, { quiet = false } = {}) {
  let changed = false;
  const say = quiet ? () => {} : log;
  const disc = normId(info.model);
  const matched = catalog.filter((c) => {
    if (c.engine !== info.backend) return false;
    const cid = normId(c.id);
    return disc && (cid.startsWith(disc) || disc.startsWith(cid));
  });
  const matchedIds = new Set(matched.map((c) => c.id));

  // 对齐匹配模型的部署地址
  for (const dep of deployments.filter((d) => d.nodeId === nodeId && d.type === info.backend && matchedIds.has(d.modelId))) {
    if (dep.address !== info.host || dep.port !== info.port) {
      say('ok', `服务发现：${info.backend} 引擎地址 ${dep.address}:${dep.port} → ${info.host}:${info.port}`);
      dep.address = info.host;
      dep.port = info.port;
      changed = true;
    }
  }
  // 上下文元数据跟随
  const ctx = formatCtx(info.maxContext);
  if (ctx) {
    for (const cat of matched) {
      if (cat.ctx !== ctx) {
        say('ok', `服务发现：${cat.name} 上下文 ${cat.ctx} → ${ctx}`);
        cat.ctx = ctx;
        changed = true;
      }
    }
  }
  // 目录里没有这个模型：追加动态部署，连通后由 /v1/models 发现流程补全目录
  if (matched.length === 0 && info.model) {
    const { id } = normalizeServedModel(info.model);
    const exists = deployments.some((d) => d.nodeId === nodeId && d.type === info.backend && d.port === info.port);
    if (!exists) {
      deployments.push({ nodeId, hostname: discoveryNodes.find((n) => n.nodeId === nodeId)?.hostname ?? '', address: info.host, type: info.backend, port: info.port, modelId: id });
      say('ok', `服务发现：目录外模型 ${info.model}（${info.backend} @${info.host}:${info.port}），已追加动态部署`);
      changed = true;
    }
  }
  // 记录调用接口信息：OpenAI 兼容 API / WebUI / 网关 / 应用入口，供前端展示区使用
  if (matched.length > 0) {
    const urls = {
      api: info.raw?.openai_base_url ?? `http://${info.host}:${info.port}/v1`,
      webui: info.raw?.ui_url ?? null,
      gateway: info.raw?.gateway_base_url ?? null,
      sillytavern: info.raw?.sillytavern_url ?? null,
    };
    for (const c of matched) {
      if (JSON.stringify(modelEndpoints.get(c.id)) !== JSON.stringify(urls)) {
        modelEndpoints.set(c.id, urls);
        say('ok', `调用接口：${c.name} API=${urls.api}${urls.webui ? ` WebUI=${urls.webui}` : ''}`);
        changed = true;
      }
    }
  }
  return changed;
}

if (DATA_MODE === 'real' && discoveryNodes.length > 0) {
  for (const dn of discoveryNodes) {
    const info = await fetchEndpointInfo(dn.url); // 启动时对齐一次（.mjs 顶层 await）
    if (info) applyDiscoveryInfo(dn.nodeId, info);
    else log('warn', `服务发现失败：${dn.hostname} 的 ${dn.url} 三个端点均无响应，使用静态配置`);
  }
}

// ---------- 真实采集器（仅 GATEWAY_DATA_MODE=real）----------
const sampler = DATA_MODE === 'real'
  ? new EngineSampler(deployments, { onEvent: log })
  : null;
const vitalsSampler = DATA_MODE === 'real'
  ? new NodeVitalsSampler(
      clusterCfg.nodes.map((n, nodeId) => ({
        nodeId, hostname: n.hostname, address: n.address ?? n.hostname, exporters: n.exporters,
      })),
      { onEvent: log },
    )
  : null;
// 持续发现：profile 切换（模型/端口/上下文变化）后 30s 内自动跟随
const discoveryWatcher = DATA_MODE === 'real' && discoveryNodes.length > 0
  ? new DiscoveryWatcher(discoveryNodes, {
      onEvent: log,
      onChange: (nodeId, info) => {
        if (applyDiscoveryInfo(nodeId, info)) sampler?.updateDeployments(deployments);
      },
    })
  : null;
if (sampler || vitalsSampler) {
  sampler?.start();
  vitalsSampler?.start();
  discoveryWatcher?.start();
  log('info', `真实采集模式：${deployments.length} 个引擎实例 + ${clusterCfg.nodes.length} 个节点的 exporter`);
}

// ---------- 节点执行层（real 模式：SSH 下发真实命令）----------
/**
 * 在节点上执行 shell 命令（SSH 免密，BatchMode）。
 * 节点的 SSH 目标：配置 ssh 字段 > address > hostname。
 */
function sshRun(nodeCfg, command, timeoutMs = 30000) {
  const target = nodeCfg.ssh ?? nodeCfg.address ?? nodeCfg.hostname;
  return new Promise((resolve) => {
    execFile('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', target, command],
      { timeout: timeoutMs }, (err, stdout, stderr) => {
        if (err) resolve({ ok: false, error: (stderr || err.message).trim().slice(0, 300) });
        else resolve({ ok: true, output: String(stdout).trim().slice(0, 300) });
      });
  });
}

/** real 模式：对某模型的所有部署下发 control.start/stop */
async function execModelControl(id, action) {
  const def = catalog.find((d) => d.id === id);
  const deps = deployments.filter((d) => d.modelId === id);
  if (deps.length === 0) { log('warn', `${def?.name ?? id} 没有部署条目，无法控制`); return; }
  let dispatched = 0;
  for (const dep of deps) {
    const nodeCfg = clusterCfg.nodes[dep.nodeId];
    const cmd = dep.control?.[action];
    const nodeName = NODE_NAMES[dep.nodeId] ?? nodeCfg?.hostname;
    if (!cmd) { log('warn', `${def.name} 在 ${nodeName} 未配置 ${action} 控制命令，跳过`); continue; }
    dispatched++;
    log('info', `向 ${nodeName} 下发${action === 'start' ? '启动' : '停止'}命令（${def.name}）…`);
    const r = await sshRun(nodeCfg, cmd);
    if (r.ok) log('ok', `${nodeName} 已执行（${def.name} ${action}），等待引擎状态变化（10–60s）`);
    else log('warn', `${nodeName} 执行失败：${r.error}`);
  }
  if (dispatched === 0) log('warn', `${def.name} 没有任何可用的控制命令（在 engines[].control 中配置 start/stop）`);
}

// ---------- 模型控制 ----------
function startModel(id) {
  const m = models[id];
  const def = catalog.find((d) => d.id === id);
  if (!m || !def) return;
  if (DATA_MODE === 'real') { void execModelControl(id, 'start'); return; } // 状态由采集推导，引擎起来后自动转 running
  if (power !== 'on' || m.state === 'running' || m.state === 'starting') return;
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
  const def = catalog.find((d) => d.id === id);
  if (!m || !def) return;
  if (DATA_MODE === 'real') { void execModelControl(id, 'stop'); return; }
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
/**
 * real 模式电源控制：对本集群每个节点依次尝试
 *   1) pkexec —— 节点桌面弹出系统授权窗口，由在场用户点击授权（首选，无常驻特权）
 *   2) sudo -n —— sudoers 白名单通道（节点配了 NOPASSWD 时可用，无人值守场景）
 * 远程开机需要 WoL（机器关机后 SSH 不可达），节点未配 MAC 时仅告警。
 */
async function execPower(action) {
  const cmd = action === 'reboot' ? '/usr/sbin/reboot' : '/usr/sbin/poweroff';
  const verb = action === 'reboot' ? '重启' : '关机';
  for (const [nodeId, nodeCfg] of clusterCfg.nodes.entries()) {
    const name = NODE_NAMES[nodeId] ?? nodeCfg.hostname;
    log('info', `向 ${name} 发送${verb}请求：节点桌面将弹出授权窗口，等待用户确认（最长 2 分钟）…`);
    const r = await sshRun(nodeCfg, `DISPLAY=:0 pkexec ${cmd}`, 125000);
    if (r.ok) { log('ok', `${name}：${verb}已获用户授权执行`); continue; }
    log('warn', `${name}：pkexec 未完成（${r.error}），改试 sudoers 免密通道…`);
    const r2 = await sshRun(nodeCfg, `sudo -n ${cmd}`, 15000);
    if (r2.ok) log('ok', `${name}：${verb}已下发（sudoers 通道）`);
    else log('warn', `${name}：${verb}失败 — ${r2.error}`);
  }
}

function powerOff() {
  if (DATA_MODE === 'real') { void execPower('off'); return; }
  power = 'shutting';
  log('warn', '网关：集群关机序列');
  setTimeout(() => {
    power = 'off';
    for (const m of Object.values(models)) { m.state = 'stopped'; m.prefill = m.input = m.output = 0; }
    for (const n of nodes) n.online = false;
  }, 2000);
}
function powerOn() {
  if (DATA_MODE === 'real') { log('warn', 'real 模式：远程开机需要 Wake-on-LAN（节点未配置 MAC），暂无法执行'); return; }
  if (power === 'on' || power === 'booting') return;
  power = 'booting';
  log('info', '网关：集群开机');
  setTimeout(() => {
    power = 'on';
    for (const n of nodes) { n.online = true; n.upSecs = 0; }
    for (const def of catalog) if (models[def.id].autoRestart) startModel(def.id);
    log('ok', '网关：集群就绪');
  }, 4000);
}

// ---------- real 模式：自动发现的模型动态入目录 ----------
function syncDiscoveredModels() {
  if (!sampler) return;
  for (const d of sampler.discovered()) {
    if (models[d.modelId]) continue;
    models[d.modelId] = { state: 'running', prefill: 0, input: 0, output: 0, startedAt: null, autoRestart: false };
    const nodeIds = [...new Set(
      sampler.targets.filter((t) => (t.modelId ?? t.servedModel?.id) === d.modelId).map((t) => t.nodeId),
    )];
    catalog.push({
      id: d.modelId, name: d.name, engine: d.type,
      size: '—', quant: '—', ctx: '—',
      nodeIds, basePrefill: 1500, baseOutput: 80,
    });
    log('ok', `目录新增自动发现模型：${d.name}（${d.type} · ${nodeIds.length} 节点）`);
  }
}

// ---------- 1Hz 模拟 ----------
function buildProcs(n) {
  const procs = [
    { pid: 1, name: 'systemd', threads: 1, cpu: 0.3, gpu: 0, mem: 12 },
    { pid: 3200, name: 'dcgm-exporter', threads: 12, cpu: 1.5, gpu: 0, mem: 132 },
    { pid: 3100, name: 'node-exporter', threads: 8, cpu: 1.1, gpu: 0, mem: 48 },
  ];
  catalog.forEach((def, mi) => {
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
  syncDiscoveredModels(); // real 模式下把 /v1/models 新发现的模型并入目录
  const online = power === 'on';
  const phaseLoad = 0.75 + 0.25 * Math.sin(phase);

  let tp = 0, ti = 0, to = 0;
  for (const def of catalog) {
    const m = models[def.id];
    if (sampler) {
      // real 模式：模型状态完全由真实采集推导（引擎实例可达即 running），绝不留存模拟痕迹
      m.state = sampler.getModel(def.id).online > 0 ? 'running' : 'stopped';
    }
    if (m.state === 'running' && online) {
      if (sampler) {
        // 真实模式：吞吐来自采集器；该模型所有实例离线时吞吐衰减归 0
        const agg = sampler.getModel(def.id);
        if (agg.online > 0) {
          m.prefill = agg.prefill;
          m.input = agg.input;
          m.output = agg.output;
        } else {
          m.prefill *= 0.6; m.input *= 0.6; m.output *= 0.6;
        }
      } else {
        const t = def.basePrefill * phaseLoad;
        m.prefill = clamp(m.prefill + (t - m.prefill) * 0.3 + rand(60), 0, 99999);
        m.input = m.prefill * 0.82;
        m.output = clamp(m.output + (def.baseOutput * phaseLoad - m.output) * 0.25 + rand(3), 0, 9999);
      }
      tp += m.prefill; ti += m.input; to += m.output;
    } else {
      m.prefill *= 0.6; m.input *= 0.6; m.output *= 0.6;
    }
  }
  for (const n of nodes) {
    // 真实模式：vitals 全部来自节点 exporter，无模拟成分
    if (vitalsSampler) {
      const v = vitalsSampler.getNode(n.id);
      n.online = online && v.online === true;
      if (!n.online) {
        n.cpu *= 0.5; n.gpu *= 0.5; n.mem *= 0.7; n.procs = [];
        continue;
      }
      if (v.upSecs != null) n.upSecs = v.upSecs; else n.upSecs++;
      if (v.memTotalGB != null) n.memTotalGB = v.memTotalGB;
      if (v.cpu != null) n.cpu = v.cpu;
      if (v.gpu != null) n.gpu = v.gpu;
      if (v.mem != null) n.mem = v.mem;
      if (v.cpuTemp != null) n.cpuTemp = v.cpuTemp;
      if (v.gpuTemp != null) n.gpuTemp = v.gpuTemp;
      if (v.procs != null) n.procs = v.procs;
      continue;
    }
    if (!n.online) { n.cpu *= 0.5; n.gpu *= 0.5; n.mem *= 0.7; n.procs = []; continue; }
    n.upSecs++;
    let gpuT = 6, cpuT = 10, memT = 24;
    for (const def of catalog) {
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
/**
 * 模型的调用接口信息：优先服务发现结果；否则按部署地址推导
 * （OpenAI 兼容 API 为 http://addr:port/v1；llama.cpp 自带 WebUI 在同端口根路径）。
 */
function endpointsFor(modelId) {
  const known = modelEndpoints.get(modelId);
  if (known) return known;
  const dep = deployments.find((d) => d.modelId === modelId);
  if (!dep) return null;
  const base = `http://${dep.address}:${dep.port}`;
  return { api: `${base}/v1`, webui: dep.type === 'llamacpp' ? `${base}/` : null, gateway: null, sillytavern: null };
}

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
    const modelsView = {};
    for (const [id, m] of Object.entries(models)) modelsView[id] = { ...m, endpoints: endpointsFor(id) };
    send(res, 200, { power, cluster: { id: clusterCfg.id, name: clusterCfg.name }, catalog, models: modelsView, nodes, history, logs });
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
        else if (p.action === 'reboot') {
          if (DATA_MODE === 'real') void execPower('reboot');
          else { powerOff(); setTimeout(powerOn, 2500); }
        }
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
  console.log(`[gateway] ${clusterCfg.name} (${clusterCfg.id}) 控制面网关已启动: http://localhost:${PORT} · 数据模式 ${DATA_MODE}`);
  // sim 模式默认拉起一个模型让面板有数据；real 模式绝不虚构状态——模型状态由采集结果推导
  if (DATA_MODE !== 'real' && catalog.length > 0) startModel(catalog[0].id);
});
