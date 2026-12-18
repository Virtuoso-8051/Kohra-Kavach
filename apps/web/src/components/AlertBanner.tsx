import { AlertTriangle, Info, OctagonAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import type { AlertLevel } from '@kk/core/protocol';
import { cn } from '../lib/cn';

const ICON: Record<Exclude<AlertLevel, 'NONE'>, typeof Info> = {
  ADVISORY: Info,
  WARNING: AlertTriangle,
  CRITICAL: OctagonAlert,
};

/** A level-coloured banner (palette aware via the .lvl classes). Announced politely to assistive tech. */
export function AlertBanner({
  level,
  title,
  children,
  className,
}: {
  level: AlertLevel;
  title: string;
  children?: ReactNode;
  className?: string;
}) {
  const Icon = level === 'NONE' ? null : ICON[level];
  return (
    <div
      data-level={level}
      role={level === 'CRITICAL' ? 'alert' : 'status'}
      className={cn('lvl flex items-start gap-3 rounded-[6px] border p-4', className)}
    >
      {Icon && <Icon className="mt-0.5 size-6 shrink-0" aria-hidden />}
      <div className="min-w-0">
        <p className="text-[17px] font-semibold leading-tight">{title}</p>
        {children && <div className="mt-1 text-[15px] opacity-90">{children}</div>}
      </div>
    </div>
  );
}
