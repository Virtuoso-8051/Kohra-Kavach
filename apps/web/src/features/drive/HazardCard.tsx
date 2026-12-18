import { mpsToKmh } from '@kk/core/alert';
import { HelpCircle } from 'lucide-react';
import { cn } from '../../lib/cn';
import { distanceParts, formatKm } from '../../lib/format';
import { t, type Lang, type MsgId } from '../../lib/i18n';
import type { DriveStatus } from './driveStore';
import type { AlertView } from './types';

const TITLE: Record<AlertView['level'], MsgId> = {
  NONE: 'drive.none.title',
  ADVISORY: 'drive.advisory.title',
  WARNING: 'drive.warning.title',
  CRITICAL: 'drive.critical.title',
};

/** Distance 0..advisory range on a square-root scale so the last few hundred metres stay readable. */
function barFraction(gapM: number, rangeM: number): number {
  return Math.min(1, Math.max(0, Math.sqrt(Math.max(0, gapM) / rangeM)));
}

export function HazardCard({
  status,
  alert,
  lang,
  finishedGapM,
  visibilityM,
  cruiseKmh,
  onWhy,
  live,
}: {
  status: DriveStatus;
  alert: AlertView | null;
  lang: Lang;
  finishedGapM: number | null;
  visibilityM: number;
  cruiseKmh: number;
  onWhy: () => void;
  /** Idle copy for Live mode: the chosen role and corridor id ('auto' = nearest). */
  live?: { role: 'LEAD' | 'FOLLOWER'; corridor: string };
}) {
  if (status === 'idle' || !alert) {
    return (
      <div
        className="lvl rounded-[6px] border p-5"
        data-level="NONE"
        data-testid="hazard-card"
        data-state="idle"
      >
        <p className="text-[clamp(22px,4svh,30px)] font-semibold leading-tight">
          {t(lang, 'drive.idle.title')}
        </p>
        <p className="mt-2 text-[clamp(15px,2.6svh,18px)] leading-snug text-d-muted">
          {live ? t(lang, 'drive.idle.live') : t(lang, 'drive.idle.body')}
        </p>
        {live && (
          <p
            className="mt-2 text-[clamp(14px,2.3svh,16px)] font-semibold leading-snug"
            data-testid="idle-live-meta"
          >
            {t(lang, 'drive.idle.liveMeta', {
              role: t(lang, `drive.role.${live.role}` as MsgId),
              corridor:
                live.corridor === 'auto' ? t(lang, 'drive.corridor.auto') : live.corridor,
            })}
          </p>
        )}
      </div>
    );
  }
  if (status === 'finished') {
    return (
      <div
        className="lvl rounded-[6px] border p-5"
        data-level="NONE"
        data-testid="hazard-card"
        data-state="finished"
      >
        <p className="text-[clamp(22px,4svh,30px)] font-semibold leading-tight">
          {t(lang, 'drive.finished.title')}
        </p>
        <p className="mt-2 text-[clamp(15px,2.6svh,18px)] leading-snug text-d-muted">
          {t(lang, 'drive.finished.body', {
            gap: Math.round(finishedGapM ?? 0),
            vis: Math.round(visibilityM),
            kmh: Math.round(cruiseKmh),
          })}
        </p>
      </div>
    );
  }

  const { level, hazard, gapM } = alert;
  const ahead = hazard !== null && gapM !== null && gapM > 0;
  const dist = ahead ? distanceParts(gapM) : null;
  const queueKmh = hazard ? Math.max(0, -mpsToKmh(hazard.tailSpeedMps)) : 0;
  const marks = alert.params.countdownMarksM;
  const showCountdown =
    ahead && (level === 'WARNING' || level === 'CRITICAL' || level === 'ADVISORY');
  const reach = Number.isFinite(alert.timeToTailS) ? Math.round(alert.timeToTailS) : null;

  return (
    <div
      className="lvl relative rounded-[6px] border p-4"
      data-level={level}
      data-testid="hazard-card"
      data-state="running"
    >
      <p
        className="text-[clamp(20px,3.1svh,28px)] font-semibold leading-tight landscape:pr-14"
        data-testid="hazard-title"
        data-hazard-level={level}
      >
        {t(lang, TITLE[level])}
      </p>

      {ahead && dist ? (
        <>
          <p className="mt-2 flex items-baseline gap-2 leading-none" data-testid="hazard-distance">
            <span className="tabular text-[clamp(56px,9svh,104px)] font-semibold tracking-tight">
              {dist.value}
            </span>
            <span className="text-[clamp(20px,3.4svh,30px)] font-medium">
              {dist.unit === 'km' ? t(lang, 'drive.km') : t(lang, 'drive.m')}
            </span>
            <span className="text-[clamp(16px,2.6svh,22px)] opacity-80">
              {t(lang, 'drive.ahead')}
            </span>
          </p>
          {showCountdown && (
            <div className="relative mt-4 h-4" aria-hidden>
              <div className="absolute inset-0 rounded-full bg-current opacity-20" />
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-current transition-[width] duration-150 ease-linear"
                style={{ width: `${barFraction(gapM, alert.params.advisoryRangeM) * 100}%` }}
              />
              {marks.map((m) => (
                <span
                  key={m}
                  className="absolute inset-y-[-3px] w-0.5 bg-current opacity-70"
                  style={{ left: `${barFraction(m, alert.params.advisoryRangeM) * 100}%` }}
                />
              ))}
            </div>
          )}
          <ul className="mt-2.5 space-y-0.5 text-[clamp(15px,2.1svh,19px)] font-medium leading-snug">
            <li data-testid="queue-line">
              {queueKmh > 0.5
                ? t(lang, 'drive.queueMoving', { kmh: Math.round(queueKmh) })
                : t(lang, 'drive.queueStill')}
            </li>
            <li>
              {[
                hazard ? t(lang, 'drive.vehicles', { n: hazard.vehicles }) : null,
                reach !== null && level !== 'ADVISORY'
                  ? t(lang, 'drive.reachShort', { s: reach })
                  : null,
                hazard?.status === 'CLEARING' ? t(lang, 'drive.clearing') : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </li>
          </ul>
        </>
      ) : (
        <p className="mt-2 text-[clamp(15px,2.6svh,18px)] leading-snug text-d-muted">
          {t(lang, 'drive.none.body', { km: formatKm(alert.params.advisoryRangeM) })}
        </p>
      )}

      {hazard && (
        <button
          type="button"
          onClick={onWhy}
          data-testid="why-button"
          className={cn(
            'mt-2.5 inline-flex min-h-11 items-center gap-2 rounded-[4px] border border-current px-3.5 text-[15px] font-semibold landscape:absolute landscape:right-3 landscape:top-3 landscape:mt-0 landscape:size-11 landscape:justify-center landscape:px-0',
          )}
        >
          <HelpCircle className="size-5" aria-hidden />
          <span className="landscape:sr-only">{t(lang, 'drive.why')}</span>
        </button>
      )}
    </div>
  );
}
