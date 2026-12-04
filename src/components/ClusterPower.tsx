import { useState } from 'react';
import { useSim } from '../hooks/useSim';
import { cluster, fmtUptime } from '../api';
import { IconPower, IconReboot, IconWarn, IconServer } from './icons';

type PendingAction = 'shutdown' | 'reboot' | null;

export function ClusterPower() {
  const s = useSim();
  const [pending, setPending] = useState<PendingAction>(null);

  const isOn = s.power === 'on';
  const busy = s.power === 'booting' || s.power === 'shutting' || s.power === 'rebooting';

  const confirm = () => {
    if (pending === 'shutdown') cluster.shutdown();
    if (pending === 'reboot') cluster.reboot();
    setPending(null);
  };

  return (
    <section className="glass panel" aria-label="集群电源控制">
      <div className="panel-head">
        <div className="section-title"><span className="icon-chip"><IconServer size={14} /></span>集群电源</div>
        <span className="node-chip mono">IPMI / Redfish</span>
      </div>

      <div className="cluster-mini">
        {s.nodes.map((n) => (
          <div className="mini-node" key={n.id}>
            <div className="name">
              <span className={`dot ${n.online ? 'dot-on' : 'dot-off'}`} style={{ width: 6, height: 6 }} />
              {n.name}
            </div>
            <div className="sub mono">{n.online ? 'up ' + fmtUptime(n.upSecs) : 'offline'}</div>
          </div>
        ))}
      </div>

      <div className="power-grid">
        <button className="btn btn-accent" disabled={isOn || busy} onClick={() => cluster.powerOn()}>
          <IconPower size={14} />开机
        </button>
        <button className="btn btn-warn" disabled={!isOn} onClick={() => setPending('reboot')}>
          <IconReboot size={14} />重启
        </button>
        <button className="btn btn-danger" disabled={!isOn} onClick={() => setPending('shutdown')}>
          <IconPower size={14} />关机
        </button>
      </div>

      {pending && (
        <div className="modal-mask" onClick={() => setPending(null)}>
          <div className="glass modal" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ color: pending === 'shutdown' ? '#fca5a5' : '#fcd34d' }}>
              <IconWarn size={18} />
              {pending === 'shutdown' ? `确认关闭「${s.cluster.name}」？` : `确认重启「${s.cluster.name}」？`}
            </h3>
            <p>
              {pending === 'shutdown'
                ? `将停止全部推理服务并关闭该集群的 ${s.nodes.length} 台节点，进行中的请求会被中断。其他集群不受影响。`
                : `将重启该集群的 ${s.nodes.length} 台节点，运行中的模型服务会在节点恢复后自动拉起。其他集群不受影响。`}
            </p>
            <div className="modal-actions">
              <button className="btn" onClick={() => setPending(null)} autoFocus>取消</button>
              <button className={`btn ${pending === 'shutdown' ? 'btn-danger' : 'btn-warn'}`} onClick={confirm}>
                确认{pending === 'shutdown' ? '关机' : '重启'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
