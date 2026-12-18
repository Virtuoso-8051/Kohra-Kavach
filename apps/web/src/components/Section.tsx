import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export type Tint = 'none' | 'sky' | 'teal' | 'lav' | 'warm';

const TINT: Record<Tint, string> = {
  none: '',
  sky: 'bg-[linear-gradient(180deg,transparent,rgb(160_196_245/0.28)_40%,transparent)]',
  teal: 'bg-[linear-gradient(180deg,transparent,rgb(120_214_200/0.26)_40%,transparent)]',
  lav: 'bg-[linear-gradient(180deg,transparent,rgb(170_156_245/0.26)_40%,transparent)]',
  warm: 'bg-[linear-gradient(180deg,transparent,rgb(250_212_160/0.3)_40%,transparent)]',
};

/** A landing-page section: a soft colour wash over the living background, numbered marker "• 01". */
export function Section({
  id,
  index,
  label,
  children,
  className,
  tint = 'none',
  labelledBy,
  bare = false,
}: {
  id?: string;
  index?: number;
  label: string;
  children: ReactNode;
  className?: string;
  tint?: Tint;
  labelledBy?: string;
  /** No inner padding wrapper (the child manages its own layout, e.g. a sticky scroll story). */
  bare?: boolean;
}) {
  return (
    <section id={id} aria-labelledby={labelledBy} className={cn('relative', TINT[tint], className)}>
      <div className="mx-auto max-w-[1320px] px-5 sm:px-8">
        <div className={cn('relative', bare ? 'pt-20 sm:pt-28' : 'py-20 sm:px-4 sm:py-28')}>
          <SectionLabel index={index}>{label}</SectionLabel>
          {children}
        </div>
      </div>
    </section>
  );
}

export function SectionLabel({ index, children }: { index?: number; children: ReactNode }) {
  return (
    <p className="label-caps mb-8 flex items-center gap-3 text-ink-600">
      <span
        aria-hidden
        className="size-2 rounded-[2px] bg-brand-500 shadow-[0_0_10px_rgb(14_118_255/0.7)]"
      />
      {index !== undefined && (
        <span className="tabular text-ink-400">{String(index).padStart(2, '0')}</span>
      )}
      <span>{children}</span>
    </p>
  );
}

export function SectionTitle({
  id,
  children,
  className,
}: {
  id?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <h2
      id={id}
      className={cn(
        'display-tight max-w-4xl text-[clamp(2.4rem,5.4vw,4.6rem)] text-ink-900',
        className,
      )}
    >
      {children}
    </h2>
  );
}
