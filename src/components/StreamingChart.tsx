import { useEffect, useRef } from 'react';
import type { Sample } from '../api';
import { fmtNum } from '../api';

interface Props {
  title: React.ReactNode;
  legend: string;
  unit: string;
  color: string;
  glow: string;
  history: Sample[];
  pick: (s: Sample) => number;
}

/** 实时流式面积图（Canvas，120s 滑动窗口） */
export function StreamingChart({ title, legend, unit, color, glow, history, pick }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const current = history.length ? pick(history[history.length - 1]) : 0;
  const avg = history.length ? history.reduce((a, s) => a + pick(s), 0) / history.length : 0;
  const peak = history.length ? Math.max(...history.map(pick)) : 0;

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = wrap.clientWidth, h = wrap.clientHeight;
      if (w === 0 || h === 0) return;
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr; canvas.height = h * dpr;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const padT = 10, padB = 4, padL = 4, padR = 4;
      const iw = w - padL - padR, ih = h - padT - padB;

      const maxV = Math.max(peak * 1.15, 1);

      // 网格
      ctx.strokeStyle = 'rgba(148,163,184,0.10)';
      ctx.lineWidth = 1;
      for (let i = 1; i <= 3; i++) {
        const y = padT + (ih * i) / 4;
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      }
      // Y 轴刻度（峰值）
      ctx.fillStyle = 'rgba(148,163,184,0.55)';
      ctx.font = '10px "Fira Code", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(fmtNum(maxV / 1.15), w - padR - 2, padT + 9);

      const n = history.length;
      if (n < 2) return;
      const N = 120;
      const xAt = (i: number) => padL + iw - ((n - 1 - i) / (N - 1)) * iw;
      const yAt = (v: number) => padT + ih - (v / maxV) * ih;

      // 面积填充
      const grad = ctx.createLinearGradient(0, padT, 0, h - padB);
      grad.addColorStop(0, glow);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.beginPath();
      ctx.moveTo(xAt(0), yAt(pick(history[0])));
      for (let i = 1; i < n; i++) ctx.lineTo(xAt(i), yAt(pick(history[i])));
      ctx.lineTo(xAt(n - 1), h - padB);
      ctx.lineTo(xAt(0), h - padB);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // 主线
      ctx.beginPath();
      ctx.moveTo(xAt(0), yAt(pick(history[0])));
      for (let i = 1; i < n; i++) ctx.lineTo(xAt(i), yAt(pick(history[i])));
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.8;
      ctx.shadowColor = color;
      ctx.shadowBlur = 6;
      ctx.stroke();
      ctx.shadowBlur = 0;

      // 当前值脉冲点
      const lx = xAt(n - 1), ly = yAt(pick(history[n - 1]));
      ctx.beginPath(); ctx.arc(lx, ly, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
      ctx.beginPath(); ctx.arc(lx, ly, 6.5, 0, Math.PI * 2);
      ctx.strokeStyle = color + '55'; ctx.lineWidth = 1.5; ctx.stroke();
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [history, pick, color, glow, peak]);

  return (
    <div className="glass chart-card" style={{ '--series': color } as React.CSSProperties}>
      <div className="chart-head">
        <div className="chart-title">
          <span style={{ color }}>{title}</span>
          <span className="chart-legend">{legend}</span>
        </div>
        <div className="chart-value" style={{ color }}>
          {fmtNum(current)}<span className="u">{unit}</span>
        </div>
      </div>
      <div className="chart-canvas-wrap" ref={wrapRef}>
        <canvas ref={canvasRef} aria-label={`${legend} 实时趋势图，当前值 ${fmtNum(current)} ${unit}`} role="img" />
      </div>
      <div className="chart-sub">
        <span>实时 <b style={{ color }}>{fmtNum(current)}</b></span>
        <span>均值 <b>{fmtNum(avg)}</b></span>
        <span>峰值 <b>{fmtNum(peak)}</b></span>
        <span>窗口 <b>120s</b></span>
      </div>
    </div>
  );
}
