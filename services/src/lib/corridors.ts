/**
 * Corridor catalogue served by GET /v1/corridors, used by GET /v1/state to know which partitions to
 * read, and by the fusion, flow and fog Lambdas for geometry (band count, carriageway length, band
 * centres). Built from EVERY committed corridor file data/corridors/*.json (tools/corridor, ODbL):
 * KkFunction copies that directory next to each bundle (/var/task/corridors/), and tests read the
 * repository copy, so adding a corridor file is all it takes and the catalogue never drifts.
 *
 * Nodal zones (data/zones, tools/corridor/zone.ts) add hundreds of street corridors (ids like
 * "z1-s0042"). They are NOT in the catalogue above (no per-street fog run, tick sweep or state query):
 * KkFunction copies data/zones next to each bundle too (/var/task/zones/), and corridorById expands a
 * zone's streets lazily, once per execution environment, the first time a street id is asked for.
 * The fusion tick and GET /v1/state reach the streets that have live hazards through the active-street
 * register (lib/zone-active.ts).
 *
 * CorridorSummary / CorridorList are built from the core Corridor contract. They belong in
 * packages/core/src/protocol/api.ts so the web app can share them (proposed to the lead).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { z } from 'zod';
import { loadCorridor, loadZoneManifest, zoneStreetCorridors } from '@kk/core/geo';
import type { ZoneManifest } from '@kk/core/geo';
import { Carriageway, Corridor } from '@kk/core/protocol';

/** Directory name of the corridor files inside a Lambda bundle (infra/lib/kk-function.ts copies them). */
export const BUNDLED_CORRIDORS_DIR = 'corridors';
/** Directory name of the nodal-zone files inside a Lambda bundle. */
export const BUNDLED_ZONES_DIR = 'zones';

/** Bundle copy when deployed (next to index.mjs), else the repository's data/corridors (tests, tsx). */
export function corridorDir(): URL {
  const bundled = new URL(`./${BUNDLED_CORRIDORS_DIR}/`, import.meta.url);
  return existsSync(bundled) ? bundled : new URL('../../../data/corridors/', import.meta.url);
}

/** Bundle copy of data/zones when deployed, else the repository's data/zones (may not exist). */
export function zonesDir(): URL {
  const bundled = new URL(`./${BUNDLED_ZONES_DIR}/`, import.meta.url);
  return existsSync(bundled) ? bundled : new URL('../../../data/zones/', import.meta.url);
}

/** Every zone file (<zone>.json, streets included) in `dir`, validated; [] when the directory does not exist. */
export function loadZoneDir(dir: URL): ZoneManifest[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => loadZoneManifest(readFileSync(new URL(f, dir), 'utf8')));
}

/** Every *.json corridor in `dir`, validated, sorted by file name (throws naming a bad file). */
export function loadCorridorDir(dir: URL): Corridor[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f !== 'index.json')
    .sort();
  if (files.length === 0) throw new Error(`no corridor files in ${dir.pathname}`);
  return files.map((f) => {
    try {
      return loadCorridor(JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as unknown);
    } catch (err) {
      throw new Error(`invalid corridor file ${f}: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
}

export const CarriagewaySummary = z.object({
  id: Carriageway.shape.id,
  name: Carriageway.shape.name,
  towards: Carriageway.shape.towards,
});

export const CorridorSummary = Corridor.pick({
  id: true,
  name: true,
  nameHi: true,
  kind: true,
  bandLengthM: true,
}).extend({
  carriageways: z.array(CarriagewaySummary).min(1).max(4),
  osmRelationIds: Corridor.shape.source.shape.osmRelationIds,
  attribution: Corridor.shape.source.shape.attribution,
});
export type CorridorSummary = z.infer<typeof CorridorSummary>;

/** GET /v1/corridors response. */
export const CorridorList = z.object({ corridors: z.array(CorridorSummary) });
export type CorridorList = z.infer<typeof CorridorList>;

/** Full, validated corridor geometry (throws at cold start if a committed file is invalid). */
export const CORRIDOR_GEOMETRY: readonly Corridor[] = loadCorridorDir(corridorDir());

export const CORRIDORS: readonly CorridorSummary[] = CORRIDOR_GEOMETRY.map((c) => ({
  id: c.id,
  name: c.name,
  ...(c.nameHi ? { nameHi: c.nameHi } : {}),
  kind: c.kind,
  bandLengthM: c.bandLengthM,
  carriageways: c.carriageways.map((cw) => ({ id: cw.id, name: cw.name, towards: cw.towards })),
  osmRelationIds: c.source.osmRelationIds,
  attribution: c.source.attribution,
}));

/** Nodal zones (validated at cold start; street corridors are expanded only on first use). */
export const ZONES: readonly ZoneManifest[] = loadZoneDir(zonesDir());

const PRIMARY_BY_ID = new Map(CORRIDOR_GEOMETRY.map((c) => [c.id, c]));
/** zone street id -> zone id (from the manifests, so an unknown id never triggers a file read). */
const ZONE_OF_STREET = new Map<string, string>();
for (const z of ZONES) for (const id of z.corridorIds) if (!PRIMARY_BY_ID.has(id)) ZONE_OF_STREET.set(id, z.id);
const zoneStreets = new Map<string, Map<string, Corridor>>();

/** The street corridors of one zone, expanded from its `streets` on first use. */
export function zoneStreetGeometry(zoneId: string): ReadonlyMap<string, Corridor> {
  let streets = zoneStreets.get(zoneId);
  if (!streets) {
    const zone = ZONES.find((z) => z.id === zoneId);
    streets = new Map(zone ? zoneStreetCorridors(zone).map((c) => [c.id, c]) : []);
    zoneStreets.set(zoneId, streets);
  }
  return streets;
}

/** True for a generated street of a nodal zone (not a catalogued road). */
export function isZoneStreet(id: string): boolean {
  return ZONE_OF_STREET.has(id);
}

/** Corridor geometry by id: catalogued roads first, then nodal-zone streets (lazy). */
export function corridorById(id: string): Corridor | undefined {
  const primary = PRIMARY_BY_ID.get(id);
  if (primary) return primary;
  const zoneId = ZONE_OF_STREET.get(id);
  return zoneId ? zoneStreetGeometry(zoneId).get(id) : undefined;
}

/** Every (corridor, carriageway) pair, in catalogue order. */
export function carriagewayPairs(): Array<{ corridor: string; cw: string; lengthM: number }> {
  return CORRIDOR_GEOMETRY.flatMap((c) => c.carriageways.map((cw) => ({ corridor: c.id, cw: cw.id, lengthM: cw.lengthM })));
}
