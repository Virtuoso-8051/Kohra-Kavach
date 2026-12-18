import { animate } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

/** A number that eases to its new value. `data-value` always holds the exact target. */
export function AnimatedNumber({
  value,
  reduceMotion,
  className,
  testId,
}: {
  value: number;
  reduceMotion: boolean;
  className?: string;
  testId?: string;
}) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    if (reduceMotion || from.current === value) {
      from.current = value;
      setShown(value);
      return;
    }
    const controls = animate(from.current, value, {
      duration: 0.55,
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
  }, [value, reduceMotion]);
  return (
    <span data-testid={testId} data-value={value} className={className} aria-label={String(value)}>
      <span aria-hidden>{Math.round(shown)}</span>
    </span>
  );
}
