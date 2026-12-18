/**
 * Intelligent Driver Model (Treiber, Hennecke & Helbing 2000) and the ballistic update
 * (Treiber & Kanagaraj 2015). Pure functions on numbers (no allocation), used by the simulator's
 * hot loop and by the tests. SI units throughout.
 *
 *   dv/dt = a [ 1 - (v/v0)^δ - (s* / s)^2 ],   s* = s0 + max(0, vT + vΔv / (2√(ab)))
 *
 * Δv is the approach rate v - v_leader (positive when closing in). The max(0, ·) keeps s* >= s0 when
 * the leader is much faster (Treiber & Kesting, Traffic Flow Dynamics, ch. 11).
 */
import { safeSpeedMps } from '../alert/physics.js';

export interface IdmParams {
  readonly desiredSpeedMps: number;
  readonly timeGapS: number;
  readonly minGapM: number;
  readonly accelMps2: number;
  readonly comfortDecelMps2: number;
  readonly delta: number;
}

/** (v / v0)^δ, with a multiplication fast path for the standard δ = 4. */
function speedRatioPow(speedMps: number, desiredSpeedMps: number, delta: number): number {
  const r = speedMps / desiredSpeedMps;
  if (delta === 4) {
    const r2 = r * r;
    return r2 * r2;
  }
  return Math.pow(r, delta);
}

/** Free-road IDM acceleration: a [1 - (v/v0)^δ]. Negative when driving faster than v0. */
export function idmFreeAccelMps2(speedMps: number, desiredSpeedMps: number, accelMps2: number, delta: number): number {
  return accelMps2 * (1 - speedRatioPow(speedMps, desiredSpeedMps, delta));
}

/** IDM desired dynamic gap s*(v, Δv). */
export function idmDesiredGapM(
  speedMps: number,
  approachRateMps: number,
  timeGapS: number,
  minGapM: number,
  accelMps2: number,
  comfortDecelMps2: number,
): number {
  const dyn = speedMps * timeGapS + (speedMps * approachRateMps) / (2 * Math.sqrt(accelMps2 * comfortDecelMps2));
  return minGapM + (dyn > 0 ? dyn : 0);
}

/**
 * IDM acceleration behind a leader at bumper-to-bumper gap `gapM`. Unbounded below: the caller caps
 * braking at the vehicle's capability. A gap <= 0 returns -Infinity (overlap: brake as hard as possible).
 */
export function idmAccelMps2(
  speedMps: number,
  desiredSpeedMps: number,
  gapM: number,
  approachRateMps: number,
  timeGapS: number,
  minGapM: number,
  accelMps2: number,
  comfortDecelMps2: number,
  delta: number,
): number {
  if (!(gapM > 0)) return Number.NEGATIVE_INFINITY;
  const sStar = idmDesiredGapM(speedMps, approachRateMps, timeGapS, minGapM, accelMps2, comfortDecelMps2);
  const q = sStar / gapM;
  return accelMps2 * (1 - speedRatioPow(speedMps, desiredSpeedMps, delta) - q * q);
}

/** Convenience form of idmAccelMps2 taking a parameter object (tests, documentation, UI). */
export function idmAccel(p: IdmParams, speedMps: number, gapM: number, approachRateMps: number): number {
  return idmAccelMps2(
    speedMps,
    p.desiredSpeedMps,
    gapM,
    approachRateMps,
    p.timeGapS,
    p.minGapM,
    p.accelMps2,
    p.comfortDecelMps2,
    p.delta,
  );
}

/**
 * Equilibrium (steady-state) gap at speed v:  s_e(v) = (s0 + vT) / sqrt(1 - (v/v0)^δ).
 * Infinity at or above the desired speed (a free-flowing driver needs no leader).
 */
export function equilibriumGapM(p: IdmParams, speedMps: number): number {
  if (speedMps < 0) throw new RangeError(`speedMps must be >= 0, got ${speedMps}`);
  const free = 1 - speedRatioPow(speedMps, p.desiredSpeedMps, p.delta);
  if (free <= 0) return Number.POSITIVE_INFINITY;
  return (p.minGapM + speedMps * p.timeGapS) / Math.sqrt(free);
}

/** Inverse of equilibriumGapM: the steady speed for a given gap (bisection, 1e-9 m/s tolerance). */
export function equilibriumSpeedMps(p: IdmParams, gapM: number): number {
  if (!(gapM > p.minGapM)) return 0;
  let lo = 0;
  let hi = p.desiredSpeedMps;
  for (let it = 0; it < 100 && hi - lo > 1e-9; it++) {
    const mid = 0.5 * (lo + hi);
    if (equilibriumGapM(p, mid) < gapM) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Ballistic speed update: v' = max(0, v + a dt). Speeds never go negative. */
export function ballisticSpeedMps(speedMps: number, accelMps2: number, dtS: number): number {
  const vn = speedMps + accelMps2 * dtS;
  return vn > 0 ? vn : 0;
}

/**
 * Ballistic position update: v dt + a dt²/2, or -v²/(2a) if the vehicle stops inside the step
 * (so a braking vehicle never rolls backwards).
 */
export function ballisticDisplacementM(speedMps: number, accelMps2: number, dtS: number): number {
  if (speedMps + accelMps2 * dtS >= 0) return speedMps * dtS + 0.5 * accelMps2 * dtS * dtS;
  return -(speedMps * speedMps) / (2 * accelMps2);
}

/**
 * Drivers' desired speed in fog: min(clear-weather desired speed, k × v_safe(V)), where v_safe is the
 * physics safe speed shown by the app (alert/physics) and k > 1 because drivers don't slow enough.
 */
export function fogDesiredSpeedMps(
  clearDesiredSpeedMps: number,
  visibilityM: number,
  fogSpeedFactor: number,
  safeReactionTimeS: number,
  safeDecelMps2: number,
): number {
  return Math.min(clearDesiredSpeedMps, fogSpeedFactor * safeSpeedMps(visibilityM, safeReactionTimeS, safeDecelMps2));
}
