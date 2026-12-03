interface Props {
  value: number;  // 0-100
  label: string;
  size?: number;
  color: string;
  track?: string;
}

/** SVG 环形仪表 */
export function Gauge({ value, label, size = 64, color, track = 'rgba(148,163,184,0.14)' }: Props) {
  const r = size / 2 - 5;
  const c = 2 * Math.PI * r;
  const frac = Math.min(100, Math.max(0, value)) / 100;
  return (
    <div className="gauge" style={{ width: size }}>
      <div className="gauge-ring">
        <svg width={size} height={size}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={6} />
          <circle
            cx={size / 2} cy={size / 2} r={r} fill="none"
            stroke={color} strokeWidth={6} strokeLinecap="round"
            strokeDasharray={c} strokeDashoffset={c * (1 - frac)}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
            style={{ transition: 'stroke-dashoffset 0.6s ease, stroke 0.3s ease' }}
          />
        </svg>
        <div className="gv mono">{Math.round(value)}<span style={{ fontSize: 9, opacity: 0.6 }}>%</span></div>
      </div>
      <div className="gl">{label}</div>
    </div>
  );
}

export function utilColor(v: number): string {
  if (v >= 90) return '#f87171';
  if (v >= 70) return '#fbbf24';
  return '#76b900';
}

export function tempColor(t: number): string {
  if (t >= 85) return '#f87171';
  if (t >= 70) return '#fbbf24';
  return '#d4d4d4';
}
