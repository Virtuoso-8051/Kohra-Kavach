/**
 * Corridor builder: OSM ways -> validated Corridor JSON (carriageway polylines in travel direction,
 * chainage, exclusion zones, speed limits, bbox, attribution). Pure and deterministic: the caller
 * supplies the OSM elements and the build time. Used by tools/corridor/build.ts.
 */
import type { Corridor, ExclusionZone, LonLat } from '../protocol/corridor.js';
import { BAND_LENGTH_M } from '../protocol/topics.js';
import { loadCorridor } from './corridor.js';
import {
  OsmIndex,
  chainDirected,
  chainUndirected,
  fragmentLengthM,
  orderFragments,
  pairedFragments,
  parseMaxspeedKmh,
  selectDirectedWays,
} from './osm.js';
import type { Fragment, OsmElement, StitchGap } from './osm.js';
import { geoParams } from './params.js';
import type { GeoParams } from './params.js';
import { buildCumulative, projectToPolyline, slicePolyline } from './polyline.js';
import type { LonLatTuple } from './polyline.js';
import { douglasPeucker } from './simplify.js';
import { LocalFrame, initialBearingDeg } from './sphere.js';

export const OSM_ATTRIBUTION = '© OpenStreetMap contributors, ODbL';
/** Road classes used for carriageways by default; *_link ramps are never used. */
export const DEFAULT_HIGHWAYS: readonly string[] = ['motorway', 'trunk'];

export interface CarriagewayLabel {
  readonly id: string;
  readonly name: string;
  readonly towards: string;
}

export interface DividedBuildInput {
  readonly id: string;
  /** Defaults to the most common `name` tag of the ways. */
  readonly name?: string;
  /** Defaults to the first relation's `name:hi` tag. */
  readonly nameHi?: string;
  /** Relation documents plus any extra ways/nodes fetched to bridge gaps. */
  readonly elements: Iterable<OsmElement>;
  /** The two directional route relations (order does not matter). */
  readonly relations: readonly [number, number];
  /** Additional way ids per relation (ways that bridge gaps in the relation membership). */
  readonly extraWayIds?: Readonly<Record<number, readonly number[]>>;
  /** Label for the direction whose end lies south of its start, and for the other one. */
  readonly southbound: CarriagewayLabel;
  readonly northbound: CarriagewayLabel;
  readonly highways?: readonly string[];
  readonly builtMs: number;
  readonly params?: GeoParams;
}

export interface TwoWayBuildInput {
  readonly id: string;
  readonly name: string;
  readonly nameHi?: string;
  /** Centreline in the forward direction, [lon, lat]. */
  readonly coords: readonly LonLatTuple[];
  /** Optional OSM node tags per vertex (toll booths become exclusion zones). */
  readonly nodeTags?: ReadonlyArray<Readonly<Record<string, string>> | undefined>;
  /** Optional way tags with the length they apply to (for maxspeed). */
  readonly maxspeeds?: ReadonlyArray<{ readonly tags: Readonly<Record<string, string>>; readonly lengthM: number }>;
  readonly attribution: string;
  readonly builtMs: number;
  readonly params?: GeoParams;
}

export interface RelationAnalysis {
  readonly relationId: number;
  readonly ordered: Fragment[];
  readonly gaps: StitchGap[];
  readonly droppedWays: Array<{ wayId: number; reason: string }>;
  readonly droppedFragments: Array<{ ways: number[]; lengthM: number }>;
  readonly warnings: string[];
}

export interface CarriagewayReport {
  readonly id: string;
  readonly relationId: number | null;
  readonly lengthM: number;
  readonly rawVertices: number;
  readonly vertices: number;
  readonly waysUsed: number;
  readonly droppedWays: Array<{ wayId: number; reason: string }>;
  readonly droppedFragments: Array<{ ways: number[]; lengthM: number }>;
  readonly gaps: StitchGap[];
  readonly trimmedStartM: number;
  readonly trimmedEndM: number;
  /** Largest chainage difference between the simplified and the original line at original vertices. */
  readonly maxChainageErrorM: number;
  /** Largest distance of a dropped vertex from the simplified line. */
  readonly maxSimplifyDeviationM: number;
  readonly tollBooths: number;
}

export interface BuildReport {
  readonly corridorId: string;
  readonly carriageways: CarriagewayReport[];
  readonly exclusions: number;
  readonly warnings: string[];
}

export interface BuildResult {
  readonly corridor: Corridor;
  readonly report: BuildReport;
}

/** Raw (unsimplified) line with the OSM node id behind each vertex (null for interpolated points). */
interface RawLine {
  coords: LonLatTuple[];
  cumM: number[];
  nodeIds: Array<number | null>;
}

interface Poi {
  readonly chainageM: number;
  readonly kind: ExclusionZone['kind'];
  readonly name?: string;
}

/** Stitch both relations, drop fragments with no opposite carriageway, order the rest. Never throws on gaps. */
export function analyseDivided(input: DividedBuildInput, index = new OsmIndex(input.elements)): RelationAnalysis[] {
  const p = input.params ?? geoParams();
  const highways = input.highways ?? DEFAULT_HIGHWAYS;
  const chains = input.relations.map((rid) => {
    const ids = [...index.memberWayIds(rid), ...(input.extraWayIds?.[rid] ?? [])];
    const sel = selectDirectedWays(index, ids, highways);
    return { rid, sel, ch: chainDirected(index, sel.ways) };
  });
  return chains.map((c, i) => {
    const other = chains[1 - i]!;
    const { kept, dropped } = pairedFragments(index, c.ch.fragments, other.ch.fragments, p.pairMaxSeparationM, p.earthRadiusM);
    const { ordered, gaps } = orderFragments(index, kept, p.earthRadiusM);
    return {
      relationId: c.rid,
      ordered,
      gaps,
      droppedWays: c.sel.dropped,
      droppedFragments: dropped.map((f) => ({ ways: f.ways.map((w) => w.id), lengthM: fragmentLengthM(index, f, p.earthRadiusM) })),
      warnings: c.ch.warnings,
    };
  });
}

function rawLineFromNodes(index: OsmIndex, nodeIds: readonly number[], radiusM: number): RawLine {
  const coords: LonLatTuple[] = [];
  const ids: Array<number | null> = [];
  for (const id of nodeIds) {
    const n = index.node(id);
    const last = coords.at(-1);
    if (ids.at(-1) === id || (last && last[0] === n.lon && last[1] === n.lat)) continue;
    coords.push([n.lon, n.lat]);
    ids.push(id);
  }
  if (coords.length < 2) throw new Error('carriageway has fewer than 2 distinct vertices');
  return { coords, cumM: buildCumulative(coords, radiusM), nodeIds: ids };
}

function trimRaw(line: RawLine, fromM: number, toM: number, radiusM: number): RawLine {
  const s = slicePolyline(line, fromM, toM, radiusM);
  return { coords: s.coords, cumM: s.cumM, nodeIds: s.sourceIndex.map((k) => (k >= 0 ? (line.nodeIds[k] ?? null) : null)) };
}

function roundTo(x: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(x * f) / f;
}

interface Simplified {
  coords: LonLat[];
  cumM: number[];
  maxChainageErrorM: number;
  maxDeviationM: number;
}

/**
 * Douglas-Peucker simplification that keeps the ORIGINAL chainage at every kept vertex, so chainage
 * stays the true along-road distance. Reports the chainage and lateral error at dropped vertices.
 */
function simplifyKeepingChainage(line: RawLine, p: GeoParams): Simplified {
  const kept = douglasPeucker(line.coords, p.simplifyToleranceM, p.earthRadiusM);
  let maxChainageErrorM = 0;
  let maxDeviationM = 0;
  for (let j = 0; j + 1 < kept.length; j++) {
    const ia = kept[j]!;
    const ib = kept[j + 1]!;
    const a = line.coords[ia]!;
    const b = line.coords[ib]!;
    const frame = new LocalFrame(a[1], a[0], p.earthRadiusM);
    const B = frame.toLocal(b[1], b[0]);
    const len2 = B.x * B.x + B.y * B.y;
    const ca = line.cumM[ia]!;
    const cb = line.cumM[ib]!;
    for (let k = ia + 1; k < ib; k++) {
      const c = line.coords[k]!;
      const P = frame.toLocal(c[1], c[0]);
      const t = len2 > 0 ? Math.max(0, Math.min(1, (P.x * B.x + P.y * B.y) / len2)) : 0;
      maxChainageErrorM = Math.max(maxChainageErrorM, Math.abs(ca + t * (cb - ca) - line.cumM[k]!));
      maxDeviationM = Math.max(maxDeviationM, Math.hypot(P.x - t * B.x, P.y - t * B.y));
    }
  }
  const coords: LonLat[] = [];
  const cumM: number[] = [];
  for (const k of kept) {
    const c = line.coords[k]!;
    const rc: LonLat = [roundTo(c[0], p.coordDecimals), roundTo(c[1], p.coordDecimals)];
    const prev = coords.at(-1);
    if (prev && prev[0] === rc[0] && prev[1] === rc[1]) continue;
    coords.push(rc);
    cumM.push(roundTo(line.cumM[k]!, p.chainageDecimals));
  }
  if (coords.length < 2) throw new Error('carriageway collapsed to a single point after rounding');
  // Keep the true end chainage even if the last vertex was merged into its rounded twin.
  cumM[cumM.length - 1] = roundTo(line.cumM[line.cumM.length - 1]!, p.chainageDecimals);
  return { coords, cumM, maxChainageErrorM, maxDeviationM };
}

function poisOnLine(line: RawLine, tagsAt: (k: number) => Readonly<Record<string, string>> | undefined): Poi[] {
  const out: Poi[] = [];
  line.nodeIds.forEach((_, k) => {
    const tags = tagsAt(k);
    if (!tags) return;
    const name = tags['name'];
    const named = name ? { name } : {};
    if (tags['barrier'] === 'toll_booth') out.push({ chainageM: line.cumM[k]!, kind: 'TOLL', ...named });
    else if (tags['highway'] === 'services' || tags['highway'] === 'rest_area') {
      out.push({ chainageM: line.cumM[k]!, kind: 'SERVICE_AREA', ...named });
    }
  });
  return out;
}

/** Turn points of interest into exclusion zones of ± halfWidth, merging overlaps of the same kind. */
export function exclusionZones(
  cw: string,
  pois: ReadonlyArray<Poi>,
  lengthM: number,
  halfWidthM: number,
  decimals: number,
): ExclusionZone[] {
  const sorted = [...pois].sort((a, b) => a.kind.localeCompare(b.kind) || a.chainageM - b.chainageM);
  const out: Array<{ fromM: number; toM: number; kind: ExclusionZone['kind']; names: string[] }> = [];
  for (const poi of sorted) {
    const fromM = Math.max(0, poi.chainageM - halfWidthM);
    const toM = Math.min(lengthM, poi.chainageM + halfWidthM);
    const last = out.at(-1);
    if (last && last.kind === poi.kind && fromM <= last.toM) {
      last.toM = Math.max(last.toM, toM);
      if (poi.name && !last.names.includes(poi.name)) last.names.push(poi.name);
    } else out.push({ fromM, toM, kind: poi.kind, names: poi.name ? [poi.name] : [] });
  }
  return out
    .sort((a, b) => a.fromM - b.fromM)
    .map((z) => ({
      cw,
      fromM: roundTo(z.fromM, decimals),
      toM: roundTo(z.toM, decimals),
      kind: z.kind,
      ...(z.names.length > 0 ? { name: z.names.join(' / ').slice(0, 80) } : {}),
    }));
}

/** Corridor speed limits from OSM maxspeed tags: the length-weighted most common value per class. */
export function speedLimitsFromTags(
  items: ReadonlyArray<{ readonly tags: Readonly<Record<string, string>>; readonly lengthM: number }>,
): Corridor['speedLimits'] {
  const classes: Array<{ vclass: 'LIGHT' | 'HEAVY'; keys: string[] }> = [
    { vclass: 'LIGHT', keys: ['maxspeed'] },
    { vclass: 'HEAVY', keys: ['maxspeed:hgv', 'maxspeed:goods'] },
  ];
  const out: Corridor['speedLimits'] = [];
  const total = items.reduce((s, it) => s + it.lengthM, 0);
  for (const c of classes) {
    const byValue = new Map<number, number>();
    for (const it of items) {
      const raw = c.keys.map((k) => it.tags[k]).find((v) => v !== undefined);
      const kmh = parseMaxspeedKmh(raw);
      if (kmh === null || kmh <= 0 || kmh > 200) continue;
      byValue.set(kmh, (byValue.get(kmh) ?? 0) + it.lengthM);
    }
    const ranked = [...byValue.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const top = ranked[0];
    if (!top) continue;
    const [limitKmh, len] = top;
    const others = ranked
      .slice(1)
      .map(([v, l]) => `${v} km/h on ${(l / 1000).toFixed(1)} km`)
      .join(', ');
    const share = total > 0 ? Math.round((100 * len) / total) : 0;
    const note = `OSM ${c.keys[0]} tag on ${share}% of the length${others ? `; also ${others}` : ''}`.slice(0, 160);
    out.push({ vclass: c.vclass, limitKmh, note });
  }
  return out;
}

function bboxOf(lines: ReadonlyArray<readonly LonLatTuple[]>, decimals: number): Corridor['bbox'] {
  let minLon = Number.POSITIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  for (const line of lines) {
    for (const [lon, lat] of line) {
      minLon = Math.min(minLon, lon);
      minLat = Math.min(minLat, lat);
      maxLon = Math.max(maxLon, lon);
      maxLat = Math.max(maxLat, lat);
    }
  }
  const f = 10 ** decimals;
  return [Math.floor(minLon * f) / f, Math.floor(minLat * f) / f, Math.ceil(maxLon * f) / f, Math.ceil(maxLat * f) / f];
}

function mostCommon(values: ReadonlyArray<string | undefined>): string | undefined {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
}

/** Build a divided-road corridor (one carriageway per directional route relation). */
export function buildDividedCorridor(input: DividedBuildInput): BuildResult {
  const p = input.params ?? geoParams();
  const R = p.earthRadiusM;
  const index = new OsmIndex(input.elements);
  const analyses = analyseDivided(input, index);
  const warnings: string[] = analyses.flatMap((a) => a.warnings.map((w) => `relation ${a.relationId}: ${w}`));
  const tooLong = analyses.flatMap((a) => a.gaps.filter((g) => g.lengthM > p.stitchGapMaxChordM).map((g) => ({ a, g })));
  if (tooLong.length > 0) {
    throw new Error(
      `gaps longer than ${p.stitchGapMaxChordM} m cannot be bridged with a straight line: ` +
        tooLong
          .map(({ a, g }) => `relation ${a.relationId} node ${g.fromNodeId} -> ${g.toNodeId} (${g.lengthM.toFixed(0)} m)`)
          .join('; ') +
        '. Supply the missing ways (extraWayIds).',
    );
  }
  for (const a of analyses) {
    for (const g of a.gaps) {
      if (g.lengthM > p.stitchGapReportM) {
        warnings.push(
          `relation ${a.relationId}: bridged a ${g.lengthM.toFixed(0)} m gap with a straight line (node ${g.fromNodeId} -> ${g.toNodeId})`,
        );
      }
    }
  }
  const raws = analyses.map((a) => {
    if (a.ordered.length === 0) throw new Error(`relation ${a.relationId} has no usable ways`);
    return rawLineFromNodes(index, a.ordered.flatMap((f) => f.nodes), R);
  });

  // Direction from geometry: the line whose end lies south of its start is the southbound one.
  const south = raws.map((r) => r.coords[r.coords.length - 1]![1] < r.coords[0]![1]);
  if (south[0] === south[1]) throw new Error('both relations run in the same north/south direction; cannot label carriageways');

  // Trim each carriageway to the stretch the opposite one also covers.
  const trims = raws.map((line, i) => {
    const other = raws[1 - i]!;
    const otherEnd = other.coords[other.coords.length - 1]!;
    const otherStart = other.coords[0]!;
    const total = line.cumM[line.cumM.length - 1]!;
    let fromM = 0;
    let toM = total;
    const ps = projectToPolyline(line, otherEnd[1], otherEnd[0], R);
    if (ps.distanceM <= p.pairMaxSeparationM && ps.chainageM > p.trimToleranceM) fromM = ps.chainageM;
    const pe = projectToPolyline(line, otherStart[1], otherStart[0], R);
    if (pe.distanceM <= p.pairMaxSeparationM && total - pe.chainageM > p.trimToleranceM) toM = pe.chainageM;
    if (!(toM > fromM)) throw new Error('carriageway trimming left nothing; check the relations');
    return { fromM, toM, total };
  });
  const lines = raws.map((line, i) => {
    const t = trims[i]!;
    return t.fromM > 0 || t.toM < t.total ? trimRaw(line, t.fromM, t.toM, R) : line;
  });

  const carriageways: Corridor['carriageways'] = [];
  const exclusions: ExclusionZone[] = [];
  const reports: CarriagewayReport[] = [];
  const speedItems: Array<{ tags: Record<string, string>; lengthM: number }> = [];
  analyses.forEach((a, i) => {
    const label = south[i] ? input.southbound : input.northbound;
    const line = lines[i]!;
    const simp = simplifyKeepingChainage(line, p);
    const lengthM = simp.cumM[simp.cumM.length - 1]!;
    carriageways.push({ id: label.id, name: label.name, towards: label.towards, lengthM, coords: simp.coords, cumM: simp.cumM });
    const pois = poisOnLine(line, (k) => {
      const id = line.nodeIds[k];
      return id === null || id === undefined ? undefined : index.nodes.get(id)?.tags;
    });
    exclusions.push(...exclusionZones(label.id, pois, lengthM, p.exclusionHalfWidthM, p.chainageDecimals));
    const waysUsed = a.ordered.flatMap((f) => f.ways);
    for (const w of waysUsed) speedItems.push({ tags: index.way(w.id).tags ?? {}, lengthM: index.wayLengthM(w.id, R) });
    const t = trims[i]!;
    reports.push({
      id: label.id,
      relationId: a.relationId,
      lengthM,
      rawVertices: line.coords.length,
      vertices: simp.coords.length,
      waysUsed: waysUsed.length,
      droppedWays: a.droppedWays,
      droppedFragments: a.droppedFragments,
      gaps: a.gaps,
      trimmedStartM: t.fromM,
      trimmedEndM: t.total - t.toM,
      maxChainageErrorM: simp.maxChainageErrorM,
      maxSimplifyDeviationM: simp.maxDeviationM,
      tollBooths: pois.filter((q) => q.kind === 'TOLL').length,
    });
  });

  const wayNames = analyses.flatMap((a) => a.ordered.flatMap((f) => f.ways.map((w) => index.way(w.id).tags?.['name'])));
  const name = input.name ?? mostCommon(wayNames) ?? input.id;
  const nameHi = input.nameHi ?? index.relations.get(input.relations[0])?.tags?.['name:hi'];
  const corridor = loadCorridor(
    {
      v: 1,
      id: input.id,
      name,
      ...(nameHi ? { nameHi } : {}),
      kind: 'DIVIDED',
      bandLengthM: BAND_LENGTH_M,
      carriageways,
      exclusions,
      speedLimits: speedLimitsFromTags(speedItems),
      bbox: bboxOf(lines.map((l) => l.coords), p.coordDecimals),
      source: { osmRelationIds: [...input.relations], builtMs: input.builtMs, attribution: OSM_ATTRIBUTION },
    },
    p,
  );
  return { corridor, report: { corridorId: input.id, carriageways: reports, exclusions: exclusions.length, warnings } };
}

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'] as const;

/** Eight-point compass name for a bearing, e.g. 130° -> "south-east". */
export function compass8(bearingDeg: number): string {
  const i = Math.round((((bearingDeg % 360) + 360) % 360) / 45) % 8;
  return COMPASS[i]!;
}

/** Build a two-way road corridor: carriageway 'fwd' along the given line and 'rev' the other way. */
export function buildTwoWayCorridor(input: TwoWayBuildInput): BuildResult {
  const p = input.params ?? geoParams();
  const R = p.earthRadiusM;
  const coords: LonLatTuple[] = [];
  const tagIdx: number[] = [];
  input.coords.forEach((c, k) => {
    const last = coords.at(-1);
    if (last && last[0] === c[0] && last[1] === c[1]) return;
    coords.push(c);
    tagIdx.push(k);
  });
  if (coords.length < 2) throw new Error('two-way road needs at least 2 distinct points');
  const fwdRaw: RawLine = { coords, cumM: buildCumulative(coords, R), nodeIds: coords.map((_, k) => k) };
  const simp = simplifyKeepingChainage(fwdRaw, p);
  const lengthM = simp.cumM[simp.cumM.length - 1]!;
  const first = coords[0]!;
  const last = coords[coords.length - 1]!;
  const bearing = initialBearingDeg(first[1], first[0], last[1], last[0]);
  const fwd = {
    id: 'fwd',
    name: `${input.name} (forward)`.slice(0, 80),
    towards: `towards ${compass8(bearing)}`,
    lengthM,
    coords: simp.coords,
    cumM: simp.cumM,
  };
  const rev = {
    id: 'rev',
    name: `${input.name} (reverse)`.slice(0, 80),
    towards: `towards ${compass8(bearing + 180)}`,
    lengthM,
    coords: [...simp.coords].reverse(),
    cumM: [...simp.cumM].reverse().map((m) => roundTo(lengthM - m, p.chainageDecimals)),
  };
  const pois = poisOnLine(fwdRaw, (k) => input.nodeTags?.[tagIdx[k]!]);
  const revPois = pois.map((q) => ({ ...q, chainageM: lengthM - q.chainageM }));
  const exclusions = [
    ...exclusionZones('fwd', pois, lengthM, p.exclusionHalfWidthM, p.chainageDecimals),
    ...exclusionZones('rev', revPois, lengthM, p.exclusionHalfWidthM, p.chainageDecimals),
  ];
  const corridor = loadCorridor(
    {
      v: 1,
      id: input.id,
      name: input.name,
      ...(input.nameHi ? { nameHi: input.nameHi } : {}),
      kind: 'TWO_WAY',
      bandLengthM: BAND_LENGTH_M,
      carriageways: [fwd, rev],
      exclusions,
      speedLimits: speedLimitsFromTags(input.maxspeeds ?? []),
      bbox: bboxOf([coords], p.coordDecimals),
      source: { osmRelationIds: [], builtMs: input.builtMs, attribution: input.attribution },
    },
    p,
  );
  const report: CarriagewayReport = {
    id: 'fwd',
    relationId: null,
    lengthM,
    rawVertices: coords.length,
    vertices: simp.coords.length,
    waysUsed: 0,
    droppedWays: [],
    droppedFragments: [],
    gaps: [],
    trimmedStartM: 0,
    trimmedEndM: 0,
    maxChainageErrorM: simp.maxChainageErrorM,
    maxSimplifyDeviationM: simp.maxDeviationM,
    tollBooths: pois.filter((q) => q.kind === 'TOLL').length,
  };
  return {
    corridor,
    report: { corridorId: input.id, carriageways: [report, { ...report, id: 'rev' }], exclusions: exclusions.length, warnings: [] },
  };
}

/**
 * Two-way road from OSM ways (any order and drawing direction): chain them, then build. The first
 * listed way's drawing direction defines 'fwd'.
 */
export function buildTwoWayFromOsm(input: {
  readonly id: string;
  readonly name: string;
  readonly nameHi?: string;
  readonly elements: Iterable<OsmElement>;
  readonly wayIds: readonly number[];
  readonly builtMs: number;
  readonly params?: GeoParams;
}): BuildResult {
  const p = input.params ?? geoParams();
  const index = new OsmIndex(input.elements);
  const ways = input.wayIds.map((id) => ({ id, nodes: index.way(id).nodes }));
  const chain = chainUndirected(index, ways, p.earthRadiusM);
  const tooLong = chain.gaps.filter((g) => g.lengthM > p.stitchGapMaxChordM);
  if (tooLong.length > 0) {
    throw new Error(`ways are not connected: gap of ${tooLong.map((g) => g.lengthM.toFixed(0)).join(', ')} m`);
  }
  const nodes = chain.nodes.map((id) => index.node(id));
  const built = buildTwoWayCorridor({
    id: input.id,
    name: input.name,
    ...(input.nameHi ? { nameHi: input.nameHi } : {}),
    coords: nodes.map((n) => [n.lon, n.lat] as const),
    nodeTags: nodes.map((n) => n.tags),
    maxspeeds: input.wayIds.map((id) => ({ tags: index.way(id).tags ?? {}, lengthM: index.wayLengthM(id, p.earthRadiusM) })),
    attribution: OSM_ATTRIBUTION,
    builtMs: input.builtMs,
    params: p,
  });
  const warnings = chain.gaps
    .filter((g) => g.lengthM > p.stitchGapReportM)
    .map((g) => `bridged a ${g.lengthM.toFixed(0)} m gap with a straight line (node ${g.fromNodeId} -> ${g.toNodeId})`);
  const reports = built.report.carriageways.map((r) => ({ ...r, waysUsed: chain.order.length, gaps: chain.gaps }));
  return { corridor: built.corridor, report: { ...built.report, carriageways: reports, warnings } };
}
