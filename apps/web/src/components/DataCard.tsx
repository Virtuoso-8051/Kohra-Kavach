import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { Badge, type BadgeKind } from './Badge';

/** Dark-blue live data card (Sharplink): title, big value, optional sparkline. */
export function DataCard({
  title,
  value,
  unit,
  badge,
  points,
  footer,
  className,
}: {
  title: string;
  value: string;
  unit?: string;
  badge?: BadgeKind;
  points?: readonly number[];
  footer?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'rounded-[6px] bg-gradient-to-br from-brand-900 to-brand-700 p-5 text-white shadow-[var(--shadow-lift)]',
        className,
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="label-caps text-white/70">{title}</p>
        {badge && <Badge kind={badge} className="border-white/30 bg-white/10 !text-white" />}
      </div>
      <p className="mt-3 flex items-baseline gap-1.5">
        <span className="tabular text-[44px] font-light leading-none tracking-tight">{value}</span>
        {unit && <span className="text-[15px] text-white/70">{unit}</span>}
      </p>
      {points && points.length > 1 && <Sparkline points={points} />}
      {footer && <div className="mt-3 text-[13px] text-white/70">{footer}</div>}
    </div>
  );
}

function Sparkline({ points }: { points: readonly number[] }) {
  const w = 240;
  const h = 56;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const d = points
    .map(
      (p, i) =>
        `${i === 0 ? 'M' : 'L'}${((i / (points.length - 1)) * w).toFixed(1)} ${(h - 4 - ((p - min) / span) * (h - 8)).toFixed(1)}`,
    )
    .join(' ');
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="mt-4 h-14 w-full"
      aria-hidden
      preserveAspectRatio="none"
    >
      <path
        d={d}
        fill="none"
        stroke="#9DC4FF"
        strokeWidth="2"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}
