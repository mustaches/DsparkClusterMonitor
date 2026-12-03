import { useSyncExternalStore } from 'react';
import { cluster } from '../api';

// 适配器状态为可变对象，用 tickCount 作为快照版本号驱动重渲染
export function useSim() {
  useSyncExternalStore(cluster.subscribe, () => cluster.getState().tickCount);
  return cluster.getState();
}
