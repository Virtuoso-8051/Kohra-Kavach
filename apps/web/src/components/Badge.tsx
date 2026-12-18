import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export type BadgeKind = 'DEMO' | 'SIMULATED' | 'LIVE';

const STYLE: Record<BadgeKind, string> = {
  DEMO: 'border-ink-900/20 bg-white text-ink-900',
  SIMULATED: 'border-brand-500/40 bg-brand-500/10 text-brand-700',
  LIVE: 'border-safe/40 bg-safe/10 text-safe-strong',
};

/** Honesty marker: DEMO (scripted), SIMULATED (model output), LIVE (real sensors / backend). */
export function Badge({
  kind,
  children,
  className,
}: {
  kind: BadgeKind;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <span
      data-badge={kind}
      className={cn(
        'label-caps inline-flex items-center gap-1.5 rounded-[2px] border px-2 py-1 leading-none',
        STYLE[kind],
        className,
      )}
    >
      {kind === 'LIVE' && <span aria-hidden className="size-1.5 rounded-full bg-safe" />}
      {children ?? kind}
    </span>
  );
}
