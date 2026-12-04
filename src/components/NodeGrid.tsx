import { useSim } from '../hooks/useSim';
import { fmtUptime } from '../api';
import { Gauge, utilColor, tempColor } from './Gauge';
import { IconTemp, IconGauge } from './icons';

export function NodeGrid() {
  const s = useSim();

  return (
    <section className="nodes-area" aria-label="节点资源监控">
      <div className="section-title" style={{ paddingLeft: 4 }}>
        <span className="icon-chip"><IconGauge size={14} /></span>节点资源 · CPU / GPU / 统一内存 / 温度
      </div>
      <div className="node-grid">
        {s.nodes.map((n) => (
          <div key={n.id} className={`glass node-card ${n.online ? '' : 'offline'}`}>
            <div className="node-head">
              <span className={`dot ${n.online ? 'dot-on' : 'dot-off'}`} />
              <span className="name">{n.name}</span>
              <span className="node-chip">{n.online ? fmtUptime(n.upSecs) : 'OFFLINE'}</span>
            </div>

            <div className="gauge-row">
              <Gauge value={n.cpu} label="CPU" color={utilColor(n.cpu)} />
              <Gauge value={n.gpu} label="GPU" color={utilColor(n.gpu)} />
              <Gauge value={n.mem} label="MEM" color={utilColor(n.mem)} />
            </div>

            <div className="mem-bar-wrap">
              <div className="mem-bar-label">
                <span>统一内存 {n.memTotalGB}GB</span>
                <span className="mono">{((n.mem / 100) * n.memTotalGB).toFixed(0)} GB / {Math.round(n.mem)}%</span>
              </div>
              <div className="mem-bar"><div style={{ width: `${n.mem}%` }} /></div>
            </div>

            <div className="temp-row">
              <div className="temp-cell">
                <span style={{ color: tempColor(n.cpuTemp) }}><IconTemp size={15} /></span>
                <span className="tk">CPU 温度</span>
                <span className="tv" style={{ color: tempColor(n.cpuTemp) }}>{n.cpuTemp.toFixed(1)}°C</span>
              </div>
              <div className="temp-cell">
                <span style={{ color: tempColor(n.gpuTemp) }}><IconTemp size={15} /></span>
                <span className="tk">GPU 温度</span>
                <span className="tv" style={{ color: tempColor(n.gpuTemp) }}>{n.gpuTemp.toFixed(1)}°C</span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
