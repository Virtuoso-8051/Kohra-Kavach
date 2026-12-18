import type { ReactNode } from 'react';
import { Badge } from './Badge';
import { Button, LinkArrow } from './Button';
import { FogLayer } from './FogLayer';

/** Design-system placeholder for pages that land in a later phase (Control Room, Fog Lab, Replay). */
export function ComingSoon({
  eyebrow,
  title,
  description,
  bullets,
  nextTo,
  nextLabel,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  bullets: readonly string[];
  nextTo: string;
  nextLabel: string;
  children?: ReactNode;
}) {
  return (
    <main id="main" className="haze relative min-h-[70svh] overflow-hidden">
      <FogLayer lamp={false} />
      <div className="relative mx-auto max-w-[1320px] px-5 py-24 sm:px-8">
        <p className="label-caps mb-6 flex items-center gap-3 text-ink-600">
          <span aria-hidden className="size-1.5 bg-brand-500" />
          {eyebrow}
        </p>
        <h1 className="display-tight max-w-3xl text-[clamp(2.6rem,6vw,5rem)] text-ink-900">
          {title}
        </h1>
        <p className="mt-6 max-w-xl text-[19px] leading-relaxed text-ink-600">{description}</p>
        <div className="mt-6">
          <Badge kind="DEMO">In build</Badge>
        </div>
        <ul className="mt-10 grid max-w-3xl gap-3 sm:grid-cols-2">
          {bullets.map((b) => (
            <li
              key={b}
              className="rounded-[6px] border border-mist-200 bg-white/80 p-4 text-[15px] text-ink-800 shadow-[var(--shadow-card)]"
            >
              {b}
            </li>
          ))}
        </ul>
        {children}
        <div className="mt-12 flex flex-wrap items-center gap-6">
          <Button to={nextTo}>{nextLabel}</Button>
          <LinkArrow to="/">Back to the story</LinkArrow>
        </div>
      </div>
    </main>
  );
}
