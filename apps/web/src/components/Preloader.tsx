import { useEffect, useRef, useState } from 'react';
import { bootGlowActive, bootProgress, endBoot, useBootStore } from '../lib/boot';
import { usePrefersReducedMotion } from '../lib/hooks';

const MIN_SHOW_MS = 900;
const FONT_WAIT_MS = 2500;
const FADE_MS = 520;

/**
 * Fog-lamp preloader with a percentage (protection.gr). index.html paints the same screen before
 * any JavaScript runs (0 to 60 %); this component continues from there, finishes at 100 % once the
 * first route and the fonts are ready, fades out and lets the hero start its headline reveal.
 * It only shows on the first landing visit of a session; otherwise it is invisible and instant.
 */
export function Preloader() {
  const [active] = useState(bootGlowActive);
  const routeReady = useBootStore((s) => s.routeReady);
  const markIntroReady = useBootStore((s) => s.markIntroReady);
  const reduce = usePrefersReducedMotion();
  const [pct, setPct] = useState(() => bootProgress());
  const [fading, setFading] = useState(false);
  const [gone, setGone] = useState(!active);
  const fontsReady = useRef(false);
  const startedAt = useRef(performance.now());

  useEffect(() => {
    if (!active) {
      markIntroReady();
      return;
    }
    const timeout = setTimeout(() => {
      fontsReady.current = true;
    }, FONT_WAIT_MS);
    void document.fonts.ready.then(() => {
      fontsReady.current = true;
    });
    return () => clearTimeout(timeout);
  }, [active, markIntroReady]);

  useEffect(() => {
    if (!active || gone) return;
    let raf = 0;
    let finishing = false;
    let value = pct;
    const tick = () => {
      const elapsed = performance.now() - startedAt.current;
      const ready = routeReady && fontsReady.current && (elapsed >= MIN_SHOW_MS || reduce);
      // Creep towards 90 while loading, then run to 100 once everything is ready.
      const target = ready ? 100 : 90;
      value += (target - value) * (ready ? 0.22 : 0.035);
      if (ready && value > 99.4) value = 100;
      setPct(Math.round(value));
      if (value >= 100 && !finishing) {
        finishing = true;
        setFading(true);
        markIntroReady();
        window.setTimeout(
          () => {
            endBoot();
            setGone(true);
          },
          reduce ? 0 : FADE_MS,
        );
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // `pct` is intentionally read once (continue from the static screen's value).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, gone, routeReady, reduce, markIntroReady]);

  if (gone) return null;
  return (
    <div
      className="kk-boot"
      role="progressbar"
      aria-label="Loading Kohra Kavach"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      style={{
        opacity: fading ? 0 : 1,
        transition: `opacity ${FADE_MS}ms ease-out`,
        pointerEvents: fading ? 'none' : 'auto',
      }}
    >
      <div className="kk-boot__glow" />
      <span className="kk-boot__pct">{pct}%</span>
    </div>
  );
}
