import { mpsToKmh } from '@kk/core/alert';
import { t, type Lang } from '../../lib/i18n';
import { cn } from '../../lib/cn';

const R = 88;
const C = 2 * Math.PI * R;
const SWEEP = 0.75;
const START_DEG = 135;
const MAX_KMH = 120;
/** Over the safe speed by up to this much shows amber; beyond it red. */
const AMBER_BAND_KMH = 15;

export type SpeedState = 'under' | 'over' | 'far-over';

export function speedState(speedKmh: number, safeKmh: number): SpeedState {
  const over = speedKmh - safeKmh;
  if (over <= 0) return 'under';
  return over <= AMBER_BAND_KMH ? 'over' : 'far-over';
}

const STROKE: Record<SpeedState, string> = {
  under: 'var(--d-safe)',
  over: 'var(--d-warning)',
  'far-over': 'var(--d-critical)',
};

/** Giant current speed in a ring that marks the physics safe speed for the fog. */
export function SpeedRing({
  speedMps,
  safeSpeedMps,
  lang,
}: {
  speedMps: number;
  safeSpeedMps: number;
  lang: Lang;
}) {
  const kmh = Math.round(mpsToKmh(speedMps));
  // Unknown visibility (no fog data yet in live mode): no safe-speed mark, never "over".
  const safeKnown = Number.isFinite(safeSpeedMps);
  const safeKmh = safeKnown ? Math.round(mpsToKmh(safeSpeedMps)) : MAX_KMH;
  const state = safeKnown ? speedState(mpsToKmh(speedMps), safeKmh) : 'under';
  const frac = Math.min(1, mpsToKmh(speedMps) / MAX_KMH);
  const safeFrac = Math.min(1, safeKmh / MAX_KMH);
  const tickDeg = START_DEG + 360 * SWEEP * safeFrac;
  const over = Math.max(0, kmh - safeKmh);
  const status = !safeKnown
    ? t(lang, 'drive.safeUnknown')
    : state === 'under'
      ? t(lang, 'drive.underSafe')
      : t(lang, 'drive.overSafe', { n: over });

  return (
    <div className="flex flex-col items-center">
      <div
        className="drive-ring relative aspect-square [container-type:inline-size]"
        role="img"
        aria-label={`${kmh} ${t(lang, 'drive.kmh')}. ${t(lang, 'drive.safeSpeed')} ${safeKnown ? `${safeKmh} ${t(lang, 'drive.kmh')}` : '—'}. ${status}`}
        data-testid="speed-ring"
        data-state={state}
      >
        <svg viewBox="0 0 200 200" className="absolute inset-0 size-full" aria-hidden>
          <circle
            cx="100"
            cy="100"
            r={R}
            fill="none"
            stroke="var(--d-track)"
            strokeWidth="14"
            strokeLinecap="round"
            strokeDasharray={`${C * SWEEP} ${C}`}
            transform={`rotate(${START_DEG} 100 100)`}
          />
          <circle
            cx="100"
            cy="100"
            r={R}
            fill="none"
            stroke={STROKE[state]}
            strokeWidth="14"
            strokeLinecap="round"
            strokeDasharray={`${Math.max(0.001, C * SWEEP * frac)} ${C}`}
            transform={`rotate(${START_DEG} 100 100)`}
            style={{ transition: 'stroke 300ms, stroke-dasharray 120ms linear' }}
          />
          <g transform={`rotate(${tickDeg} 100 100)`} visibility={safeKnown ? 'visible' : 'hidden'}>
            <line
              x1={100 + R - 14}
              y1="100"
              x2={100 + R + 14}
              y2="100"
              stroke="var(--d-text)"
              strokeWidth="4"
              strokeLinecap="butt"
            />
          </g>
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span
            className="tabular font-semibold leading-none tracking-tight text-[max(96px,34cqw)]"
            data-testid="speed-value"
          >
            {kmh}
          </span>
          <span className="mt-1 text-[clamp(16px,6cqw,24px)] font-medium text-d-muted">
            {t(lang, 'drive.kmh')}
          </span>
        </div>
      </div>
      <p
        className="mt-1 text-center text-[clamp(17px,2.9svh,26px)] font-semibold leading-tight"
        data-testid="safe-speed"
      >
        {t(lang, 'drive.safeSpeed')}{' '}
        <span className="tabular" data-testid="safe-speed-kmh">
          {safeKnown ? safeKmh : '—'}
        </span>{' '}
        {safeKnown && t(lang, 'drive.kmh')}
        <span
          className={cn(
            'block text-[0.72em] font-medium',
            state === 'under'
              ? 'text-d-safe'
              : state === 'over'
                ? 'text-d-warning'
                : 'text-d-critical',
          )}
        >
          {status}
        </span>
      </p>
    </div>
  );
}
