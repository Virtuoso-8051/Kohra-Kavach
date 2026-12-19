import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { usePrefersReducedMotion } from '../lib/hooks';

const ValleyScene = lazy(() => import('./valley/ValleyScene'));

const isLite = () =>
  typeof window !== 'undefined' &&
  (window.innerWidth < 820 || matchMedia('(pointer: coarse)').matches);

function webgl(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') ?? c.getContext('webgl'));
  } catch {
    return false;
  }
}

/**
 * The 3D valley (react-three-fiber): mounts after the first paint so it never delays the page, only
 * with WebGL, and as a lighter, still or phone version where needed. The CSS background below stays
 * underneath as the fallback and the first frame.
 */
function Valley() {
  const reduce = usePrefersReducedMotion();
  const [on, setOn] = useState(false);
  const [lite, setLite] = useState(isLite);
  useEffect(() => {
    if (!webgl()) return;
    const id = window.setTimeout(() => setOn(true), 350);
    const onResize = () => setLite(isLite());
    window.addEventListener('resize', onResize);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener('resize', onResize);
    };
  }, []);
  if (!on) return null;
  return (
    <div className="absolute inset-0" data-testid="valley-bg" data-lite={lite} data-still={reduce}>
      <Suspense fallback={null}>
        <ValleyScene lite={lite} still={reduce} />
      </Suspense>
    </div>
  );
}

/** Soft drifting specks (deterministic positions so SSR/renders are stable). */
function useSpecks(n: number) {
  return useMemo(
    () =>
      Array.from({ length: n }, (_, i) => {
        const r = (k: number) => {
          const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
          return x - Math.floor(x);
        };
        return {
          left: `${(r(1) * 100).toFixed(1)}%`,
          size: 3 + r(2) * 7,
          delay: -r(3) * 18,
          duration: 14 + r(4) * 14,
          dx: (r(5) - 0.5) * 120,
          hue:
            r(6) < 0.5
              ? 'rgb(14 118 255 / 0.35)'
              : r(6) < 0.8
                ? 'rgb(20 184 166 / 0.35)'
                : 'rgb(252 194 2 / 0.4)',
        };
      }),
    [n],
  );
}

/**
 * The living background of the marketing pages: a misty blue, teal, lavender and warm gradient with
 * four large blurred light blobs that drift, a faint engineering grid and slow rising light specks.
 * Transforms and opacity only (compositor), fixed behind everything, disabled by reduced motion.
 */
export function AmbientBackground({
  lite = false,
  valley = false,
}: {
  lite?: boolean;
  valley?: boolean;
}) {
  const specks = useSpecks(lite ? 8 : 22);
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden"
      data-testid="ambient-bg"
    >
      <div className="absolute inset-0 bg-[linear-gradient(160deg,#dbe8fa_0%,#e6f1f5_30%,#e9e7f8_62%,#f5ebe0_100%)]" />
      <div className="absolute -left-[10%] -top-[12%] h-[70vmax] w-[70vmax] animate-blob-a rounded-full bg-[radial-gradient(closest-side,rgb(120_170_255/0.55),transparent)] will-change-transform" />
      <div className="absolute -right-[15%] top-[10%] h-[60vmax] w-[60vmax] animate-blob-b rounded-full bg-[radial-gradient(closest-side,rgb(94_214_196/0.5),transparent)] will-change-transform" />
      <div className="absolute -bottom-[20%] left-[5%] h-[65vmax] w-[65vmax] animate-blob-c rounded-full bg-[radial-gradient(closest-side,rgb(167_150_245/0.45),transparent)] will-change-transform" />
      <div className="absolute -bottom-[10%] right-[0%] h-[45vmax] w-[45vmax] animate-blob-a rounded-full bg-[radial-gradient(closest-side,rgb(252_208_140/0.5),transparent)] will-change-transform" />
      <div className="ambient-grid absolute inset-0" />
      {valley && <Valley />}
      {specks.map((s, i) => (
        <span
          key={i}
          className="absolute bottom-0 animate-drift rounded-full will-change-transform"
          style={{
            left: s.left,
            width: s.size,
            height: s.size,
            background: s.hue,
            boxShadow: `0 0 ${s.size * 3}px ${s.hue}`,
            animationDelay: `${s.delay}s`,
            animationDuration: `${s.duration}s`,
            ['--dx' as string]: `${s.dx}px`,
          }}
        />
      ))}
    </div>
  );
}
