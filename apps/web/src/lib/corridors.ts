/**
 * Corridors in the app. The build copies data/corridors/*.json to /corridors/ (network-first in the
 * service worker) together with a small index for the road chooser, and data/zones/*.json to
 * /zones/. Every corridor file is validated with loadCorridor from @kk/core/geo before use; nothing
 * about a road is hard-coded here.
 *
 * Nodal zones: every street of an area is a corridor of its own (ids like "z1-s0042"). A zone is ONE
 * file (/zones/<zone>.json, every street centreline), loaded with one request and expanded into
 * corridors on the phone (zoneStreetCorridors); its member highways stay separate corridor files.
 * Road choices: 'auto' (every mapped road, followed during the journey), a zone id (every street
 * of the zone, followed), or one corridor id.
 */
import { haversineM, loadCorridor, loadZoneManifest, zoneStreetCorridors } from '@kk/core/geo';
import type { ZoneManifest } from '@kk/core/geo';
import type { Corridor } from '@kk/core/protocol';
import { z } from 'zod';
import { distanceToCorridorM, gridOf } from '../live/corridorAuto';

export const CorridorIndexEntry = z.object({
  id: z.string(),
  name: z.string(),
  nameHi: z.string().optional(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  carriageways: z.array(z.object({ id: z.string(), towards: z.string(), lengthM: z.number() })),
});
export type CorridorIndexEntry = z.infer<typeof CorridorIndexEntry>;

/** A nodal zone in the index (the build reads it from the zone file). */
export const ZoneIndexEntry = z.object({
  id: z.string(),
  name: z.string(),
  nameHi: z.string().optional(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  centre: z.tuple([z.number(), z.number()]),
  /** Member corridors that are their own corridor files (e.g. the boundary highways). */
  members: z.array(z.string()),
  /** Number of generated street corridors in the zone file. */
  streets: z.number(),
});
export type ZoneIndexEntry = z.infer<typeof ZoneIndexEntry>;

const CorridorIndex = z.object({
  v: z.literal(1),
  corridors: z.array(CorridorIndexEntry),
  zones: z.array(ZoneIndexEntry).default([]),
});
type CorridorIndexDoc = z.infer<typeof CorridorIndex>;

/** Corridor used for the field test when nothing better is known (Test Highway B, a divided highway). */
export const DEFAULT_CORRIDOR_ID = 'test-highway-b';
/** Auto-select picks the nearest corridor only if the first fix is within this distance of its box. */
export const AUTO_SELECT_MAX_M = 25_000;
/** A start fix this close to a carriageway line decides the corridor (overlapping boxes cannot). */
export const START_ON_ROAD_M = 100;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
const defaultFetch: FetchLike = (input, init) => fetch(input, init);

let indexPromise: Promise<CorridorIndexDoc> | null = null;
const corridorPromises = new Map<string, Promise<Corridor>>();

function loadIndexDoc(fetchImpl: FetchLike): Promise<CorridorIndexDoc> {
  indexPromise ??= (async () => {
    const res = await fetchImpl('/corridors/index.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`Corridor index: HTTP ${res.status}`);
    return CorridorIndex.parse(await res.json());
  })().catch((err: unknown) => {
    indexPromise = null;
    throw err;
  });
  return indexPromise;
}

/** The mapped roads that are corridor files (zone streets are not listed one by one). */
export function loadCorridorIndex(
  fetchImpl: FetchLike = defaultFetch,
): Promise<CorridorIndexEntry[]> {
  return loadIndexDoc(fetchImpl).then((d) => d.corridors);
}

/** The nodal zones (empty when the build has none). */
export function loadZoneIndex(fetchImpl: FetchLike = defaultFetch): Promise<ZoneIndexEntry[]> {
  return loadIndexDoc(fetchImpl).then((d) => d.zones);
}

/** Fetch and validate one corridor (cached per id; a failure is retried on the next call). */
export function fetchCorridor(id: string, fetchImpl: FetchLike = defaultFetch): Promise<Corridor> {
  let p = corridorPromises.get(id);
  if (!p) {
    p = (async () => {
      if (!/^[a-z0-9-]{1,32}$/.test(id)) throw new Error(`Invalid corridor id "${id}"`);
      // A zone street is not a file of its own: it comes with its zone.
      const street = await zoneStreetById(id, fetchImpl);
      if (street) return street;
      const res = await fetchImpl(`/corridors/${id}.json`, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`Corridor ${id}: HTTP ${res.status}`);
      return loadCorridor(await res.json());
    })();
    p.catch(() => corridorPromises.delete(id));
    corridorPromises.set(id, p);
  }
  return p;
}

// ------------------------------------------------------------------------------------ nodal zones

/** A loaded zone: the file plus its streets expanded into corridors. */
export interface LoadedZone {
  readonly manifest: ZoneManifest;
  readonly streets: readonly Corridor[];
  readonly streetIds: ReadonlySet<string>;
  /** Corridor whose fog estimate the zone's streets use. */
  readonly fogCorridor: string | null;
}

const zonePromises = new Map<string, Promise<LoadedZone>>();
const loadedZones = new Map<string, LoadedZone>();

/** Fetch one zone file (one request for every street of the zone), cached per id. */
export function fetchZone(id: string, fetchImpl: FetchLike = defaultFetch): Promise<LoadedZone> {
  let p = zonePromises.get(id);
  if (!p) {
    p = (async () => {
      if (!/^[a-z0-9-]{1,32}$/.test(id)) throw new Error(`Invalid zone id "${id}"`);
      const res = await fetchImpl(`/zones/${id}.json`, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`Zone ${id}: HTTP ${res.status}`);
      return registerZone(loadZoneManifest(await res.json()));
    })();
    p.catch(() => zonePromises.delete(id));
    zonePromises.set(id, p);
  }
  return p;
}

/** Add an already parsed zone (tests, or a zone bundled some other way). */
export function registerZone(manifest: ZoneManifest): LoadedZone {
  const streets = zoneStreetCorridors(manifest);
  const zone: LoadedZone = {
    manifest,
    streets,
    streetIds: new Set(streets.map((c) => c.id)),
    fogCorridor: manifest.streets.fogCorridor ?? null,
  };
  loadedZones.set(manifest.id, zone);
  zonePromises.set(manifest.id, Promise.resolve(zone));
  for (const c of streets) corridorPromises.set(c.id, Promise.resolve(c));
  return zone;
}

/** The zone a corridor belongs to (street or member highway), among the zones loaded so far. */
export function zoneOfCorridor(corridorId: string): LoadedZone | null {
  for (const z of loadedZones.values())
    if (z.streetIds.has(corridorId) || z.manifest.corridorIds.includes(corridorId)) return z;
  return null;
}

/** Fog source for a corridor: a zone street uses its zone's fog corridor; anything else itself. */
export function fogCorridorOf(corridorId: string): string {
  for (const z of loadedZones.values())
    if (z.streetIds.has(corridorId) && z.fogCorridor) return z.fogCorridor;
  return corridorId;
}

async function zoneStreetById(id: string, fetchImpl: FetchLike): Promise<Corridor | null> {
  for (const z of loadedZones.values()) {
    const c = z.streets.find((s) => s.id === id);
    if (c) return c;
  }
  const doc = await loadIndexDoc(fetchImpl).catch(() => null);
  // A corridor file (or no index at all): never download a zone for it.
  if (!doc || doc.corridors.some((e) => e.id === id)) return null;
  for (const entry of doc.zones) {
    if (entry.members.includes(id) || loadedZones.has(entry.id)) continue;
    const z = await fetchZone(entry.id, fetchImpl).catch(() => null);
    const c = z?.streets.find((s) => s.id === id);
    if (c) return c;
  }
  return null;
}

/** Every corridor of a zone: its member highways (corridor files) and its streets. */
export async function zoneCorridors(id: string, fetchImpl: FetchLike = defaultFetch): Promise<Corridor[]> {
  const z = await fetchZone(id, fetchImpl);
  const members = zoneMemberIdsOf(z.manifest);
  const loaded = await Promise.all(members.map((m) => fetchCorridor(m, fetchImpl).catch(() => null)));
  return [...loaded.filter((c): c is Corridor => c !== null), ...z.streets];
}

function zoneMemberIdsOf(m: ZoneManifest): string[] {
  const streets = new Set(m.streets.features.filter((f) => f.properties.kind === 'street').map((f) => f.properties.corridor));
  return m.corridorIds.filter((id) => !streets.has(id));
}

/**
 * The corridors a road choice covers: 'auto' = every mapped road (corridor files and every zone
 * street), a zone id = that zone, else the one corridor. Corridors that fail to load are skipped.
 */
export async function roadCandidates(choice: string, fetchImpl: FetchLike = defaultFetch): Promise<Corridor[]> {
  const doc = await loadIndexDoc(fetchImpl).catch(() => null);
  const zones = doc?.zones ?? [];
  if (zones.some((z) => z.id === choice)) return zoneCorridors(choice, fetchImpl);
  if (choice !== 'auto') {
    const one = await fetchCorridor(choice, fetchImpl).catch(() => null);
    return one ? [one] : [];
  }
  const files = await Promise.all((doc?.corridors ?? []).map((e) => fetchCorridor(e.id, fetchImpl).catch(() => null)));
  const streets = await Promise.all(zones.map((z) => fetchZone(z.id, fetchImpl).then((l) => l.streets).catch(() => [])));
  return [...files.filter((c): c is Corridor => c !== null), ...streets.flat()];
}

/** True when the choice is a zone id (the session follows the vehicle from street to street). */
export function isZoneChoice(choice: string, zones: readonly ZoneIndexEntry[]): boolean {
  return zones.some((z) => z.id === choice);
}

/**
 * The corridor to start on: the road under the start fix (within START_ON_ROAD_M, heading-aware
 * through RoadGrid) among the choice's candidates; else, for 'auto', the nearest box as before; for a
 * zone, its first member highway; for a fixed corridor, that corridor.
 */
export async function startCorridorId(
  choice: string,
  fix: { lat: number; lon: number; headingDeg?: number | null; speedMps?: number | null } | null,
  fetchImpl: FetchLike = defaultFetch,
): Promise<string> {
  const doc = await loadIndexDoc(fetchImpl).catch(() => null);
  const entries = doc?.corridors ?? [];
  const zone = doc?.zones.find((z) => z.id === choice);
  if (!zone && choice !== 'auto') return resolveCorridorId(choice, entries, fix);
  if (fix) {
    const cands = await roadCandidates(choice, fetchImpl);
    const heading = fix.headingDeg !== null && fix.headingDeg !== undefined && Number.isFinite(fix.headingDeg) && (fix.speedMps ?? 0) >= 2 ? fix.headingDeg : null;
    const best = gridOf(cands).best(fix.lat, fix.lon, START_ON_ROAD_M, heading) ?? gridOf(cands).best(fix.lat, fix.lon, START_ON_ROAD_M);
    if (best) return best.corridor.id;
  }
  if (zone) return zone.members.includes(DEFAULT_CORRIDOR_ID) ? DEFAULT_CORRIDOR_ID : (zone.members[0] ?? DEFAULT_CORRIDOR_ID);
  return resolveCorridorId('auto', entries, fix);
}


/** Distance (m) from a point to a [minLon, minLat, maxLon, maxLat] box; 0 inside. */
export function distanceToBboxM(
  lat: number,
  lon: number,
  bbox: readonly [number, number, number, number],
): number {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  const cLat = Math.min(maxLat, Math.max(minLat, lat));
  const cLon = Math.min(maxLon, Math.max(minLon, lon));
  if (cLat === lat && cLon === lon) return 0;
  return haversineM(lat, lon, cLat, cLon);
}

/** Nearest corridor to a fix within `maxM` of its bounding box, else null. */
export function nearestCorridor(
  entries: readonly CorridorIndexEntry[],
  lat: number,
  lon: number,
  maxM: number = AUTO_SELECT_MAX_M,
): { entry: CorridorIndexEntry; distanceM: number } | null {
  let best: { entry: CorridorIndexEntry; distanceM: number } | null = null;
  for (const entry of entries) {
    const d = distanceToBboxM(lat, lon, entry.bbox);
    if (d <= maxM && (!best || d < best.distanceM)) best = { entry, distanceM: d };
  }
  return best;
}

/**
 * Start-of-journey corridor by true distance to the carriageway lines (bounding boxes of nearby
 * corridors overlap, so a box tie says nothing). Corridors within `maxM` of the fix are loaded and
 * the closest line within START_ON_ROAD_M wins; otherwise the nearest-box answer of `nearestCorridor`
 * is returned (as before). A corridor that fails to load is skipped.
 */
export async function nearestCorridorByRoad(
  entries: readonly CorridorIndexEntry[],
  lat: number,
  lon: number,
  load: (id: string) => Promise<Corridor> = fetchCorridor,
  maxM: number = AUTO_SELECT_MAX_M,
): Promise<{ entry: CorridorIndexEntry; distanceM: number } | null> {
  const candidates = entries.filter((e) => distanceToBboxM(lat, lon, e.bbox) <= maxM);
  const loaded = await Promise.all(
    candidates.map(async (entry) => {
      try {
        return { entry, distanceM: distanceToCorridorM(await load(entry.id), lat, lon) };
      } catch {
        return null;
      }
    }),
  );
  let best: { entry: CorridorIndexEntry; distanceM: number } | null = null;
  for (const c of loaded)
    if (c && c.distanceM <= START_ON_ROAD_M && (!best || c.distanceM < best.distanceM)) best = c;
  return best ?? nearestCorridor(entries, lat, lon, maxM);
}

/** `resolveCorridorId` with the road-distance choice for Automatic (used when a journey starts). */
export async function resolveStartCorridorId(
  choice: string,
  entries: readonly CorridorIndexEntry[],
  fix: { lat: number; lon: number } | null,
  load: (id: string) => Promise<Corridor> = fetchCorridor,
): Promise<string> {
  if (choice === 'auto' && fix) {
    const near = await nearestCorridorByRoad(entries, fix.lat, fix.lon, load);
    if (near) return near.entry.id;
  }
  return resolveCorridorId(choice, entries, fix);
}

/** Corridor to use: the explicit choice, else the nearest to the fix, else the field-test default. */
export function resolveCorridorId(
  choice: string,
  entries: readonly CorridorIndexEntry[],
  fix: { lat: number; lon: number } | null,
): string {
  if (choice !== 'auto' && entries.some((e) => e.id === choice)) return choice;
  if (fix) {
    const near = nearestCorridor(entries, fix.lat, fix.lon);
    if (near) return near.entry.id;
  }
  return entries.some((e) => e.id === DEFAULT_CORRIDOR_ID)
    ? DEFAULT_CORRIDOR_ID
    : (entries[0]?.id ?? DEFAULT_CORRIDOR_ID);
}
