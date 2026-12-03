interface IconProps { size?: number; className?: string; }

const base = (size: number) => ({
  width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
  stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
});

export const IconChip = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <rect x="4" y="4" width="16" height="16" rx="2" /><rect x="9" y="9" width="6" height="6" />
    <path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3" />
  </svg>
);

export const IconPower = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="M12 2v10" /><path d="M18.4 6.6a9 9 0 1 1-12.8 0" /></svg>
);

export const IconReboot = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" /><path d="M3 21v-5h5" /></svg>
);

export const IconPlay = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><polygon points="6 3 20 12 6 21 6 3" fill="currentColor" stroke="none" /></svg>
);

export const IconStop = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none" /></svg>
);

export const IconGauge = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="m12 14 4-4" /><path d="M3.34 19a10 10 0 1 1 17.32 0" /></svg>
);

export const IconTemp = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z" /></svg>
);

export const IconServer = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><rect x="2" y="2" width="20" height="8" rx="2" /><rect x="2" y="14" width="20" height="8" rx="2" /><path d="M6 6h.01M6 18h.01" /></svg>
);

export const IconActivity = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></svg>
);

export const IconLayers = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z" /><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65" /><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65" /></svg>
);

export const IconArrowIn = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></svg>
);

export const IconArrowOut = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="M12 21V9" /><path d="m7 14 5-5 5 5" /><path d="M5 3h14" /></svg>
);

export const IconBolt = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" /></svg>
);

export const IconWarn = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" /><path d="M12 9v4M12 17h.01" /></svg>
);

export const IconPause = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" /><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" /></svg>
);

export const IconTerminal = ({ size = 16, className }: IconProps) => (
  <svg {...base(size)} className={className}><path d="m4 17 6-6-6-6" /><path d="M12 19h8" /></svg>
);
