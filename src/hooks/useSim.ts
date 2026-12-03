import { useSyncExternalStore } from 'react';
import { sim } from '../sim/engine';

// 引擎状态为可变对象，用 tickCount 作为快照版本号驱动重渲染
export function useSim() {
  useSyncExternalStore(sim.subscribe, () => sim.getState().tickCount);
  return sim.getState();
}
