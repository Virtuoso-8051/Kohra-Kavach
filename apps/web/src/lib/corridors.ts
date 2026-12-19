/**
 * Corridors in the app. The build copies data/corridors/*.json to /corridors/ (precached by the
 * service worker) together with a small index for the picker. Every corridor file is validated
 * with loadCorridor from @kk/core/geo before use; nothing about a road is hard-coded here.
 */
import { haversineM, loadCorridor } from '@kk/core/geo';
import type { Corridor } from '@kk/core/protocol';
import { z } from 'zod';
import { distanceToCorridorM } from '../live/corridorAuto';

export const CorridorIndexEntry = z.object({
  id: z.string(),
  name: z.string(),
  nameHi: z.string().optional(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  carriageways: z.array(z.object({ id: z.string(), towards: z.string(), lengthM: z.number() })),
});
export type CorridorIndexEntry = z.infer<typeof CorridorIndexEntry>;

const CorridorIndex = z.object({ v: z.literal(1), corridors: z.array(CorridorIndexEntry) });

/** Corridor used for the field test when nothing better is known (City, Highway A). */
export const DEFAULT_CORRIDOR_ID = 'test-highway-b';
/** Auto-select picks the nearest corridor only if the first fix is within this distance of its box. */
export const AUTO_SELECT_MAX_M = 25_000;
/** A start fix this close to a carriageway line decides the corridor (overlapping boxes cannot). */
export const START_ON_ROAD_M = 100;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
const defaultFetch: FetchLike = (input, init) => fetch(input, init);

let indexPromise: Promise<CorridorIndexEntry[]> | null = null;
const corridorPromises = new Map<string, Promise<Corridor>>();

export function loadCorridorIndex(
  fetchImpl: FetchLike = defaultFetch,
): Promise<CorridorIndexEntry[]> {
  indexPromise ??= (async () => {
    const res = await fetchImpl('/corridors/index.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`Corridor index: HTTP ${res.status}`);
    return CorridorIndex.parse(await res.json()).corridors;
  })().catch((err: unknown) => {
    indexPromise = null;
    throw err;
  });
  return indexPromise;
}

/** Fetch and validate one corridor (cached per id; a failure is retried on the next call). */
export function fetchCorridor(id: string, fetchImpl: FetchLike = defaultFetch): Promise<Corridor> {
  let p = corridorPromises.get(id);
  if (!p) {
    p = (async () => {
      if (!/^[a-z0-9-]{1,32}$/.test(id)) throw new Error(`Invalid corridor id "${id}"`);
      const res = await fetchImpl(`/corridors/${id}.json`, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`Corridor ${id}: HTTP ${res.status}`);
      return loadCorridor(await res.json());
    })();
    p.catch(() => corridorPromises.delete(id));
    corridorPromises.set(id, p);
  }
  return p;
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
