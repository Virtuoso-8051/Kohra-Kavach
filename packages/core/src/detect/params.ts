/**
 * Phone-side detection parameters (plan §6.1). ENGINEERING values carry the reason in `note` and are
 * candidates for MEASURED values from our recorded drives.
 */
import { defineParams, valuesOf } from '../params/registry.js';

const PLAN = 'Kohra Kavach plan §6.1';

export const DETECT_PARAMS = defineParams('detect', {
  jerkSigmaMps3: {
    value: 1.5,
    unit: 'm/s³',
    description: 'Kalman process noise: white jerk with spectral density sigma² driving the [speed, acceleration] state.',
    range: [0.1, 20],
    provenance: {
      kind: 'ENGINEERING',
      ref: PLAN,
      note: 'Acceleration may drift 1.5 m/s² per sqrt(s) between measurements: fast enough to follow a brake onset from the 50 Hz accelerometer, slow enough to smooth 1 Hz GPS speed.',
    },
  },
  gpsSpeedSigmaMps: {
    value: 0.3,
    unit: 'm/s',
    description: 'Noise of the browser-reported (Doppler) GPS speed.',
    range: [0.05, 5],
    provenance: {
      kind: 'ENGINEERING',
      ref: PLAN,
      note: 'Phone GNSS Doppler speed is typically good to 0.1-0.3 m/s in open sky; we take the conservative end.',
    },
  },
  gpsDerivedSpeedSigmaMps: {
    value: 1.5,
    unit: 'm/s',
    description: 'Noise of speed derived from successive fixes when coords.speed is null.',
    range: [0.2, 10],
    provenance: {
      kind: 'ENGINEERING',
      ref: PLAN,
      note: 'Fix-to-fix position error of a phone is about 1-2 m (errors are correlated between fixes), over a 1 s interval.',
    },
  },
  accelSigmaMps2: {
    value: 0.6,
    unit: 'm/s²',
    description: 'Noise of the accelerometer projected onto the calibrated forward axis.',
    range: [0.05, 5],
    provenance: { kind: 'ENGINEERING', ref: PLAN, note: 'Plan value; covers sensor noise plus engine and road vibration after projection.' },
  },
  kfInitAccelSigmaMps2: {
    value: 2,
    unit: 'm/s²',
    description: 'Initial uncertainty of the acceleration state when the filter starts.',
    range: [0.1, 10],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'Covers normal driving accelerations (|a| < 2 m/s²) at one sigma.' },
  },
  gpsMaxAgeS: {
    value: 2,
    unit: 's',
    description: 'A fix whose timestamp is older than this is timed at its arrival instead (stale or mis-stamped fix).',
    range: [0.1, 30],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'Two fix intervals at 1 Hz; older timestamps are not trustworthy.' },
  },
  gpsMaxGapS: {
    value: 10,
    unit: 's',
    description: 'After a GPS gap longer than this the speed filter restarts from the next fix.',
    range: [1, 120],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Integrating the accelerometer alone drifts by about bias x time; 10 s keeps the drift under ~1 m/s.',
    },
  },
  motionMaxGapS: {
    value: 0.5,
    unit: 's',
    description: 'If no motion sample arrived for this long, detection falls back to GPS-only mode.',
    range: [0.05, 5],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: '25 missed samples at 50 Hz: the sensor stream has stopped.' },
  },
  calibMinAbsAccelMps2: {
    value: 0.8,
    unit: 'm/s²',
    description: 'Axis calibration uses only GPS intervals with |longitudinal acceleration| above this.',
    range: [0.1, 5],
    provenance: { kind: 'ENGINEERING', ref: PLAN, note: 'Plan value: smaller accelerations are dominated by GPS speed noise (0.4 m/s² per 1 s difference).' },
  },
  calibMinPairs: {
    value: 8,
    unit: 'count',
    description: 'Calibration intervals needed before the forward axis is trusted.',
    range: [3, 200],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'A few seconds of speeding up or slowing down: reached within the first minute of a drive.' },
  },
  calibMinR2: {
    value: 0.6,
    unit: '1',
    description: 'Minimum R² of the axis fit before the accelerometer is used (otherwise GPS-only mode).',
    range: [0, 1],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'At 0.6 the projected accelerometer explains most of the GPS acceleration; below it the phone is loose or the fit is noise.',
    },
  },
  calibRidge: {
    value: 0.5,
    unit: 'm²/s⁴',
    description: 'Ridge term added to the normal equations of the axis fit.',
    range: [0, 100],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Driving excites mostly one direction, so the 3x3 system is nearly singular; a small ridge keeps the unexcited components near zero instead of fitting noise.',
    },
  },
  calibMinMotionSamples: {
    value: 10,
    unit: 'count',
    description: 'Motion samples needed inside a GPS interval to form a calibration pair.',
    range: [1, 1000],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'At 50-60 Hz a 1 s interval has 50-60; fewer means the sensor stream was interrupted.' },
  },
  gravityResetDeg: {
    value: 15,
    unit: 'deg',
    description: 'Recalibrate when the gravity vector in the phone frame rotates by more than this (phone moved).',
    range: [2, 90],
    provenance: { kind: 'ENGINEERING', ref: PLAN, note: 'Plan value: road grade (< 2°) and mount vibration stay well below it.' },
  },
  gravityLowPassS: {
    value: 1,
    unit: 's',
    description: 'Time constant of the low-pass filter on the gravity vector.',
    range: [0.05, 30],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'Removes vibration while still noticing a re-seated phone within a few seconds.' },
  },
  cusumKappaMps2: {
    value: 2,
    unit: 'm/s²',
    description: 'CUSUM reference: deceleration beyond this counts as "faster than normal braking".',
    range: [0.5, 6],
    provenance: { kind: 'ENGINEERING', ref: PLAN, note: 'Plan value: normal service braking stays at or below about 2 m/s².' },
  },
  cusumThresholdMps: {
    value: 0.8,
    unit: 'm/s',
    description: 'CUSUM alarm level: speed lost beyond normal braking.',
    range: [0.1, 5],
    provenance: { kind: 'ENGINEERING', ref: PLAN, note: 'Plan value: at 6 m/s² the alarm comes 0.2 s after onset; at 3 m/s² after 0.8 s.' },
  },
  brakeMinSpeedMps: {
    value: 8,
    unit: 'm/s',
    description: 'Hard brakes are reported only at or above this speed (about 29 km/h).',
    range: [0, 40],
    provenance: { kind: 'ENGINEERING', ref: PLAN, note: 'Plan value: below it a hard stop is not a chain-collision risk on an expressway.' },
  },
  brakeMinPeakDecelMps2: {
    value: 3.5,
    unit: 'm/s²',
    description: 'A hard-brake alarm also needs a peak deceleration of at least this much.',
    range: [0, 10],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Industry telematics convention: a hard brake is a speed loss of about 7 mph per second (3.1 m/s²)',
      note: '3.1 m/s² plus about one sigma of the GPS-only acceleration estimate noise (0.4 m/s²): guards the CUSUM during normal braking near 2 m/s², where its statistic is a driftless random walk.',
    },
  },
  gpsOnlyConfirmUpdates: {
    value: 1,
    unit: 'count',
    description: 'In GPS-only mode the CUSUM must exceed its threshold on this many consecutive fixes.',
    range: [1, 5],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Trade-off: 2 rejects a single glitched GPS speed but, with 1 Hz fixes, can push detection to 2.6 s after onset; 1 keeps GPS-only detection within 2 s (acceptance target 2.5 s). Revisit with recorded drives.',
    },
  },
  brakeRearmS: {
    value: 5,
    unit: 's',
    description: 'After a hard-brake alarm, the next one needs the CUSUM back at zero and this much time.',
    range: [0, 60],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'One braking manoeuvre gives one report.' },
  },
  stopSpeedMps: {
    value: 1,
    unit: 'm/s',
    description: 'Below this estimated speed the vehicle counts as stopped.',
    range: [0.1, 5],
    provenance: { kind: 'ENGINEERING', ref: PLAN, note: 'Plan value: above GPS speed jitter at standstill (0.1-0.5 m/s), below walking pace.' },
  },
  stopMinDurationS: {
    value: 4,
    unit: 's',
    description: 'A stop must last this long before it is reported.',
    range: [0.5, 60],
    provenance: { kind: 'ENGINEERING', ref: PLAN, note: 'Plan value: excludes momentary crawling in slow traffic.' },
  },
  stopMinMatchConf: {
    value: 0.8,
    unit: '1',
    description: 'A stop is reported only when map matching is at least this confident about the carriageway.',
    range: [0, 1],
    provenance: { kind: 'ENGINEERING', ref: PLAN, note: 'Plan value: a wrong carriageway would alert the wrong drivers.' },
  },
  stopArmSpeedMps: {
    value: 11,
    unit: 'm/s',
    description: 'A stop counts only if the vehicle was recently at or above this speed (about 40 km/h).',
    range: [0, 40],
    provenance: {
      kind: 'ENGINEERING',
      ref: PLAN,
      note: 'Plan value: a vehicle that was cruising and is now stationary on the carriageway; excludes parking and toll-plaza creeping.',
    },
  },
  stopArmSpeedFogMps: {
    value: 3,
    unit: 'm/s',
    description: 'In fog mode the recent-speed condition is relaxed to this (the vehicle must still have been driving).',
    range: [0, 40],
    provenance: {
      kind: 'ENGINEERING',
      ref: PLAN,
      note: 'Plan: fog mode lifts the 11 m/s condition. We keep a low bar (11 km/h) so a phone that never moved, e.g. opened in a parked car, cannot report a stop.',
    },
  },
  stopArmWindowS: {
    value: 60,
    unit: 's',
    description: 'How far back "recently" reaches for the arming speed.',
    range: [5, 600],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'Covers slowing from expressway speed into a queue (20-40 s) with margin.' },
  },
  stopArmMinDurationS: {
    value: 3,
    unit: 's',
    description: 'The arming speed must have been held this long (a single speed spike does not arm the stop detector).',
    range: [0, 60],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Real driving holds 40 km/h for far longer than 3 s; GPS speed noise at standstill rarely stays above the arming speed for 3 consecutive fixes.',
    },
  },
  peakDecelWindowS: {
    value: 15,
    unit: 's',
    description: 'Window for the peak deceleration reported with a stop.',
    range: [1, 120],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'A stop from 100 km/h at 2 m/s² takes 14 s.' },
  },
  eventConfBias: {
    value: -5.5,
    unit: '1',
    description: 'Event confidence logistic: intercept beta0.',
    range: [-20, 20],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design (hand-set, plan §6.1 item 5)',
      note: 'Chosen with the other betas so that: hard brake 6 m/s², matchConf 0.95 -> 0.89; weak brake 3 m/s², matchConf 0.9 -> 0.51; stop from 22 m/s -> 0.98; strong brake with matchConf 0.5 -> 0.58.',
    },
  },
  eventConfPerDecel: {
    value: 0.6,
    unit: '1/(m/s²)',
    description: 'Event confidence logistic: weight beta1 of the peak deceleration.',
    range: [0, 5],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'Each extra 1 m/s² of braking adds 0.6 to the log-odds.' },
  },
  eventConfPerSpeedDrop: {
    value: 0.15,
    unit: '1/(m/s)',
    description: 'Event confidence logistic: weight beta2 of the speed lost so far.',
    range: [0, 2],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'A full stop from 22 m/s adds 3.3 to the log-odds.' },
  },
  eventConfPerMatch: {
    value: 4,
    unit: '1',
    description: 'Event confidence logistic: weight beta3 of the map-match confidence.',
    range: [0, 20],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'An uncertain carriageway (0.5 instead of 0.95) costs 1.8 log-odds.' },
  },
  eventConfFog: {
    value: 0.5,
    unit: '1',
    description: 'Event confidence logistic: weight beta4 of fog mode.',
    range: [0, 5],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'In fog a hard stop is more likely to be a hazard than a manoeuvre.' },
  },
});

export type DetectParams = ReturnType<typeof detectParams>;
export type DetectOverrides = Parameters<typeof valuesOf<typeof DETECT_PARAMS>>[1];

/** Effective detection parameter values, optionally overridden (e.g. the labelled demo sets below). */
export function detectParams(overrides: DetectOverrides = {}) {
  return valuesOf(DETECT_PARAMS, overrides);
}

/**
 * DEMO MODE (labelled on every message with demo:true): filming at 20-30 km/h on a quiet test road,
 * where a normal stop at a marked point must produce an alert. Not for real driving.
 */
export const DEMO_DETECT_OVERRIDES = Object.freeze({
  brakeMinSpeedMps: 4,
  cusumKappaMps2: 1.5,
  cusumThresholdMps: 0.5,
  brakeMinPeakDecelMps2: 2.5,
  stopArmSpeedMps: 4,
  // 3 m/s (11 km/h), not 2: a brisk walker (up to ~2 m/s) must never arm a stop report in FIELD mode.
  stopArmSpeedFogMps: 3,
  stopMinDurationS: 3,
  // MEASURED (19 Dec road test, bike phone in a pocket): one glitched fix (4.8 -> 0 -> 5.2 m/s,
  // position lagging with it) fired a GPS-only HARD_BRAKE at these sensitive demo thresholds and the
  // car behind got 12 s of "Brake!" while the bike accelerated away. Two consecutive fixes reject it;
  // a real stop is still reported by the stop detector.
  gpsOnlyConfirmUpdates: 2,
} satisfies NonNullable<DetectOverrides>);

/** Fastest walking pace (m/s): Normal and Field stop arming must stay above it (real prior speed). */
export const WALKING_PACE_MAX_MPS = 2;

/**
 * WALKING TEST (plan M3, labelled demo): two people walking on the filming road; the leader stops
 * and the follower must be warned. Walking pace is about 1.4 m/s.
 */
export const WALKING_TEST_DETECT_OVERRIDES = Object.freeze({
  stopSpeedMps: 0.5,
  stopArmSpeedMps: 1.1,
  stopArmSpeedFogMps: 1.1,
  stopMinDurationS: 3,
} satisfies NonNullable<DetectOverrides>);
