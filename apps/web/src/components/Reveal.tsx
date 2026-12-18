import { motion, useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

/** Fade and slide up 16 px when scrolled into view (instant under prefers-reduced-motion). */
export function Reveal({
  children,
  className,
  delay = 0,
  y = 16,
}: {
  children: ReactNode;
  className?: string;
  delay?: number;
  y?: number;
}) {
  const reduce = useReducedMotion();
  if (reduce) return <div className={className}>{children}</div>;
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '0px 0px -8% 0px' }}
      transition={{ duration: 0.6, delay, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  );
}

/**
 * Headline whose words appear one by one (60 ms stagger); the last word can fade in grey
 * (Pilato). The full sentence stays available to screen readers and before `start`.
 */
export function WordReveal({
  text,
  className,
  start = true,
  accentLast = false,
  stagger = 0.06,
  as: Tag = 'h1',
}: {
  text: string;
  className?: string;
  start?: boolean;
  accentLast?: boolean;
  stagger?: number;
  as?: 'h1' | 'h2' | 'p';
}) {
  const reduce = useReducedMotion();
  const words = text.split(' ');
  return (
    <Tag className={className} aria-label={text}>
      {words.map((word, i) => {
        const last = accentLast && i === words.length - 1;
        return (
          <span
            key={`${word}-${i}`}
            aria-hidden
            className="inline-block overflow-hidden pb-[0.08em] align-top"
          >
            <motion.span
              className={cn('inline-block', last && 'text-ink-400')}
              initial={reduce ? false : { y: '105%', opacity: 0 }}
              animate={reduce || start ? { y: '0%', opacity: 1 } : { y: '105%', opacity: 0 }}
              transition={{ duration: 0.7, delay: i * stagger, ease: [0.22, 1, 0.36, 1] }}
            >
              {word}
            </motion.span>
            {i < words.length - 1 ? '\u00a0' : ''}
          </span>
        );
      })}
    </Tag>
  );
}
