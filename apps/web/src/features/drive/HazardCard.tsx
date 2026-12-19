import { mpsToKmh } from '@kk/core/alert';
import { ChevronDown, HelpCircle, ShieldCheck, Volume2, WifiOff } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { distanceParts, formatKm } from '../../lib/format';
import { t, type Lang, type MsgId } from '../../lib/i18n';
import type { DriveStatus } from './driveStore';
import { ds } from './strings';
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

/**
 * Top banner of the map-first Drive screen: glass while the road is clear, the alert colour with a
 * huge distance countdown and the spoken alert when there is stopped traffic ahead.
 */
export function HazardCard({
  status,
  alert,
  lang,
  onWhy,
  spoken,
  idleExtra,
  compact = false,
  offline = false,
}: {
  status: DriveStatus;
  alert: AlertView | null;
  lang: Lang;
  onWhy: () => void;
  /** Text of the current spoken alert (shown as a caption). */
  spoken: string;
  /** Idle: road choice, Test mode (admin), privacy note and version below the explanation. */
  idleExtra?: ReactNode;
  /** A route is chosen: shrink the idle card to one bar so the map and the route stay in view. */
  compact?: boolean;
  /**
   * Running without a live connection: nothing can be heard from the vehicles ahead, so the
   * all-clear is replaced by "warnings paused" (and a shown warning is marked possibly out of date).
   */
  offline?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (status !== 'running' || !alert) {
    if (compact) {
      return (
        <div
          className="kk-glass kk-banner rounded-[16px] px-3 py-2"
          data-level="NONE"
          data-testid="hazard-card"
          data-state="idle"
          data-compact={open ? 'open' : 'true'}
        >
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-5 shrink-0 text-d-safe" aria-hidden />
            <p className="min-w-0 flex-1 truncate text-[17px] font-bold leading-tight">
              {t(lang, 'drive.idle.title')}
            </p>
            <button
              type="button"
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
              aria-label={ds(lang, open ? 'idleLess' : 'idleMore')}
              title={ds(lang, open ? 'idleLess' : 'idleMore')}
              data-testid="idle-toggle"
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-full"
            >
              <ChevronDown
                className={`size-5 transition-transform ${open ? 'rotate-180' : ''}`}
                aria-hidden
              />
            </button>
          </div>
          {open && (
            <>
              <p className="mt-1 text-[15px] leading-snug text-d-muted">{ds(lang, 'idleBody')}</p>
              {idleExtra}
            </>
          )}
        </div>
      );
    }
    return (
      <div
        className="kk-glass kk-banner rounded-[20px] px-5 py-4"
        data-level="NONE"
        data-testid="hazard-card"
        data-state="idle"
      >
        <p className="text-[clamp(22px,3.6svh,30px)] font-bold leading-tight tracking-tight">
          {t(lang, 'drive.idle.title')}
        </p>
        <p className="mt-1 text-[clamp(15px,2.3svh,18px)] leading-snug text-d-muted">
          {ds(lang, 'idleBody')}
        </p>
        {idleExtra}
      </div>
    );
  }

  const { level, hazard, gapM } = alert;
  const ahead = hazard !== null && gapM !== null && gapM > 0;
  const dist = ahead ? distanceParts(gapM) : null;
  const queueKmh = hazard ? Math.max(0, -mpsToKmh(hazard.tailSpeedMps)) : 0;
  const marks = alert.params.countdownMarksM;
  const reach = Number.isFinite(alert.timeToTailS) ? Math.round(alert.timeToTailS) : null;

  if ((!ahead || !dist) && offline) {
    return (
      <div
        className="kk-banner flex items-center gap-3 rounded-[20px] bg-d-warning px-5 py-3.5 text-[#1a1100]"
        data-level={level}
        data-testid="hazard-card"
        data-state="offline"
        role="alert"
      >
        <WifiOff className="size-7 shrink-0" aria-hidden />
        <div className="min-w-0">
          <p
            className="text-[clamp(19px,2.9svh,24px)] font-bold leading-tight"
            data-testid="hazard-title"
            data-hazard-level={level}
          >
            {ds(lang, 'offlineTitle')}
          </p>
          <p className="text-[clamp(14px,2svh,16px)] font-medium leading-snug">
            {ds(lang, 'offlineBody')}
          </p>
        </div>
      </div>
    );
  }

  if (!ahead || !dist) {
    return (
      <div
        className="kk-glass kk-banner flex items-center gap-3 rounded-[20px] px-5 py-3.5"
        data-level={level}
        data-testid="hazard-card"
        data-state="running"
      >
        <span
          aria-hidden
          className="size-3.5 shrink-0 rounded-full bg-d-safe shadow-[0_0_0_4px_rgb(22_163_74/0.2)]"
        />
        <div className="min-w-0">
          <p
            className="text-[clamp(19px,2.9svh,24px)] font-bold leading-tight"
            data-testid="hazard-title"
            data-hazard-level={level}
          >
            {t(lang, TITLE[level])}
          </p>
          <p className="text-[clamp(14px,2svh,16px)] leading-snug text-d-muted">
            {t(lang, 'drive.none.body', { km: formatKm(alert.params.advisoryRangeM) })}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className="kk-glass kk-banner relative rounded-[20px] px-4 pb-3 pt-3"
      data-level={level}
      data-testid="hazard-card"
      data-state="running"
    >
      <div className="flex items-center gap-2">
        <span className="rounded-full bg-current/15 px-2.5 py-0.5 text-[13px] font-bold uppercase tracking-wider">
          {t(lang, `level.${level}` as MsgId)}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          onClick={onWhy}
          data-testid="why-button"
          aria-label={t(lang, 'drive.why')}
          title={t(lang, 'drive.why')}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border-2 border-current/50 bg-white/15"
        >
          <HelpCircle className="size-6" aria-hidden />
        </button>
      </div>
      <p className="-mt-1 flex items-baseline gap-2 leading-none" data-testid="hazard-distance">
        <span className="tabular text-[clamp(58px,9svh,108px)] font-extrabold tracking-tight">
          {dist.value}
        </span>
        <span className="text-[clamp(22px,3.2svh,32px)] font-semibold">
          {dist.unit === 'km' ? t(lang, 'drive.km') : t(lang, 'drive.m')}
        </span>
        <span className="text-[clamp(16px,2.4svh,22px)] opacity-85">{t(lang, 'drive.ahead')}</span>
      </p>
      <div className="relative mt-2 h-2.5" aria-hidden>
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
      <p
        className="mt-2 flex items-start gap-2 text-[clamp(18px,2.7svh,24px)] font-bold leading-tight"
        data-testid="spoken-alert"
        title={spoken || undefined}
      >
        <Volume2 className="mt-0.5 size-5 shrink-0" aria-label={ds(lang, 'spoken')} />
        <span data-testid="hazard-title" data-hazard-level={level}>
          {t(lang, TITLE[level])}
        </span>
      </p>
      <p className="mt-0.5 text-[clamp(13px,1.9svh,16px)] font-medium leading-snug opacity-90">
        <span data-testid="queue-line">
          {queueKmh > 0.5
            ? t(lang, 'drive.queueMoving', { kmh: Math.round(queueKmh) })
            : t(lang, 'drive.queueStill')}
        </span>
        {[
          hazard ? t(lang, 'drive.vehicles', { n: hazard.vehicles }) : null,
          reach !== null && level !== 'ADVISORY' ? t(lang, 'drive.reachShort', { s: reach }) : null,
          hazard?.status === 'CLEARING' ? t(lang, 'drive.clearing') : null,
        ]
          .filter(Boolean)
          .map((x) => ` · ${x}`)
          .join('')}
      </p>
      {offline && (
        <p
          className="mt-1 flex items-center gap-1.5 text-[clamp(13px,1.9svh,16px)] font-bold"
          data-testid="hazard-offline"
        >
          <WifiOff className="size-4 shrink-0" aria-hidden />
          {ds(lang, 'offlineStale')}
        </p>
      )}
    </div>
  );
}
