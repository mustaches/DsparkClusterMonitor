import { useSim } from '../hooks/useSim';
import { fmtTime } from '../api';
import { IconTerminal } from './icons';

export function EventLog() {
  const s = useSim();
  return (
    <section className="glass panel" aria-label="事件日志">
      <div className="panel-head">
        <div className="section-title"><span className="icon-chip"><IconTerminal size={14} /></span>事件日志</div>
        <span className="node-chip mono">{s.logs.length} 条</span>
      </div>
      <div className="log-list">
        {s.logs.map((l, i) => (
          <div key={`${l.t}-${i}`} className={`log-item ${l.level}`}>
            <span className="lt">{fmtTime(l.t)}</span>
            <span className="lm">{l.msg}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
