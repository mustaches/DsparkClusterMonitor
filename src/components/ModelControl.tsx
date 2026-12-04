import { useState } from 'react';
import { useSim } from '../hooks/useSim';
import { cluster, ENGINES, fmtNum, type EngineId, type ModelRuntime } from '../api';
import { IconLayers, IconPlay, IconStop, IconReboot } from './icons';

const IDLE: ModelRuntime = { state: 'stopped', prefill: 0, input: 0, output: 0, startedAt: null, autoRestart: false };

const STATE_BADGE: Record<string, { cls: string; text: string }> = {
  running: { cls: 'badge-running', text: '运行中' },
  stopped: { cls: 'badge-stopped', text: '已停止' },
  starting: { cls: 'badge-busy', text: '启动中' },
  stopping: { cls: 'badge-busy', text: '停止中' },
};

/** 单行接口信息：标签 + URL + 复制按钮；WebUI 类入口可点击打开 */
function EndpointRow({ label, url, openable }: { label: string; url: string; openable?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // 非安全上下文（http 局域网）回退
      const ta = document.createElement('textarea');
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch { /* 忽略 */ }
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  return (
    <div className="endpoint-row">
      <span className="endpoint-label">{label}</span>
      {openable ? (
        <a className="endpoint-url mono" href={url} target="_blank" rel="noreferrer" title="在新窗口打开">{url}</a>
      ) : (
        <span className="endpoint-url mono">{url}</span>
      )}
      <button className={`endpoint-copy ${copied ? 'ok' : ''}`} onClick={copy} title="复制地址">
        {copied ? '✓' : '⧉'}
      </button>
    </div>
  );
}

export function ModelControl() {
  const s = useSim();
  const [engine, setEngine] = useState<EngineId>('vllm');

  // 模型目录由数据源下发（sim 配置 / 真实网关自动发现），前端不写死
  const models = s.catalog.filter((m) => m.engine === engine);
  const powerOn = s.power === 'on';

  // 头部 chip：显示当前运行中模型的 OpenAI 兼容接口地址（服务发现下发）
  const activeApi = s.catalog
    .map((d) => s.models[d.id])
    .find((m) => m?.state === 'running' && m.endpoints?.api)?.endpoints?.api;
  let apiHost = '未连接';
  if (activeApi) {
    try { apiHost = new URL(activeApi).host; } catch { apiHost = activeApi; }
  }

  return (
    <section className="glass panel" aria-label="推理引擎与模型控制">
      <div className="panel-head">
        <div className="section-title"><span className="icon-chip"><IconLayers size={14} /></span>推理引擎 / 模型</div>
        <span className="node-chip mono">OpenAI API {apiHost}</span>
      </div>

      <div className="engine-tabs" role="tablist" aria-label="选择推理引擎">
        {ENGINES.map((e) => (
          <button
            key={e.id}
            role="tab"
            aria-selected={engine === e.id}
            className={`engine-tab ${engine === e.id ? 'active' : ''}`}
            onClick={() => setEngine(e.id)}
          >
            {e.label} <span className="ver mono">{e.version}</span>
          </button>
        ))}
      </div>

      <div className="model-list">
        {models.map((def) => {
          const m = s.models[def.id] ?? IDLE;
          const badge = STATE_BADGE[m.state];
          const busyState = m.state === 'starting' || m.state === 'stopping';
          return (
            <div key={def.id} className={`model-card ${m.state === 'running' ? 'running' : ''} ${busyState ? 'busy' : ''}`}>
              <div className="model-top">
                <span className="model-name">{def.name}</span>
                <span className={`badge ${badge.cls}`}>
                  {busyState && <span className="dot dot-busy" style={{ width: 6, height: 6 }} />}
                  {m.state === 'running' && <span className="dot dot-on" style={{ width: 6, height: 6 }} />}
                  {badge.text}
                </span>
              </div>

              <div className="model-meta">
                <span className="tag">{def.size}</span>
                <span className="tag">{def.quant}</span>
                <span className="tag">ctx {def.ctx}</span>
                <span className="tag">{def.nodeIds.length} 节点</span>
              </div>

              <div className="model-stats">
                <div className="stat-cell"><div className="k">预填充</div><div className="v">{fmtNum(m.prefill)}<span className="u">tok/s</span></div></div>
                <div className="stat-cell"><div className="k">输入</div><div className="v">{fmtNum(m.input)}<span className="u">tok/s</span></div></div>
                <div className="stat-cell"><div className="k">输出</div><div className="v">{fmtNum(m.output)}<span className="u">tok/s</span></div></div>
              </div>

              {m.state === 'running' && m.endpoints && (m.endpoints.api || m.endpoints.webui) && (
                <div className="endpoint-area">
                  <div className="endpoint-title">调用接口</div>
                  {m.endpoints.api && <EndpointRow label="API" url={m.endpoints.api} />}
                  {m.endpoints.webui && <EndpointRow label="WebUI" url={m.endpoints.webui} openable />}
                  {m.endpoints.gateway && m.endpoints.gateway !== m.endpoints.api && (
                    <EndpointRow label="网关 API" url={m.endpoints.gateway} />
                  )}
                  {m.endpoints.sillytavern && <EndpointRow label="SillyTavern" url={m.endpoints.sillytavern} openable />}
                </div>
              )}

              <div className="model-actions">
                <button
                  className="btn btn-accent"
                  disabled={!powerOn || m.state === 'running' || busyState}
                  onClick={() => cluster.startModel(def.id)}
                  title="启动模型服务"
                >
                  <IconPlay size={12} />启动
                </button>
                <button
                  className="btn btn-warn"
                  disabled={!powerOn || m.state !== 'running'}
                  onClick={() => cluster.restartModel(def.id)}
                  title="重启模型服务"
                >
                  <IconReboot size={12} />重启
                </button>
                <button
                  className="btn btn-danger"
                  disabled={m.state === 'stopped' || busyState}
                  onClick={() => cluster.stopModel(def.id)}
                  title="停止模型服务"
                >
                  <IconStop size={12} />停止
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {!powerOn && (
        <p style={{ fontSize: 12, color: 'var(--amber)' }}>集群处于{s.power === 'off' ? '关机' : '电源切换'}状态，模型操作暂不可用。</p>
      )}
    </section>
  );
}
