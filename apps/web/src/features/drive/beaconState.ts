/**
 * The Drive beacon: ONE status circle that carries every signal (pure, unit-tested).
 *
 *   GREEN   nothing to act on: no stopped vehicle reported ahead on my carriageway, following gap
 *           at least alert.followSafeGapS (2 s)
 *   AMBER   a stopped vehicle is reported ahead on my road and direction (core level ADVISORY: within
 *           alert.advisoryRangeM) but I can still stop comfortably, or the following gap is under 2 s
 *   RED     act now (pulsing): core level WARNING or CRITICAL, i.e. the stop point is inside the
 *           braking budget, t* <= alert.warningHorizonS or d_eff <= D_comf(v) + alert.warningMarginM;
 *           fast pulse "Brake now" at CRITICAL (d_eff <= D_emg(v) + alert.criticalMarginM) or a
 *           following gap under alert.followCriticalGapS (1 s)
 *   PAUSED  grey: nothing can be heard or matched right now (no connection, no GPS fix, GPS lost,
 *           no Kohra Kavach road), so the beacon never claims GREEN while it cannot warn
 * The levels themselves come from core (evaluateHazardsAhead + AlertStateMachine); this module only
 * maps them, with the following-distance verdict and the health of the link and the GPS, to one
 * colour, one number and one short line.
 *
 * Distance in the circle: d_eff = v t* for RED (where I will meet the queue tail; equals the
 * along-road gap for a stopped vehicle, shorter when the queue grows towards me), the along-road
 * gap for AMBER. The safe speed is shown only when it is below the road's limit (fog is limiting).
 */
import { mpsToKmh, stopBeforeTailSpeedMps } from '@kk/core/alert';
import type { AlertLevel } from '@kk/core/protocol';
import { FOLLOW_PARAMS, type FollowState } from '../../live/following';
import type { AlertView } from './types';

export type BeaconTone = 'GREEN' | 'AMBER' | 'RED' | 'PAUSED';
export type BeaconCause =
  'CLEAR' | 'HAZARD' | 'FOLLOW' | 'NO_LINK' | 'NO_GPS' | 'GPS_LOST' | 'NO_ROAD' | 'SEARCHING';
export type BeaconPulse = 'none' | 'slow' | 'fast';

export interface DriveHealth {
  /** No live connection for a while (warnings cannot arrive). */
  linkDown: boolean;
  /** 'waiting': no fix yet this journey; 'lost': the last fix is too old. */
  gps: 'ok' | 'waiting' | 'lost';
  /** 'searching': fix but not matched yet; 'off': not on a Kohra Kavach road. */
  road: 'ok' | 'searching' | 'off';
}

export type BeaconLine =
  | { id: 'brakeNow'; s: number | null }
  | { id: 'slowTo'; kmh: number }
  | { id: 'slowDown'; s: number | null }
  | { id: 'stoppedAhead'; n: number }
  | { id: 'keepGap'; s: number; m: number }
  | { id: 'tooClose'; m: number }
  | { id: 'clear' }
  | { id: 'noLink' }
  | { id: 'noGps' }
  | { id: 'gpsLost' }
  | { id: 'noRoad' }
  | { id: 'searching' };

export interface Beacon {
  tone: BeaconTone;
  cause: BeaconCause;
  pulse: BeaconPulse;
  /** Core alert level behind the beacon (after hysteresis). */
  level: AlertLevel;
  /** The number in the circle (m), null: an icon instead. */
  distanceM: number | null;
  /** Time to reach the stop point (s), RED hazards only. */
  timeS: number | null;
  hazardId: string | null;
  line: BeaconLine;
  /** A warning shown while the link or the GPS is degraded: marked on the circle. */
  badge: 'NO_LINK' | 'GPS_LOST' | null;
}

export interface BeaconInput {
  /** The running journey's alert (null: not running or no frame yet). */
  alert: AlertView | null;
  follow: FollowState;
  health: DriveHealth;
}

const finite = (x: number | null | undefined): x is number =>
  typeof x === 'number' && Number.isFinite(x);
/** Times above this are not worth saying ("reach it in 140 s" is noise). */
const MAX_SAY_S = 99;

function hazardDistance(a: AlertView, red: boolean): number | null {
  if (red && finite(a.effectiveDistanceM) && a.effectiveDistanceM >= 0) return a.effectiveDistanceM;
  return finite(a.gapM) && a.gapM > 0 ? a.gapM : null;
}

function sayS(t: number): number | null {
  return finite(t) && t >= 0 && t <= MAX_SAY_S ? Math.max(1, Math.round(t)) : null;
}

/**
 * Highest speed that still stops before the queue tail (core stopBeforeTailSpeedMps with the
 * safe-speed deceleration); null when it would not ask me to slow down.
 */
export function slowToKmh(a: AlertView): number | null {
  if (!finite(a.gapM) || a.gapM <= 0) return null;
  const v = stopBeforeTailSpeedMps(
    a.gapM,
    a.tailSpeedMps,
    a.params.reactionTimeS,
    a.params.decelSafeSpeedMps2,
  );
  // Only an actual slow-down instruction (at least 5 km/h below my speed), in 5 km/h steps (down).
  if (!(v < a.speedMps - 5 / 3.6)) return null;
  return Math.max(0, Math.floor(mpsToKmh(v) / 5) * 5);
}

export function beaconState(i: BeaconInput): Beacon {
  const a = i.alert;
  const f = i.follow;
  const h = i.health;
  const level: AlertLevel = a?.level ?? 'NONE';
  const badge: Beacon['badge'] = h.linkDown ? 'NO_LINK' : h.gps === 'lost' ? 'GPS_LOST' : null;
  const base = { level, timeS: null, hazardId: a?.hazard?.hazardId ?? null, badge };
  const hazard = (tone: BeaconTone, pulse: BeaconPulse, line: BeaconLine): Beacon => {
    const red = tone === 'RED';
    return {
      ...base,
      tone,
      cause: 'HAZARD',
      pulse,
      distanceM: a ? hazardDistance(a, red) : null,
      timeS: red && a ? sayS(a.timeToTailS) : null,
      line,
    };
  };
  const follow = (tone: BeaconTone, pulse: BeaconPulse, line: BeaconLine): Beacon => ({
    ...base,
    hazardId: null,
    tone,
    cause: 'FOLLOW',
    pulse,
    distanceM: f.gapM,
    line,
  });
  const keepM = f.recommendedGapM !== null ? Math.max(5, Math.round(f.recommendedGapM / 5) * 5) : 0;

  if (a && level === 'CRITICAL')
    return hazard('RED', 'fast', { id: 'brakeNow', s: sayS(a.timeToTailS) });
  if (f.level === 'TOO_CLOSE') return follow('RED', 'fast', { id: 'tooClose', m: keepM });
  if (a && level === 'WARNING') {
    const kmh = slowToKmh(a);
    return hazard(
      'RED',
      'slow',
      kmh !== null ? { id: 'slowTo', kmh } : { id: 'slowDown', s: sayS(a.timeToTailS) },
    );
  }
  if (f.level === 'CLOSE')
    return follow('AMBER', 'none', { id: 'keepGap', s: FOLLOW_PARAMS.safeGapS, m: keepM });
  if (a && level === 'ADVISORY' && a.hazard)
    return hazard('AMBER', 'none', { id: 'stoppedAhead', n: Math.max(1, a.hazard.vehicles) });

  const paused = (cause: BeaconCause, line: BeaconLine): Beacon => ({
    ...base,
    hazardId: null,
    badge: null,
    tone: 'PAUSED',
    cause,
    pulse: 'none',
    distanceM: null,
    line,
  });
  if (h.linkDown) return paused('NO_LINK', { id: 'noLink' });
  if (h.gps === 'waiting') return paused('NO_GPS', { id: 'noGps' });
  if (h.gps === 'lost') return paused('GPS_LOST', { id: 'gpsLost' });
  if (h.road === 'off') return paused('NO_ROAD', { id: 'noRoad' });
  if (h.road === 'searching') return paused('SEARCHING', { id: 'searching' });
  return {
    ...base,
    hazardId: null,
    badge: null,
    tone: 'GREEN',
    cause: 'CLEAR',
    pulse: 'none',
    distanceM: null,
    line: { id: 'clear' },
  };
}

/**
 * Fog safe speed for display: only when visibility limits the driver, i.e. v_safe(V) is below the
 * road's speed limit (corridor LIGHT limit, else the registry's fallbackSpeedLimitMps). Rounded
 * down to 5 km/h (never shows more than the formula allows). null = "Clear" (no number).
 */
export function displaySafeSpeedKmh(safeSpeedMps: number, limitMps: number): number | null {
  if (!finite(safeSpeedMps) || safeSpeedMps < 0) return null;
  if (!(safeSpeedMps < limitMps)) return null;
  return Math.floor(mpsToKmh(safeSpeedMps) / 5) * 5;
}

/** Road limit (m/s): the corridor's light-vehicle limit when mapped, else the fallback. */
export function roadLimitMps(
  speedLimits: ReadonlyArray<{ vclass: string; limitKmh: number }> | undefined,
  fallbackMps: number,
): number {
  const light = speedLimits?.find((l) => l.vclass === 'LIGHT');
  return light ? light.limitKmh / 3.6 : fallbackMps;
}
