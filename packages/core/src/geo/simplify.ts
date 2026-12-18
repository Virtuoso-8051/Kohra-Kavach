/**
 * Douglas-Peucker line simplification on the sphere (distances measured in a local tangent plane
 * at each chord's start). Iterative, so long polylines cannot overflow the stack.
 */
import { GEO_PARAMS } from './params.js';
import type { LonLatTuple } from './polyline.js';
import { LocalFrame } from './sphere.js';

const DEFAULT_R = GEO_PARAMS.earthRadiusM.value;

/** Distance in metres from point p to segment [a, b]. */
export function pointToSegmentDistanceM(p: LonLatTuple, a: LonLatTuple, b: LonLatTuple, radiusM = DEFAULT_R): number {
  const frame = new LocalFrame(a[1], a[0], radiusM);
  const B = frame.toLocal(b[1], b[0]);
  const P = frame.toLocal(p[1], p[0]);
  const len2 = B.x * B.x + B.y * B.y;
  if (len2 === 0) return Math.hypot(P.x, P.y);
  const t = Math.max(0, Math.min(1, (P.x * B.x + P.y * B.y) / len2));
  return Math.hypot(P.x - t * B.x, P.y - t * B.y);
}

/**
 * Indices of the vertices kept by Douglas-Peucker with the given tolerance (always includes the
 * first and last vertex). Every dropped vertex lies within toleranceM of the simplified line.
 */
export function douglasPeucker(coords: readonly LonLatTuple[], toleranceM: number, radiusM = DEFAULT_R): number[] {
  if (!(toleranceM >= 0)) throw new RangeError(`tolerance must be >= 0, got ${toleranceM}`);
  const n = coords.length;
  if (n <= 2) return Array.from({ length: n }, (_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const [i, j] = stack.pop()!;
    if (j - i < 2) continue;
    const a = coords[i]!;
    const b = coords[j]!;
    let worst = -1;
    let worstD = -1;
    for (let k = i + 1; k < j; k++) {
      const d = pointToSegmentDistanceM(coords[k]!, a, b, radiusM);
      if (d > worstD) {
        worstD = d;
        worst = k;
      }
    }
    if (worstD > toleranceM && worst > 0) {
      keep[worst] = 1;
      stack.push([i, worst], [worst, j]);
    }
  }
  const out: number[] = [];
  for (let k = 0; k < n; k++) if (keep[k]) out.push(k);
  return out;
}
