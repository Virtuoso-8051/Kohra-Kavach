import type { AlertLevel } from '@kk/core/protocol';
import { ShieldAlert, ShieldCheck, TriangleAlert, WifiOff } from 'lucide-react';
import { cn } from '../../lib/cn';
import { t, type Lang, type MsgId } from '../../lib/i18n';
import { FOLLOW_PARAMS, roundGapM, type FollowState } from '../../live/following';
import { ds } from './strings';

export type SafetyLevel =
  'SAFE' | 'SAFE_SPEED_ONLY' | 'OFFLINE' | 'CLOSE' | 'TOO_CLOSE' | 'HAZARD' | 'DANGER';

/**
 * One glanceable verdict: following distance first, then the stopped-traffic alert, else SAFE.
 * Without a GPS fix and a match to a mapped road nothing is being watched, so the all-clear is
 * replaced by the neutral SAFE_SPEED_ONLY (only the safe-speed advice applies). Without a live
 * connection no warning can arrive, so the all-clear becomes OFFLINE (19 Dec road test: a tablet
 * whose hotspot drove away showed SAFE for 40 s while the bike ahead had stopped).
 */
export function safetyLevel(
  follow: FollowState,
  alert: AlertLevel,
  monitored = true,
  offline = false,
): SafetyLevel {
  if (follow.level === 'TOO_CLOSE') return 'TOO_CLOSE';
  if (alert === 'CRITICAL') return 'DANGER';
  if (follow.level === 'CLOSE') return 'CLOSE';
  if (alert !== 'NONE') return 'HAZARD';
  if (offline) return 'OFFLINE';
  return monitored ? 'SAFE' : 'SAFE_SPEED_ONLY';
}

const TONE: Record<SafetyLevel, string> = {
  SAFE: 'bg-d-safe text-white',
  SAFE_SPEED_ONLY: 'border border-d-border bg-d-surface text-d-text',
  OFFLINE: 'bg-d-warning text-[#1a1100]',
  CLOSE: 'bg-d-warning text-[#1a1100]',
  HAZARD: 'bg-d-warning text-[#1a1100]',
  TOO_CLOSE: 'bg-d-critical text-white',
  DANGER: 'bg-d-critical text-white',
};

/** Safe / safe-distance chip at the top of the Drive strip while a journey runs. */
export function SafetyChip({
  lang,
  follow,
  alert,
  monitored = true,
  offline = false,
}: {
  lang: Lang;
  follow: FollowState;
  alert: AlertLevel;
  /** A GPS fix matched to a mapped road: only then can SAFE be claimed. */
  monitored?: boolean;
  /** No live connection: no warning can arrive, so SAFE is never claimed. */
  offline?: boolean;
}) {
  const level = safetyLevel(follow, alert, monitored, offline);
  const keep =
    follow.recommendedGapM !== null
      ? ds(lang, 'keepGap', { m: roundGapM(follow.recommendedGapM) })
      : ds(lang, 'keepRule');
  const gapS =
    follow.timeGapS !== null ? ds(lang, 'gapNow', { s: follow.timeGapS.toFixed(1) }) : null;
  const title =
    level === 'SAFE'
      ? ds(lang, 'safeState')
      : level === 'OFFLINE'
        ? ds(lang, 'offlineChip')
        : level === 'SAFE_SPEED_ONLY'
          ? ds(lang, 'safeSpeedOnly')
          : level === 'TOO_CLOSE'
            ? ds(lang, 'tooClose')
            : level === 'CLOSE'
              ? ds(lang, 'keepBack')
              : t(lang, `drive.${alert.toLowerCase()}.title` as MsgId);
  const sub =
    level === 'CLOSE' || level === 'TOO_CLOSE'
      ? `${gapS ?? ''} · ${keep}`
      : level === 'SAFE_SPEED_ONLY'
        ? ds(lang, 'noRoadShort')
        : level === 'OFFLINE'
          ? ds(lang, 'offlineChipSub')
          : `${ds(lang, 'safeDistance')}: ${keep}`;
  const Icon =
    level === 'OFFLINE'
      ? WifiOff
      : level === 'SAFE' || level === 'SAFE_SPEED_ONLY'
        ? ShieldCheck
        : level === 'HAZARD'
          ? TriangleAlert
          : ShieldAlert;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="safety-chip"
      data-level={level}
      data-gap-s={follow.timeGapS !== null ? follow.timeGapS.toFixed(2) : ''}
      data-keep-m={follow.recommendedGapM !== null ? roundGapM(follow.recommendedGapM) : ''}
      data-rule-s={FOLLOW_PARAMS.safeGapS}
      className={cn(
        'flex min-h-12 items-center gap-2.5 rounded-[14px] px-3 py-1.5 leading-tight',
        TONE[level],
      )}
    >
      <Icon className="size-6 shrink-0" aria-hidden />
      <span className="text-[20px] font-extrabold uppercase tracking-wide">{title}</span>
      <span className="min-w-0 flex-1 truncate text-right text-[15px] font-semibold">{sub}</span>
    </div>
  );
}
