/**
 * Automatic road choice during a journey: which mapped Kohra Kavach corridor am I on right now?
 * Every check projects the fix onto each corridor's carriageways (core geometry) and the session
 * switches only after the same answer holds for a few checks (hysteresis), so a crossing or a
 * parallel service road never flips the road back and forth.
 */
import { projectToPolyline } from '@kk/core/geo';
import type { Corridor } from '@kk/core/protocol';

/** A fix counts as on a corridor within this distance of a carriageway (plus some GPS slack). */
export const ON_ROAD_M = 35;
/** Consecutive checks that must agree before switching. */
export const SWITCH_AFTER = 3;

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

/** The corridor this fix is on (nearest within ON_ROAD_M + slack), else null. */
export function corridorAt(
  corridors: readonly Corridor[],
  fix: { lat: number; lon: number; accuracyM?: number | null },
): { corridor: Corridor; distanceM: number } | null {
  const slack = Math.min(30, Math.max(0, fix.accuracyM ?? 0) * 0.5);
  let best: { corridor: Corridor; distanceM: number } | null = null;
  for (const c of corridors) {
    const d = distanceToCorridorM(c, fix.lat, fix.lon);
    if (d <= ON_ROAD_M + slack && (!best || d < best.distanceM))
      best = { corridor: c, distanceM: d };
  }
  return best;
}

/**
 * Hysteresis around corridorAt: returns the corridor to switch to, or null to stay. The current
 * corridor is kept while the fix is on it, and also while the fix is on no corridor at all
 * (alerts simply pause off the mapped roads).
 */
export class CorridorSwitcher {
  private candidate: string | null = null;
  private count = 0;

  constructor(private readonly after = SWITCH_AFTER) {}

  update(
    corridors: readonly Corridor[],
    currentId: string | null,
    fix: { lat: number; lon: number; accuracyM?: number | null },
  ): Corridor | null {
    const at = corridorAt(corridors, fix);
    const onCurrent =
      currentId !== null &&
      corridors.some(
        (c) => c.id === currentId && distanceToCorridorM(c, fix.lat, fix.lon) <= ON_ROAD_M + 10,
      );
    if (!at || onCurrent || at.corridor.id === currentId) {
      this.candidate = null;
      this.count = 0;
      return null;
    }
    if (this.candidate === at.corridor.id) this.count++;
    else {
      this.candidate = at.corridor.id;
      this.count = 1;
    }
    if (this.count >= this.after) {
      this.candidate = null;
      this.count = 0;
      return at.corridor;
    }
    return null;
  }

  reset(): void {
    this.candidate = null;
    this.count = 0;
  }
}
