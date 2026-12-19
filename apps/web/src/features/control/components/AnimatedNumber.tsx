import { animate } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { usePrefersReducedMotion } from '../../../lib/hooks';

/** A number that eases to each new value (exact value in data-value and the accessible label). */
export function AnimatedNumber({
  value,
  format = (n) => String(Math.round(n)),
  className,
  testId,
}: {
  value: number;
  format?: (n: number) => string;
  className?: string;
  testId?: string;
}) {
  const reduce = usePrefersReducedMotion();
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    if (reduce || from.current === value) {
      from.current = value;
      setShown(value);
      return;
    }
    const controls = animate(from.current, value, {
      duration: 0.6,
      ease: [0.22, 1, 0.36, 1],
      onUpdate: (v) => {
        from.current = v;
        setShown(v);
      },
      onComplete: () => {
        from.current = value;
        setShown(value);
      },
    });
    return () => controls.stop();
  }, [value, reduce]);
  return (
    <span data-testid={testId} data-value={value} className={className} aria-label={format(value)}>
      <span aria-hidden>{format(shown)}</span>
    </span>
  );
}
