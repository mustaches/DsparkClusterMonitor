import type { EngineState } from '../sim/engine';

/**
 * 集群控制面统一接口。
 *
 * UI 组件只依赖此接口，不关心背后是模拟引擎还是真实集群。
 * 实现方：
 *   - SimEngine（src/sim/engine.ts）  内置模拟数据，默认
 *   - HttpAdapter（src/api/httpAdapter.ts） 真实集群 REST 网关
 */
export interface ClusterAdapter {
  /** 订阅状态变化，返回取消订阅函数（对接 React useSyncExternalStore） */
  subscribe(fn: () => void): () => void;
  /** 当前完整状态快照（每次变化 tickCount 自增） */
  getState(): EngineState;

  // ---------- 模型生命周期 ----------
  startModel(modelId: string): void;
  stopModel(modelId: string): void;
  restartModel(modelId: string): void;

  // ---------- 集群电源 ----------
  powerOn(): void;
  shutdown(): void;
  reboot(): void;

  // ---------- 数据流 ----------
  togglePause(): void;
}
