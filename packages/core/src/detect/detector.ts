/**
 * HazardEventDetector: turns the phone's raw sensor stream into hazard events (plan §6.1).
 *
 * Inputs use the flight-recorder shapes (protocol/recording.ts), so a recorded drive replays into
 * identical detections: GPS fixes as RecGps (`type: 'gps'`), motion as RecMotionBatch rows
 * [dtMs, ax, ay, az (gravity-free), gx, gy, gz (with gravity)]. Live use pushes one row per
 * DeviceMotion event. Time comes only from the samples; the injected clock stamps tDetectMs and the
 * injected id factory names events, so the detector is deterministic.
 *
 * Pipeline per sample: map matching (if a corridor is given) -> Kalman [v, a] fed by GPS speed and,
 * once the forward axis is calibrated, by the projected accelerometer -> CUSUM hard-brake detector
 * and stopped-on-carriageway detector -> logistic event confidence.
 */
import type { Corridor } from '../protocol/corridor.js';
import { inExclusion } from '../geo/corridor.js';
import { MapMatcher } from '../geo/matcher.js';
import type { MatchResult } from '../geo/matcher.js';
import { geoParams } from '../geo/params.js';
import type { GeoParams } from '../geo/params.js';
import { haversineM } from '../geo/sphere.js';
import { AxisCalibrator, dot3 } from './calibrate.js';
import type { Vec3 } from './calibrate.js';
import { CusumBrake, StopDetector } from './cusum.js';
import { SpeedKalman } from './kalman.js';
import { detectParams } from './params.js';
import type { DetectParams } from './params.js';

/** One GPS fix; field names and units match RecGps. */
export interface GpsSample {
  readonly type: 'gps';
  /** Device clock (epoch ms) when the browser delivered the fix. */
  readonly tMs: number;
  /** Fix timestamp (GeolocationPosition.timestamp), epoch ms. */
  readonly fixMs?: number | null;
  readonly lat: number;
  readonly lon: number;
  readonly accuracyM?: number | null;
  readonly altitudeM?: number | null;
  readonly speedMps?: number | null;
  readonly headingDeg?: number | null;
}

/** [dtMs since t0Ms, ax, ay, az (without gravity, m/s²), gx, gy, gz (including gravity, m/s²)]. */
export type MotionRow = readonly [
  dtMs: number,
  ax: number | null,
  ay: number | null,
  az: number | null,
  gx: number | null,
  gy: number | null,
  gz: number | null,
];

/** DeviceMotion samples; shape matches RecMotionBatch. */
export interface MotionBatch {
  readonly type: 'motion';
  readonly t0Ms: number;
  readonly intervalMs?: number;
  readonly rows: ReadonlyArray<MotionRow>;
}

export type DetectorInput = GpsSample | MotionBatch;
export type DetectMode = 'FUSED' | 'GPS_ONLY';

export interface HazardEvent {
  readonly eventId: string;
  readonly kind: 'HARD_BRAKE' | 'STOPPED';
  readonly peakDecelMps2: number;
  readonly speedBeforeMps: number;
  /** Estimated speed when the event fired. */
  readonly speedMps: number;
  readonly eventConf: number;
  /** Injected clock at detection (synced epoch ms in the app). */
  readonly tDetectMs: number;
  /** Sample time that triggered the detection (device epoch ms). */
  readonly tSampleMs: number;
  /** Latest map match (carriageway, chainage, snapped position), or null off-corridor. */
  readonly match: MatchResult | null;
  readonly fogMode: boolean;
  readonly mode: DetectMode;
}

export interface DetectorOptions {
  /** Clock for tDetectMs, e.g. () => Date.now() + serverOffsetMs. */
  readonly clock: () => number;
  /** Event id factory, e.g. () => crypto.randomUUID(). */
  readonly newId: () => string;
  readonly params?: DetectParams;
  /** Corridor for map matching and exclusion zones; without it nothing is matched and no STOPPED events fire. */
  readonly corridor?: Corridor | null;
  readonly geoParams?: GeoParams;
  readonly fogMode?: boolean;
}

export interface DetectorSnapshot {
  readonly mode: DetectMode;
  readonly speedMps: number;
  readonly accelMps2: number;
  readonly speedSigmaMps: number;
  readonly cusumMps: number;
  readonly stoppedForS: number;
  readonly calibration: { readonly pairs: number; readonly r2: number; readonly ready: boolean; readonly resets: number };
  readonly match: MatchResult | null;
  readonly fogMode: boolean;
}

/** Logistic event confidence c = sigma(b0 + b1·peakDecel + b2·speedDrop + b3·matchConf + b4·fog). */
export function eventConfidence(
  p: Pick<DetectParams, 'eventConfBias' | 'eventConfPerDecel' | 'eventConfPerSpeedDrop' | 'eventConfPerMatch' | 'eventConfFog'>,
  x: { readonly peakDecelMps2: number; readonly speedDropMps: number; readonly matchConf: number | null; readonly fogMode: boolean },
): number {
  const z =
    p.eventConfBias +
    p.eventConfPerDecel * x.peakDecelMps2 +
    p.eventConfPerSpeedDrop * x.speedDropMps +
    p.eventConfPerMatch * (x.matchConf ?? 0) +
    (x.fogMode ? p.eventConfFog : 0);
  return 1 / (1 + Math.exp(-z));
}

/** Sliding-window maximum over (time, value) pairs (monotonic deque). */
class WindowMax {
  private q: Array<{ t: number; v: number }> = [];
  push(t: number, v: number): void {
    while (this.q.length > 0 && this.q[this.q.length - 1]!.v <= v) this.q.pop();
    this.q.push({ t, v });
  }
  max(nowMs: number, windowMs: number): number {
    while (this.q.length > 0 && this.q[0]!.t < nowMs - windowMs) this.q.shift();
    return this.q[0]?.v ?? 0;
  }
  clear(): void {
    this.q = [];
  }
}

/** Remembers when the speed last stayed at or above a threshold for a minimum duration. */
class SustainedSpeed {
  private sinceMs: number | null = null;
  private lastOkMs: number | null = null;
  update(tMs: number, speedMps: number, thresholdMps: number, minDurationMs: number): void {
    if (speedMps >= thresholdMps) {
      this.sinceMs ??= tMs;
      if (tMs - this.sinceMs >= minDurationMs) this.lastOkMs = tMs;
    } else this.sinceMs = null;
  }
  heldWithin(nowMs: number, windowMs: number): boolean {
    return this.lastOkMs !== null && nowMs - this.lastOkMs <= windowMs;
  }
  clear(): void {
    this.sinceMs = null;
    this.lastOkMs = null;
  }
}

const isNum = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
/** Protocol bounds of HazardReport.peakDecelMps2 and SpeedMps. */
const MAX_DECEL_MPS2 = 20;
const MAX_SPEED_MPS = 80;

export class HazardEventDetector {
  private readonly p: DetectParams;
  private readonly clock: () => number;
  private readonly newId: () => string;
  private readonly corridor: Corridor | null;
  private readonly matcher: MapMatcher | null;
  private readonly kf: SpeedKalman;
  private readonly cal: AxisCalibrator;
  private readonly cusum: CusumBrake;
  private readonly stop: StopDetector;
  private readonly speedMax = new WindowMax();
  private readonly decelMax = new WindowMax();
  private readonly armNormal = new SustainedSpeed();
  private readonly armFog = new SustainedSpeed();
  private fog: boolean;
  private match: MatchResult | null = null;
  private gLp: [number, number, number] | null = null;
  private lastMotionMs: number | null = null;
  private motionBuf: Array<{ t: number; a: Vec3 }> = [];
  private lastFix: { tm: number; lat: number; lon: number; speed: number | null; match: MatchResult | null } | null = null;
  private lastStepMs: number | null = null;

  constructor(opts: DetectorOptions) {
    this.p = opts.params ?? detectParams();
    this.clock = opts.clock;
    this.newId = opts.newId;
    this.corridor = opts.corridor ?? null;
    this.matcher = this.corridor ? new MapMatcher(this.corridor, opts.geoParams ?? geoParams()) : null;
    this.kf = new SpeedKalman(this.p);
    this.cal = new AxisCalibrator(this.p);
    this.cusum = new CusumBrake(this.p);
    this.stop = new StopDetector(this.p);
    this.fog = opts.fogMode ?? false;
  }

  setFogMode(on: boolean): void {
    this.fog = on;
  }

  /** Latest map match (also available to the app for telemetry and subscriptions). */
  get lastMatch(): MatchResult | null {
    return this.match;
  }

  snapshot(): DetectorSnapshot {
    const t = this.lastStepMs ?? 0;
    const fit = this.cal.fit();
    return {
      mode: this.modeAt(t),
      speedMps: Math.max(0, this.kf.speedMps),
      accelMps2: this.kf.accelMps2,
      speedSigmaMps: this.kf.speedSigmaMps,
      cusumMps: this.cusum.statisticMps,
      stoppedForS: this.stop.stoppedForS(t),
      calibration: { pairs: this.cal.pairs, r2: fit?.r2 ?? 0, ready: this.cal.ready() !== null, resets: this.cal.resets },
      match: this.match,
      fogMode: this.fog,
    };
  }

  /** Feed one input; returns the events it triggered (usually none). */
  push(input: DetectorInput): HazardEvent[] {
    return input.type === 'gps' ? this.onGps(input) : this.onMotion(input);
  }

  private modeAt(tMs: number): DetectMode {
    const recentMotion = this.lastMotionMs !== null && tMs - this.lastMotionMs <= this.p.motionMaxGapS * 1000;
    return recentMotion && this.cal.ready() !== null ? 'FUSED' : 'GPS_ONLY';
  }

  private onMotion(batch: MotionBatch): HazardEvent[] {
    const out: HazardEvent[] = [];
    for (const row of batch.rows) {
      const t = batch.t0Ms + row[0];
      if (!Number.isFinite(t)) continue;
      const acc: Vec3 | null = isNum(row[1]) && isNum(row[2]) && isNum(row[3]) ? [row[1], row[2], row[3]] : null;
      const accG: Vec3 | null = isNum(row[4]) && isNum(row[5]) && isNum(row[6]) ? [row[4], row[5], row[6]] : null;
      if (!acc && !accG) continue;
      let linear: Vec3;
      if (accG) {
        const gSample: Vec3 = acc ? [accG[0] - acc[0], accG[1] - acc[1], accG[2] - acc[2]] : accG;
        const dt = this.lastMotionMs === null ? 0 : Math.max(0, (t - this.lastMotionMs) / 1000);
        if (!this.gLp || this.lastMotionMs === null) this.gLp = [gSample[0], gSample[1], gSample[2]];
        else {
          const alpha = dt / (this.p.gravityLowPassS + dt);
          for (let k = 0; k < 3; k++) this.gLp[k] = this.gLp[k]! + alpha * (gSample[k]! - this.gLp[k]!);
        }
        this.cal.observeGravity(this.gLp);
        linear = acc ?? [accG[0] - this.gLp[0], accG[1] - this.gLp[1], accG[2] - this.gLp[2]];
      } else linear = acc!;
      this.lastMotionMs = this.lastMotionMs === null ? t : Math.max(this.lastMotionMs, t);
      this.motionBuf.push({ t, a: linear });
      const fit = this.cal.ready();
      if (fit && this.kf.initialised) {
        this.kf.updateAccel(t, dot3(fit.axis, linear), this.p.accelSigmaMps2);
        out.push(...this.step(t, false));
      }
    }
    const horizon = (this.lastMotionMs ?? 0) - this.p.gpsMaxGapS * 1000;
    while (this.motionBuf.length > 0 && this.motionBuf[0]!.t < horizon) this.motionBuf.shift();
    return out;
  }

  private onGps(fix: GpsSample): HazardEvent[] {
    if (!isNum(fix.lat) || !isNum(fix.lon) || !isNum(fix.tMs)) return [];
    const p = this.p;
    const fixMs = fix.fixMs;
    const tm = isNum(fixMs) && fixMs <= fix.tMs && fix.tMs - fixMs <= p.gpsMaxAgeS * 1000 ? fixMs : fix.tMs;
    const prev = this.lastFix;
    if (prev && tm <= prev.tm) return [];

    this.match = this.matcher
      ? this.matcher.update({
          tMs: tm,
          lat: fix.lat,
          lon: fix.lon,
          headingDeg: fix.headingDeg ?? null,
          speedMps: fix.speedMps ?? null,
          accuracyM: fix.accuracyM ?? null,
        })
      : null;

    const dtS = prev ? (tm - prev.tm) / 1000 : Number.POSITIVE_INFINITY;
    if (dtS > p.gpsMaxGapS) {
      this.kf.reset();
      this.cusum.reset();
    }
    const doppler = isNum(fix.speedMps) && fix.speedMps >= 0 ? fix.speedMps : null;
    if (doppler !== null) this.kf.updateSpeed(tm, doppler, p.gpsSpeedSigmaMps);
    else if (prev && dtS <= p.gpsMaxGapS) {
      // Signed along-road displacement when both fixes are matched to the same carriageway
      // (so standstill jitter averages to zero); otherwise the straight-line distance.
      const sameCw = this.match && prev.match && this.match.cw === prev.match.cw;
      const dist = sameCw
        ? this.match!.chainageM - prev.match!.chainageM
        : haversineM(prev.lat, prev.lon, fix.lat, fix.lon);
      this.kf.updateSpeed(tm, dist / dtS, p.gpsDerivedSpeedSigmaMps, dtS);
    }

    // Axis calibration pair: mean phone-frame acceleration over (prev.tm, tm] vs the GPS speed rate.
    if (doppler !== null && prev && prev.speed !== null && dtS > 0 && dtS <= p.gpsMaxGapS) {
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let n = 0;
      for (const m of this.motionBuf) {
        if (m.t > prev.tm && m.t <= tm) {
          sx += m.a[0];
          sy += m.a[1];
          sz += m.a[2];
          n++;
        }
      }
      if (n >= p.calibMinMotionSamples) this.cal.add([sx / n, sy / n, sz / n], (doppler - prev.speed) / dtS);
    }
    while (this.motionBuf.length > 0 && this.motionBuf[0]!.t <= tm) this.motionBuf.shift();

    this.lastFix = { tm, lat: fix.lat, lon: fix.lon, speed: doppler, match: this.match };
    if (!this.kf.initialised) return [];
    return this.step(tm, this.modeAt(tm) === 'GPS_ONLY');
  }

  private step(tMs: number, gpsOnly: boolean): HazardEvent[] {
    const p = this.p;
    this.lastStepMs = Math.max(tMs, this.lastStepMs ?? tMs);
    const v = Math.max(0, this.kf.speedMps);
    const a = this.kf.accelMps2;
    this.speedMax.push(tMs, v);
    this.decelMax.push(tMs, Math.max(0, -a));
    const mode: DetectMode = gpsOnly ? 'GPS_ONLY' : 'FUSED';
    const out: HazardEvent[] = [];

    const alarm = this.cusum.step(tMs, a, v, gpsOnly);
    if (alarm) {
      out.push(this.event('HARD_BRAKE', alarm.peakDecelMps2, alarm.speedBeforeMps, v, tMs, mode));
    }

    const windowMs = p.stopArmWindowS * 1000;
    const holdMs = p.stopArmMinDurationS * 1000;
    this.armNormal.update(tMs, v, p.stopArmSpeedMps, holdMs);
    this.armFog.update(tMs, v, p.stopArmSpeedFogMps, holdMs);
    const recentMax = this.speedMax.max(tMs, windowMs);
    const m = this.match;
    const vStop = this.standstillSpeed(tMs, v);
    const stopped = this.stop.step(tMs, vStop, {
      armed: (this.fog ? this.armFog : this.armNormal).heldWithin(tMs, windowMs),
      excluded: this.corridor !== null && m !== null && inExclusion(this.corridor, m.cw, m.chainageM),
      matchConf: m ? m.matchConf : null,
    });
    if (stopped) {
      const peak = this.decelMax.max(tMs, p.peakDecelWindowS * 1000);
      out.push(this.event('STOPPED', peak, recentMax, vStop, tMs, mode));
      // The next stop report needs the vehicle to drive (and be re-armed) again.
      this.speedMax.clear();
      this.armNormal.clear();
      this.armFog.clear();
    }
    return out;
  }

  /**
   * Speed for the stop detector. A fresh GPS Doppler speed is the standstill authority: a phone in a
   * pocket or a bag feeds the fused filter accelerometer noise that kept its speed near 0.7-0.9 m/s
   * for 6 s while GPS read 0 (MEASURED, 19 Dec road test: the stop report came 5 s late). Doppler
   * speed at standstill reads 0-0.3 m/s, so the lower of the two decides; without Doppler (speed
   * null) or once the fix is older than gpsMaxAgeS the filter speed is used alone.
   */
  private standstillSpeed(tMs: number, v: number): number {
    const fix = this.lastFix;
    if (!fix || fix.speed === null || tMs - fix.tm > this.p.gpsMaxAgeS * 1000) return v;
    return Math.min(v, fix.speed);
  }

  private event(
    kind: HazardEvent['kind'],
    peakDecel: number,
    speedBefore: number,
    speedNow: number,
    tSampleMs: number,
    mode: DetectMode,
  ): HazardEvent {
    const peakDecelMps2 = clamp(peakDecel, 0, MAX_DECEL_MPS2);
    const speedBeforeMps = clamp(speedBefore, 0, MAX_SPEED_MPS);
    return {
      eventId: this.newId(),
      kind,
      peakDecelMps2,
      speedBeforeMps,
      speedMps: speedNow,
      eventConf: eventConfidence(this.p, {
        peakDecelMps2,
        speedDropMps: Math.max(0, speedBeforeMps - speedNow),
        matchConf: this.match ? this.match.matchConf : null,
        fogMode: this.fog,
      }),
      tDetectMs: this.clock(),
      tSampleMs,
      match: this.match,
      fogMode: this.fog,
      mode,
    };
  }
}
