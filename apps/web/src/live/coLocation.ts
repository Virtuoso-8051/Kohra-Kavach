/**
 * Which other Kohra Kavach phones are in MY vehicle (or right next to me, moving like me)? Pure, so
 * the live session and the replay tests share it.
 *
 * Field problem (owner's tablet, 19 Dec): a second phone in the same car showed up as "Vehicle
 * ahead · 5 m"; a stop it reports would warn its own car. A phone counts as co-located while,
 * right now (from its latest telemetry, dead-reckoned at most maxAgeMs):
 *   distance <= R,  R = clamp(2 x my GPS accuracy, coLocatedRadiusM, 2 x coLocatedRadiusM)
 *     (along the road when we are on the same carriageway, else straight-line; "within the GPS
 *     accuracy radii of both phones" with the other phone's accuracy taken equal to mine, since
 *     telemetry does not carry it, and capped so a bad fix never swallows a real vehicle ahead)
 *   |speed difference| <= coLocatedSpeedDiffMps
 *   courses within coLocatedHeadingDiffDeg when both move faster than 2 m/s and report a course
 *   not on another carriageway of the road.
 * Two phones are merged only after the test has held for coLocatedHoldS (CoLocationTracker) and
 * unmerged the moment it fails: a vehicle that stops in front of me while I am still rolling
 * differs in speed at once, so a real stop ahead is never merged with me (19 Dec take 3: the car
 * crawled at 2.5 m/s up to the stopped bike 12-16 m ahead and must still be warned).
 * Thresholds: core registry, alert.coLocated* (with provenance).
 */
import { alertParams } from '@kk/core/alert';
import { angleDiffDeg, haversineM } from '@kk/core/geo';
import type { OtherVehicle } from './traffic';

const REG = alertParams();

export const CO_LOCATION = {
  radiusM: REG.coLocatedRadiusM,
  speedDiffMps: REG.coLocatedSpeedDiffMps,
  headingDiffDeg: REG.coLocatedHeadingDiffDeg,
  holdMs: REG.coLocatedHoldS * 1000,
  /** Courses are compared only above this speed (GPS course is noise when crawling). */
  headingMinSpeedMps: 2,
  /** Telemetry older than this cannot say where the other phone is now. */
  maxAgeMs: 5_000,
  /** Dead reckoning of the other phone stops after this long. */
  maxExtrapolateMs: 3_000,
} as const;

export interface CoLocationMe {
  lat: number;
  lon: number;
  /** Matched carriageway and chainage (null off the road). */
  cw: string | null;
  chainageM: number | null;
  speedMps: number;
  headingDeg: number | null;
  accuracyM: number | null;
}

/** Radius (m) inside which another phone can be the same vehicle as mine. */
export function coLocationRadiusM(accuracyM: number | null, p = CO_LOCATION): number {
  const acc = accuracyM !== null && Number.isFinite(accuracyM) ? Math.max(0, accuracyM) : 0;
  return Math.min(2 * p.radiusM, Math.max(p.radiusM, 2 * acc));
}

/** True when vehicle `v` is (right now) in my vehicle or alongside it, moving like me. */
export function isCoLocated(
  me: CoLocationMe,
  v: OtherVehicle,
  nowMs: number,
  p = CO_LOCATION,
): boolean {
  const ageMs = nowMs - v.receivedMs;
  if (!(ageMs <= p.maxAgeMs)) return false;
  const vSpeed = Math.max(0, v.speedMps);
  const mySpeed = Math.max(0, me.speedMps);
  if (Math.abs(vSpeed - mySpeed) > p.speedDiffMps) return false;
  const r = coLocationRadiusM(me.accuracyM, p);
  let d: number;
  if (me.cw !== null && me.chainageM !== null) {
    // On the road: another carriageway (the other direction) is never my vehicle.
    if (v.cw !== me.cw) return false;
    const dt = Math.min(p.maxExtrapolateMs, Math.max(0, ageMs)) / 1000;
    d = Math.abs(v.chainageM + vSpeed * dt - me.chainageM);
  } else {
    d = haversineM(me.lat, me.lon, v.lat, v.lon);
  }
  if (d > r) return false;
  if (
    v.headingDeg !== null &&
    me.headingDeg !== null &&
    vSpeed >= p.headingMinSpeedMps &&
    mySpeed >= p.headingMinSpeedMps &&
    angleDiffDeg(v.headingDeg, me.headingDeg) > p.headingDiffDeg
  )
    return false;
  return true;
}

/** Sids passing the instantaneous test right now (empty without my position). */
export function coLocatedSids(
  me: CoLocationMe | null,
  vehicles: readonly OtherVehicle[],
  nowMs: number,
  p = CO_LOCATION,
): Set<string> {
  const out = new Set<string>();
  if (!me) return out;
  for (const v of vehicles) if (isCoLocated(me, v, nowMs, p)) out.add(v.sid);
  return out;
}

/**
 * The phones in my vehicle: the instantaneous test must have held continuously for holdMs before
 * a phone is merged, and one failed test unmerges it. One instance per journey.
 */
export class CoLocationTracker {
  private readonly since = new Map<string, number>();

  constructor(private readonly p = CO_LOCATION) {}

  update(me: CoLocationMe | null, vehicles: readonly OtherVehicle[], nowMs: number): Set<string> {
    const now = coLocatedSids(me, vehicles, nowMs, this.p);
    for (const sid of [...this.since.keys()]) if (!now.has(sid)) this.since.delete(sid);
    const out = new Set<string>();
    for (const sid of now) {
      const t0 = this.since.get(sid) ?? nowMs;
      this.since.set(sid, t0);
      if (nowMs - t0 >= this.p.holdMs) out.add(sid);
    }
    return out;
  }

  reset(): void {
    this.since.clear();
  }
}
