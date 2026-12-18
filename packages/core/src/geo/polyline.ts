/**
 * Linear referencing on carriageway polylines: cumulative chainage, point-to-polyline projection,
 * chainage-to-point interpolation and slicing. Coordinates are [lon, lat] (GeoJSON order) as in
 * the Corridor contract; chainage is metres along the line in travel direction.
 */
import { GEO_PARAMS } from './params.js';
import { LocalFrame, haversineM, initialBearingDeg } from './sphere.js';

const DEFAULT_R = GEO_PARAMS.earthRadiusM.value;
/** Segments shorter than this (metres) are degenerate (duplicate vertices) and are skipped. */
const DEGENERATE_M = 1e-9;

export type LonLatTuple = readonly [lon: number, lat: number];

export interface PolylineLike {
  readonly coords: readonly LonLatTuple[];
  /** Chainage at each vertex (same length as coords). */
  readonly cumM: readonly number[];
}

export interface Projection {
  /** Index of the segment [segIndex, segIndex + 1] holding the closest point. */
  readonly segIndex: number;
  /** Position of the closest point along that segment, 0..1. */
  readonly t: number;
  readonly chainageM: number;
  /** Signed distance from the line: positive = right of the travel direction. */
  readonly lateralOffsetM: number;
  /** Unsigned distance from the query point to the closest point. */
  readonly distanceM: number;
  /** Bearing of the segment in travel direction, degrees [0, 360). */
  readonly segBearingDeg: number;
  /** The closest point itself. */
  readonly lat: number;
  readonly lon: number;
}

export interface PointOnLine {
  readonly lat: number;
  readonly lon: number;
  readonly bearingDeg: number;
}

function vertex(line: PolylineLike, i: number): LonLatTuple {
  const v = line.coords[i];
  if (!v) throw new RangeError(`vertex ${i} out of range`);
  return v;
}

function cumAt(line: PolylineLike, i: number): number {
  const c = line.cumM[i];
  if (c === undefined) throw new RangeError(`chainage ${i} out of range`);
  return c;
}

function checkLine(line: PolylineLike): void {
  if (line.coords.length < 2 || line.coords.length !== line.cumM.length) {
    throw new RangeError('polyline needs >= 2 vertices and one chainage value per vertex');
  }
}

/** Cumulative great-circle length at each vertex, starting at 0. */
export function buildCumulative(coords: readonly LonLatTuple[], radiusM = DEFAULT_R): number[] {
  const out: number[] = [];
  let acc = 0;
  let prev: LonLatTuple | undefined;
  for (const c of coords) {
    if (prev) acc += haversineM(prev[1], prev[0], c[1], c[0], radiusM);
    out.push(acc);
    prev = c;
  }
  return out;
}

/** Length of a polyline in metres (great-circle segments). */
export function polylineLengthM(coords: readonly LonLatTuple[], radiusM = DEFAULT_R): number {
  return buildCumulative(coords, radiusM).at(-1) ?? 0;
}

/** Project (lat, lon) onto one segment, working in a tangent plane centred on the query point. */
function projectOnSegment(
  line: PolylineLike,
  i: number,
  lat: number,
  lon: number,
  frame: LocalFrame,
): Projection | null {
  const a = vertex(line, i);
  const b = vertex(line, i + 1);
  const A = frame.toLocal(a[1], a[0]);
  const B = frame.toLocal(b[1], b[0]);
  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < DEGENERATE_M * DEGENERATE_M) return null;
  const len = Math.sqrt(len2);
  const tRaw = -(A.x * dx + A.y * dy) / len2;
  const t = tRaw < 0 ? 0 : tRaw > 1 ? 1 : tRaw;
  const cx = A.x + t * dx;
  const cy = A.y + t * dy;
  const p = frame.fromLocal(cx, cy);
  const c0 = cumAt(line, i);
  const c1 = cumAt(line, i + 1);
  return {
    segIndex: i,
    t,
    chainageM: c0 + t * (c1 - c0),
    lateralOffsetM: (dx * A.y - dy * A.x) / len,
    distanceM: Math.hypot(cx, cy),
    segBearingDeg: initialBearingDeg(a[1], a[0], b[1], b[0]),
    lat: p.lat,
    lon: p.lon,
  };
}

/** Closest point of the polyline to (lat, lon). Ties go to the lowest segment index. */
export function projectToPolyline(line: PolylineLike, lat: number, lon: number, radiusM = DEFAULT_R): Projection {
  checkLine(line);
  const frame = new LocalFrame(lat, lon, radiusM);
  let best: Projection | null = null;
  for (let i = 0; i + 1 < line.coords.length; i++) {
    const p = projectOnSegment(line, i, lat, lon, frame);
    if (p && (!best || p.distanceM < best.distanceM)) best = p;
  }
  if (!best) throw new RangeError('polyline has no segment of positive length');
  return best;
}

/**
 * Projections of (lat, lon) onto every segment that passes within maxDistM, nearest first.
 * Segments are pre-filtered with a cheap latitude/longitude box test.
 */
export function projectionsWithin(
  line: PolylineLike,
  lat: number,
  lon: number,
  maxDistM: number,
  radiusM = DEFAULT_R,
): Projection[] {
  checkLine(line);
  const dLat = (maxDistM / radiusM) * (180 / Math.PI);
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const dLon = cosLat > 1e-6 ? dLat / cosLat : 360;
  const frame = new LocalFrame(lat, lon, radiusM);
  const out: Projection[] = [];
  for (let i = 0; i + 1 < line.coords.length; i++) {
    const a = vertex(line, i);
    const b = vertex(line, i + 1);
    if (Math.min(a[1], b[1]) - dLat > lat || Math.max(a[1], b[1]) + dLat < lat) continue;
    if (Math.abs(a[0] - b[0]) < 180 && (Math.min(a[0], b[0]) - dLon > lon || Math.max(a[0], b[0]) + dLon < lon)) continue;
    const p = projectOnSegment(line, i, lat, lon, frame);
    if (p && p.distanceM <= maxDistM) out.push(p);
  }
  return out.sort((p, q) => p.distanceM - q.distanceM || p.segIndex - q.segIndex);
}

/** First and last segments of positive length (for bearings at the ends). */
function segmentIndexAt(line: PolylineLike, chainageM: number): number {
  const n = line.coords.length;
  const total = cumAt(line, n - 1);
  if (chainageM >= total) {
    for (let i = n - 2; i >= 0; i--) if (cumAt(line, i + 1) > cumAt(line, i)) return i;
    return n - 2;
  }
  if (chainageM <= 0) {
    for (let i = 0; i + 1 < n; i++) if (cumAt(line, i + 1) > cumAt(line, i)) return i;
    return 0;
  }
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cumAt(line, mid) <= chainageM) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Position and travel bearing at a chainage; chainage is clamped to [0, length]. */
export function pointAtChainage(line: PolylineLike, chainageM: number, radiusM = DEFAULT_R): PointOnLine {
  checkLine(line);
  if (!Number.isFinite(chainageM)) throw new RangeError(`chainage must be finite, got ${chainageM}`);
  const n = line.coords.length;
  const total = cumAt(line, n - 1);
  const m = Math.min(Math.max(chainageM, 0), total);
  const i = segmentIndexAt(line, m);
  const a = vertex(line, i);
  const b = vertex(line, i + 1);
  const c0 = cumAt(line, i);
  const c1 = cumAt(line, i + 1);
  const bearingDeg = initialBearingDeg(a[1], a[0], b[1], b[0]);
  if (c1 <= c0) return { lat: a[1], lon: a[0], bearingDeg };
  const t = Math.min(Math.max((m - c0) / (c1 - c0), 0), 1);
  if (t === 0) return { lat: a[1], lon: a[0], bearingDeg };
  if (t === 1) return { lat: b[1], lon: b[0], bearingDeg };
  const frame = new LocalFrame(a[1], a[0], radiusM);
  const B = frame.toLocal(b[1], b[0]);
  const p = frame.fromLocal(t * B.x, t * B.y);
  return { lat: p.lat, lon: p.lon, bearingDeg };
}

export interface SlicedLine {
  coords: LonLatTuple[];
  /** Chainage re-based so the slice starts at 0. */
  cumM: number[];
  /** Index in the source line of each output vertex, or -1 for an interpolated end point. */
  sourceIndex: number[];
}

/** The part of a polyline between two chainages, with interpolated end points. */
export function slicePolyline(line: PolylineLike, fromM: number, toM: number, radiusM = DEFAULT_R): SlicedLine {
  checkLine(line);
  const total = cumAt(line, line.coords.length - 1);
  const a = Math.max(0, Math.min(fromM, total));
  const b = Math.max(0, Math.min(toM, total));
  if (!(b > a)) throw new RangeError(`empty slice [${fromM}, ${toM}]`);
  const coords: LonLatTuple[] = [];
  const cumM: number[] = [];
  const sourceIndex: number[] = [];
  const push = (c: LonLatTuple, m: number, src: number) => {
    const last = cumM.at(-1);
    if (last !== undefined && m - a <= last) return;
    coords.push(c);
    cumM.push(m - a);
    sourceIndex.push(src);
  };
  const startIdx = line.cumM.findIndex((m) => m >= a);
  if (startIdx >= 0 && cumAt(line, startIdx) === a) push(vertex(line, startIdx), a, startIdx);
  else {
    const p = pointAtChainage(line, a, radiusM);
    push([p.lon, p.lat], a, -1);
  }
  for (let i = 0; i < line.coords.length; i++) {
    const m = cumAt(line, i);
    if (m > a && m < b) push(vertex(line, i), m, i);
  }
  const endIdx = line.cumM.findIndex((m) => m >= b);
  if (endIdx >= 0 && cumAt(line, endIdx) === b) push(vertex(line, endIdx), b, endIdx);
  else {
    const p = pointAtChainage(line, b, radiusM);
    push([p.lon, p.lat], b, -1);
  }
  return { coords, cumM, sourceIndex };
}
