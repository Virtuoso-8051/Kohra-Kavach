import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

/**
 * A landing-page section framed by thin dotted technical grid lines, with the numbered marker
 * "• 01 LABEL" (brand square + uppercase label).
 */
export function Section({
  id,
  index,
  label,
  children,
  className,
  tone = 'plain',
  labelledBy,
}: {
  id?: string;
  index?: number;
  label: string;
  children: ReactNode;
  className?: string;
  tone?: 'plain' | 'haze' | 'white';
  labelledBy?: string;
}) {
  return (
    <section
      id={id}
      aria-labelledby={labelledBy}
      className={cn(
        'relative',
        tone === 'haze' && 'haze',
        tone === 'white' && 'bg-white',
        className,
      )}
    >
      <div className="relative mx-auto max-w-[1320px] px-5 sm:px-8">
        <div
          aria-hidden
          className="dotted-v pointer-events-none absolute inset-y-0 left-5 w-px sm:left-8"
        />
        <div
          aria-hidden
          className="dotted-v pointer-events-none absolute inset-y-0 right-5 w-px sm:right-8"
        />
        <div className="relative px-5 py-20 sm:px-10 sm:py-28">
          <SectionLabel index={index}>{label}</SectionLabel>
          {children}
        </div>
      </div>
      <div aria-hidden className="dotted-h absolute inset-x-0 bottom-0 h-px" />
    </section>
  );
}

export function SectionLabel({ index, children }: { index?: number; children: ReactNode }) {
  return (
    <p className="label-caps mb-8 flex items-center gap-3 text-ink-600">
      <span aria-hidden className="size-1.5 bg-brand-500" />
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
