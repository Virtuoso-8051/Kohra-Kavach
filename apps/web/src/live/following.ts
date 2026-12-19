/**
 * Following distance to the nearest Kohra Kavach vehicle ahead on my carriageway (the "2-second
 * rule"): time gap = distance to the vehicle ahead / my speed. Pure, so the Drive page can call it
 * on every frame. Chainage grows in the direction of travel on each carriageway, so "ahead" means a
 * larger chainage on the same carriageway. Other vehicles are dead-reckoned from their last report.
 *
 * The 2 s and 1 s thresholds come from the core parameter registry (alert.followSafeGapS,
 * alert.followCriticalGapS, with provenance); they drive the amber / red beacon only and do not
 * change hazard detection or the alert levels. Vehicles marked co-located (another phone in my own
 * vehicle, see coLocation.ts) are never "the vehicle in front".
 */
import { alertParams } from '@kk/core/alert';
import type { LiveMode } from './pipeline';
import type { OtherVehicle } from './traffic';

const REG = alertParams();

export const FOLLOW_PARAMS = {
  /** Time gap below which the distance is too short (amber). Registry: alert.followSafeGapS. */
  safeGapS: REG.followSafeGapS,
  /** Time gap below which the distance is dangerous (red, beep). Registry: alert.followCriticalGapS. */
  criticalGapS: REG.followCriticalGapS,
  /** Below this speed the time gap is meaningless (crawling or parked). */
  minSpeedMps: 3,
  /** Walking test: a person walks at about 1.4 m/s. */
  walkingMinSpeedMps: 0.7,
  /** Vehicles further ahead than this are not "the vehicle in front". */
  maxRangeM: 250,
  /**
   * Vehicles closer than my GPS accuracy (clamped to this range) are alongside me or in my own car
   * (two phones in one vehicle): ignored, so they never sound the alarm.
   */
  selfRadiusMinM: 8,
  selfRadiusMaxM: 15,
  /** Dead reckoning of other vehicles stops after this long without a report. */
  maxExtrapolateMs: 3_000,
  /** The beep repeats at most this often while too close. */
  beepEveryMs: 5_000,
} as const;

export type FollowLevel = 'UNKNOWN' | 'OK' | 'CLOSE' | 'TOO_CLOSE';

export interface FollowState {
  level: FollowLevel;
  /** Distance to the vehicle ahead (m), null if none in range. */
  gapM: number | null;
  /** Time gap at my speed (s), null if none in range or too slow. */
  timeGapS: number | null;
  /** Distance the 2-second rule asks for at my speed (m), null when too slow. */
  recommendedGapM: number | null;
  sid: string | null;
}

export interface FollowInput {
  me: { cw: string; chainageM: number; speedMps: number; accuracyM: number | null } | null;
  vehicles: readonly OtherVehicle[];
  nowMs: number;
  mode?: LiveMode;
  params?: typeof FOLLOW_PARAMS;
}

export function evaluateFollowing(i: FollowInput): FollowState {
  const P = i.params ?? FOLLOW_PARAMS;
  const none: FollowState = {
    level: 'UNKNOWN',
    gapM: null,
    timeGapS: null,
    recommendedGapM: null,
    sid: null,
  };
  const me = i.me;
  if (!me || !Number.isFinite(me.chainageM)) return none;
  const speed = Math.max(0, Number.isFinite(me.speedMps) ? me.speedMps : 0);
  const minSpeed = i.mode === 'WALKING' ? P.walkingMinSpeedMps : P.minSpeedMps;
  const moving = speed >= minSpeed;
  const recommendedGapM = moving ? speed * P.safeGapS : null;
  const selfR = Math.min(P.selfRadiusMaxM, Math.max(P.selfRadiusMinM, me.accuracyM ?? 0));

  let best: { gap: number; sid: string } | null = null;
  for (const v of i.vehicles) {
    if (v.cw !== me.cw || v.coLocated) continue;
    const dt = Math.min(P.maxExtrapolateMs, Math.max(0, i.nowMs - v.receivedMs)) / 1000;
    const gap = v.chainageM + Math.max(0, v.speedMps) * dt - me.chainageM;
    if (gap <= selfR || gap > P.maxRangeM) continue;
    if (!best || gap < best.gap) best = { gap, sid: v.sid };
  }
  if (!best) return { ...none, level: 'OK', recommendedGapM };
  if (!moving)
    return { level: 'OK', gapM: best.gap, timeGapS: null, recommendedGapM, sid: best.sid };
  const timeGapS = best.gap / speed;
  const level: FollowLevel =
    timeGapS < P.criticalGapS ? 'TOO_CLOSE' : timeGapS < P.safeGapS ? 'CLOSE' : 'OK';
  return { level, gapM: best.gap, timeGapS, recommendedGapM, sid: best.sid };
}

/** Round a recommended gap for display (5 m steps, at least 5 m). */
export function roundGapM(m: number): number {
  return Math.max(5, Math.round(m / 5) * 5);
}
