import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export type ChipState = 'ok' | 'warn' | 'bad' | 'idle' | 'info';

const DOT: Record<ChipState, string> = {
  ok: 'bg-d-safe',
  warn: 'bg-d-warning',
  bad: 'bg-d-critical',
  idle: 'bg-d-muted',
  info: 'bg-d-advisory',
};

/** Compact status pill (GPS, motion, network, fog...). Colour dot plus text, never colour alone. */
export function StatusChip({
  label,
  value,
  state,
  icon,
  className,
  testId,
}: {
  label: string;
  value: string;
  state: ChipState;
  icon?: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <span
      data-testid={testId}
      data-state={state}
      className={cn(
        'inline-flex min-h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-d-border bg-d-surface px-3 text-[13px] font-medium text-d-text',
        className,
      )}
    >
      {icon ?? <span aria-hidden className={cn('size-2 rounded-full', DOT[state])} />}
      {label && <span className="text-d-muted">{label}</span>}
      {value && <span>{value}</span>}
    </span>
  );
}
