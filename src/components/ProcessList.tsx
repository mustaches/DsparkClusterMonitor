import { useState } from 'react';
import { useSim } from '../hooks/useSim';
import type { ProcInfo } from '../api';
import { utilColor } from './Gauge';
import { IconActivity } from './icons';

type TopFilter = 10 | 20 | 0; // 0 = 全部
type SortKey = 'score' | 'pid' | 'name' | 'cpu' | 'gpu' | 'mem';

const FILTERS: Array<{ v: TopFilter; label: string }> = [
  { v: 10, label: '前 10' },
  { v: 20, label: '前 20' },
  { v: 0, label: '全部' },
];

const SORT_LABEL: Record<SortKey, string> = {
  score: '资源占用', pid: 'PID', name: '名称', cpu: 'CPU', gpu: 'GPU', mem: '内存',
};

// 行高约 29px，表头约 33px：前10/前20 完整展开，全部 显示 20 行 + 滚动
const ROW_H = 29;
const HEAD_H = 33;
const scrollMaxHeight = (top: TopFilter) => HEAD_H + (top === 0 ? 20 : top) * ROW_H;

function fmtMem(mb: number): string {
  if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB';
  return Math.round(mb) + ' MB';
}

function cmp(a: ProcInfo, b: ProcInfo, key: SortKey): number {
  switch (key) {
    case 'name': return a.name.localeCompare(b.name, 'en');
    case 'pid': return a.pid - b.pid;
    case 'score': return (a.cpu + a.gpu) - (b.cpu + b.gpu);
    default: return a[key] - b[key];
  }
}

export function ProcessList() {
  const s = useSim();
  const [nodeId, setNodeId] = useState(0);
  const [top, setTop] = useState<TopFilter>(10);
  const [sortKey, setSortKey] = useState<SortKey>('score');
  const [sortAsc, setSortAsc] = useState(false);

  const node = s.nodes[nodeId];
  const sorted = [...node.procs].sort((a, b) => (sortAsc ? cmp(a, b, sortKey) : -cmp(a, b, sortKey)));
  const shown = top === 0 ? sorted : sorted.slice(0, top);

  const clickSort = (k: SortKey) => {
    if (sortKey === k) {
      setSortAsc(!sortAsc);
    } else {
      setSortKey(k);
      // PID / 名称默认升序，资源类默认降序
      setSortAsc(k === 'pid' || k === 'name');
    }
  };

  const thSort = (k: SortKey, label: string, width?: number) => (
    <th style={width ? { width } : undefined}>
      <button
        className={`th-sort ${sortKey === k ? 'active' : ''}`}
        onClick={() => clickSort(k)}
        title={`按${label}排序`}
      >
        {label}
        <span className="th-arrow">{sortKey === k ? (sortAsc ? '↑' : '↓') : '↕'}</span>
      </button>
    </th>
  );

  return (
    <section className="glass panel procs-area" aria-label="线程列表">
      <div className="panel-head">
        <div className="section-title">
          <span className="icon-chip"><IconActivity size={14} /></span>线程列表 · 按{SORT_LABEL[sortKey]}{sortAsc ? '升序' : '降序'}
        </div>
        <div className="seg" role="group" aria-label="显示数量">
          {FILTERS.map((f) => (
            <button
              key={f.v}
              className={`seg-btn ${top === f.v ? 'active' : ''}`}
              onClick={() => setTop(f.v)}
              aria-pressed={top === f.v}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="engine-tabs node-tabs" role="tablist" aria-label="选择节点">
        {s.nodes.map((n) => (
          <button
            key={n.id}
            role="tab"
            aria-selected={nodeId === n.id}
            className={`engine-tab ${nodeId === n.id ? 'active' : ''}`}
            onClick={() => setNodeId(n.id)}
          >
            <span className={`dot ${n.online ? 'dot-on' : 'dot-off'}`} style={{ width: 6, height: 6 }} />
            {n.name}
          </button>
        ))}
      </div>

      {!node.online ? (
        <p style={{ fontSize: 12, color: 'var(--fg-muted)', padding: '18px 0', textAlign: 'center' }}>
          {node.name} 已离线，无线程数据
        </p>
      ) : (
        <div className="proc-wrap">
          <div className="proc-scroll" style={{ maxHeight: scrollMaxHeight(top) }}>
            <table className="proc-table">
              <thead>
                <tr>
                  {thSort('pid', 'PID', 64)}
                  {thSort('name', '进程 / 线程')}
                  <th style={{ width: 70 }}>线程数</th>
                  {thSort('cpu', 'CPU', 96)}
                  {thSort('gpu', 'GPU', 96)}
                  {thSort('mem', '内存', 100)}
                </tr>
              </thead>
              <tbody>
                {shown.map((p) => (
                  <tr key={p.pid}>
                    <td className="mono dim">{p.pid}</td>
                    <td className="mono proc-name">{p.name}</td>
                    <td className="mono dim">{p.threads}</td>
                    <td>
                      <div className="proc-meter">
                        <div className="proc-meter-track">
                          <div style={{ width: `${Math.min(100, p.cpu)}%`, background: utilColor(p.cpu) }} />
                        </div>
                        <span className="mono" style={{ color: utilColor(p.cpu) }}>{p.cpu.toFixed(1)}%</span>
                      </div>
                    </td>
                    <td>
                      <div className="proc-meter">
                        <div className="proc-meter-track">
                          <div style={{ width: `${Math.min(100, p.gpu)}%`, background: utilColor(p.gpu) }} />
                        </div>
                        <span className="mono" style={{ color: p.gpu > 0.05 ? utilColor(p.gpu) : 'var(--fg-muted)' }}>
                          {p.gpu > 0.05 ? p.gpu.toFixed(1) + '%' : '—'}
                        </span>
                      </div>
                    </td>
                    <td className="mono dim">{p.mem > 0 ? fmtMem(p.mem) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="proc-foot mono">
            显示 {shown.length} / {sorted.length} 个线程 · {node.name}
          </div>
        </div>
      )}
    </section>
  );
}
