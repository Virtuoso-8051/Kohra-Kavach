/**
 * Corridor catalogue served by GET /v1/corridors, used by GET /v1/state to know which partitions to
 * read, and by the fusion, flow and fog Lambdas for geometry (band count, carriageway length, band
 * centres). Built from EVERY committed corridor file data/corridors/*.json (tools/corridor, ODbL):
 * KkFunction copies that directory next to each bundle (/var/task/corridors/), and tests read the
 * repository copy, so adding a corridor file is all it takes and the catalogue never drifts.
 *
 * CorridorSummary / CorridorList are built from the core Corridor contract. They belong in
 * packages/core/src/protocol/api.ts so the web app can share them (proposed to the lead).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { z } from 'zod';
import { loadCorridor } from '@kk/core/geo';
import { Carriageway, Corridor } from '@kk/core/protocol';

/** Directory name of the corridor files inside a Lambda bundle (infra/lib/kk-function.ts copies them). */
export const BUNDLED_CORRIDORS_DIR = 'corridors';

/** Bundle copy when deployed (next to index.mjs), else the repository's data/corridors (tests, tsx). */
export function corridorDir(): URL {
  const bundled = new URL(`./${BUNDLED_CORRIDORS_DIR}/`, import.meta.url);
  return existsSync(bundled) ? bundled : new URL('../../../data/corridors/', import.meta.url);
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

export function corridorById(id: string): Corridor | undefined {
  return CORRIDOR_GEOMETRY.find((c) => c.id === id);
}

/** Every (corridor, carriageway) pair, in catalogue order. */
export function carriagewayPairs(): Array<{ corridor: string; cw: string; lengthM: number }> {
  return CORRIDOR_GEOMETRY.flatMap((c) => c.carriageways.map((cw) => ({ corridor: c.id, cw: cw.id, lengthM: cw.lengthM })));
}
