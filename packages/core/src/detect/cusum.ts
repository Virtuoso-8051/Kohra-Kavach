/**
 * Hard-brake and stop detectors (plan §6.1 items 3 and 4).
 *
 * CUSUM on "speed lost faster than normal braking":
 *   g_k = max(0, g_{k-1} + (-a_k - kappa) Δt);   alarm when g_k > h and v >= vMin,
 * where v is the speed when the braking began (the highest speed in the excursion: a hard stop from
 * 80 km/h still counts if it is confirmed after the speed fell below vMin), plus a peak-deceleration floor, a GPS-only confirmation over consecutive fixes, and re-arming once
 * g is back at zero and brakeRearmS has passed.
 */
import type { DetectParams } from './params.js';

export interface BrakeAlarm {
  /** Largest deceleration seen in the excursion, m/s² (positive). */
  readonly peakDecelMps2: number;
  /** Highest speed seen in the excursion (the speed when braking began). */
  readonly speedBeforeMps: number;
  /** Time from the start of the excursion to the alarm. */
  readonly durationS: number;
}

type CusumParams = Pick<
  DetectParams,
  'cusumKappaMps2' | 'cusumThresholdMps' | 'brakeMinSpeedMps' | 'brakeMinPeakDecelMps2' | 'gpsOnlyConfirmUpdates' | 'brakeRearmS' | 'gpsMaxGapS'
>;

export class CusumBrake {
  private g = 0;
  private lastT: number | null = null;
  private exc: { startMs: number; peak: number; vmax: number } | null = null;
  private above = 0;
  private armed = true;
  private lastAlarmMs: number | null = null;
  private prevSpeed = 0;
  private readonly p: CusumParams;

  constructor(params: CusumParams) {
    this.p = params;
  }

  /** Current CUSUM statistic, m/s. */
  get statisticMps(): number {
    return this.g;
  }

  reset(): void {
    this.g = 0;
    this.lastT = null;
    this.exc = null;
    this.above = 0;
    this.armed = true;
    this.lastAlarmMs = null;
    this.prevSpeed = 0;
  }

  /** One filter step at tMs with acceleration a (negative = braking) and speed v. */
  step(tMs: number, accelMps2: number, speedMps: number, gpsOnly: boolean): BrakeAlarm | null {
    const p = this.p;
    let dt = this.lastT === null ? 0 : (tMs - this.lastT) / 1000;
    if (dt < 0) dt = 0;
    if (dt > p.gpsMaxGapS) {
      this.g = 0;
      this.exc = null;
      dt = 0;
    }
    this.lastT = Math.max(tMs, this.lastT ?? tMs);
    const decel = -accelMps2;
    const before = this.g;
    this.g = Math.max(0, this.g + (decel - p.cusumKappaMps2) * dt);
    if (this.g > 0) {
      if (before === 0 || !this.exc) this.exc = { startMs: tMs, peak: decel, vmax: Math.max(speedMps, this.prevSpeed) };
      this.exc.peak = Math.max(this.exc.peak, decel);
      this.exc.vmax = Math.max(this.exc.vmax, speedMps);
    } else {
      this.exc = null;
      this.above = 0;
    }
    this.prevSpeed = speedMps;
    if (!this.armed && this.g === 0 && this.lastAlarmMs !== null && tMs - this.lastAlarmMs >= p.brakeRearmS * 1000) {
      this.armed = true;
    }
    if (this.g > p.cusumThresholdMps) this.above++;
    else this.above = 0;
    const need = gpsOnly ? p.gpsOnlyConfirmUpdates : 1;
    const exc = this.exc;
    if (this.armed && exc && this.above >= need && exc.vmax >= p.brakeMinSpeedMps && exc.peak >= p.brakeMinPeakDecelMps2) {
      this.armed = false;
      this.lastAlarmMs = tMs;
      return { peakDecelMps2: exc.peak, speedBeforeMps: exc.vmax, durationS: (tMs - exc.startMs) / 1000 };
    }
    return null;
  }
}

type StopParams = Pick<DetectParams, 'stopSpeedMps' | 'stopMinDurationS' | 'stopMinMatchConf'>;

export interface StopContext {
  /** Map-match confidence of the latest fix, or null when unmatched. */
  readonly matchConf: number | null;
  /** True inside a toll plaza / service area exclusion zone. */
  readonly excluded: boolean;
  /** True when the vehicle was recently moving fast enough (or fog mode relaxed the condition). */
  readonly armed: boolean;
}

/** Stopped-on-carriageway: v < stopSpeed for >= stopMinDuration, matched, outside exclusions, armed. */
export class StopDetector {
  private belowSinceMs: number | null = null;
  private fired = false;
  private readonly p: StopParams;

  constructor(params: StopParams) {
    this.p = params;
  }

  /** Seconds the vehicle has been below the stop speed (0 when moving). */
  stoppedForS(tMs: number): number {
    return this.belowSinceMs === null ? 0 : Math.max(0, (tMs - this.belowSinceMs) / 1000);
  }

  reset(): void {
    this.belowSinceMs = null;
    this.fired = false;
  }

  /** Returns true exactly once per stop, when all conditions hold. */
  step(tMs: number, speedMps: number, ctx: StopContext): boolean {
    if (speedMps >= this.p.stopSpeedMps) {
      this.belowSinceMs = null;
      this.fired = false;
      return false;
    }
    this.belowSinceMs ??= tMs;
    if (this.fired) return false;
    const ok =
      tMs - this.belowSinceMs >= this.p.stopMinDurationS * 1000 &&
      ctx.armed &&
      !ctx.excluded &&
      ctx.matchConf !== null &&
      ctx.matchConf >= this.p.stopMinMatchConf;
    if (ok) this.fired = true;
    return ok;
  }
}
