/**
 * TEMPORARY DEMO FEED for Drive mode (phase 1). Everything it produces is labelled DEMO in the UI.
 *
 * A scripted, deterministic drive on the Yamuna Expressway in 60 m fog: cruising at 80 km/h →
 * stopped traffic reported 4 km ahead (ADVISORY) → WARNING about 1 km out with a spoken countdown →
 * CRITICAL near 120 m → the driver brakes and stops short of the queue → the queue clears.
 *
 * The physics comes from @kk/core/alert with the registry values (ALERT_PARAMS); only the story
 * (speeds, distances, timings) is scripted, and every scripted value is named in DEMO_SCRIPT.
 * Levels, hysteresis and explanations come straight from @kk/core/alert (evaluateHazardsAhead and
 * AlertStateMachine), the same code the live pipeline uses. Swap point for live data:
 *   - buildDemoScenario                  → live sensors (core/detect, core/geo) + IoT Core hazards
 */
import {
  AlertStateMachine,
  alertParams,
  evaluateHazardsAhead,
  kmhToMps,
  safeSpeedMps,
  stoppingDistanceM,
  type HazardAssessment,
} from '@kk/core/alert';
import type { AlertLevel, HazardStatus } from '@kk/core/protocol';
import type {
  AlertHazardView,
  AlertParamsView,
  AlertRule,
  AlertView,
  DriveFrame,
} from '../features/drive/types';
import { fogCategoryOf } from '../lib/fog';

export type AlertParamValues = ReturnType<typeof alertParams>;

/** The scripted story. Units: m, s, km/h, m/s, m/s². */
export const DEMO_SCRIPT = {
  corridorName: 'Yamuna Expressway',
  hazardId: 'demo-queue-km84',
  /** Near Mathura; used for the sunset calculation while the demo runs. */
  location: { lat: 27.6, lon: 77.6 },
  startChainageM: 80_000,
  visibilityM: 60,
  cruiseKmh: 80,
  /** The hazard report arrives this long after the start... */
  hazardAtS: 6,
  /** ...with the queue tail this far ahead. */
  hazardGapM: 4_000,
  /** The queue grows towards the driver at 2 m/s (7.2 km/h) until the driver stops. */
  tailSpeedMps: -2,
  confirmAfterS: 1.5,
  growingAfterS: 4,
  initialVehicles: 3,
  vehiclesPerS: 0.1,
  /** On WARNING the driver eases off to 72 km/h (gently: 0.5 m/s²)... */
  easeOffKmh: 72,
  easeOffDecelMps2: 0.5,
  /** ...and on CRITICAL reacts after 1.2 s and brakes firmly at 5 m/s². */
  brakeReactionS: 1.2,
  brakeDecelMps2: 5,
  /** After the stop the queue holds, then clears. */
  stoppedHoldS: 4,
  clearingS: 2,
  resumeKmh: 40,
  resumeAccelMps2: 1.5,
  endHoldS: 3,
  stepS: 0.1,
} as const;

/** Time-lapse during the uneventful stretches, so the whole story plays in about a minute. */
export const DEMO_PLAYBACK = {
  fastRate: 8,
  fastUntilGapM: 1_250,
  approachRate: 3,
  approachUntilGapM: 560,
  afterStopRate: 2,
} as const;

/** Illustrative fused confidence per hazard status (demo only). */
const DEMO_CONFIDENCE: Record<HazardStatus, number> = {
  CANDIDATE: 0.62,
  CONFIRMED: 0.88,
  GROWING: 0.93,
  CLEARING: 0.34,
  CLEARED: 0,
};

export function paramsView(p: AlertParamValues): AlertParamsView {
  return {
    reactionTimeS: p.reactionTimeS,
    decelComfortMps2: p.decelComfortMps2,
    decelEmergencyMps2: p.decelEmergencyMps2,
    decelSafeSpeedMps2: p.decelSafeSpeedMps2,
    advisoryRangeM: p.advisoryRangeM,
    warningHorizonS: p.warningHorizonS,
    warningMarginM: p.warningMarginM,
    criticalMarginM: p.criticalMarginM,
    deescalateHoldS: p.deescalateHoldS,
    countdownMarksM: [p.countdownFirstM, p.countdownSecondM, p.countdownThirdM],
  };
}

const RANK: Record<AlertLevel, number> = { NONE: 0, ADVISORY: 1, WARNING: 2, CRITICAL: 3 };

/** Which of the plan §6.3 rules produced the raw level (from the core explanation). */
export function ruleOf(a: HazardAssessment | undefined, level: AlertLevel): AlertRule {
  if (!a) return 'NO_HAZARD';
  if (level === 'CRITICAL') return 'CRITICAL_DISTANCE';
  if (level === 'WARNING') {
    return a.explanation.rules
      .find((r) => r.level === 'WARNING' && r.satisfied)
      ?.rule.startsWith('t*')
      ? 'WARNING_TIME'
      : 'WARNING_DISTANCE';
  }
  return level === 'ADVISORY' ? 'ADVISORY_RANGE' : 'BEYOND_RANGE';
}

export type DemoPhase =
  | 'cruise'
  | 'hazard-ahead'
  | 'easing-off'
  | 'reacting'
  | 'braking'
  | 'stopped'
  | 'resuming'
  | 'clear';

export interface DemoOutcome {
  advisoryGapM: number | null;
  warningGapM: number | null;
  criticalGapM: number | null;
  /** Distance left to the queue tail when the demo car stopped. */
  stopGapM: number | null;
  visibilityM: number;
  cruiseKmh: number;
}

export interface DemoScenario {
  frames: readonly DriveFrame[];
  /** Real (1×) playback time at which each frame starts, ms (non-decreasing). */
  realStartMs: readonly number[];
  durationRealMs: number;
  outcome: DemoOutcome;
}

function playbackRate(phase: DemoPhase, gapM: number | null): number {
  if (phase === 'stopped' || phase === 'resuming' || phase === 'clear')
    return DEMO_PLAYBACK.afterStopRate;
  if (gapM === null || phase === 'reacting' || phase === 'braking') return 1;
  if (gapM > DEMO_PLAYBACK.fastUntilGapM && phase === 'hazard-ahead') return DEMO_PLAYBACK.fastRate;
  if (gapM > DEMO_PLAYBACK.approachUntilGapM) return DEMO_PLAYBACK.approachRate;
  return 1;
}

/** Safety stop for the loop (10 minutes of scripted time). */
const MAX_STEPS = 6_000;

export function buildDemoScenario(p: AlertParamValues = alertParams()): DemoScenario {
  const s = DEMO_SCRIPT;
  const pv = paramsView(p);
  const dt = s.stepS;
  const visibilityM = s.visibilityM;
  const fogCategory = fogCategoryOf(visibilityM);
  const safe = safeSpeedMps(visibilityM, p.reactionTimeS, p.decelSafeSpeedMps2);

  let x = s.startChainageM;
  let v = kmhToMps(s.cruiseKmh);
  let tail: number | null = null;
  let w = 0;
  let status: HazardStatus | null = null;
  let hazardAt: number | null = null;
  let stoppedAt: number | null = null;
  let reactAt: number | null = null;
  let clearSince: number | null = null;
  let cleared = false;
  let vehicles = 0;
  let phase: DemoPhase = 'cruise';
  const machine = new AlertStateMachine(p);
  /** Last time (s) the rules asked for the shown level or higher (for the de-escalation countdown). */
  let lastAtShownS = 0;
  const outcome: DemoOutcome = {
    advisoryGapM: null,
    warningGapM: null,
    criticalGapM: null,
    stopGapM: null,
    visibilityM,
    cruiseKmh: s.cruiseKmh,
  };

  const frames: DriveFrame[] = [];
  const realStartMs: number[] = [];
  let realMs = 0;

  for (let i = 0; i < MAX_STEPS; i++) {
    const t = i * dt;

    // 1. Hazard lifecycle (what the phone hears over IoT Core).
    if (hazardAt === null && t >= s.hazardAtS - 1e-9) {
      hazardAt = t;
      tail = x + s.hazardGapM;
      w = s.tailSpeedMps;
    }
    if (hazardAt !== null && !cleared) {
      const age = t - hazardAt;
      if (stoppedAt === null) {
        status =
          age >= s.growingAfterS ? 'GROWING' : age >= s.confirmAfterS ? 'CONFIRMED' : 'CANDIDATE';
        vehicles = s.initialVehicles + Math.floor(age * s.vehiclesPerS);
      } else {
        const sinceStop = t - stoppedAt;
        if (sinceStop >= s.stoppedHoldS + s.clearingS - 1e-9) {
          cleared = true;
          tail = null;
          status = null;
        } else {
          status = sinceStop >= s.stoppedHoldS - 1e-9 ? 'CLEARING' : 'CONFIRMED';
        }
      }
    }

    // 2. Alert level: core evaluation + hysteresis (the same code the live pipeline runs).
    const gap = tail === null ? null : tail - x;
    const hazards =
      tail === null || status === null
        ? []
        : [
            {
              hazardId: s.hazardId,
              cw: 'demo',
              status,
              tailChainageM: tail,
              headChainageM: tail,
              tailSpeedMps: w,
            },
          ];
    const ev = evaluateHazardsAhead(
      { cw: 'demo', chainageM: x, speedMps: v },
      hazards,
      visibilityM,
      p,
    );
    const upd = machine.update(ev, Math.round(t * 1000));
    const level = upd.level;
    if (RANK[ev.level] >= RANK[level]) lastAtShownS = t;
    const near = ev.assessments[0];
    const target = {
      level: ev.level,
      rule: ruleOf(near, ev.level),
      timeToTailS: near?.timeToTailS ?? Infinity,
      effectiveDistanceM: near?.effectiveDistanceM ?? Infinity,
      stopComfortM:
        near?.stopDistComfortM ?? stoppingDistanceM(v, p.reactionTimeS, p.decelComfortMps2),
      stopEmergencyM:
        near?.stopDistEmergencyM ?? stoppingDistanceM(v, p.reactionTimeS, p.decelEmergencyMps2),
    };

    // 3. Driver behaviour.
    if (phase === 'cruise' && level === 'ADVISORY') {
      phase = 'hazard-ahead';
      outcome.advisoryGapM = gap;
    }
    if ((phase === 'cruise' || phase === 'hazard-ahead') && level === 'WARNING') {
      phase = 'easing-off';
      outcome.warningGapM = gap;
    }
    if (
      (phase === 'cruise' || phase === 'hazard-ahead' || phase === 'easing-off') &&
      level === 'CRITICAL'
    ) {
      phase = 'reacting';
      reactAt = t;
      outcome.criticalGapM = gap;
    }
    if (phase === 'reacting' && reactAt !== null && t - reactAt >= s.brakeReactionS - 1e-9)
      phase = 'braking';
    if (phase === 'stopped' && cleared) phase = 'resuming';
    if (phase === 'resuming' && level === 'NONE' && v >= kmhToMps(s.resumeKmh) - 1e-6) {
      phase = 'clear';
      clearSince = t;
    }

    let accel = 0;
    if (phase === 'easing-off' && v > kmhToMps(s.easeOffKmh)) accel = -s.easeOffDecelMps2;
    if (phase === 'braking') accel = -s.brakeDecelMps2;
    if (phase === 'resuming' && v < kmhToMps(s.resumeKmh)) accel = s.resumeAccelMps2;

    // 4. Frame.
    const hazard: AlertHazardView | null =
      tail === null || status === null || hazardAt === null
        ? null
        : {
            hazardId: s.hazardId,
            kind: 'STOPPED',
            status,
            confidence: DEMO_CONFIDENCE[status],
            vehicles,
            tailChainageM: tail,
            tailSpeedMps: w,
            firstSeenS: hazardAt,
            path: status === 'CANDIDATE' ? 'FAST' : 'CONFIRM',
          };
    const alert: AlertView = {
      level,
      targetLevel: target.level,
      rule: target.rule,
      holdRemainingS:
        RANK[ev.level] < RANK[level] ? Math.max(0, p.deescalateHoldS - (t - lastAtShownS)) : null,
      hazard,
      speedMps: v,
      gapM: gap,
      tailSpeedMps: w,
      visibilityM,
      timeToTailS: target.timeToTailS,
      effectiveDistanceM: target.effectiveDistanceM,
      stopComfortM: target.stopComfortM,
      stopEmergencyM: target.stopEmergencyM,
      safeSpeedMps: safe,
      params: pv,
      explanation: near?.explanation ?? null,
      source: 'DEMO',
    };
    const rate = playbackRate(phase, gap);
    frames.push({
      tMs: Math.round(t * 1000),
      phase,
      playbackRate: rate,
      speedMps: v,
      accelMps2: accel,
      chainageM: x,
      corridorName: s.corridorName,
      visibilityM,
      fogCategory,
      fogSource: 'DEMO',
      safeSpeedMps: safe,
      location: s.location,
      alert,
    });
    realStartMs.push(realMs);
    realMs += (dt / rate) * 1000;

    if (phase === 'clear' && clearSince !== null && t - clearSince >= s.endHoldS - 1e-9) break;

    // 5. Kinematics (trapezoidal position update, speed never negative).
    const vNext = Math.max(0, v + accel * dt);
    x += ((v + vNext) / 2) * dt;
    v = vNext;
    if (tail !== null) tail += w * dt;
    if (phase === 'braking' && v === 0) {
      phase = 'stopped';
      stoppedAt = t + dt;
      w = 0;
      outcome.stopGapM = tail === null ? null : tail - x;
    }
  }

  return { frames, realStartMs, durationRealMs: realMs, outcome };
}

let cached: DemoScenario | null = null;

/** The default scenario, built once (about 2,000 frames, a few milliseconds). */
export function getDemoScenario(): DemoScenario {
  cached ??= buildDemoScenario();
  return cached;
}

/** Index of the frame showing at `realMs` of 1× playback (binary search). */
export function frameIndexAtRealMs(sc: DemoScenario, realMs: number): number {
  const starts = sc.realStartMs;
  let lo = 0;
  let hi = starts.length - 1;
  if (hi < 0) return -1;
  if (realMs <= 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] ?? Infinity) <= realMs) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
