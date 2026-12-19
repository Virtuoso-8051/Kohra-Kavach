import { Link } from 'react-router';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { WordReveal } from '../../components/Reveal';
import { useBootStore } from '../../lib/boot';
import { Journey } from './Journey';
import { useLiveStatus } from './useLiveStatus';

export function Hero() {
  const introReady = useBootStore((s) => s.introReady);

  return (
    <section className="relative overflow-x-clip" aria-labelledby="hero-title">
      <div className="relative mx-auto max-w-[1320px] px-5 pb-5 pt-6 sm:px-8 sm:pt-10">
        <LiveStatusPill />
        <div className="grid items-end gap-x-12 gap-y-6 lg:grid-cols-[minmax(0,8fr)_minmax(0,3.6fr)]">
          <WordReveal
            text="Invisible brake lights for India's fog highways"
            start={introReady}
            className="display-tight text-[clamp(2.3rem,4.3vw,3.9rem)] text-ink-900"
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

      <Journey />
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
