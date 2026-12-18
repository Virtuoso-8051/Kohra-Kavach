/**
 * OpenStreetMap input for the corridor builder: a tolerant schema for OSM API 0.6 JSON, an element
 * index, and stitching of ways into ordered node sequences in travel direction. Pure functions; the
 * download and caching live in tools/corridor.
 */
import { z } from 'zod';
import { buildCumulative, projectionsWithin } from './polyline.js';
import type { LonLatTuple, PolylineLike } from './polyline.js';
import { angleDiffDeg, haversineM, initialBearingDeg } from './sphere.js';
import type { LatLon } from './sphere.js';

const Tags = z.record(z.string(), z.string());

export const OsmNode = z.object({
  type: z.literal('node'),
  id: z.number().int(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  tags: Tags.optional(),
});
export type OsmNode = z.infer<typeof OsmNode>;

export const OsmWay = z.object({
  type: z.literal('way'),
  id: z.number().int(),
  nodes: z.array(z.number().int()),
  tags: Tags.optional(),
});
export type OsmWay = z.infer<typeof OsmWay>;

export const OsmRelation = z.object({
  type: z.literal('relation'),
  id: z.number().int(),
  members: z.array(z.object({ type: z.enum(['node', 'way', 'relation']), ref: z.number().int(), role: z.string() })),
  tags: Tags.optional(),
});
export type OsmRelation = z.infer<typeof OsmRelation>;

export const OsmElement = z.discriminatedUnion('type', [OsmNode, OsmWay, OsmRelation]);
export type OsmElement = z.infer<typeof OsmElement>;

/** An OSM API 0.6 JSON document (e.g. relation/{id}/full.json, way/{id}/full.json, nodes.json). */
export const OsmDocument = z.object({ elements: z.array(OsmElement) });
export type OsmDocument = z.infer<typeof OsmDocument>;

/** Lookup tables over one or more OSM documents (later documents win on duplicate ids). */
export class OsmIndex {
  readonly nodes = new Map<number, OsmNode>();
  readonly ways = new Map<number, OsmWay>();
  readonly relations = new Map<number, OsmRelation>();

  constructor(elements: Iterable<OsmElement>) {
    for (const e of elements) {
      if (e.type === 'node') this.nodes.set(e.id, e);
      else if (e.type === 'way') this.ways.set(e.id, e);
      else this.relations.set(e.id, e);
    }
  }

  node(id: number): OsmNode {
    const n = this.nodes.get(id);
    if (!n) throw new Error(`OSM node ${id} missing from the downloaded data`);
    return n;
  }

  way(id: number): OsmWay {
    const w = this.ways.get(id);
    if (!w) throw new Error(`OSM way ${id} missing from the downloaded data`);
    return w;
  }

  relation(id: number): OsmRelation {
    const r = this.relations.get(id);
    if (!r) throw new Error(`OSM relation ${id} missing from the downloaded data`);
    return r;
  }

  coord(id: number): LatLon {
    const n = this.node(id);
    return { lat: n.lat, lon: n.lon };
  }

  /** Way ids of a relation's way members, in member order. */
  memberWayIds(relationId: number): number[] {
    return this.relation(relationId)
      .members.filter((m) => m.type === 'way')
      .map((m) => m.ref);
  }

  /** Great-circle length of a way. */
  wayLengthM(id: number, radiusM?: number): number {
    const w = this.way(id);
    let len = 0;
    for (let i = 1; i < w.nodes.length; i++) {
      const a = this.coord(w.nodes[i - 1]!);
      const b = this.coord(w.nodes[i]!);
      len += haversineM(a.lat, a.lon, b.lat, b.lon, radiusM);
    }
    return len;
  }
}

/** How a way may be traversed, from OSM oneway rules (motorways are implicitly one-way). */
export type WayDirection = 'forward' | 'backward' | 'both';

export function wayDirection(way: OsmWay): WayDirection {
  const tags = way.tags ?? {};
  const ow = tags['oneway'];
  if (ow === 'yes' || ow === 'true' || ow === '1') return 'forward';
  if (ow === '-1' || ow === 'reverse') return 'backward';
  if (ow === 'no' || ow === 'false' || ow === '0') return 'both';
  const hw = tags['highway'];
  if (hw === 'motorway' || tags['junction'] === 'roundabout') return 'forward';
  return 'both';
}

/** A way in the order it is driven. */
export interface DirectedWay {
  readonly id: number;
  readonly nodes: readonly number[];
}

/** A maximal run of ways where each starts at the previous one's end node. */
export interface Fragment {
  readonly ways: readonly DirectedWay[];
  /** Concatenated node ids (shared joint nodes appear once). */
  readonly nodes: readonly number[];
}

export interface StitchGap {
  readonly fromNodeId: number;
  readonly toNodeId: number;
  readonly from: LatLon;
  readonly to: LatLon;
  readonly lengthM: number;
}

export interface WaySelection {
  readonly ways: DirectedWay[];
  readonly dropped: Array<{ wayId: number; reason: string }>;
}

/**
 * Keep the ways whose highway tag is in `highways` (links and other road classes are dropped) and
 * orient them in travel direction. Two-way ways keep their drawn order here.
 */
export function selectDirectedWays(index: OsmIndex, wayIds: readonly number[], highways: readonly string[]): WaySelection {
  const ways: DirectedWay[] = [];
  const dropped: Array<{ wayId: number; reason: string }> = [];
  const seen = new Set<number>();
  for (const id of wayIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const w = index.way(id);
    const hw = w.tags?.['highway'] ?? '';
    if (!highways.includes(hw)) {
      dropped.push({ wayId: id, reason: `highway=${hw || '(none)'}` });
      continue;
    }
    if (w.nodes.length < 2) {
      dropped.push({ wayId: id, reason: 'fewer than 2 nodes' });
      continue;
    }
    const dir = wayDirection(w);
    ways.push({ id, nodes: dir === 'backward' ? [...w.nodes].reverse() : [...w.nodes] });
  }
  return { ways, dropped };
}

function concatNodes(ways: readonly DirectedWay[]): number[] {
  const out: number[] = [];
  for (const w of ways) {
    for (const n of w.nodes) if (out.at(-1) !== n) out.push(n);
  }
  return out;
}

function endBearing(index: OsmIndex, nodes: readonly number[]): number {
  const a = index.coord(nodes[nodes.length - 2]!);
  const b = index.coord(nodes[nodes.length - 1]!);
  return initialBearingDeg(a.lat, a.lon, b.lat, b.lon);
}

function startBearing(index: OsmIndex, nodes: readonly number[]): number {
  const a = index.coord(nodes[0]!);
  const b = index.coord(nodes[1]!);
  return initialBearingDeg(a.lat, a.lon, b.lat, b.lon);
}

/**
 * Chain directed ways into fragments by shared end nodes. Where several ways continue from one
 * node, the straightest continuation is taken and a warning is recorded.
 */
export function chainDirected(
  index: OsmIndex,
  ways: readonly DirectedWay[],
): { fragments: Fragment[]; warnings: string[] } {
  const byStart = new Map<number, DirectedWay[]>();
  const endsAt = new Map<number, number>();
  for (const w of ways) {
    const s = w.nodes[0]!;
    const e = w.nodes[w.nodes.length - 1]!;
    byStart.set(s, [...(byStart.get(s) ?? []), w]);
    endsAt.set(e, (endsAt.get(e) ?? 0) + 1);
  }
  const used = new Set<number>();
  const warnings: string[] = [];
  const fragments: Fragment[] = [];
  const follow = (first: DirectedWay) => {
    const run: DirectedWay[] = [];
    let cur: DirectedWay | undefined = first;
    while (cur && !used.has(cur.id)) {
      used.add(cur.id);
      run.push(cur);
      const end = cur.nodes[cur.nodes.length - 1]!;
      const next: DirectedWay[] = (byStart.get(end) ?? []).filter((w) => !used.has(w.id));
      if (next.length > 1) {
        const inBearing = endBearing(index, cur.nodes);
        next.sort(
          (a, b) =>
            angleDiffDeg(inBearing, startBearing(index, a.nodes)) - angleDiffDeg(inBearing, startBearing(index, b.nodes)) ||
            a.id - b.id,
        );
        warnings.push(`fork after way ${cur.id}: continued on way ${next[0]!.id}, other branches ${next.slice(1).map((w) => w.id).join(', ')}`);
      }
      cur = next[0];
    }
    if (run.length > 0) fragments.push({ ways: run, nodes: concatNodes(run) });
  };
  // Heads first (no way ends where they start), then anything left (cycles, fork branches).
  const heads = ways.filter((w) => !endsAt.has(w.nodes[0]!)).sort((a, b) => a.id - b.id);
  for (const h of heads) follow(h);
  for (const w of [...ways].sort((a, b) => a.id - b.id)) if (!used.has(w.id)) follow(w);
  return { fragments, warnings };
}

export function fragmentLengthM(index: OsmIndex, f: Fragment, radiusM?: number): number {
  let len = 0;
  for (let i = 1; i < f.nodes.length; i++) {
    const a = index.coord(f.nodes[i - 1]!);
    const b = index.coord(f.nodes[i]!);
    len += haversineM(a.lat, a.lon, b.lat, b.lon, radiusM);
  }
  return len;
}

/**
 * Order fragments into one route: start with the fragment whose head is farthest from every other
 * fragment's tail (nothing leads into it), then repeatedly take the fragment whose head is nearest
 * to the current tail. Returns the gaps between consecutive fragments.
 */
export function orderFragments(
  index: OsmIndex,
  fragments: readonly Fragment[],
  radiusM?: number,
): { ordered: Fragment[]; gaps: StitchGap[] } {
  if (fragments.length === 0) return { ordered: [], gaps: [] };
  const head = (f: Fragment) => index.coord(f.nodes[0]!);
  const tail = (f: Fragment) => index.coord(f.nodes[f.nodes.length - 1]!);
  const dist = (a: LatLon, b: LatLon) => haversineM(a.lat, a.lon, b.lat, b.lon, radiusM);
  let start = 0;
  let startScore = Number.NEGATIVE_INFINITY;
  fragments.forEach((f, i) => {
    let nearest = Number.POSITIVE_INFINITY;
    fragments.forEach((g, k) => {
      if (k !== i) nearest = Math.min(nearest, dist(tail(g), head(f)));
    });
    if (nearest > startScore) {
      startScore = nearest;
      start = i;
    }
  });
  const remaining = new Set(fragments.map((_, i) => i));
  remaining.delete(start);
  const ordered: Fragment[] = [fragments[start]!];
  const gaps: StitchGap[] = [];
  while (remaining.size > 0) {
    const cur = ordered[ordered.length - 1]!;
    const t = tail(cur);
    let next = -1;
    let nextD = Number.POSITIVE_INFINITY;
    for (const k of remaining) {
      const d = dist(t, head(fragments[k]!));
      if (d < nextD) {
        nextD = d;
        next = k;
      }
    }
    const f = fragments[next]!;
    remaining.delete(next);
    const fromNodeId = cur.nodes[cur.nodes.length - 1]!;
    const toNodeId = f.nodes[0]!;
    if (fromNodeId !== toNodeId) gaps.push({ fromNodeId, toNodeId, from: t, to: head(f), lengthM: nextD });
    ordered.push(f);
  }
  return { ordered, gaps };
}

/**
 * Divided roads: keep fragments with at least half of their vertices within maxSeparationM of the
 * opposite direction's ways. Route relations sometimes include stretches beyond the road's end
 * that have no opposite carriageway alongside.
 */
export function pairedFragments(
  index: OsmIndex,
  fragments: readonly Fragment[],
  opposite: readonly Fragment[],
  maxSeparationM: number,
  radiusM?: number,
): { kept: Fragment[]; dropped: Fragment[] } {
  const kept: Fragment[] = [];
  const dropped: Fragment[] = [];
  if (opposite.length === 0) return { kept: [...fragments], dropped };
  const lines = opposite.map((f) => fragmentLine(index, f, radiusM));
  for (const f of fragments) {
    let near = 0;
    for (const id of f.nodes) {
      const p = index.coord(id);
      if (lines.some((l) => projectionsWithin(l, p.lat, p.lon, maxSeparationM, radiusM).length > 0)) near++;
    }
    (near * 2 >= f.nodes.length ? kept : dropped).push(f);
  }
  return { kept, dropped };
}

/** A fragment as a polyline ([lon, lat] coords with cumulative chainage). */
export function fragmentLine(index: OsmIndex, f: Fragment, radiusM?: number): PolylineLike {
  const coords: LonLatTuple[] = f.nodes.map((id) => {
    const n = index.node(id);
    return [n.lon, n.lat] as const;
  });
  return { coords, cumM: buildCumulative(coords, radiusM) };
}

/**
 * Two-way roads: chain ways given in any order and orientation into one sequence. The first listed
 * way keeps its drawn direction, which defines the forward carriageway. Disconnected ways are
 * attached at the nearest end, recorded as gaps.
 */
export function chainUndirected(
  index: OsmIndex,
  ways: readonly DirectedWay[],
  radiusM?: number,
): { nodes: number[]; gaps: StitchGap[]; order: number[] } {
  const first = ways[0];
  if (!first) throw new Error('no ways to chain');
  let seq: number[] = [...first.nodes];
  const order = [first.id];
  const rest = new Map(ways.slice(1).map((w) => [w.id, w]));
  const gaps: StitchGap[] = [];
  const dist = (a: number, b: number) => {
    const p = index.coord(a);
    const q = index.coord(b);
    return haversineM(p.lat, p.lon, q.lat, q.lon, radiusM);
  };
  while (rest.size > 0) {
    const s = seq[0]!;
    const e = seq[seq.length - 1]!;
    let best: { id: number; atEnd: boolean; reverse: boolean; d: number } | null = null;
    for (const w of [...rest.values()].sort((a, b) => a.id - b.id)) {
      const ws = w.nodes[0]!;
      const we = w.nodes[w.nodes.length - 1]!;
      const options = [
        { atEnd: true, reverse: false, d: dist(e, ws) },
        { atEnd: true, reverse: true, d: dist(e, we) },
        { atEnd: false, reverse: false, d: dist(we, s) },
        { atEnd: false, reverse: true, d: dist(ws, s) },
      ];
      for (const o of options) if (!best || o.d < best.d) best = { id: w.id, ...o };
    }
    if (!best) break;
    const w = rest.get(best.id)!;
    rest.delete(best.id);
    const nodes = best.reverse ? [...w.nodes].reverse() : [...w.nodes];
    if (best.atEnd) {
      if (nodes[0] !== e) gaps.push(makeGap(index, e, nodes[0]!, best.d));
      seq = concatNodes([{ id: 0, nodes: seq }, { id: w.id, nodes }]);
      order.push(w.id);
    } else {
      if (nodes[nodes.length - 1] !== s) gaps.push(makeGap(index, nodes[nodes.length - 1]!, s, best.d));
      seq = concatNodes([{ id: w.id, nodes }, { id: 0, nodes: seq }]);
      order.unshift(w.id);
    }
  }
  return { nodes: seq, gaps, order };
}

function makeGap(index: OsmIndex, fromNodeId: number, toNodeId: number, lengthM: number): StitchGap {
  return { fromNodeId, toNodeId, from: index.coord(fromNodeId), to: index.coord(toNodeId), lengthM };
}

/** Parse a maxspeed value to km/h ("100", "100 km/h", "60 mph"); null for "none", "signals", etc. */
export function parseMaxspeedKmh(value: string | undefined): number | null {
  if (!value) return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(km\/h|kmh|kph|mph)?\s*$/i.exec(value);
  if (!m) return null;
  const v = Number(m[1]);
  const MPH_TO_KMH = 1.609344; // international mile, exact
  return m[2]?.toLowerCase() === 'mph' ? v * MPH_TO_KMH : v;
}
