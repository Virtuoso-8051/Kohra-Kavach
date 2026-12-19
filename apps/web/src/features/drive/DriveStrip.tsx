import { mpsToKmh } from '@kk/core/alert';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { t, type Lang } from '../../lib/i18n';
import { ds } from './strings';

/**
 * Bottom strip of the map-first Drive screen: my speed, the fog-safe speed as a road sign and the
 * primary action on one row, the status chips (recording, fog, connection, GPS) on a slim row
 * below. Compact so the map stays the main surface.
 */
export function DriveStrip({
  lang,
  speedMps,
  safeSpeedMps,
  chips,
  action,
  safety = null,
  alarm = false,
}: {
  lang: Lang;
  speedMps: number;
  safeSpeedMps: number;
  chips: ReactNode;
  /** Stop button while driving (inline on the speed row). */
  action: ReactNode;
  /** Safe / safe-distance chip while a journey runs. */
  safety?: ReactNode;
  /** Too close: blinking red ring around the strip. */
  alarm?: boolean;
}) {
  const kmh = Math.round(mpsToKmh(Math.max(0, speedMps)));
  const safeKnown = Number.isFinite(safeSpeedMps);
  const safeKmh = safeKnown ? Math.round(mpsToKmh(safeSpeedMps)) : null;
  const over = safeKmh !== null && kmh > safeKmh;
  return (
    <div
      className={cn(
        'kk-glass kk-strip flex flex-col gap-2 rounded-[22px] p-2.5',
        alarm && 'kk-alarm',
      )}
      data-testid="drive-strip"
      data-over={over ? 'yes' : 'no'}
      data-alarm={alarm ? 'yes' : 'no'}
    >
      {safety}
      <div className="flex items-center gap-3">
        <div
          className="flex shrink-0 flex-col pl-1.5 leading-none"
          role="group"
          aria-label={`${ds(lang, 'speed')} ${kmh} ${t(lang, 'drive.kmh')}`}
        >
          <span className="flex items-baseline gap-1">
            <span
              data-testid="speed-value"
              className={cn(
                'tabular text-[clamp(44px,6.6svh,60px)] font-extrabold tracking-tight',
                over && 'text-d-critical',
              )}
            >
              {kmh}
            </span>
            <span className="text-[15px] font-semibold text-d-muted">{t(lang, 'drive.kmh')}</span>
          </span>
          <span className="mt-0.5 text-[11px] font-bold uppercase tracking-wider text-d-muted">
            {ds(lang, 'speed')}
          </span>
        </div>
        <div
          className="flex shrink-0 flex-col items-center leading-none"
          role="group"
          aria-label={
            safeKmh !== null
              ? `${t(lang, 'drive.safeSpeed')} ${safeKmh} ${t(lang, 'drive.kmh')}`
              : t(lang, 'drive.safeUnknown')
          }
        >
          <span className="flex size-[54px] items-center justify-center rounded-full border-[5px] border-[#e5484d] bg-white text-[#0b0f14] shadow-[0_6px_14px_-6px_rgb(0_0_0/0.5)]">
            <span
              data-testid="safe-speed-kmh"
              className="tabular text-[22px] font-extrabold tracking-tight"
            >
              {safeKmh ?? '–'}
            </span>
          </span>
          <span className="mt-1 text-[11px] font-bold uppercase tracking-wider text-d-muted">
            {ds(lang, 'safe')}
          </span>
        </div>
        {action ?? <div className="flex-1" />}
      </div>
      {chips && (
        <div
          className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none]"
          role="list"
          aria-label="Status"
        >
          {chips}
        </div>
      )}
    </div>
  );
}
