/**
 * Automatic road choice during a journey: which mapped Kohra Kavach corridor am I on right now?
 * With a nodal zone that is hundreds of street corridors, so every check goes through a spatial
 * index (RoadGrid from core: only the segments in the grid cells around the fix are projected) and
 * is heading-aware: at a junction the fix is near both streets, and the street whose travel
 * direction matches the vehicle's course wins. The session switches only after the same answer holds
 * for a couple of checks (hysteresis), and keeps the current road while it is still (nearly) as good
 * as the best one, so a crossing or a parallel lane never flips the road back and forth.
 */
import { RoadGrid, angleDiffDeg, projectToPolyline } from '@kk/core/geo';
import type { NearCarriageway } from '@kk/core/geo';
import type { Corridor } from '@kk/core/protocol';

/** A fix counts as on a corridor within this distance of a carriageway (plus some GPS slack). */
export const ON_ROAD_M = 35;
/** Consecutive checks that must agree before switching (the session checks about once a second). */
export const SWITCH_AFTER = 2;
/** The current road is kept while its score is within this many metres of the best road's. */
export const HOLD_MARGIN_M = 8;
/** Course differences above this rule a carriageway out (when the course is reliable). */
export const HEADING_GATE_DEG = 50;
/** Below this speed the GPS course is noise. */
export const HEADING_MIN_SPEED_MPS = 2;

export interface RoadFix {
  lat: number;
  lon: number;
  accuracyM?: number | null;
  headingDeg?: number | null;
  speedMps?: number | null;
}

const grids = new WeakMap<readonly Corridor[], RoadGrid>();
/** Spatial index of a candidate list (built once per array). */
export function gridOf(corridors: readonly Corridor[]): RoadGrid {
  let g = grids.get(corridors);
  if (!g) grids.set(corridors, (g = new RoadGrid(corridors)));
  return g;
}

/** Distance (m) from a fix to the nearest carriageway of a corridor (Infinity: far outside its box). */
export function distanceToCorridorM(c: Corridor, lat: number, lon: number): number {
  const [w, s, e, n] = c.bbox;
  // Cheap reject: more than ~2 km outside the bounding box.
  const pad = 0.02;
  if (lon < w - pad || lon > e + pad || lat < s - pad || lat > n + pad) return Infinity;
  let best = Infinity;
  for (const cw of c.carriageways) {
    const d = projectToPolyline(cw, lat, lon).distanceM;
    if (d < best) best = d;
  }
  return best;
}

function reliableHeading(fix: RoadFix): number | null {
  const h = fix.headingDeg;
  if (h === null || h === undefined || !Number.isFinite(h)) return null;
  const v = fix.speedMps;
  if (v === null || v === undefined || !Number.isFinite(v) || v < HEADING_MIN_SPEED_MPS) return null;
  return h;
}

interface Scored {
  corridor: Corridor;
  distanceM: number;
  score: number;
}

/** Best score per corridor near the fix: distance plus a small course term; course-gated if reliable. */
function scoredNear(corridors: readonly Corridor[], fix: RoadFix, radiusM: number): Scored[] {
  const near: NearCarriageway[] = gridOf(corridors).near(fix.lat, fix.lon, radiusM);
  const heading = reliableHeading(fix);
  const score = (n: NearCarriageway, gated: boolean): number | null => {
    if (heading === null || !gated) return n.distanceM;
    const diff = angleDiffDeg(heading, n.bearingDeg);
    return diff > HEADING_GATE_DEG ? null : n.distanceM + diff * 0.2;
  };
  const pick = (gated: boolean): Scored[] => {
    const best = new Map<string, Scored>();
    for (const n of near) {
      const sc = score(n, gated);
      if (sc === null) continue;
      const prev = best.get(n.corridor.id);
      if (!prev || sc < prev.score) best.set(n.corridor.id, { corridor: n.corridor, distanceM: n.distanceM, score: sc });
    }
    return [...best.values()].sort((a, b) => a.score - b.score || a.corridor.id.localeCompare(b.corridor.id));
  };
  const gated = pick(true);
  // Every road ruled out by the course (a U-turn, a GPS course glitch): fall back to distance.
  return gated.length > 0 || heading === null ? gated : pick(false);
}

function slackM(fix: RoadFix): number {
  return Math.min(30, Math.max(0, fix.accuracyM ?? 0) * 0.5);
}

/** The corridor this fix is on (best within ON_ROAD_M + slack), else null. */
export function corridorAt(
  corridors: readonly Corridor[],
  fix: RoadFix,
): { corridor: Corridor; distanceM: number } | null {
  const best = scoredNear(corridors, fix, ON_ROAD_M + slackM(fix))[0];
  return best ? { corridor: best.corridor, distanceM: best.distanceM } : null;
}

/**
 * Hysteresis around corridorAt: returns the corridor to switch to, or null to stay. The current
 * corridor is kept while the fix is on it and it scores within HOLD_MARGIN_M of the best road, and
 * also while the fix is on no corridor at all (alerts simply pause off the mapped roads).
 */
export class CorridorSwitcher {
  private candidate: string | null = null;
  private count = 0;

  constructor(private readonly after = SWITCH_AFTER) {}

  update(corridors: readonly Corridor[], currentId: string | null, fix: RoadFix): Corridor | null {
    const scored = scoredNear(corridors, fix, ON_ROAD_M + 10 + slackM(fix));
    const limit = ON_ROAD_M + slackM(fix);
    const best = scored[0] && scored[0].distanceM <= limit ? scored[0] : undefined;
    const current = currentId !== null ? scored.find((s) => s.corridor.id === currentId) : undefined;
    const onCurrent = current !== undefined && (!best || current.score <= best.score + HOLD_MARGIN_M);
    if (!best || onCurrent || best.corridor.id === currentId) {
      this.candidate = null;
      this.count = 0;
      return null;
    }
    if (this.candidate === best.corridor.id) this.count++;
    else {
      this.candidate = best.corridor.id;
      this.count = 1;
    }
    if (this.count >= this.after) {
      this.candidate = null;
      this.count = 0;
      return best.corridor;
    }
    return null;
  }

  reset(): void {
    this.candidate = null;
    this.count = 0;
  }
}
