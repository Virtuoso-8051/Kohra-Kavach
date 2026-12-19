/**
 * Nodal zones: an area in which EVERY drivable street is a Kohra Kavach corridor (the jurisdiction of
 * one nodal officer). Built offline by tools/corridor/zone.ts from OpenStreetMap and committed as ONE
 * file, data/zones/<zone>.json (ZoneManifest): id, names, boundary polygon, member corridor ids,
 * bbox, centre, and `streets`, a GeoJSON FeatureCollection with one LineString per street (and one per
 * carriageway of the member highways, kind 'highway', for display only: their geometry is their own
 * corridor file). The Control Room draws `streets` as it is; Drive, the Lambdas and the tests expand
 * each street into a Corridor with zoneStreetCorridors.
 *
 * A street is a corridor of its own (id like "z1-s0042"), so the topic scheme, fusion and alerts are
 * unchanged: a two-way street has carriageways 'fwd' and 'rev', a one-way street only 'fwd'. Storing
 * one centreline per street instead of two full carriageways with chainage tables keeps the file small.
 *
 * RoadGrid is a uniform-grid spatial index over carriageway segments, so "which street am I on" stays
 * cheap with hundreds of corridors (no per-fix scan of every vertex of every street).
 */
import { z } from 'zod';
import { LonLat } from '../protocol/corridor.js';
import type { Carriageway, Corridor } from '../protocol/corridor.js';
import { CarriagewayId, CorridorId, EpochMs } from '../protocol/ids.js';
import { BAND_LENGTH_M } from '../protocol/topics.js';
import { compass8 } from './build.js';
import { geoParams } from './params.js';
import type { GeoParams } from './params.js';
import { buildCumulative } from './polyline.js';
import { angleDiffDeg, initialBearingDeg } from './sphere.js';

const BBox = z.tuple([z.number(), z.number(), z.number(), z.number()]);


export const ZoneStreetProps = z.object({
  /** Corridor id of the street (or of the member highway). */
  corridor: CorridorId,
  /** Carriageway id, highways only (each carriageway is its own feature). */
  cw: CarriagewayId.optional(),
  /** 'street': generated corridor, expanded from this line. 'highway': a member corridor file, display only. */
  kind: z.enum(['street', 'highway']),
  /** One-way street: the line is drawn in travel direction and the corridor has only 'fwd'. */
  oneway: z.boolean(),
  /** OSM highway class (residential, service, trunk, ...). */
  cls: z.string().min(1).max(32),
  name: z.string().min(1).max(80),
  nameHi: z.string().max(80).optional(),
  lengthM: z.number().min(0),
});
export type ZoneStreetProps = z.infer<typeof ZoneStreetProps>;

export const ZoneStreetFeature = z.object({
  type: z.literal('Feature'),
  properties: ZoneStreetProps,
  geometry: z.object({ type: z.literal('LineString'), coordinates: z.array(LonLat).min(2) }),
});
export type ZoneStreetFeature = z.infer<typeof ZoneStreetFeature>;

/** The `streets` member of a zone file: a GeoJSON FeatureCollection with a few foreign members. */
export const ZoneStreets = z.object({
  type: z.literal('FeatureCollection'),
  attribution: z.string().min(1),
  builtMs: EpochMs,
  /** Corridor whose fog estimate stands for the whole zone (streets get no fog run of their own). */
  fogCorridor: CorridorId.optional(),
  features: z.array(ZoneStreetFeature),
});
export type ZoneStreets = z.infer<typeof ZoneStreets>;

/** data/zones/<zone>.json */
export const ZoneManifest = z.object({
  id: CorridorId,
  name: z.string().min(1).max(80),
  nameHi: z.string().max(80),
  /** Closed boundary ring [lon, lat] (first point repeated last). */
  polygon: z.array(LonLat).min(4),
  /** Every corridor of the zone: the member highways and the generated streets. */
  corridorIds: z.array(CorridorId).min(1),
  /** [minLon, minLat, maxLon, maxLat] of the polygon. */
  bbox: BBox,
  centre: LonLat,
  /** Every street centreline (and the member highways' carriageways) for display and expansion. */
  streets: ZoneStreets,
});
export type ZoneManifest = z.infer<typeof ZoneManifest>;

function round(x: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(x * f) / f;
}

function bboxOfCoords(lines: ReadonlyArray<ReadonlyArray<readonly [number, number]>>): Corridor['bbox'] {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const line of lines)
    for (const [lon, lat] of line) {
      if (lon < w) w = lon;
      if (lon > e) e = lon;
      if (lat < s) s = lat;
      if (lat > n) n = lat;
    }
  return [w, s, e, n];
}

/**
 * The Corridor of one street feature. Chainage is the length along the (already simplified)
 * centreline; a two-way street gets 'fwd' along the line and 'rev' the other way.
 */
export function streetCorridor(
  f: ZoneStreetFeature,
  source: { builtMs: number; attribution: string },
  params: GeoParams = geoParams(),
): Corridor {
  const props = f.properties;
  const coords = f.geometry.coordinates.map(([lon, lat]) => [lon, lat] as [number, number]);
  const cumM = buildCumulative(coords, params.earthRadiusM).map((m) => round(m, params.chainageDecimals));
  for (let i = 1; i < cumM.length; i++) if (cumM[i]! < cumM[i - 1]!) cumM[i] = cumM[i - 1]!;
  const lengthM = cumM[cumM.length - 1]!;
  if (!(lengthM > 0)) throw new Error(`zone street ${props.corridor} has zero length`);
  const first = coords[0]!;
  const last = coords[coords.length - 1]!;
  const bearing = initialBearingDeg(first[1], first[0], last[1], last[0]);
  const fwd: Carriageway = {
    id: 'fwd',
    name: `${props.name} (${props.oneway ? 'one-way' : 'forward'})`.slice(0, 80),
    towards: `${props.oneway ? 'one-way, ' : ''}towards ${compass8(bearing)}`,
    lengthM,
    coords,
    cumM,
  };
  const carriageways: Carriageway[] = [fwd];
  if (!props.oneway) {
    carriageways.push({
      id: 'rev',
      name: `${props.name} (reverse)`.slice(0, 80),
      towards: `towards ${compass8(bearing + 180)}`,
      lengthM,
      coords: [...coords].reverse(),
      cumM: [...cumM].reverse().map((m) => round(lengthM - m, params.chainageDecimals)),
    });
  }
  return {
    v: 1,
    id: props.corridor,
    name: props.name,
    ...(props.nameHi ? { nameHi: props.nameHi } : {}),
    kind: props.oneway ? 'DIVIDED' : 'TWO_WAY',
    bandLengthM: BAND_LENGTH_M,
    carriageways,
    exclusions: [],
    speedLimits: [],
    bbox: bboxOfCoords([coords]),
    source: { osmRelationIds: [], builtMs: source.builtMs, attribution: source.attribution },
  };
}

/** Parse and validate a zone file (object or JSON text); every listed corridor must be accounted for. */
export function loadZoneManifest(json: unknown): ZoneManifest {
  const zone = ZoneManifest.parse(typeof json === 'string' ? JSON.parse(json) : json);
  const streetIds = zone.streets.features.filter((f) => f.properties.kind === 'street').map((f) => f.properties.corridor);
  const ids = new Set(zone.corridorIds);
  if (ids.size !== zone.corridorIds.length) throw new Error(`zone ${zone.id}: duplicate corridor ids`);
  if (new Set(streetIds).size !== streetIds.length) throw new Error(`zone ${zone.id}: duplicate street ids`);
  const missing = streetIds.filter((id) => !ids.has(id));
  if (missing.length > 0) throw new Error(`zone ${zone.id}: streets not in corridorIds: ${missing.slice(0, 5).join(', ')}`);
  return zone;
}

/** Every generated street of a zone as a Corridor (member highways are separate corridor files). */
export function zoneStreetCorridors(zone: Pick<ZoneManifest, 'streets'> | ZoneStreets, params: GeoParams = geoParams()): Corridor[] {
  const doc = 'streets' in zone ? zone.streets : zone;
  const src = { builtMs: doc.builtMs, attribution: doc.attribution };
  return doc.features.filter((f) => f.properties.kind === 'street').map((f) => streetCorridor(f, src, params));
}

/** Ids of the zone's member corridors that are separate corridor files (not generated streets). */
export function zoneMemberIds(zone: ZoneManifest): string[] {
  const streets = new Set(zone.streets.features.filter((f) => f.properties.kind === 'street').map((f) => f.properties.corridor));
  return zone.corridorIds.filter((id) => !streets.has(id));
}

/** Ray-casting point-in-polygon on [lon, lat] (fine at city scale). */
export function pointInPolygon(lon: number, lat: number, ring: ReadonlyArray<readonly [number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ------------------------------------------------------------------------------------ spatial index

/** One carriageway passing near a point (best segment of that carriageway). */
export interface NearCarriageway {
  readonly corridorIndex: number;
  readonly corridor: Corridor;
  readonly cwIndex: number;
  readonly cw: string;
  readonly distanceM: number;
  /** Travel bearing of the carriageway at the closest point. */
  readonly bearingDeg: number;
  readonly chainageM: number;
}

const DEG = Math.PI / 180;

/**
 * Uniform grid (cells of `cellM` metres) over every carriageway segment of a set of corridors.
 * near() looks only at the segments registered in the cells around the query point.
 */
export class RoadGrid {
  readonly corridors: readonly Corridor[];
  private readonly cellM: number;
  private readonly mPerDegLat: number;
  private readonly mPerDegLon: number;
  private readonly lat0: number;
  private readonly lon0: number;
  /** cell key -> packed segment refs [corridorIndex, cwIndex, segIndex, ...]. */
  private readonly cells = new Map<number, number[]>();

  constructor(corridors: readonly Corridor[], cellM = 250, radiusM = geoParams().earthRadiusM) {
    this.corridors = corridors;
    this.cellM = cellM;
    let lat0 = 0;
    let lon0 = 0;
    for (const c of corridors) {
      lat0 += (c.bbox[1] + c.bbox[3]) / 2;
      lon0 += (c.bbox[0] + c.bbox[2]) / 2;
    }
    this.lat0 = corridors.length ? lat0 / corridors.length : 0;
    this.lon0 = corridors.length ? lon0 / corridors.length : 0;
    this.mPerDegLat = radiusM * DEG;
    this.mPerDegLon = this.mPerDegLat * Math.cos(this.lat0 * DEG);
    corridors.forEach((c, ci) =>
      c.carriageways.forEach((cw, wi) => {
        for (let si = 0; si + 1 < cw.coords.length; si++) this.register(ci, wi, si, cw.coords[si]!, cw.coords[si + 1]!);
      }),
    );
  }

  private key(ix: number, iy: number): number {
    return (ix + 1_000_000) * 2_000_003 + (iy + 1_000_000);
  }

  private cellOf(lon: number, lat: number): [number, number] {
    return [
      Math.floor(((lon - this.lon0) * this.mPerDegLon) / this.cellM),
      Math.floor(((lat - this.lat0) * this.mPerDegLat) / this.cellM),
    ];
  }

  private register(ci: number, wi: number, si: number, a: readonly [number, number], b: readonly [number, number]): void {
    const lenM = Math.hypot((b[0] - a[0]) * this.mPerDegLon, (b[1] - a[1]) * this.mPerDegLat);
    const steps = Math.max(1, Math.ceil(lenM / (this.cellM / 2)));
    const seen = new Set<number>();
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const [ix, iy] = this.cellOf(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]));
      const key = this.key(ix, iy);
      if (seen.has(key)) continue;
      seen.add(key);
      let list = this.cells.get(key);
      if (!list) this.cells.set(key, (list = []));
      list.push(ci, wi, si);
    }
  }

  /** Best segment per carriageway within radiusM of the point, nearest first. */
  near(lat: number, lon: number, radiusM: number): NearCarriageway[] {
    const [cx, cy] = this.cellOf(lon, lat);
    // Segments are registered at points every cellM/2 along them: search one extra cell around.
    const span = Math.ceil(radiusM / this.cellM) + 1;
    const mLon = this.mPerDegLat * Math.cos(lat * DEG);
    const mLat = this.mPerDegLat;
    const best = new Map<number, NearCarriageway>();
    const done = new Set<number>();
    for (let dx = -span; dx <= span; dx++)
      for (let dy = -span; dy <= span; dy++) {
        const list = this.cells.get(this.key(cx + dx, cy + dy));
        if (!list) continue;
        for (let k = 0; k < list.length; k += 3) {
          const ci = list[k]!;
          const wi = list[k + 1]!;
          const si = list[k + 2]!;
          const segKey = (ci * 8 + wi) * 1_000_000 + si;
          if (done.has(segKey)) continue;
          done.add(segKey);
          const corridor = this.corridors[ci]!;
          const cw = corridor.carriageways[wi]!;
          const a = cw.coords[si]!;
          const b = cw.coords[si + 1]!;
          const ax = (a[0] - lon) * mLon;
          const ay = (a[1] - lat) * mLat;
          const bx = (b[0] - lon) * mLon;
          const by = (b[1] - lat) * mLat;
          const vx = bx - ax;
          const vy = by - ay;
          const len2 = vx * vx + vy * vy;
          if (len2 < 1e-12) continue;
          const t = Math.max(0, Math.min(1, -(ax * vx + ay * vy) / len2));
          const d = Math.hypot(ax + t * vx, ay + t * vy);
          if (d > radiusM) continue;
          const cwKey = ci * 8 + wi;
          const prev = best.get(cwKey);
          if (prev && prev.distanceM <= d) continue;
          const c0 = cw.cumM[si]!;
          const c1 = cw.cumM[si + 1]!;
          best.set(cwKey, {
            corridorIndex: ci,
            corridor,
            cwIndex: wi,
            cw: cw.id,
            distanceM: d,
            bearingDeg: ((Math.atan2(vx, vy) / DEG) + 360) % 360,
            chainageM: c0 + t * (c1 - c0),
          });
        }
      }
    return [...best.values()].sort((p, q) => p.distanceM - q.distanceM || p.corridorIndex - q.corridorIndex || p.cwIndex - q.cwIndex);
  }

  /**
   * The corridor a vehicle is on: the nearest carriageway within radiusM whose travel bearing agrees
   * with the heading (within headingGateDeg) when a heading is given; without a heading, the nearest.
   * A small bearing term breaks near-ties at junctions. Null when nothing qualifies.
   */
  best(
    lat: number,
    lon: number,
    radiusM: number,
    headingDeg: number | null = null,
    headingGateDeg = 50,
  ): { corridor: Corridor; distanceM: number; score: number; cw: string } | null {
    let out: { corridor: Corridor; distanceM: number; score: number; cw: string } | null = null;
    for (const n of this.near(lat, lon, radiusM)) {
      let score = n.distanceM;
      if (headingDeg !== null) {
        const diff = angleDiffDeg(headingDeg, n.bearingDeg);
        if (diff > headingGateDeg) continue;
        score += diff * 0.2;
      }
      if (!out || score < out.score) out = { corridor: n.corridor, distanceM: n.distanceM, score, cw: n.cw };
    }
    return out;
  }
}
