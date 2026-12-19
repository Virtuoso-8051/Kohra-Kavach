/**
 * Pure helpers of the nodal-zone builder (tools/corridor/zone.ts): boundary polygon, street selection
 * from an Overpass `out body geom` response, clipping to the zone, and "strokes" (a street followed
 * straight through its junctions, so one street is one corridor even where side streets join it).
 */
import { LocalFrame, RoadGrid, angleDiffDeg, buildCumulative, douglasPeucker, initialBearingDeg, pointAtChainage, pointInPolygon } from '@kk/core';
import type { Corridor } from '@kk/core';

export type LonLatT = [number, number];

/** Overpass `out body geom` way. */
export interface OverpassWay {
  type: 'way';
  id: number;
  nodes: number[];
  geometry: Array<{ lat: number; lon: number } | null>;
  tags?: Record<string, string>;
}

/** Vehicle road classes mapped in a zone (footways, paths, cycleways, steps, tracks are not). */
export const ZONE_HIGHWAYS: ReadonlySet<string> = new Set([
  'motorway', 'trunk', 'primary', 'secondary', 'tertiary',
  'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link',
  'unclassified', 'residential', 'living_street', 'service', 'road',
]);
/** service=* values that are not streets. */
const NOT_STREET_SERVICE = new Set(['driveway', 'parking_aisle', 'drive-through', 'emergency_access']);

/** Why a way is (not) a zone street; null = it is one. */
export function rejectReason(w: OverpassWay): string | null {
  const t = w.tags ?? {};
  const hw = t['highway'] ?? '';
  if (!ZONE_HIGHWAYS.has(hw)) return `highway=${hw}`;
  if (t['area'] === 'yes') return 'area';
  if (hw === 'service' && NOT_STREET_SERVICE.has(t['service'] ?? '')) return `service=${t['service']}`;
  const access = t['access'] ?? t['motor_vehicle'] ?? t['vehicle'];
  // A private driveway is not a street; a residential street inside a gated colony still is.
  if ((access === 'private' || access === 'no') && hw !== 'residential' && hw !== 'living_street') return `access=${access}`;
  if (access === 'no') return 'access=no';
  return null;
}

/** 1 = one-way in drawing direction, -1 = one-way against it, 0 = two-way. */
export function onewayOf(w: OverpassWay): 1 | -1 | 0 {
  const t = w.tags ?? {};
  const o = t['oneway'];
  if (o === '-1' || o === 'reverse') return -1;
  if (o === 'yes' || o === 'true' || o === '1') return 1;
  if (o === 'no' || o === 'false' || o === '0') return 0;
  if (t['junction'] === 'roundabout' || t['highway'] === 'motorway') return 1;
  return 0;
}

// ------------------------------------------------------------------------------------------ polygon

/** Outward offset of a closed ring by `marginM` (miter joins, clamped), in a local metric frame. */
export function bufferRing(ring: readonly LonLatT[], marginM: number): LonLatT[] {
  const open = ring.length > 1 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1] ? ring.slice(0, -1) : [...ring];
  const lat0 = open.reduce((s, p) => s + p[1], 0) / open.length;
  const lon0 = open.reduce((s, p) => s + p[0], 0) / open.length;
  const frame = new LocalFrame(lat0, lon0);
  const pts = open.map(([lon, lat]) => frame.toLocal(lat, lon));
  const n = pts.length;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    area2 += a.x * b.y - b.x * a.y;
  }
  // Counter-clockwise ring: the outward normal of edge (dx, dy) is (dy, -dx).
  const sign = area2 > 0 ? 1 : -1;
  const normal = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: (sign * dy) / len, y: (-sign * dx) / len };
  };
  const out: LonLatT[] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n]!;
    const cur = pts[i]!;
    const next = pts[(i + 1) % n]!;
    const n1 = normal(prev, cur);
    const n2 = normal(cur, next);
    let bx = n1.x + n2.x;
    let by = n1.y + n2.y;
    const bl = Math.hypot(bx, by);
    if (bl < 1e-9) {
      bx = n1.x;
      by = n1.y;
    } else {
      bx /= bl;
      by /= bl;
    }
    const cosHalf = Math.max(0.5, bx * n1.x + by * n1.y); // miter limit 2x the margin
    const d = marginM / cosHalf;
    const p = frame.fromLocal(cur.x + bx * d, cur.y + by * d);
    out.push([p.lon, p.lat]);
  }
  out.push(out[0]!);
  return out;
}

/** Douglas-Peucker on a closed ring (keeps it closed), coordinates rounded to `decimals`. */
export function simplifyRing(ring: readonly LonLatT[], toleranceM: number, decimals = 6): LonLatT[] {
  const keep = douglasPeucker(ring, toleranceM);
  const f = 10 ** decimals;
  const out = keep.map((k) => [Math.round(ring[k]![0] * f) / f, Math.round(ring[k]![1] * f) / f] as LonLatT);
  if (out[0]![0] !== out.at(-1)![0] || out[0]![1] !== out.at(-1)![1]) out.push(out[0]!);
  return out;
}

export function bboxOf(points: readonly LonLatT[]): [number, number, number, number] {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const [x, y] of points) {
    w = Math.min(w, x);
    e = Math.max(e, x);
    s = Math.min(s, y);
    n = Math.max(n, y);
  }
  return [w, s, e, n];
}

// ------------------------------------------------------------------------------------------ strokes

/** A piece of one OSM way between junctions, inside the zone, oriented in travel direction if one-way. */
export interface Edge {
  wayId: number;
  nodes: number[];
  coords: LonLatT[];
  oneway: boolean;
  cls: string;
  name: string | undefined;
}

/** Clip every street way to the polygon (runs of consecutive inside vertices) and split at junctions. */
export function zoneEdges(ways: readonly OverpassWay[], ring: readonly LonLatT[], excludeWayIds: ReadonlySet<number>): Edge[] {
  const runs: Edge[] = [];
  for (const w of ways) {
    if (w.type !== 'way' || excludeWayIds.has(w.id) || rejectReason(w) !== null) continue;
    const ow = onewayOf(w);
    let nodes = [...w.nodes];
    let geom = [...w.geometry];
    if (ow === -1) {
      nodes = nodes.reverse();
      geom = geom.reverse();
    }
    let cur: { nodes: number[]; coords: LonLatT[] } | null = null;
    const flush = () => {
      if (cur && cur.nodes.length >= 2) {
        runs.push({ wayId: w.id, nodes: cur.nodes, coords: cur.coords, oneway: ow !== 0, cls: w.tags?.['highway'] ?? 'road', name: w.tags?.['name'] ?? w.tags?.['ref'] });
      }
      cur = null;
    };
    for (let i = 0; i < nodes.length; i++) {
      const g = geom[i];
      if (!g || !pointInPolygon(g.lon, g.lat, ring)) {
        flush();
        continue;
      }
      cur ??= { nodes: [], coords: [] };
      cur.nodes.push(nodes[i]!);
      cur.coords.push([g.lon, g.lat]);
    }
    flush();
  }
  // Junction nodes: used by more than one run, or more than once by the same run.
  const uses = new Map<number, number>();
  for (const r of runs) for (const n of r.nodes) uses.set(n, (uses.get(n) ?? 0) + 1);
  const edges: Edge[] = [];
  for (const r of runs) {
    let start = 0;
    for (let i = 1; i < r.nodes.length; i++) {
      if (i === r.nodes.length - 1 || (uses.get(r.nodes[i]!) ?? 0) > 1) {
        edges.push({ ...r, nodes: r.nodes.slice(start, i + 1), coords: r.coords.slice(start, i + 1) });
        start = i;
      }
    }
  }
  return edges;
}

/** Bearing leaving `node` along the edge (looking up to ~25 m in, for a stable direction). */
function bearingAway(e: Edge, atStart: boolean): number {
  const pts = atStart ? e.coords : [...e.coords].reverse();
  const a = pts[0]!;
  const cum = buildCumulative(pts);
  let k = 1;
  while (k < pts.length - 1 && cum[k]! < 25) k++;
  const b = pts[k]!;
  return initialBearingDeg(a[1], a[0], b[1], b[0]);
}

/** Deflection (deg) at a junction above which two pieces are separate streets (unless only two meet). */
export const STROKE_MAX_DEFLECTION_DEG = 40;

export interface Stroke {
  edges: number[];
  coords: LonLatT[];
  oneway: boolean;
  cls: string;
  wayIds: number[];
}

const CLASS_RANK = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'road', 'service'];

/**
 * Join edges into strokes: at every node, pair the edge ends that continue most nearly straight
 * (same way, same name and same class preferred), never a one-way with a two-way piece, and one-way
 * pieces only head to tail. Where exactly two compatible ends meet they always join (a bend).
 */
export function buildStrokes(edges: readonly Edge[]): Stroke[] {
  type End = { e: number; atStart: boolean; bearing: number };
  const ends = new Map<number, End[]>();
  edges.forEach((e, i) => {
    for (const atStart of [true, false]) {
      const node = atStart ? e.nodes[0]! : e.nodes.at(-1)!;
      let list = ends.get(node);
      if (!list) ends.set(node, (list = []));
      list.push({ e: i, atStart, bearing: bearingAway(e, atStart) });
    }
  });
  const partner = new Map<string, End>();
  const keyOf = (x: { e: number; atStart: boolean }) => `${x.e}:${x.atStart ? 's' : 'e'}`;
  const compatible = (a: End, b: End) => {
    if (a.e === b.e) return false;
    const ea = edges[a.e]!;
    const eb = edges[b.e]!;
    if (ea.oneway !== eb.oneway) return false;
    return !ea.oneway || a.atStart !== b.atStart;
  };
  for (const list of [...ends.values()]) {
    if (list.length < 2) continue;
    const pairs: Array<{ a: End; b: End; score: number }> = [];
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        if (!compatible(a, b)) continue;
        const deflection = 180 - angleDiffDeg(a.bearing, b.bearing);
        const ea = edges[a.e]!;
        const eb = edges[b.e]!;
        const onlyTwo = list.length === 2;
        if (!onlyTwo && deflection > STROKE_MAX_DEFLECTION_DEG) continue;
        const score = deflection - (ea.wayId === eb.wayId ? 20 : 0) - (ea.name && ea.name === eb.name ? 10 : 0) - (ea.cls === eb.cls ? 5 : 0);
        pairs.push({ a, b, score });
      }
    pairs.sort((p, q) => p.score - q.score || p.a.e - q.a.e || p.b.e - q.b.e);
    const used = new Set<string>();
    for (const { a, b } of pairs) {
      if (used.has(keyOf(a)) || used.has(keyOf(b))) continue;
      used.add(keyOf(a));
      used.add(keyOf(b));
      partner.set(keyOf(a), b);
      partner.set(keyOf(b), a);
    }
  }
  const visited = new Set<number>();
  const strokes: Stroke[] = [];
  for (let seed = 0; seed < edges.length; seed++) {
    if (visited.has(seed)) continue;
    visited.add(seed);
    // Oriented pieces: [edge index, forward?].
    const seq: Array<[number, boolean]> = [[seed, true]];
    // Extend forward from the seed's end.
    for (;;) {
      const [e, fwd] = seq.at(-1)!;
      const p = partner.get(keyOf({ e, atStart: !fwd }));
      if (!p || visited.has(p.e)) break;
      visited.add(p.e);
      seq.push([p.e, p.atStart]);
    }
    // Extend backward from the seed's start.
    for (;;) {
      const [e, fwd] = seq[0]!;
      const p = partner.get(keyOf({ e, atStart: fwd }));
      if (!p || visited.has(p.e)) break;
      visited.add(p.e);
      seq.unshift([p.e, !p.atStart]);
    }
    const coords: LonLatT[] = [];
    for (const [e, fwd] of seq) {
      const c = fwd ? edges[e]!.coords : [...edges[e]!.coords].reverse();
      for (const p of c) {
        const last = coords.at(-1);
        if (last && last[0] === p[0] && last[1] === p[1]) continue;
        coords.push(p);
      }
    }
    const classes = seq.map(([e]) => edges[e]!.cls);
    const cls = classes.sort((a, b) => CLASS_RANK.indexOf(a) - CLASS_RANK.indexOf(b))[0]!;
    strokes.push({ edges: seq.map(([e]) => e), coords, oneway: edges[seed]!.oneway, cls, wayIds: [...new Set(seq.map(([e]) => edges[e]!.wayId))] });
  }
  return strokes;
}

/**
 * Share of a line (sampled every ~5 m) lying within radiusM of any carriageway of `members`. A street
 * that mostly runs along a member highway (the at-grade lanes under an elevated stretch, crossover
 * links, slip loops) cannot be told apart from it by GPS: it is left to the highway's corridor.
 */
export function shareNear(coords: readonly LonLatT[], members: RoadGrid | readonly Corridor[], radiusM: number): number {
  const grid = members instanceof RoadGrid ? members : new RoadGrid(members);
  const cumM = buildCumulative(coords);
  const len = cumM.at(-1)!;
  const n = Math.max(2, Math.ceil(len / 5) + 1);
  let near = 0;
  for (let i = 0; i < n; i++) {
    const pt = pointAtChainage({ coords, cumM }, (len * i) / (n - 1));
    if (grid.near(pt.lat, pt.lon, radiusM).length > 0) near++;
  }
  return near / n;
}
