/**
 * Corridor catalogue served by GET /v1/corridors and used by GET /v1/state to know which
 * partitions to read. Static for M0; it will be generated from data/corridors (tools/corridor)
 * once the corridor builder lands. Geometry (polylines, lengths, bbox) lives in the corridor JSON,
 * not here, so nothing below is a measured number.
 *
 * CorridorSummary / CorridorList are built from the core Corridor contract. They belong in
 * packages/core/src/protocol/api.ts so the web app can share them (proposed to the lead).
 */
import { z } from 'zod';
import { BAND_LENGTH_M, Carriageway, Corridor } from '@kk/core/protocol';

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

const OSM_ATTRIBUTION = '© OpenStreetMap contributors, ODbL';

export const CORRIDORS: readonly CorridorSummary[] = [
  {
    id: 'yamuna-exp',
    name: 'Yamuna Expressway',
    nameHi: 'यमुना एक्सप्रेसवे',
    kind: 'DIVIDED',
    bandLengthM: BAND_LENGTH_M,
    carriageways: [
      // OSM route relations "Yamuna Expressway North" (2258068) and "... South" (2258069).
      { id: 'nb', name: 'Yamuna Expressway North', towards: 'towards Greater Noida' },
      { id: 'sb', name: 'Yamuna Expressway South', towards: 'towards Agra' },
    ],
    osmRelationIds: [2258068, 2258069],
    attribution: OSM_ATTRIBUTION,
  },
];
