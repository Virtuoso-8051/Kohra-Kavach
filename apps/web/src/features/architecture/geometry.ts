/**
 * Stage geometry of the architecture view: a grid of tiles on one plane, pipes that run in the
 * gutters between them (axis-aligned, rounded corners), and the sampling used to move particles
 * along a pipe. Pure maths: no DOM, so the layout is unit-tested.
 */

export type Pt = readonly [number, number];
export type Side = 't' | 'b' | 'l' | 'r';

/** Plane size and grid (CSS pixels at scale 1). */
export const GRID = {
  left: 76,
  top: 64,
  colPitch: 232,
  rowPitch: 150,
  nodeW: 196,
  nodeH: 90,
  cols: 8,
  rows: 6,
  /** Platform strip under the grid. */
  stripTop: 984,
  stripH: 64,
  width: 1952,
  height: 1080,
} as const;

export interface Cell {
  col: number;
  row: number;
  /** Columns covered (hubs span 2). */
  span?: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Row 6 is the platform strip (shorter tiles). */
export function cellRect(c: Cell): Rect {
  const x = GRID.left + c.col * GRID.colPitch;
  const w = GRID.nodeW + ((c.span ?? 1) - 1) * GRID.colPitch;
  if (c.row >= GRID.rows) return { x, y: GRID.stripTop, w, h: GRID.stripH };
  return { x, y: GRID.top + c.row * GRID.rowPitch, w, h: GRID.nodeH };
}

/** Left edge, centre and right edge of a column; top, centre and bottom of a row. */
export const X = (col: number) => GRID.left + col * GRID.colPitch;
export const CX = (col: number) => X(col) + GRID.nodeW / 2;
export const R = (col: number) => X(col) + GRID.nodeW;
export const Y = (row: number) => GRID.top + row * GRID.rowPitch;
export const CY = (row: number) => Y(row) + GRID.nodeH / 2;
export const B = (row: number) => Y(row) + GRID.nodeH;
/** Centre line of the gutter to the right of a column, and of the gutter under a row. */
export const GX = (col: number) => R(col) + (GRID.colPitch - GRID.nodeW) / 2;
export const GY = (row: number) => B(row) + (GRID.rowPitch - GRID.nodeH) / 2;

/** A point on a tile's edge. `at` is an absolute x (top/bottom) or y (left/right); `off` is from the centre. */
export interface Port {
  node: string;
  side: Side;
  off?: number;
  at?: number;
}

/** One move of a route: go horizontally to x, or vertically to y. */
export type Move = { x: number } | { y: number };

export function portPoint(rect: Rect, p: Port): Pt {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  switch (p.side) {
    case 't':
      return [p.at ?? cx + (p.off ?? 0), rect.y];
    case 'b':
      return [p.at ?? cx + (p.off ?? 0), rect.y + rect.h];
    case 'l':
      return [rect.x, p.at ?? cy + (p.off ?? 0)];
    case 'r':
      return [rect.x + rect.w, p.at ?? cy + (p.off ?? 0)];
  }
}

/** Corner points of a route: start port, the moves in order, then the end port. */
export function routePoints(start: Pt, moves: readonly Move[], end: Pt): Pt[] {
  const pts: Pt[] = [start];
  let [x, y] = start;
  for (const m of moves) {
    if ('x' in m) x = m.x;
    else y = m.y;
    pts.push([x, y]);
  }
  pts.push(end);
  // Drop repeated points (a move that does not move).
  return pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1]![0] || p[1] !== pts[i - 1]![1]);
}

/** True when every segment is horizontal or vertical. */
export function isOrthogonal(pts: readonly Pt[]): boolean {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    if (a[0] !== b[0] && a[1] !== b[1]) return false;
  }
  return true;
}

const dist = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** SVG path through the corner points with rounded corners. */
export function roundedPath(pts: readonly Pt[], radius = 14): string {
  if (pts.length < 2) return '';
  const f = (n: number) => Number(n.toFixed(1));
  let d = `M${f(pts[0]![0])} ${f(pts[0]![1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p0 = pts[i - 1]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const r = Math.min(radius, dist(p0, p1) / 2, dist(p1, p2) / 2);
    const a: Pt = [
      p1[0] + ((p0[0] - p1[0]) / dist(p0, p1)) * r,
      p1[1] + ((p0[1] - p1[1]) / dist(p0, p1)) * r,
    ];
    const b: Pt = [
      p1[0] + ((p2[0] - p1[0]) / dist(p1, p2)) * r,
      p1[1] + ((p2[1] - p1[1]) / dist(p1, p2)) * r,
    ];
    d += ` L${f(a[0])} ${f(a[1])} Q${f(p1[0])} ${f(p1[1])} ${f(b[0])} ${f(b[1])}`;
  }
  const last = pts[pts.length - 1]!;
  return `${d} L${f(last[0])} ${f(last[1])}`;
}

/** A pipe as a dense polyline with cumulative lengths, for moving particles along it. */
export interface Track {
  xs: Float32Array;
  ys: Float32Array;
  /** Cumulative length at each point. */
  ls: Float32Array;
  length: number;
}

export function buildTrack(pts: readonly Pt[], radius = 14, step = 6): Track {
  const out: Pt[] = [];
  const line = (a: Pt, b: Pt) => {
    const n = Math.max(1, Math.round(dist(a, b) / step));
    for (let i = out.length === 0 ? 0 : 1; i <= n; i++) {
      out.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
    }
  };
  let cursor = pts[0]!;
  for (let i = 1; i < pts.length - 1; i++) {
    const p0 = pts[i - 1]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const r = Math.min(radius, dist(p0, p1) / 2, dist(p1, p2) / 2);
    const a: Pt = [
      p1[0] + ((p0[0] - p1[0]) / dist(p0, p1)) * r,
      p1[1] + ((p0[1] - p1[1]) / dist(p0, p1)) * r,
    ];
    const b: Pt = [
      p1[0] + ((p2[0] - p1[0]) / dist(p1, p2)) * r,
      p1[1] + ((p2[1] - p1[1]) / dist(p1, p2)) * r,
    ];
    line(cursor, a);
    for (let k = 1; k <= 4; k++) {
      const t = k / 4;
      const u = 1 - t;
      out.push([
        u * u * a[0] + 2 * u * t * p1[0] + t * t * b[0],
        u * u * a[1] + 2 * u * t * p1[1] + t * t * b[1],
      ]);
    }
    cursor = b;
  }
  line(cursor, pts[pts.length - 1]!);
  const xs = new Float32Array(out.length);
  const ys = new Float32Array(out.length);
  const ls = new Float32Array(out.length);
  let acc = 0;
  out.forEach((p, i) => {
    if (i > 0) acc += dist(out[i - 1]!, p);
    xs[i] = p[0];
    ys[i] = p[1];
    ls[i] = acc;
  });
  return { xs, ys, ls, length: acc };
}

/** Point at distance `s` along the track (clamped), written into `out`. */
export function trackAt(track: Track, s: number, out: [number, number]): void {
  const { xs, ys, ls } = track;
  const n = ls.length;
  if (s <= 0) {
    out[0] = xs[0]!;
    out[1] = ys[0]!;
    return;
  }
  if (s >= track.length) {
    out[0] = xs[n - 1]!;
    out[1] = ys[n - 1]!;
    return;
  }
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ls[mid]! <= s) lo = mid;
    else hi = mid;
  }
  const span = ls[hi]! - ls[lo]! || 1;
  const t = (s - ls[lo]!) / span;
  out[0] = xs[lo]! + (xs[hi]! - xs[lo]!) * t;
  out[1] = ys[lo]! + (ys[hi]! - ys[lo]!) * t;
}

/** Midpoint and direction of the longest straight run (where a pipe label fits best). */
export function longestRun(
  pts: readonly Pt[],
  onlyRows = false,
): { x: number; y: number; length: number; vertical: boolean } {
  let best = { x: pts[0]![0], y: pts[0]![1], length: 0, vertical: false };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const length = dist(a, b);
    if (onlyRows && a[1] !== b[1]) continue;
    if (length > best.length) {
      best = { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, length, vertical: a[0] === b[0] };
    }
  }
  return best;
}
