/**
 * "What could silently produce no alarm?" turned into visible causes (pure, unit-tested). The Drive
 * page feeds these into the beacon, which then shows grey PAUSED with the reason instead of GREEN.
 */
import type { DriveHealth } from './beaconState';

/**
 * No new GPS fix for this long during a journey: the position (and every distance) is frozen.
 * MEASURED: phones deliver a fix about every second even when standing still (18/19 Dec
 * recordings: largest gap 1.4 s), so 6 s without one means the GPS stopped (tunnel, location
 * switched off, the browser throttled a background tab).
 */
export const GPS_LOST_AFTER_MS = 6_000;
/** Hidden longer than this during a journey: say that warnings were paused meanwhile. */
export const HIDDEN_NOTICE_AFTER_MS = 3_000;

export function gpsHealth(
  running: boolean,
  lastFixMs: number | null,
  nowMs: number,
): DriveHealth['gps'] {
  if (!running) return 'ok';
  if (lastFixMs === null) return 'waiting';
  return nowMs - lastFixMs > GPS_LOST_AFTER_MS ? 'lost' : 'ok';
}

export function roadHealth(
  running: boolean,
  matched: boolean,
  offKavach: boolean,
): DriveHealth['road'] {
  if (!running || matched) return 'ok';
  return offKavach ? 'off' : 'searching';
}

/** Seconds the page was hidden, if long enough to tell the driver (null otherwise). */
export function hiddenNoticeS(hiddenAtMs: number | null, visibleAtMs: number): number | null {
  if (hiddenAtMs === null) return null;
  const ms = visibleAtMs - hiddenAtMs;
  return ms >= HIDDEN_NOTICE_AFTER_MS ? Math.round(ms / 1000) : null;
}
