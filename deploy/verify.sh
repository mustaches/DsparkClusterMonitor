#!/usr/bin/env bash
# ============================================================
# 集群采集就绪验证 —— 在【运行网关的机器】上执行
#
#   bash verify.sh                      # 校验配置里所有节点 + 所有引擎实例
#
# 逐节点检查三个 exporter，逐引擎实例检查 /metrics 与模型名发现，
# 输出一份「能不能上 real 模式」的清单。
# ============================================================
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG="${CLUSTER_CONFIG:-${SCRIPT_DIR}/../config/cluster.config.json}"
CLUSTER_ID_FILTER="${CLUSTER_ID:-}"

command -v node >/dev/null || { echo "需要 Node.js（>=18）"; exit 1; }
[[ -f "$CONFIG" ]] || { echo "找不到配置文件：$CONFIG"; exit 1; }

node --input-type=module - "$CONFIG" "$CLUSTER_ID_FILTER" <<'EOF'
import { readFileSync } from 'node:fs';

const [configPath, clusterFilter] = process.argv.slice(2);
const raw = JSON.parse(readFileSync(configPath, 'utf8'));
const clusters = Array.isArray(raw.clusters) && raw.clusters.length > 0
  ? raw.clusters
  : [{ id: 'default', name: 'DGX Spark Cluster', nodes: raw.nodes ?? [] }];
const PORTS = { node: 9100, dcgm: 9400, process: 9256 };
const EXPECT = {
  node: 'node_cpu_seconds_total',
  dcgm: 'DCGM_FI_DEV_GPU_UTIL',
  process: 'namedprocess_namegroup_cpu_seconds_total',
};

async function probe(url, metric) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return `HTTP ${res.status}`;
    const text = await res.text();
    return text.includes(metric) ? null : `缺少指标 ${metric}`;
  } catch (e) { return e.message; }
}

let fail = 0;
for (const c of clusters) {
  if (clusterFilter && c.id !== clusterFilter) continue;
  console.log(`\n集群 ${c.name} (${c.id}) · ${c.nodes.length} 节点`);
  for (const n of c.nodes) {
    const p = { ...PORTS, ...(n.exporters ?? {}) };
    const name = `${n.hostname}(${String(n.seq).padStart(2, '0')})`;
    const parts = [];
    for (const kind of ['node', 'dcgm', 'process']) {
      const err = await probe(`http://${n.hostname}:${p[kind]}/metrics`, EXPECT[kind]);
      if (err) { fail++; parts.push(`${kind}:✗ ${err}`); } else parts.push(`${kind}:✓`);
    }
    console.log(`  ${name}  ${parts.join('  ')}`);
    for (const e of n.engines ?? []) {
      const port = e.port ?? { vllm: 8000, sglang: 30000, llamacpp: 8080 }[e.type];
      const err = await probe(`http://${n.hostname}:${port}/metrics`, ':prompt_tokens_total');
      const label = `${e.type}:${port}${e.modelId ? ` (${e.modelId})` : ' (自动发现)'}`;
      if (err) { fail++; console.log(`    引擎 ${label}  ✗ ${err}`); }
      else console.log(`    引擎 ${label}  ✓`);
    }
  }
}
console.log(fail === 0 ? '\n✓ 全部就绪，可以 GATEWAY_DATA_MODE=real 启动网关' : `\n✗ ${fail} 项未就绪（面板会按降级规则显示离线）`);
process.exit(fail === 0 ? 0 : 1);
EOF
