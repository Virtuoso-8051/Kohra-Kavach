import { ChevronDown } from 'lucide-react';
import { lazy, useState } from 'react';
import { Link } from 'react-router';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { WordReveal } from '../../components/Reveal';
import { Slider } from '../../components/Slider';
import { useBootStore } from '../../lib/boot';
import { FOG_LABEL_EN, fogCategoryOf } from '../../lib/fog';
import { formatInt } from '../../lib/format';
import { usePrefersReducedMotion } from '../../lib/hooks';

import { SceneFallback } from './SceneFallback';
import { SceneSlot } from './SceneBoundary';
import { readSafeSpeed } from './SafeSpeed';
import { useLiveStatus } from './useLiveStatus';
import { useLite } from './scene/useLite';

const HeroStage = lazy(() => import('./scene/HeroScene'));

export function Hero() {
  const introReady = useBootStore((s) => s.introReady);
  const reduce = usePrefersReducedMotion();
  const lite = useLite();
  const [vis, setVis] = useState(160);
  const safe = readSafeSpeed(vis).safeKmh;

  return (
    <section className="relative overflow-hidden" aria-labelledby="hero-title">
      <div className="relative mx-auto max-w-[1320px] px-5 pb-6 pt-8 sm:px-8 sm:pt-12">
        <LiveStatusPill />
        <div className="grid items-end gap-x-12 gap-y-6 lg:grid-cols-[minmax(0,8fr)_minmax(0,3.6fr)]">
          <WordReveal
            text="Invisible brake lights for India's fog highways"
            start={introReady}
            className="display-tight text-[clamp(2.4rem,4.9vw,4.4rem)] text-ink-900"
          />
          <div>
            <p lang="hi" className="text-[clamp(1.05rem,1.6vw,1.3rem)] font-medium text-brand-700">
              कोहरा कवच
            </p>
            <p className="mt-2 text-[clamp(1rem,1.3vw,1.12rem)] leading-relaxed text-ink-600">
              When a vehicle stops in fog, every Kohra Kavach phone behind it on the same
              carriageway hears a warning in about a second, and every driver sees the physics-based
              safe speed for the fog.
            </p>
            <div className="mt-5">
              <Button href="#story" variant="secondary" data-testid="cta-story">
                See how it works
              </Button>
            </div>
          </div>
        </div>
      </div>

      <div className="relative mx-auto max-w-[1320px] px-3 pb-16 sm:px-8 sm:pb-24">
        <div className="glass glass-glow relative overflow-hidden rounded-[22px] p-2 sm:p-3">
          <div
            className="relative h-[min(70svh,620px)] min-h-[380px] overflow-hidden rounded-[16px] bg-[#c9d8ee]"
            data-testid="hero-scene"
          >
            <SceneSlot text="3D preview unavailable. The safe-speed slider still works.">
              <HeroStage
                className="absolute inset-0"
                lite={lite}
                frozen={reduce}
                visibilityM={vis}
                fallback={
                  <SceneFallback text="3D preview needs WebGL. The safe-speed slider below still works." />
                }
              />
            </SceneSlot>
            <div className="pointer-events-none absolute left-3 top-3 sm:left-5 sm:top-5">
              <span className="glass inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[13px] font-medium text-ink-800">
                <span aria-hidden className="size-2 animate-ping-soft rounded-full bg-warning" />
                Slow down: stopped traffic ahead
                <Badge kind="SIMULATED" className="ml-1" />
              </span>
            </div>
            <div className="glass absolute inset-x-3 bottom-3 rounded-[14px] p-3 sm:inset-x-auto sm:bottom-5 sm:left-5 sm:w-[min(430px,50%)] sm:p-4">
              <div className="flex items-end justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <Slider
                    label="Fog visibility"
                    unit="m"
                    value={vis}
                    min={20}
                    max={300}
                    step={10}
                    onChange={setVis}
                    valueText={`${vis} metres, ${FOG_LABEL_EN[fogCategoryOf(vis)]}`}
                    testId="hero-visibility"
                    fillColor="var(--color-brand-500)"
                  />
                </div>
                <div className="shrink-0 text-right">
                  <p className="label-caps text-ink-600">Safe speed</p>
                  <p className="tabular text-[34px] font-light leading-none tracking-tight text-ink-900">
                    <span data-testid="hero-safe-speed">{formatInt(safe)}</span>
                    <span className="ml-1 text-[14px] text-ink-600">km/h</span>
                  </p>
                </div>
              </div>
            </div>
            <a
              href="#problem"
              aria-label="Scroll down"
              className="absolute bottom-4 right-4 hidden size-11 items-center justify-center rounded-full bg-white/60 text-ink-900 backdrop-blur transition-transform hover:translate-y-0.5 sm:inline-flex"
            >
              <ChevronDown className="size-5" aria-hidden />
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Real status from the backend: vehicles seen on telemetry and active hazards. No fixed numbers. */
function LiveStatusPill() {
  const { vehicles, simulated, hazards } = useLiveStatus();
  const live = vehicles > 0;
  return (
    <div
      className="glass mb-6 inline-flex flex-wrap items-center gap-x-3 gap-y-1 rounded-full py-1.5 pl-2 pr-4"
      data-testid="hero-status"
      data-live={live ? 'true' : 'false'}
    >
      {live && (
        <>
          <Badge kind="LIVE" />
          <span className="text-[14px] text-ink-800" data-testid="hero-status-counts">
            {vehicles} {vehicles === 1 ? 'vehicle' : 'vehicles'} live · {hazards}{' '}
            {hazards === 1 ? 'hazard' : 'hazards'}
            {simulated > 0 && (
              <span className="text-ink-600">
                {' '}
                ({simulated === vehicles ? 'all' : simulated} simulated)
              </span>
            )}
          </span>
        </>
      )}
      <Link
        to="/control"
        data-testid="hero-control-link"
        className="text-[14px] font-medium text-brand-700 underline decoration-brand-500/40 underline-offset-4 hover:decoration-brand-700"
      >
        {live ? 'Open Control Room →' : 'Control Room →'}
      </Link>
    </div>
  );
}
