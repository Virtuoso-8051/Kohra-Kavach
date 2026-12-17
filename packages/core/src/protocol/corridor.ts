/**
 * Corridor geometry contract: built offline from OpenStreetMap by tools/corridor, committed as JSON
 * in data/corridors, and loaded by the web app, the Lambdas and the simulator.
 */
import { z } from 'zod';
import { CarriagewayId, ChainageM, CorridorId, EpochMs, Latitude, Longitude } from './ids.js';
import { BAND_LENGTH_M } from './topics.js';

export const LonLat = z.tuple([Longitude, Latitude]);
export type LonLat = z.infer<typeof LonLat>;

export const Carriageway = z
  .object({
    id: CarriagewayId,
    name: z.string().min(1).max(80),
    /** Human direction label, e.g. "towards Agra". */
    towards: z.string().min(1).max(80),
    lengthM: z.number().positive(),
    /** Polyline in travel order. */
    coords: z.array(LonLat).min(2),
    /** Chainage at each vertex: same length as coords, starts at 0, non-decreasing. */
    cumM: z.array(z.number().min(0)).min(2),
  })
  .refine((c) => c.coords.length === c.cumM.length, { message: 'coords and cumM lengths differ' })
  .refine((c) => c.cumM[0] === 0, { message: 'cumM must start at 0' })
  .refine((c) => c.cumM.every((m, i) => i === 0 || m >= (c.cumM[i - 1] ?? 0)), {
    message: 'cumM must be non-decreasing',
  });
export type Carriageway = z.infer<typeof Carriageway>;

export const ExclusionKind = z.enum(['TOLL', 'SERVICE_AREA', 'INTERCHANGE', 'OTHER']);

/** Stretch where a stopped vehicle is normal (toll plaza, service area): no STOPPED alerts. */
export const ExclusionZone = z
  .object({
    cw: CarriagewayId,
    fromM: ChainageM,
    toM: ChainageM,
    kind: ExclusionKind,
    name: z.string().max(80).optional(),
  })
  .refine((z0) => z0.fromM <= z0.toM, { message: 'fromM must be <= toM' });
export type ExclusionZone = z.infer<typeof ExclusionZone>;

export const SpeedLimit = z.object({
  vclass: z.enum(['LIGHT', 'HEAVY']),
  limitKmh: z.number().positive().max(200),
  /** Optional seasonal window (ISO dates), e.g. a fog-season limit. */
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  note: z.string().max(160).optional(),
});

export const Corridor = z.object({
  v: z.literal(1),
  id: CorridorId,
  name: z.string().min(1).max(80),
  nameHi: z.string().max(80).optional(),
  kind: z.enum(['DIVIDED', 'TWO_WAY']),
  bandLengthM: z.literal(BAND_LENGTH_M),
  carriageways: z.array(Carriageway).min(1).max(4),
  exclusions: z.array(ExclusionZone),
  speedLimits: z.array(SpeedLimit).default([]),
  /** [minLon, minLat, maxLon, maxLat] */
  bbox: z.tuple([Longitude, Latitude, Longitude, Latitude]),
  source: z.object({
    osmRelationIds: z.array(z.number().int().positive()).default([]),
    builtMs: EpochMs,
    attribution: z.string().min(1),
  }),
});
export type Corridor = z.infer<typeof Corridor>;
