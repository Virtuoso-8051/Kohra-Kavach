/**
 * Turn-by-turn progress along a calculated route: where I am on it, the next manoeuvre, the time
 * and distance left, and when to ask for a new route (off the route by more than 50 m for 10 s).
 * Geometry comes from @kk/core/geo.
 */
import { projectToPolyline } from '@kk/core/geo';
import type { NavRoute, NavStep } from './locationApi';

/** Off-route rule: farther than this from the route... */
export const OFF_ROUTE_M = 50;
/** ...for this long triggers a reroute. */
export const OFF_ROUTE_MS = 10_000;
/** Within this distance of the destination the journey has arrived. */
export const ARRIVE_M = 40;

export interface RouteProgress {
  /** Distance from the route line (m). */
  offRouteM: number;
  /** Chainage along the route (m). */
  atM: number;
  remainingM: number;
  /** Remaining time from the service's own time estimate, scaled by the distance left. */
  remainingS: number;
  next: NavStep | null;
  /** Distance to the next manoeuvre (m). */
  toNextM: number | null;
  /** Bearing of the route at my position (deg). */
  bearingDeg: number;
  arrived: boolean;
}

export function routeProgress(
  route: NavRoute,
  fix: { lat: number; lon: number },
  /** Last known chainage: keeps the projection from jumping to a parallel part of the route. */
  prevAtM: number | null = null,
): RouteProgress {
  const proj = projectToPolyline(route, fix.lat, fix.lon);
  let atM = proj.chainageM;
  // A route can come back close to itself (loops, flyovers): never jump far backwards.
  if (prevAtM !== null && atM < prevAtM - 200 && proj.distanceM > 15) atM = prevAtM;
  const total = route.cumM.at(-1) ?? route.distanceM;
  const remainingM = Math.max(0, total - atM);
  const next = route.steps.find((s) => s.kind !== 'depart' && s.atM > atM + 5) ?? null;
  return {
    offRouteM: proj.distanceM,
    atM,
    remainingM,
    remainingS: total > 0 ? (route.durationS * remainingM) / total : 0,
    next,
    toNextM: next ? Math.max(0, next.atM - atM) : null,
    bearingDeg: proj.segBearingDeg,
    arrived: remainingM <= ARRIVE_M && proj.distanceM <= OFF_ROUTE_M,
  };
}

/** Says when to reroute: off by more than OFF_ROUTE_M for OFF_ROUTE_MS (one request at a time). */
export class OffRouteTracker {
  private since: number | null = null;

  constructor(
    private readonly limitM = OFF_ROUTE_M,
    private readonly forMs = OFF_ROUTE_MS,
  ) {}

  /** Feed one fix's off-route distance; true = reroute now (then the timer starts again). */
  update(offRouteM: number, accuracyM: number | null, nowMs: number): boolean {
    // A poor fix is not evidence of leaving the route.
    const slack = accuracyM !== null && Number.isFinite(accuracyM) ? Math.min(accuracyM, 50) : 0;
    if (offRouteM <= this.limitM + slack) {
      this.since = null;
      return false;
    }
    this.since ??= nowMs;
    if (nowMs - this.since >= this.forMs) {
      this.since = null;
      return true;
    }
    return false;
  }

  reset(): void {
    this.since = null;
  }
}
