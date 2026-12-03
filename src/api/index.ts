import { SimEngine } from '../sim/engine';
import { HttpAdapter } from './httpAdapter';
import type { ClusterAdapter } from './types';

/**
 * 适配器工厂：按环境变量选择数据源。
 *
 *   VITE_CLUSTER_API_MODE=mock  → 内置模拟引擎（默认，无需任何服务）
 *   VITE_CLUSTER_API_MODE=http  → 真实集群 REST 网关
 *   VITE_CLUSTER_API_BASE       → 网关地址（http 模式必填）
 *   VITE_CLUSTER_API_TOKEN      → 可选 Bearer Token
 */
function createAdapter(): ClusterAdapter {
  const mode = import.meta.env.VITE_CLUSTER_API_MODE ?? 'mock';
  if (mode === 'http') {
    return new HttpAdapter({
      baseUrl: import.meta.env.VITE_CLUSTER_API_BASE ?? 'http://localhost:9000',
      token: import.meta.env.VITE_CLUSTER_API_TOKEN,
      pollIntervalMs: Number(import.meta.env.VITE_CLUSTER_POLL_MS ?? 1000),
    });
  }
  return new SimEngine();
}

/** UI 层唯一入口：所有组件通过 cluster 调用控制方法与状态 */
export const cluster: ClusterAdapter = createAdapter();

// 统一对外再导出，组件只需从 '../api' 一处导入
export type { ClusterAdapter } from './types';
export {
  MODELS,
  ENGINES,
  NODE_NAMES,
  fmtNum,
  fmtUptime,
  fmtTime,
} from '../sim/engine';
export type {
  EngineState,
  EngineId,
  EngineMeta,
  ModelDef,
  ModelRuntime,
  ModelState,
  PowerState,
  NodeRuntime,
  ProcInfo,
  Sample,
  LogEntry,
} from '../sim/engine';
