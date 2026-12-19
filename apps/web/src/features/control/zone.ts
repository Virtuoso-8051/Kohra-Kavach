/**
 * The nodal officer's zone: one area (outline + every street centreline) and the corridors inside
 * it, served at /zones/nodal-zone-1.json. The file is parsed leniently (GeoJSON Feature or bare
 * geometry, `centre` or `center`), validated with a type guard, and when it is missing or invalid
 * the zone falls back to the union of the corridors we ship (everything except the Yamuna demo
 * road), so the view always works.
 *
 * Display name: real place names never live in the repository. The deployed /config.json may carry
 * optional `zoneDisplayName` / `zoneDisplayNameHi` (written by tools/web-config from a git-ignored
 * private file); otherwise the zone file's generic name is shown.
 */
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { CorridorIndexEntry } from '../../lib/corridors';

export const ZONE_URL = '/zones/nodal-zone-1.json';
export const YAMUNA_ID = 'yamuna-exp';

export type LonLat = [number, number];
export type Bbox = [number, number, number, number];

export interface Zone {
  id: string;
  name: string;
  nameHi?: string;
  /** Outer ring of the zone boundary, [lon, lat][] (closed or open). */
  ring: LonLat[];
  corridorIds: string[];
  bbox: Bbox;
  centre: LonLat;
  /** Every street centreline as a list of [lon, lat] paths (may be empty in the fallback). */
  streets: LonLat[][];
  /** True when built from the corridor index because the zone file was missing. */
  fallback: boolean;
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isLonLat = (p: unknown): p is LonLat =>
  Array.isArray(p) &&
  p.length >= 2 &&
  isNum(p[0]) &&
  isNum(p[1]) &&
  Math.abs(p[0]) <= 180 &&
  Math.abs(p[1]) <= 90;
const isPath = (p: unknown): p is LonLat[] =>
  Array.isArray(p) && p.length >= 2 && p.every(isLonLat);

/** Unwrap a Feature to its geometry; leave anything else as is. */
function geometryOf(x: unknown): unknown {
  if (typeof x === 'object' && x !== null && (x as { type?: unknown }).type === 'Feature') {
    return (x as { geometry?: unknown }).geometry;
  }
  return x;
}

/** Outer ring from a Polygon / MultiPolygon (largest first ring) / Feature / bare ring. */
export function ringOf(raw: unknown): LonLat[] | null {
  const g = geometryOf(raw);
  if (isPath(g)) return g.map((p) => [p[0], p[1]] as LonLat);
  if (typeof g !== 'object' || g === null) return null;
  const { type, coordinates } = g as { type?: unknown; coordinates?: unknown };
  if (type === 'Polygon' && Array.isArray(coordinates) && isPath(coordinates[0])) {
    return (coordinates[0] as LonLat[]).map((p) => [p[0], p[1]] as LonLat);
  }
  if (type === 'MultiPolygon' && Array.isArray(coordinates)) {
    let best: LonLat[] | null = null;
    for (const poly of coordinates) {
      const r = Array.isArray(poly) ? poly[0] : null;
      if (isPath(r) && (!best || r.length > best.length)) best = r as LonLat[];
    }
    return best ? best.map((p) => [p[0], p[1]] as LonLat) : null;
  }
  return null;
}

/** Street paths from a FeatureCollection / Feature / (Multi)LineString / GeometryCollection / bare path list. */
export function pathsOf(raw: unknown, out: LonLat[][] = [], depth = 0): LonLat[][] {
  if (depth > 4 || raw === null || raw === undefined) return out;
  if (Array.isArray(raw)) {
    if (isPath(raw)) out.push(raw.map((p) => [p[0], p[1]] as LonLat));
    else for (const r of raw) pathsOf(r, out, depth + 1);
    return out;
  }
  if (typeof raw !== 'object') return out;
  const o = raw as {
    type?: unknown;
    features?: unknown;
    geometry?: unknown;
    geometries?: unknown;
    coordinates?: unknown;
  };
  switch (o.type) {
    case 'FeatureCollection':
      if (Array.isArray(o.features)) for (const f of o.features) pathsOf(f, out, depth + 1);
      break;
    case 'Feature':
      pathsOf(o.geometry, out, depth + 1);
      break;
    case 'GeometryCollection':
      if (Array.isArray(o.geometries)) for (const g of o.geometries) pathsOf(g, out, depth + 1);
      break;
    case 'LineString':
      if (isPath(o.coordinates))
        out.push((o.coordinates as LonLat[]).map((p) => [p[0], p[1]] as LonLat));
      break;
    case 'MultiLineString':
      if (Array.isArray(o.coordinates))
        for (const l of o.coordinates)
          if (isPath(l)) out.push((l as LonLat[]).map((p) => [p[0], p[1]] as LonLat));
      break;
    default:
      break;
  }
  return out;
}

export function bboxOfPoints(points: Iterable<LonLat>): Bbox | null {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const [x, y] of points) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

const isBbox = (b: unknown): b is Bbox =>
  Array.isArray(b) &&
  b.length === 4 &&
  b.every(isNum) &&
  (b[0] as number) < (b[2] as number) &&
  (b[1] as number) < (b[3] as number);

/**
 * Type guard + normaliser for the zone file. Returns null when the essentials (an id, a boundary
 * or bbox) are missing; everything else has a sensible default.
 */
export function parseZone(raw: unknown): Zone | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === 'string' && o.id.length > 0 ? o.id : null;
  if (!id) return null;
  const ring = ringOf(o.polygon ?? o.boundary ?? o.outline);
  const streets = pathsOf(o.streets ?? o.streetsGeoJson ?? o.geojson ?? o.lines);
  const bbox = isBbox(o.bbox) ? (o.bbox as Bbox) : bboxOfPoints(ring ?? streets.flat());
  if (!bbox) return null;
  const [w, s, e, n] = bbox;
  const c = o.centre ?? o.center;
  const centre: LonLat = isLonLat(c) ? [c[0], c[1]] : [(w + e) / 2, (s + n) / 2];
  const corridorIds = Array.isArray(o.corridorIds)
    ? o.corridorIds.filter((x): x is string => typeof x === 'string')
    : [];
  return {
    id,
    name: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : 'Nodal Zone 1',
    ...(typeof o.nameHi === 'string' && o.nameHi.trim() ? { nameHi: o.nameHi.trim() } : {}),
    ring: ring ?? [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ],
    corridorIds,
    bbox,
    centre,
    streets,
    fallback: false,
  };
}

/** Zone made from the shipped corridors (all but the Yamuna demo road) when the zone file is absent. */
export function fallbackZone(index: readonly CorridorIndexEntry[]): Zone | null {
  const entries = index.filter((c) => c.id !== YAMUNA_ID);
  if (entries.length === 0) return null;
  const bbox = bboxOfPoints(
    entries.flatMap((c) => [[c.bbox[0], c.bbox[1]] as LonLat, [c.bbox[2], c.bbox[3]] as LonLat]),
  )!;
  const [w, s, e, n] = bbox;
  return {
    id: 'nodal-zone-1',
    name: 'Nodal Zone 1',
    ring: [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ],
    corridorIds: entries.map((c) => c.id),
    bbox,
    centre: [(w + e) / 2, (s + n) / 2],
    streets: [],
    fallback: true,
  };
}

/** Point in polygon (ray casting) for "is this vehicle inside the zone". */
export function insideRing(ring: readonly LonLat[], lon: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Vehicles shown in the zone view: on a zone corridor, or inside the zone bbox (small margin). */
export function inZone(
  zone: Pick<Zone, 'corridorIds' | 'bbox'>,
  corridor: string,
  lon: number,
  lat: number,
  marginDeg = 0.003,
): boolean {
  if (zone.corridorIds.includes(corridor)) return true;
  const [w, s, e, n] = zone.bbox;
  return (
    lon >= w - marginDeg && lon <= e + marginDeg && lat >= s - marginDeg && lat <= n + marginDeg
  );
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export async function fetchZone(
  fetchImpl: FetchLike = (i, n) => fetch(i, n),
): Promise<Zone | null> {
  try {
    const res = await fetchImpl(ZONE_URL, {
      cache: 'no-cache',
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return null;
    if ((res.headers.get('content-type') ?? '').includes('text/html')) return null;
    return parseZone(JSON.parse(await res.text()));
  } catch {
    return null;
  }
}

/** Zone file, or the corridor-index fallback once the index is known. */
export function useZone(index: readonly CorridorIndexEntry[]): Zone | null {
  const [file, setFile] = useState<Zone | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void fetchZone().then((z) => alive && setFile(z));
    return () => {
      alive = false;
    };
  }, []);
  if (file) return file;
  if (file === null) return fallbackZone(index);
  return null;
}

const DisplayNames = z.object({
  zoneDisplayName: z.string().trim().min(1).max(80).optional().catch(undefined),
  zoneDisplayNameHi: z.string().trim().min(1).max(80).optional().catch(undefined),
});
export type ZoneDisplayNames = z.infer<typeof DisplayNames>;

/** Optional display names from the raw /config.json (the shared RuntimeConfig strips them). */
export function displayNamesOf(raw: unknown): ZoneDisplayNames {
  const p = DisplayNames.safeParse(raw);
  return p.success ? p.data : {};
}

let namesPromise: Promise<ZoneDisplayNames> | null = null;

export function loadZoneDisplayNames(
  fetchImpl: FetchLike = (i, n) => fetch(i, n),
): Promise<ZoneDisplayNames> {
  namesPromise ??= (async () => {
    try {
      const res = await fetchImpl('/config.json', {
        cache: 'no-cache',
        headers: { accept: 'application/json' },
      });
      if (!res.ok || (res.headers.get('content-type') ?? '').includes('text/html')) return {};
      return displayNamesOf(JSON.parse(await res.text()));
    } catch {
      return {};
    }
  })();
  return namesPromise;
}

/** Name shown for the zone: config display name, else the zone file's own (generic) name. */
export function useZoneName(zone: Zone | null): { name: string; nameHi?: string } {
  const [names, setNames] = useState<ZoneDisplayNames>({});
  useEffect(() => {
    let alive = true;
    void loadZoneDisplayNames().then((n) => alive && setNames(n));
    return () => {
      alive = false;
    };
  }, []);
  const name = names.zoneDisplayName ?? zone?.name ?? 'Nodal Zone 1';
  const nameHi = names.zoneDisplayNameHi ?? zone?.nameHi;
  return nameHi ? { name, nameHi } : { name };
}
