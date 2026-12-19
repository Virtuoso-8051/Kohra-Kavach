import { mpsToKmh } from '@kk/core/alert';
import { Square } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { t, type Lang } from '../../lib/i18n';
import { Beacon, beaconText } from './Beacon';
import type { Beacon as BeaconState } from './beaconState';
import { ds } from './strings';

export type DotState = 'ok' | 'warn' | 'bad' | 'idle';

export interface StatusDot {
  id: string;
  /** Short visible text ("Online", "GPS ±5 m", "Fog: Clear"). */
  text: string;
  state: DotState;
  /** Longer accessible name, when the short text is not self-explanatory. */
  label?: string;
}

const DOT: Record<DotState, string> = {
  ok: 'bg-d-safe',
  warn: 'bg-d-warning',
  bad: 'bg-d-critical',
  idle: 'bg-d-muted',
};

/**
 * The running journey's bottom panel: my speed (and the fog safe speed ONLY when visibility limits
 * it) | the beacon | Stop, then the beacon's one line, then one small status row (connection, GPS,
 * fog, phones in my vehicle) with the "Why?" link. Thumb-reachable, no text truncated at 360 px.
 */
export function DrivePanel({
  lang,
  beacon,
  speedMps,
  safeKmh,
  dots,
  onWhy,
  onStop,
  navigating = false,
}: {
  lang: Lang;
  beacon: BeaconState;
  speedMps: number;
  /** Fog safe speed when it limits (below the road limit), else null: nothing is shown. */
  safeKmh: number | null;
  dots: readonly StatusDot[];
  onWhy: () => void;
  onStop: () => void;
  navigating?: boolean;
}): ReactNode {
  const kmh = Math.round(mpsToKmh(Math.max(0, speedMps)));
  const over = safeKmh !== null && kmh > safeKmh;
  const line = beaconText(lang, beacon.line, navigating);
  return (
    <div
      className="kk-glass kk-panel"
      data-testid="drive-strip"
      data-tone={beacon.tone}
      data-over={over ? 'yes' : 'no'}
      data-alarm={beacon.pulse === 'fast' ? 'yes' : 'no'}
    >
      <div className="kk-panel-row">
        <div
          className="kk-panel-speed"
          role="group"
          aria-label={`${ds(lang, 'speed')} ${kmh} ${t(lang, 'drive.kmh')}${
            safeKmh !== null
              ? ` · ${t(lang, 'drive.safeSpeed')} ${safeKmh} ${t(lang, 'drive.kmh')}`
              : ''
          }`}
        >
          <span
            data-testid="speed-value"
            className={cn(
              'kk-speed-num tabular font-extrabold leading-none tracking-tight',
              over && 'text-d-critical',
            )}
          >
            {kmh}
          </span>
          <span className="mt-0.5 whitespace-nowrap text-[13px] font-bold leading-none text-d-muted">
            {t(lang, 'drive.kmh')}
          </span>
          {safeKmh !== null && (
            <span className="mt-1.5 flex items-center gap-1.5" data-testid="safe-speed">
              <span className="kk-limit-sign" data-testid="safe-speed-kmh">
                {safeKmh}
              </span>
              <span className="text-[11px] font-bold uppercase leading-tight tracking-wide text-d-muted">
                {ds(lang, 'limitShort')}
              </span>
            </span>
          )}
        </div>
        <Beacon beacon={beacon} lang={lang} />
        <div className="kk-panel-action">
          <button
            type="button"
            onClick={onStop}
            data-testid="drive-stop"
            data-variant="stop"
            className="kk-go kk-stop inline-flex flex-col items-center justify-center gap-1 rounded-[18px] font-bold"
          >
            <Square className="size-6 shrink-0 fill-current" aria-hidden />
            <span className="text-[16px] leading-none">{t(lang, 'drive.stop')}</span>
          </button>
        </div>
      </div>
      <p
        className="kk-beacon-line"
        data-testid={beacon.cause === 'NO_ROAD' ? 'off-kavach' : 'beacon-line'}
        data-tone={beacon.tone}
        role="status"
        aria-live="polite"
      >
        {line}
      </p>
      <div className="kk-status-row">
        <ul className="kk-dots" aria-label="Status">
          {dots.map((d) => (
            <li
              key={d.id}
              data-testid={`chip-${d.id}`}
              data-state={d.state}
              className="kk-dot"
              {...(d.label ? { 'aria-label': d.label, title: d.label } : {})}
            >
              <span aria-hidden className={cn('size-2 shrink-0 rounded-full', DOT[d.state])} />
              <span>{d.text}</span>
            </li>
          ))}
        </ul>
        <button
          type="button"
          onClick={onWhy}
          data-testid="why-button"
          className="kk-why"
          aria-label={t(lang, 'drive.why')}
        >
          {ds(lang, 'why')}
        </button>
      </div>
    </div>
  );
}
