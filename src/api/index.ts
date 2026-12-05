import {
  SimEngine,
  CLUSTERS,
  deriveCluster,
  type ClusterConfig,
  type EngineState,
} from '../sim/engine';
import { HttpAdapter } from './httpAdapter';
import type { ClusterAdapter } from './types';

/**
 * 多集群管理器。
 *
 * config/cluster.config.json 的 clusters 数组里每个元素是一个独立的
 * Spark Cluster（单台 Spark 独立工作 = 1 节点的 cluster）：
 *
 *   mock 模式 → 每个 cluster 一个独立的 SimEngine，状态互不影响
 *   http 模式 → 直连该 cluster 声明的 baseUrl 网关
 *
 * 电源与模型控制指令只发往当前集群的适配器，天然按集群隔离，
 * 不会广播到网络里的其他 Cluster。
 */

export interface ClusterInfo {
  id: string;
  name: string;
  nodeCount: number;
  baseUrl?: string;
}

/** 集群清单（供顶栏切换器渲染） */
export const CLUSTER_LIST: ClusterInfo[] = CLUSTERS.map((c) => ({
  id: c.id,
  name: c.name,
  nodeCount: c.nodes.length,
  baseUrl: c.baseUrl,
}));

function createAdapter(c: ClusterConfig): ClusterAdapter {
  const mode = import.meta.env.VITE_CLUSTER_API_MODE ?? 'mock';
  if (mode === 'http') {
    const derived = deriveCluster(c);
    // 运行时覆盖（桌面版端口自适应时使用）：?gw=http://127.0.0.1:<port>
    const runtimeBase = typeof location !== 'undefined'
      ? new URLSearchParams(location.search).get('gw')
      : null;
    return new HttpAdapter({
      baseUrl: runtimeBase ?? c.baseUrl ?? import.meta.env.VITE_CLUSTER_API_BASE ?? 'http://localhost:9000',
      token: import.meta.env.VITE_CLUSTER_API_TOKEN,
      pollIntervalMs: Number(import.meta.env.VITE_CLUSTER_POLL_MS ?? 1000),
      clusterHint: { id: c.id, name: c.name },
      nodeNames: derived.nodeNames,
      memGB: derived.memGB,
    });
  }
  return new SimEngine(c);
}

class ClusterManager implements ClusterAdapter {
  private active: ClusterAdapter;
  private activeId: string;
  private listeners = new Set<() => void>();
  /** 每个集群的适配器常驻缓存：切走不销毁，状态（电源/模型）在后台保持 */
  private adapters = new Map<string, ClusterAdapter>();

  constructor() {
    this.activeId = CLUSTERS[0].id;
    this.active = this.adapterFor(CLUSTERS[0]);
  }

  private adapterFor(c: ClusterConfig): ClusterAdapter {
    let adapter = this.adapters.get(c.id);
    if (!adapter) {
      adapter = createAdapter(c);
      adapter.subscribe(() => {
        // 只转发当前集群的状态变化，后台集群静默运行
        if (c.id === this.activeId) this.listeners.forEach((l) => l());
      });
      this.adapters.set(c.id, adapter);
    }
    return adapter;
  }

  /** 当前集群 id */
  get currentId() {
    return this.activeId;
  }

  /** 切换集群：适配器常驻，状态保留；电源/模型指令只发往当前集群 */
  setActiveCluster(id: string) {
    if (id === this.activeId) return;
    const cfg = CLUSTERS.find((c) => c.id === id);
    if (!cfg) return;
    this.activeId = id;
    this.active = this.adapterFor(cfg);
    this.listeners.forEach((l) => l());
  }

  // ---------- ClusterAdapter 委托 ----------
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  getState = (): EngineState => this.active.getState();

  startModel = (modelId: string) => this.active.startModel(modelId);
  stopModel = (modelId: string) => this.active.stopModel(modelId);
  restartModel = (modelId: string) => this.active.restartModel(modelId);
  powerOn = () => this.active.powerOn();
  shutdown = () => this.active.shutdown();
  reboot = () => this.active.reboot();
  togglePause = () => this.active.togglePause();
}

/** UI 层唯一入口：所有组件通过 cluster 调用控制方法与状态 */
export const cluster = new ClusterManager();

/** 切换当前集群 */
export function setActiveCluster(id: string) {
  cluster.setActiveCluster(id);
}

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
