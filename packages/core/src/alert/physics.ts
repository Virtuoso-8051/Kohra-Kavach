/**
 * Braking physics shared by Drive mode, the Control Room, the simulator and the Lambdas.
 * All inputs and outputs are SI (m, s, m/s, m/s²). Pure functions, no parameters baked in:
 * callers pass values from ALERT_PARAMS (or an explicit override such as demo mode).
 */

/**
 * Stopping distance from speed v: distance covered during the reaction time plus braking distance
 * at constant deceleration b.  D(v) = v * t_r + v² / (2b)
 */
export function stoppingDistanceM(speedMps: number, reactionTimeS: number, decelMps2: number): number {
  assertNonNegative('speedMps', speedMps);
  assertNonNegative('reactionTimeS', reactionTimeS);
  assertPositive('decelMps2', decelMps2);
  return speedMps * reactionTimeS + (speedMps * speedMps) / (2 * decelMps2);
}

/**
 * Highest speed at which a driver can still stop within the visible distance V (solves D(v) = V):
 *   v_safe(V) = b * ( -t_r + sqrt(t_r² + 2V / b) )
 * Example (t_r = 1.5 s, b = 4 m/s²): V = 50 m -> 14.9 m/s (53.6 km/h); V = 30 m -> 10.6 m/s (38.2 km/h).
 */
export function safeSpeedMps(visibilityM: number, reactionTimeS: number, decelMps2: number): number {
  assertNonNegative('visibilityM', visibilityM);
  assertNonNegative('reactionTimeS', reactionTimeS);
  assertPositive('decelMps2', decelMps2);
  const t = reactionTimeS;
  return decelMps2 * (-t + Math.sqrt(t * t + (2 * visibilityM) / decelMps2));
}

/**
 * Time until a follower at speed v reaches the tail of a queue whose tail moves along the
 * carriageway at tailSpeedMps (<= 0 when the queue grows upstream, towards the follower):
 *   t* = gap / (v - w)
 * Returns Infinity when the follower is not closing in (v - w <= 0), and 0 when gap <= 0.
 */
export function timeToTailS(gapM: number, speedMps: number, tailSpeedMps: number): number {
  assertNonNegative('speedMps', speedMps);
  if (!Number.isFinite(gapM) || !Number.isFinite(tailSpeedMps)) {
    throw new RangeError('gapM and tailSpeedMps must be finite');
  }
  if (gapM <= 0) return 0;
  const closing = speedMps - tailSpeedMps;
  return closing > 0 ? gapM / closing : Number.POSITIVE_INFINITY;
}

/**
 * Distance the follower will actually travel before meeting the moving tail: d_eff = v * t*.
 * For a stationary tail this equals the gap; for a queue growing towards the follower it is shorter.
 */
export function effectiveDistanceM(gapM: number, speedMps: number, tailSpeedMps: number): number {
  const t = timeToTailS(gapM, speedMps, tailSpeedMps);
  return Number.isFinite(t) ? speedMps * t : Number.POSITIVE_INFINITY;
}

export const kmhToMps = (kmh: number): number => kmh / 3.6;
export const mpsToKmh = (mps: number): number => mps * 3.6;

function assertNonNegative(name: string, v: number): void {
  if (!Number.isFinite(v) || v < 0) throw new RangeError(`${name} must be a finite number >= 0, got ${v}`);
}
function assertPositive(name: string, v: number): void {
  if (!Number.isFinite(v) || v <= 0) throw new RangeError(`${name} must be a finite number > 0, got ${v}`);
}
