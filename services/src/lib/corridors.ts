/**
 * Corridor catalogue served by GET /v1/corridors, used by GET /v1/state to know which partitions to
 * read, and by the fusion, flow and fog Lambdas for geometry (band count, carriageway length, band
 * centres). Built from the committed corridor JSON in data/corridors (tools/corridor, ODbL), which
 * esbuild bundles into each function, so the catalogue can never drift from the geometry.
 *
 * CorridorSummary / CorridorList are built from the core Corridor contract. They belong in
 * packages/core/src/protocol/api.ts so the web app can share them (proposed to the lead).
 */
import { z } from 'zod';
import { loadCorridor } from '@kk/core/geo';
import { Carriageway, Corridor } from '@kk/core/protocol';
import testHighwayB from '../../../data/corridors/test-highway-b.json' with { type: 'json' };
import yamunaExp from '../../../data/corridors/yamuna-exp.json' with { type: 'json' };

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
export const CORRIDOR_GEOMETRY: readonly Corridor[] = [yamunaExp, testHighwayB].map((json) => loadCorridor(json));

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
