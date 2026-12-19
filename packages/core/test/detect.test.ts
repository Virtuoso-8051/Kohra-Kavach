import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { Corridor } from '../src/protocol/index.js';
import { HazardReport } from '../src/protocol/index.js';
import { buildCumulative, destinationPoint, loadCorridor } from '../src/geo/index.js';
import {
  AxisCalibrator,
  CusumBrake,
  DEMO_DETECT_OVERRIDES,
  DETECT_PARAMS,
  HazardEventDetector,
  SpeedKalman,
  StopDetector,
  WALKING_TEST_DETECT_OVERRIDES,
  WALKING_PACE_MAX_MPS,
  angleBetweenDeg,
  buildHazardReport,
  detectParams,
  detectorInputsFromRecording,
  eventConfidence,
  solveSym3,
} from '../src/detect/index.js';
import type { DetectorInput, GpsSample, HazardEvent, MotionBatch, Vec3 } from '../src/detect/index.js';

// ---------- deterministic helpers ----------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function normal(rng: () => number): number {
  const u = Math.max(rng(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/** Random rotation matrix (rows) from three seeded angles: the phone's orientation in the car. */
function rotation(rng: () => number): number[][] {
  const [a, b, c] = [rng() * 2 * Math.PI, (rng() - 0.5) * Math.PI, rng() * 2 * Math.PI];
  const Rz = (t: number) => [[Math.cos(t), -Math.sin(t), 0], [Math.sin(t), Math.cos(t), 0], [0, 0, 1]];
  const Ry = (t: number) => [[Math.cos(t), 0, Math.sin(t)], [0, 1, 0], [-Math.sin(t), 0, Math.cos(t)]];
  const mul = (A: number[][], B: number[][]) => A.map((r) => B[0]!.map((_, j) => r.reduce((s, x, k) => s + x * B[k]![j]!, 0)));
  return mul(mul(Rz(a), Ry(b)), Rz(c));
}
const apply = (R: number[][], v: Vec3): Vec3 => [0, 1, 2].map((i) => R[i]!.reduce((s, x, k) => s + x * v[k]!, 0)) as unknown as Vec3;

const T0 = 1_797_500_000_000; // fixed epoch (Dec 2026)
const START = { lat: 28.3, lon: 77.55 };
const BEARING = 150; // the carriageway runs south-south-east, like 'sb'
const G = 9.80665;

/** Straight divided test corridor: 'sb' along BEARING for 20 km, 'nb' 25 m to its right, reversed. */
function testCorridor(exclusions: Corridor['exclusions'] = []): Corridor {
  const pts: Array<[number, number]> = [];
  for (let m = 0; m <= 20_000; m += 500) {
    const p = destinationPoint(START.lat, START.lon, BEARING, m);
    pts.push([p.lon, p.lat]);
  }
  const nb = pts
    .map(([lon, lat]) => {
      const p = destinationPoint(lat, lon, BEARING + 90, 25);
      return [p.lon, p.lat] as [number, number];
    })
    .reverse();
  const cw = (id: string, coords: Array<[number, number]>) => {
    const cumM = buildCumulative(coords);
    return { id, name: id, towards: id, lengthM: cumM.at(-1)!, coords, cumM };
  };
  const all = [...pts, ...nb];
  return loadCorridor({
    v: 1,
    id: 'test-exp',
    name: 'Test expressway',
    kind: 'DIVIDED',
    bandLengthM: 2000,
    carriageways: [cw('sb', pts), cw('nb', nb)],
    exclusions,
    speedLimits: [],
    bbox: [
      Math.min(...all.map((c) => c[0])) - 1e-6,
      Math.min(...all.map((c) => c[1])) - 1e-6,
      Math.max(...all.map((c) => c[0])) + 1e-6,
      Math.max(...all.map((c) => c[1])) + 1e-6,
    ],
    source: { osmRelationIds: [], builtMs: T0, attribution: 'synthetic' },
  });
}

interface TraceOptions {
  seed: number;
  /** Acceleration profile a(t) in m/s² for t seconds after start (the speed is clamped at 0). */
  accel: (tS: number, vMps: number) => number;
  durationS: number;
  v0Mps?: number;
  startChainageM?: number;
  motion?: boolean;
  dopplerSpeed?: boolean;
  gpsSigmaM?: number;
  speedSigmaMps?: number;
  accelNoiseMps2?: number;
  /** Phase of the 1 Hz GPS fixes, seconds. */
  gpsPhaseS?: number;
  /** Error added to the measured forward acceleration only (e.g. a phone shuffling in a pocket). */
  accelBias?: (tS: number) => number;
}

/** Simulate a drive along the 'sb' carriageway: 1 Hz GPS fixes and 50 Hz phone motion rows. */
function trace(o: TraceOptions): DetectorInput[] {
  const rng = mulberry32(o.seed);
  const R = rotation(rng);
  const dt = 0.01;
  const out: Array<{ t: number; input: DetectorInput }> = [];
  let v = o.v0Mps ?? 0;
  let s = o.startChainageM ?? 2000;
  const gpsPhase = o.gpsPhaseS ?? 0.37;
  // Phone GPS error is strongly correlated between 1 Hz fixes: AR(1) per axis, rho = 0.9.
  const rho = 0.9;
  const sigmaPos0 = o.gpsSigmaM ?? 2;
  let errE = sigmaPos0 * normal(rng);
  let errN = sigmaPos0 * normal(rng);
  const sigmaV = o.speedSigmaMps ?? 0.3;
  const noiseA = o.accelNoiseMps2 ?? 0.6;
  const gravity = apply(R, [0, 0, G]);
  let nextGps = gpsPhase;
  let nextMotion = 0;
  for (let step = 0; step * dt <= o.durationS; step++) {
    const t = step * dt;
    let a = o.accel(t, v);
    if (v <= 0 && a < 0) a = 0;
    if (o.motion !== false && t >= nextMotion - 1e-9) {
      nextMotion += 0.02;
      const acc = apply(R, [a + (o.accelBias?.(t) ?? 0), 0, 0]).map((x) => x + noiseA * normal(rng)) as unknown as Vec3;
      const tMs = T0 + Math.round(t * 1000);
      const batch: MotionBatch = {
        type: 'motion',
        t0Ms: tMs,
        intervalMs: 20,
        rows: [[0, acc[0], acc[1], acc[2], acc[0] + gravity[0], acc[1] + gravity[1], acc[2] + gravity[2]]],
      };
      out.push({ t: tMs, input: batch });
    }
    if (t >= nextGps - 1e-9) {
      nextGps += 1;
      const p = destinationPoint(START.lat, START.lon, BEARING, s);
      errE = rho * errE + sigmaPos0 * Math.sqrt(1 - rho * rho) * normal(rng);
      errN = rho * errN + sigmaPos0 * Math.sqrt(1 - rho * rho) * normal(rng);
      const n = destinationPoint(p.lat, p.lon, (Math.atan2(errE, errN) * 180) / Math.PI, Math.hypot(errE, errN));
      const tMs = T0 + Math.round(t * 1000);
      const fix: GpsSample = {
        type: 'gps',
        tMs: tMs + 150,
        fixMs: tMs,
        lat: n.lat,
        lon: n.lon,
        accuracyM: 5,
        altitudeM: null,
        speedMps: o.dopplerSpeed === false ? null : Math.max(0, v + sigmaV * normal(rng)),
        headingDeg: v > 1 ? (BEARING + 2 * normal(rng) + 360) % 360 : null,
      };
      out.push({ t: tMs + 150, input: fix });
    }
    v = Math.max(0, v + a * dt);
    s += v * dt;
  }
  return out.sort((x, y) => x.t - y.t).map((x) => x.input);
}

const idFactory = () => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${(++n).toString().padStart(12, '0')}`;
};

function run(inputs: DetectorInput[], opts: { corridor?: Corridor; fog?: boolean; params?: ReturnType<typeof detectParams> } = {}) {
  let now = 0;
  const det = new HazardEventDetector({
    clock: () => now,
    newId: idFactory(),
    corridor: opts.corridor ?? testCorridor(),
    fogMode: opts.fog ?? false,
    ...(opts.params ? { params: opts.params } : {}),
  });
  const events: HazardEvent[] = [];
  for (const input of inputs) {
    now = input.type === 'gps' ? input.tMs : input.t0Ms;
    events.push(...det.push(input));
  }
  return { det, events };
}

/** Warm-up that calibrates the phone axis: accelerate 0 -> 80 km/h, ease off, speed up, cruise. */
const CRUISE = 80 / 3.6;
function warmup(tS: number, v: number): number {
  if (tS < 16) return v < CRUISE ? 1.5 : 0;
  if (tS < 20) return -1.2;
  if (tS < 24) return v < CRUISE ? 1.2 : 0;
  return 0;
}
const ONSET_S = 40;
function hardBrake(tS: number, v: number): number {
  if (tS < ONSET_S) return warmup(tS, v);
  return -6.5 * Math.min(1, (tS - ONSET_S) / 0.4);
}
function normalSlowing(tS: number, v: number): number {
  if (tS < ONSET_S) return warmup(tS, v);
  return v > 50 / 3.6 ? -2.0 : 0;
}

// ---------- unit tests ----------

describe('SpeedKalman', () => {
  const p = detectParams();
  it('initialises from the first speed and tracks a constant deceleration from 1 Hz speeds', () => {
    const kf = new SpeedKalman(p);
    expect(kf.initialised).toBe(false);
    kf.updateAccel(T0, 1, 0.6); // ignored before the first speed
    expect(kf.initialised).toBe(false);
    for (let k = 0; k <= 10; k++) kf.updateSpeed(T0 + k * 1000, 20 - 2 * k, 0.3);
    expect(kf.speedMps).toBeCloseTo(0, 1);
    expect(kf.accelMps2).toBeCloseTo(-2, 1);
    expect(kf.timeMs).toBe(T0 + 10_000);
  });
  it('predict follows the constant-acceleration model (golden: v = 10 + (-3)(2) = 4)', () => {
    const kf = new SpeedKalman(p);
    kf.updateSpeed(T0, 10, 0.3);
    kf.updateAccel(T0, -3, 0.01);
    const a = kf.accelMps2;
    kf.predict(T0 + 2000);
    expect(kf.speedMps).toBeCloseTo(10 + a * 2, 9);
    expect(a).toBeCloseTo(-3, 2);
  });
  it('a stale speed is applied with its lag (H = [1, -lag]) instead of being treated as current', () => {
    const kf = new SpeedKalman(p);
    kf.updateSpeed(T0, 20, 0.3);
    for (let k = 1; k <= 50; k++) kf.updateAccel(T0 + k * 20, -5, 0.3); // 1 s of braking at 5 m/s²
    const before = kf.speedMps;
    kf.updateSpeed(T0 + 500, 17.5, 0.3); // true speed 0.5 s ago, consistent with the braking
    expect(Math.abs(kf.speedMps - before)).toBeLessThan(0.5);
  });
  it('reset clears the state; variances stay non-negative (property)', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.double({ min: 0, max: 40, noNaN: true }), fc.double({ min: -8, max: 8, noNaN: true })), { minLength: 1, maxLength: 40 }), (xs) => {
        const kf = new SpeedKalman(p);
        xs.forEach(([v, a], k) => {
          kf.updateSpeed(T0 + k * 1000, v, 0.3);
          kf.updateAccel(T0 + k * 1000 + 500, a, 0.6);
        });
        expect(kf.speedSigmaMps).toBeGreaterThanOrEqual(0);
        expect(kf.accelSigmaMps2).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(kf.speedMps)).toBe(true);
        kf.reset();
        expect(kf.initialised).toBe(false);
      }),
    );
  });
});

describe('AxisCalibrator', () => {
  const p = detectParams();
  it('solveSym3 solves a known system (golden)', () => {
    // [[4,1,0],[1,3,1],[0,1,2]] x = [1,2,3]: x1 = 1 - 4x0, x2 = (3 - x1)/2 = 1 + 2x0,
    // x0 + 3(1 - 4x0) + 1 + 2x0 = 2  =>  x0 = 2/9, x1 = 1/9, x2 = 13/9
    const x = solveSym3([4, 1, 0, 3, 1, 2], [1, 2, 3])!;
    expect(x[0]).toBeCloseTo(2 / 9, 12);
    expect(x[1]).toBeCloseTo(1 / 9, 12);
    expect(x[2]).toBeCloseTo(13 / 9, 12);
    expect(solveSym3([1, 1, 1, 1, 1, 1], [1, 1, 1])).toBeNull();
  });
  it('recovers a random mounting axis with R² near 1 (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), (seed) => {
        const rng = mulberry32(seed);
        const R = rotation(rng);
        const fwd = apply(R, [1, 0, 0]);
        const cal = new AxisCalibrator(p);
        for (let k = 0; k < 40; k++) {
          const vdot = (k % 2 === 0 ? 1 : -1) * (1 + 2 * rng());
          const a = apply(R, [vdot, 0.3 * normal(rng), 0.2 * normal(rng)]).map((x) => x + 0.05 * normal(rng)) as unknown as Vec3;
          cal.add(a, vdot + 0.1 * normal(rng));
        }
        const fit = cal.ready();
        expect(fit).not.toBeNull();
        expect(angleBetweenDeg(fit!.axis, fwd)).toBeLessThan(15);
        expect(fit!.r2).toBeGreaterThan(0.9);
      }),
      { numRuns: 50, seed: 4242 },
    );
  });
  it('ignores small accelerations, needs enough pairs, and resets when the phone is moved', () => {
    const cal = new AxisCalibrator(p);
    expect(cal.add([1, 0, 0], 0.5)).toBe(false); // |vdot| <= 0.8
    for (let k = 0; k < p.calibMinPairs - 1; k++) cal.add([1.5, 0, 0], 1.5);
    expect(cal.ready()).toBeNull();
    cal.add([-1.5, 0, 0], -1.5);
    expect(cal.ready()).not.toBeNull();
    expect(cal.observeGravity([0, 0, 9.8])).toBe(false);
    expect(cal.observeGravity([0, 9.8 * Math.sin(0.1), 9.8 * Math.cos(0.1)])).toBe(false); // 5.7°
    expect(cal.observeGravity([0, 9.8 * Math.sin(0.4), 9.8 * Math.cos(0.4)])).toBe(true); // 22.9°
    expect(cal.pairs).toBe(0);
    expect(cal.resets).toBe(1);
  });
});

describe('CusumBrake (golden, hand-computed)', () => {
  const p = detectParams();
  it('constant 6.5 m/s² from 20 m/s: g grows 4.5 m/s per s, alarm once g > 0.8, reported once', () => {
    const c = new CusumBrake(p);
    let alarmAt = -1;
    let alarms = 0;
    for (let k = 0; k <= 100; k++) {
      const t = T0 + k * 10;
      const r = c.step(t, k === 0 ? 0 : -6.5, 20 - 0.065 * k, false);
      if (r) {
        alarms++;
        alarmAt = k;
        expect(r.peakDecelMps2).toBe(6.5);
        expect(r.speedBeforeMps).toBe(20);
        expect(r.durationS).toBeCloseTo(0.17, 9);
      }
    }
    // g_k = (6.5 - 2) * 0.01 * k = 0.045 k > 0.8  =>  k = 18 (0.18 s, g = 0.81); excursion began at k = 1
    expect(alarmAt).toBe(18);
    expect(alarms).toBe(1);
  });
  it('2 m/s² (exactly kappa) never accumulates; below vMin or below the peak floor no alarm', () => {
    const c = new CusumBrake(p);
    for (let k = 0; k < 500; k++) expect(c.step(T0 + k * 10, -2, 20, false)).toBeNull();
    expect(c.statisticMps).toBe(0);
    const slow = new CusumBrake(p);
    for (let k = 0; k < 200; k++) expect(slow.step(T0 + k * 10, -6, 5, false)).toBeNull();
    const floor = new CusumBrake({ ...p, brakeMinPeakDecelMps2: 7 });
    for (let k = 0; k < 200; k++) expect(floor.step(T0 + k * 10, -6, 20, false)).toBeNull();
  });
  it('with gpsOnlyConfirmUpdates = 2, a one-fix GPS speed glitch does not alarm but a sustained brake does', () => {
    const c = new CusumBrake({ ...p, gpsOnlyConfirmUpdates: 2 });
    expect(c.step(T0, 0, 20, true)).toBeNull();
    expect(c.step(T0 + 1000, -4, 20, true)).toBeNull(); // g = 2.0 > 0.8, first fix
    expect(c.step(T0 + 2000, 3, 20, true)).toBeNull(); // glitch over: g back to 0
    expect(c.step(T0 + 3000, -4, 20, true)).toBeNull();
    expect(c.step(T0 + 4000, -5, 19, true)).not.toBeNull(); // second consecutive fix
  });
  it('re-arms only after g returns to zero and brakeRearmS has passed', () => {
    const c = new CusumBrake(p);
    const alarms: number[] = [];
    // Brake at 6.5 m/s² for 0.5 s starting at steps 0, 100 (2 s) and 450 (9 s); coast otherwise.
    const braking = (k: number) => [0, 100, 450].some((k0) => k >= k0 && k < k0 + 25);
    for (let k = 0; k <= 600; k++) if (c.step(T0 + k * 20, braking(k) ? -6.5 : 0, 20, false)) alarms.push(k);
    // g grows 4.5 * 0.02 = 0.09 per braking step and must exceed 0.8: 9 steps. The first step
    // (k = 0) has no elapsed time, so the first alarm is at k = 9; the brake at k = 100 (2 s) is
    // within brakeRearmS = 5 s of it and is suppressed; the brake at k = 450 alarms at k = 458.
    expect(alarms).toEqual([9, 458]);
  });
});

describe('StopDetector', () => {
  const p = detectParams();
  const ok = { armed: true, excluded: false, matchConf: 0.95 };
  it('fires once after stopMinDurationS below stopSpeed, and again only after moving', () => {
    const s = new StopDetector(p);
    const fired: number[] = [];
    for (let k = 0; k <= 100; k++) if (s.step(T0 + k * 100, 0.2, ok)) fired.push(k);
    expect(fired).toEqual([40]); // 4.0 s
    expect(s.stoppedForS(T0 + 10_000)).toBeCloseTo(10, 9);
    s.step(T0 + 20_000, 5, ok);
    expect(s.stoppedForS(T0 + 20_000)).toBe(0);
    for (let k = 0; k <= 40; k++) if (s.step(T0 + 21_000 + k * 100, 0, ok)) fired.push(k);
    expect(fired).toEqual([40, 40]);
  });
  it('needs arming, a confident match and no exclusion zone', () => {
    for (const ctx of [
      { ...ok, armed: false },
      { ...ok, excluded: true },
      { ...ok, matchConf: 0.5 },
      { ...ok, matchConf: null },
    ]) {
      const s = new StopDetector(p);
      for (let k = 0; k <= 100; k++) expect(s.step(T0 + k * 100, 0, ctx)).toBe(false);
    }
  });
});

describe('event confidence (golden values from the documented betas)', () => {
  const p = detectParams();
  it('matches the calibration targets in the parameter note', () => {
    // z = -5.5 + 0.6*6 + 0.15*1.5 + 4*0.95 = 2.125 -> 0.8933
    expect(eventConfidence(p, { peakDecelMps2: 6, speedDropMps: 1.5, matchConf: 0.95, fogMode: false })).toBeCloseTo(0.8933, 4);
    // z = -5.5 + 1.8 + 0.15 + 3.6 = 0.05 -> 0.5125
    expect(eventConfidence(p, { peakDecelMps2: 3, speedDropMps: 1, matchConf: 0.9, fogMode: false })).toBeCloseTo(0.5125, 4);
    // z = -5.5 + 2.4 + 3.3 + 3.8 = 4.0 -> 0.9820
    expect(eventConfidence(p, { peakDecelMps2: 4, speedDropMps: 22, matchConf: 0.95, fogMode: false })).toBeCloseTo(0.982, 3);
    // z = -5.5 + 3.6 + 0.225 + 2.0 = 0.325 -> 0.5805
    expect(eventConfidence(p, { peakDecelMps2: 6, speedDropMps: 1.5, matchConf: 0.5, fogMode: false })).toBeCloseTo(0.5805, 4);
  });
  it('is monotonic in every input and stays in (0, 1) (property)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 20, noNaN: true }),
        fc.double({ min: 0, max: 40, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.boolean(),
        (d, dv, m, fog) => {
          const c = eventConfidence(p, { peakDecelMps2: d, speedDropMps: dv, matchConf: m, fogMode: fog });
          expect(c).toBeGreaterThan(0);
          expect(c).toBeLessThanOrEqual(1);
          expect(eventConfidence(p, { peakDecelMps2: d + 1, speedDropMps: dv, matchConf: m, fogMode: fog })).toBeGreaterThanOrEqual(c);
          expect(eventConfidence(p, { peakDecelMps2: d, speedDropMps: dv, matchConf: m, fogMode: true })).toBeGreaterThanOrEqual(c);
        },
      ),
    );
  });
});

describe('parameters', () => {
  it('declare provenance; demo override sets are valid and labelled', () => {
    expect(DETECT_PARAMS.cusumKappaMps2.value).toBe(2);
    expect(DETECT_PARAMS.cusumThresholdMps.value).toBe(0.8);
    expect(DETECT_PARAMS.brakeMinSpeedMps.value).toBe(8);
    expect(() => detectParams(DEMO_DETECT_OVERRIDES)).not.toThrow();
    expect(() => detectParams(WALKING_TEST_DETECT_OVERRIDES)).not.toThrow();
    expect(detectParams(DEMO_DETECT_OVERRIDES).stopArmSpeedMps).toBeLessThan(20 / 3.6);
  });

  it('Normal and Field stop detection need a real prior speed (walking never arms it); walking test is the only exception', () => {
    for (const p of [detectParams(), detectParams(DEMO_DETECT_OVERRIDES)]) {
      expect(p.stopArmSpeedMps).toBeGreaterThan(WALKING_PACE_MAX_MPS);
      expect(p.stopArmSpeedFogMps).toBeGreaterThan(WALKING_PACE_MAX_MPS);
      expect(p.stopArmMinDurationS).toBeGreaterThanOrEqual(3);
    }
    expect(detectParams(WALKING_TEST_DETECT_OVERRIDES).stopArmSpeedFogMps).toBeLessThan(WALKING_PACE_MAX_MPS);
  });
});

// ---------- end-to-end detection on synthetic traces ----------

function firstBrake(events: HazardEvent[]) {
  return events.find((e) => e.kind === 'HARD_BRAKE');
}

describe('HazardEventDetector: synthetic drives', () => {
  it('hard brake from 80 km/h is detected within 1.0 s of onset with the accelerometer', () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const { events, det } = run(trace({ seed, accel: hardBrake, durationS: 50, gpsPhaseS: (seed % 10) / 10 }));
      const ev = firstBrake(events);
      expect(ev, `seed ${seed}`).toBeDefined();
      expect(ev!.mode).toBe('FUSED');
      const latency = ev!.tSampleMs - (T0 + ONSET_S * 1000);
      expect(latency, `seed ${seed}`).toBeGreaterThanOrEqual(0);
      expect(latency, `seed ${seed}`).toBeLessThanOrEqual(1000);
      expect(ev!.speedBeforeMps).toBeGreaterThan(CRUISE - 1.5);
      expect(ev!.peakDecelMps2).toBeGreaterThan(3);
      expect(ev!.match?.cw).toBe('sb');
      expect(ev!.tDetectMs).toBe(ev!.tSampleMs); // clock injected by the harness
      expect(det.snapshot().calibration.ready).toBe(true);
      expect(events.filter((e) => e.kind === 'HARD_BRAKE')).toHaveLength(1);
    }
  });

  it('hard brake from 80 km/h is detected within 2.5 s GPS-only (no motion sensor)', () => {
    for (const seed of [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]) {
      const { events } = run(trace({ seed, accel: hardBrake, durationS: 50, motion: false, gpsPhaseS: (seed % 10) / 10 }));
      const ev = firstBrake(events);
      expect(ev, `seed ${seed}`).toBeDefined();
      expect(ev!.mode).toBe('GPS_ONLY');
      const latency = ev!.tSampleMs - (T0 + ONSET_S * 1000);
      expect(latency, `seed ${seed}`).toBeGreaterThanOrEqual(0);
      expect(latency, `seed ${seed}`).toBeLessThanOrEqual(2500);
    }
  });

  it('normal 2 m/s² slowing is not flagged (accelerometer and GPS-only)', () => {
    for (const seed of [21, 22, 23, 24, 25, 26, 27, 28]) {
      { const e = firstBrake(run(trace({ seed, accel: normalSlowing, durationS: 55 })).events); expect(e, `seed ${seed}`).toBeUndefined(); }
      { const e = firstBrake(run(trace({ seed, accel: normalSlowing, durationS: 55, motion: false })).events); expect(e, `seed ${seed}`).toBeUndefined(); }
    }
  });

  it('a stop on the carriageway is reported once as STOPPED; inside a toll zone it is not', () => {
    const stopAt = (tS: number, v: number) => (tS < ONSET_S ? warmup(tS, v) : -3);
    const inputs = trace({ seed: 31, accel: stopAt, durationS: 70 });
    const { events } = run(inputs);
    const stops = events.filter((e) => e.kind === 'STOPPED');
    expect(stops).toHaveLength(1);
    const ev = stops[0]!;
    expect(ev.match?.cw).toBe('sb');
    expect(ev.match!.matchConf).toBeGreaterThanOrEqual(0.8);
    expect(ev.speedBeforeMps).toBeGreaterThan(CRUISE - 1);
    // The vehicle stops about 40 + 22.2/3 = 47.4 s in; plus 4 s below 1 m/s.
    expect(ev.tSampleMs - T0).toBeGreaterThan(50_000);
    expect(ev.tSampleMs - T0).toBeLessThan(53_500);
    const stopChainage = ev.match!.chainageM;
    const toll = testCorridor([{ cw: 'sb', fromM: stopChainage - 300, toM: stopChainage + 300, kind: 'TOLL' }]);
    expect(run(inputs, { corridor: toll }).events.filter((e) => e.kind === 'STOPPED')).toHaveLength(0);
  });

  it('GPS jitter at standstill is never flagged, even in fog mode and without GPS speed', () => {
    for (const seed of [41, 42, 43, 44]) {
      for (const dopplerSpeed of [true, false]) {
        const inputs = trace({ seed, accel: () => 0, durationS: 120, v0Mps: 0, gpsSigmaM: 4, dopplerSpeed, speedSigmaMps: 0.4 });
        expect(run(inputs, { fog: true }).events, `seed ${seed} doppler ${dopplerSpeed}`).toEqual([]);
      }
    }
  });

  it('without GPS speed (coords.speed null) a hard brake is still detected, later', () => {
    const { events } = run(trace({ seed: 51, accel: hardBrake, durationS: 50, motion: false, dopplerSpeed: false }));
    const ev = firstBrake(events);
    expect(ev).toBeDefined();
    expect(ev!.tSampleMs - (T0 + ONSET_S * 1000)).toBeLessThanOrEqual(4000);
  });

  it('Field (demo) thresholds ignore a one-fix GPS speed glitch (19 Dec road test: 4.8 -> 0 -> 5.2 m/s)', () => {
    const demo = detectParams(DEMO_DETECT_OVERRIDES);
    // A bike in GPS-only mode: up to 18 km/h, cruise, one glitched fix at 30 s, a real stop at 45 s.
    const v18 = 18 / 3.6;
    const profile = (tS: number, v: number) => (tS < 45 ? (v < v18 ? 1 : 0) : -1.5);
    const inputs = trace({ seed: 63, accel: profile, durationS: 60, motion: false });
    const glitch = inputs.findIndex((x) => x.type === 'gps' && (x.fixMs ?? x.tMs) >= T0 + 30_000);
    const fix = inputs[glitch] as GpsSample;
    inputs[glitch] = { ...fix, speedMps: 0, headingDeg: null };
    const kinds = (params: ReturnType<typeof detectParams>) => run(inputs, { params }).events.map((e) => e.kind);
    // The old single-fix confirmation took the glitch for a hard brake...
    expect(kinds({ ...demo, gpsOnlyConfirmUpdates: 1 })).toContain('HARD_BRAKE');
    // ...two consecutive fixes reject it; the real stop is still reported once.
    expect(kinds(demo)).toEqual(['STOPPED']);
  });

  it('a stop is reported on time even when pocket accelerometer noise holds the fused speed up (GPS Doppler decides standstill)', () => {
    const demo = detectParams(DEMO_DETECT_OVERRIDES);
    // Calibrated (FUSED), brake at 3 m/s² from 80 km/h: standstill at about 47.4 s. After that the
    // phone "accelerates" by itself (a phone shuffling in a pocket), true speed 0, GPS Doppler ~0.
    const stopS = ONSET_S + CRUISE / 3;
    const profile = (tS: number, v: number) => (tS < ONSET_S ? warmup(tS, v) : -3);
    const bias = (tS: number) => (tS > stopS + 0.5 ? 1.2 : 0);
    const { events } = run(trace({ seed: 64, accel: profile, durationS: 65, accelBias: bias }), { params: demo });
    const stop = events.find((e) => e.kind === 'STOPPED');
    expect(stop).toBeDefined();
    expect(stop!.mode).toBe('FUSED');
    // stopMinDurationS (3 s) after the standstill plus at most one GPS interval.
    expect((stop!.tSampleMs - T0) / 1000).toBeLessThan(stopS + demo.stopMinDurationS + 1.5);
    expect(stop!.speedMps).toBeLessThan(demo.stopSpeedMps);
  });

  it('demo overrides catch a normal stop at 25 km/h on the test road', () => {
    const demo = detectParams(DEMO_DETECT_OVERRIDES);
    const v25 = 25 / 3.6;
    const profile = (tS: number, v: number) => (tS < 10 ? (v < v25 ? 1.2 : 0) : tS < 30 ? 0 : -2.5);
    const { events } = run(trace({ seed: 61, accel: profile, durationS: 45 }), { params: demo });
    expect(events.some((e) => e.kind === 'STOPPED')).toBe(true);
    expect(run(trace({ seed: 61, accel: profile, durationS: 45 })).events).toEqual([]);
  });

  it('replays deterministically: identical inputs give identical events', () => {
    const inputs = trace({ seed: 71, accel: hardBrake, durationS: 60 });
    expect(run(inputs).events).toEqual(run(inputs).events);
  });
});

describe('recording replay and wire format', () => {
  it('detectorInputsFromRecording splits motion batches and merges by arrival time', () => {
    const lines = [
      { type: 'motion' as const, t0Ms: T0, intervalMs: 20, rows: [[0, 1, 2, 3, 4, 5, 6], [20, 1, 2, 3, null, null, null], [40, 0, 0, 0, 0, 0, 9.8]] as Array<[number, number | null, number | null, number | null, number | null, number | null, number | null]> },
      { type: 'gps' as const, tMs: T0 + 30, fixMs: T0 + 10, lat: 28, lon: 77, accuracyM: 5, altitudeM: null, speedMps: 10, headingDeg: 90 },
      { type: 'note' as const, tMs: T0, text: 'ignored' },
    ];
    const out = detectorInputsFromRecording(lines);
    expect(out.map((x) => (x.type === 'gps' ? `gps@${x.tMs - T0}` : `m@${x.t0Ms - T0}`))).toEqual(['m@0', 'm@20', 'gps@30', 'm@40']);
    const m = out[1] as MotionBatch;
    expect(m.rows[0]).toEqual([0, 1, 2, 3, null, null, null]);
  });

  it('buildHazardReport produces a schema-valid report, or null when unmatched', () => {
    const { events } = run(trace({ seed: 81, accel: hardBrake, durationS: 50 }));
    const ev = firstBrake(events)!;
    const rep = buildHazardReport(ev, { sid: 'sess_abc12345', src: 'phone', corridor: 'test-exp', demo: false, seq: 3 });
    expect(rep).not.toBeNull();
    expect(HazardReport.safeParse(rep).success).toBe(true);
    expect(rep!.kind).toBe('HARD_BRAKE');
    expect(rep!.cw).toBe('sb');
    expect(buildHazardReport({ ...ev, match: null }, { sid: 'sess_abc12345', src: 'phone', corridor: 'test-exp', demo: false, seq: 4 })).toBeNull();
  });

  it('without a corridor nothing is matched and no STOPPED events fire', () => {
    let now = 0;
    const det = new HazardEventDetector({ clock: () => now, newId: idFactory() });
    const stopAt = (tS: number, v: number) => (tS < ONSET_S ? warmup(tS, v) : -3);
    const events: HazardEvent[] = [];
    for (const input of trace({ seed: 91, accel: stopAt, durationS: 70 })) {
      now = input.type === 'gps' ? input.tMs : input.t0Ms;
      events.push(...det.push(input));
    }
    expect(events.filter((e) => e.kind === 'STOPPED')).toHaveLength(0);
    expect(det.lastMatch).toBeNull();
  });
});
