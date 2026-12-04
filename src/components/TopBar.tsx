import { useEffect, useState } from 'react';
import { useSim } from '../hooks/useSim';
import { IconPause, IconPlay } from './icons';
import { cluster, setActiveCluster, CLUSTER_LIST } from '../api';

const POWER_LABEL: Record<string, { text: string; dot: string }> = {
  on: { text: '运行中', dot: 'dot-on' },
  off: { text: '已关机', dot: 'dot-off' },
  booting: { text: '开机中', dot: 'dot-busy' },
  shutting: { text: '关机中', dot: 'dot-busy' },
  rebooting: { text: '重启中', dot: 'dot-busy' },
};

export function TopBar() {
  const s = useSim();
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const p = POWER_LABEL[s.power];
  const running = Object.values(s.models).filter((m) => m.state === 'running').length;
  const online = s.nodes.filter((n) => n.online).length;
  const p2 = (x: number) => String(x).padStart(2, '0');

  return (
    <header className="glass topbar">
      <div className="brand">
        <div className="brand-mark"><img src="/nvidia-eye.png" alt="NVIDIA" className="brand-logo" /></div>
        <div>
          <h1>DGX Spark Cluster</h1>
          <small>推理集群监控控制台 · {s.nodes.length} 节点</small>
        </div>
      </div>
      <div className="topbar-spacer" />
      {CLUSTER_LIST.length > 1 && (
        <select
          className="cluster-select"
          value={s.cluster.id}
          onChange={(e) => setActiveCluster(e.target.value)}
          title="切换集群（电源与模型控制只作用于当前集群）"
          aria-label="切换集群"
        >
          {CLUSTER_LIST.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {c.nodeCount} 节点
            </option>
          ))}
        </select>
      )}
      <span className="pill"><span className={`dot ${p.dot}`} />集群{p.text}</span>
      <span className="pill"><span className={`dot ${online === s.nodes.length ? 'dot-on' : online === 0 ? 'dot-off' : 'dot-busy'}`} />节点 {online}/{s.nodes.length} 在线</span>
      <span className="pill"><span className={`dot ${running > 0 ? 'dot-on' : 'dot-off'}`} />{running} 个模型服务中</span>
      <button className="btn" onClick={() => cluster.togglePause()} title={s.paused ? '恢复实时数据流' : '暂停实时数据流'}>
        {s.paused ? <IconPlay size={14} /> : <IconPause size={14} />}
        {s.paused ? '恢复' : '暂停'}
      </button>
      <span className="clock mono">{now.getFullYear()}-{p2(now.getMonth() + 1)}-{p2(now.getDate())} {p2(now.getHours())}:{p2(now.getMinutes())}:{p2(now.getSeconds())}</span>
    </header>
  );
}
