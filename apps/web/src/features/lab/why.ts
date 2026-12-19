/**
 * "Why does this happen?": the plain-physics explanation shown under the split screen. Everything is
 * computed from the parameter registry and the current settings, never typed in:
 *
 *   fog speed       v = min(clear-weather speed, k x v_safe(V))        (how the simulator sets it)
 *   stopping        D(v) = v x t_r + v^2 / (2 b)                       (t_r, b of the simulated drivers)
 *   verdict         a driver who meets a stopped vehicle with nothing braking in sight crashes if D > V
 *
 * Pure and unit tested.
 */
import { ALERT_PARAMS, mpsToKmh, safeSpeedMps, stoppingDistanceM } from '@kk/core/alert';
import { SIM_PARAMS, fogDesiredSpeedMps } from '@kk/core/sim';
import type { MonteCarloAggregate } from '@kk/core/sim';
import { DEFAULT_SETTINGS, type LabSettings } from './protocol';

export interface WhyFacts {
  readonly visibilityM: number;
  /** Speed a typical car driver chooses in this fog (m/s). */
  readonly fogSpeedMps: number;
  /** Speed from which the app's safe-speed rule says a driver can stop within the visibility. */
  readonly safeSpeedMps: number;
  /** True when the fog does not slow drivers at all: they drive their clear-weather speed. */
  readonly atClearSpeed: boolean;
  /** Median reaction time of the simulated drivers. */
  readonly reactionTimeS: number;
  /** Mean full-braking deceleration of the simulated cars. */
  readonly decelMps2: number;
  readonly reactionDistanceM: number;
  readonly brakingDistanceM: number;
  /** Reaction distance + braking distance at the fog speed. */
  readonly stoppingDistanceM: number;
  /** Stopping distance minus visibility: positive means the driver cannot stop in time. */
  readonly shortfallM: number;
  readonly canStop: boolean;
  /** Average front-to-front spacing of vehicles in a lane. */
  readonly spacingM: number;
  /** True when the typical gap to the vehicle ahead is inside the visibility (drivers follow tail lights). */
  readonly leaderInSight: boolean;
}

/** The numbers behind the outcome for the current settings. */
export function explain(
  settings: Pick<LabSettings, 'visibilityM' | 'densityVehPerKmPerLane' | 'fogSpeedFactor'>,
): WhyFacts {
  const V = settings.visibilityM;
  const tSafe = ALERT_PARAMS.reactionTimeS.value;
  const bSafe = ALERT_PARAMS.decelSafeSpeedMps2.value;
  const clear = SIM_PARAMS.carDesiredSpeedMps.value;
  const safe = safeSpeedMps(V, tSafe, bSafe);
  const v = fogDesiredSpeedMps(clear, V, settings.fogSpeedFactor, tSafe, bSafe);
  const tr = SIM_PARAMS.reactionMedianS.value;
  const b = SIM_PARAMS.carMaxDecelMeanMps2.value;
  const D = stoppingDistanceM(v, tr, b);
  const spacing = 1000 / settings.densityVehPerKmPerLane;
  return {
    visibilityM: V,
    fogSpeedMps: v,
    safeSpeedMps: safe,
    atClearSpeed: v >= clear - 1e-9,
    reactionTimeS: tr,
    decelMps2: b,
    reactionDistanceM: v * tr,
    brakingDistanceM: D - v * tr,
    stoppingDistanceM: D,
    shortfallM: D - V,
    canStop: D <= V,
    spacingM: spacing,
    leaderInSight: spacing - SIM_PARAMS.carLengthM.value <= V,
  };
}

const kmh = (mps: number): number => Math.round(mpsToKmh(mps));
const m = (x: number): number => Math.round(x);

export interface WhyText {
  /** "At 74 km/h a driver needs 58 m to stop; visibility is 40 m." */
  readonly headline: string;
  /** What that means. */
  readonly verdict: string;
  /** The second ingredient: can drivers see the vehicle ahead of them? */
  readonly spacing: string;
  /** How this particular run turned out, or null before it has finished. */
  readonly outcome: string | null;
  readonly tone: 'danger' | 'safe';
}

/** Final collision counts of the run on screen. */
export interface RunOutcome {
  readonly without: number;
  readonly withKavach: number;
}

export function whyText(f: WhyFacts, outcome: RunOutcome | null): WhyText {
  const headline = `At ${kmh(f.fogSpeedMps)} km/h a driver needs ${m(f.stoppingDistanceM)} m to stop; visibility is ${m(f.visibilityM)} m.`;
  const verdict = f.canStop
    ? 'At this speed drivers can stop within what they can see.'
    : `That is ${m(f.shortfallM)} m short. A driver who meets a stopped vehicle with no brake lights in sight cannot stop in time.`;
  const spacing = f.leaderInSight
    ? `Vehicles are about ${m(f.spacingM)} m apart, inside the ${m(f.visibilityM)} m drivers can see, so most follow the tail lights ahead and brake in a chain.`
    : `Vehicles are about ${m(f.spacingM)} m apart, further than the ${m(f.visibilityM)} m drivers can see, so most drive blind until the queue appears.`;
  let text: string | null = null;
  if (outcome) {
    const { without, withKavach } = outcome;
    const n = (k: number): string => `${k} ${k === 1 ? 'collision' : 'collisions'}`;
    if (without === 0 && withKavach === 0) {
      text = f.canStop
        ? 'This run: no collisions on either side.'
        : 'This run: no collisions. Every driver who reached the queue was already following brake lights. Shuffle the traffic for another draw.';
    } else if (without <= 1 && !f.canStop) {
      text = `This run: ${n(without)} without Kohra Kavach, ${withKavach} with. One run is one roll of the dice: here nearly every driver reached the queue behind brake lights. Shuffle the traffic for another draw.`;
    } else {
      text = `This run: ${n(without)} without Kohra Kavach, ${withKavach} with.`;
    }
  }
  return { headline, verdict, spacing, outcome: text, tone: f.canStop ? 'safe' : 'danger' };
}

export interface McAverage {
  /** Mean collisions per run without Kavach. */
  readonly without: number;
  /** Mean collisions per run at the lab's adoption, or null when that adoption is not in the grid. */
  readonly withKavach: number | null;
  readonly runsPerConfig: number;
}

const same = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;

/**
 * The AWS Monte Carlo average for exactly these settings, or null when the settings are not a grid
 * point of that experiment (it ran at the calibrated fog speed and the default alert latency only).
 */
export function mcAverageFor(agg: MonteCarloAggregate, s: LabSettings): McAverage | null {
  if (!same(s.fogSpeedFactor, DEFAULT_SETTINGS.fogSpeedFactor)) return null;
  if (!same(s.alertLatencyS, DEFAULT_SETTINGS.alertLatencyS)) return null;
  const at = agg.configs.filter(
    (c) =>
      same(c.visibilityM, s.visibilityM) &&
      same(c.densityVehPerKmPerLane, s.densityVehPerKmPerLane),
  );
  const base = at.find((c) => same(c.adoption, 0));
  const baseMean = base?.metrics.collisions.mean;
  if (!base || baseMean === null || baseMean === undefined) return null;
  const withC = at.find((c) => same(c.adoption, s.adoption));
  return {
    without: baseMean,
    withKavach: withC?.metrics.collisions.mean ?? null,
    runsPerConfig: base.runs,
  };
}

export interface McGrid {
  readonly visibilities: number[];
  readonly densities: number[];
  readonly totalRuns: number;
}

/** The grid of the AWS experiment (which settings have an average). */
export function mcGridOf(agg: MonteCarloAggregate): McGrid {
  const uniq = (xs: number[]): number[] => [...new Set(xs)].sort((a, b) => a - b);
  return {
    visibilities: uniq(agg.configs.map((c) => c.visibilityM)),
    densities: uniq(agg.configs.map((c) => c.densityVehPerKmPerLane)),
    totalRuns: agg.configs.reduce((sum, c) => sum + c.runs, 0),
  };
}
