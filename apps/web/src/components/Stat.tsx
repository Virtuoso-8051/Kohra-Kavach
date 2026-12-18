import { animate, useInView, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { formatInt } from '../lib/format';
import { cn } from '../lib/cn';

/** A big number that counts up when scrolled into view (final value for reduced motion). */
export function CountUp({
  to,
  durationS = 1.6,
  format = formatInt,
  className,
}: {
  to: number;
  durationS?: number;
  format?: (n: number) => string;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true, margin: '0px 0px -10% 0px' });
  const reduce = useReducedMotion();
  const [value, setValue] = useState(reduce ? to : 0);
  useEffect(() => {
    if (!inView) return;
    if (reduce) {
      setValue(to);
      return;
    }
    const controls = animate(0, to, {
      duration: durationS,
      ease: [0.22, 1, 0.36, 1],
      onUpdate: setValue,
    });
    return () => controls.stop();
  }, [inView, reduce, to, durationS]);
  return (
    <span ref={ref} className={cn('tabular', className)} aria-label={format(to)}>
      <span aria-hidden>{format(value)}</span>
    </span>
  );
}

/** Large figure + caption + source, used for the three problem numbers. */
export function Stat({
  value,
  prefix,
  suffix,
  label,
  source,
  format,
  className,
}: {
  value: number;
  prefix?: string;
  suffix?: string;
  label: string;
  source: string;
  format?: (n: number) => string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'glass flex h-full flex-col rounded-[18px] p-6 transition-transform duration-300 hover:-translate-y-1 sm:p-8',
        className,
      )}
    >
      <p className="display-tight text-[clamp(3.2rem,7vw,6rem)] text-ink-900">
        {prefix}
        <CountUp to={value} {...(format ? { format } : {})} />
        {suffix}
      </p>
      <p className="mt-3 max-w-[30ch] text-[17px] leading-snug text-ink-800">{label}</p>
      <p className="label-caps mt-4 text-ink-400">{source}</p>
    </div>
  );
}
