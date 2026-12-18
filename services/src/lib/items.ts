/**
 * Item formats of the state tables read by GET /v1/state and written by the fusion, flow and fog
 * Lambdas. Built from the shared protocol schemas in @kk/core, so a stored item is always one
 * step away from a valid message. Unknown attributes (fusion internals such as logOdds, members,
 * version) are allowed and ignored here.
 */
import { z } from 'zod';
import { BandIndex, CarriagewayId, CorridorId, EpochMs, FlowState, FogState, HazardState } from '@kk/core/protocol';
import { FOG_STATIONS_SORT_KEY, carriagewayKey, fogBandSortKey } from './keys.js';

/** DynamoDB TTL attribute: epoch seconds. */
const ExpiresAt = z.number().int().positive();

/** Hazards table: the fused HazardState as last published, plus the TTL. */
export const HazardItem = z
  .object({
    pk: z.string(),
    sk: z.string(),
    state: HazardState,
    expiresAt: ExpiresAt,
  })
  .refine((i) => i.pk === carriagewayKey(i.state.corridor, i.state.cw) && i.sk === i.state.hazardId, {
    message: 'key does not match the hazard state',
  });
export type HazardItem = z.infer<typeof HazardItem>;

/** Flow table: one item per band of a carriageway (the FlowState band entry plus context). */
export const FlowItem = FlowState.shape.bands.element
  .extend({
    pk: z.string(),
    sk: BandIndex,
    corridor: CorridorId,
    cw: CarriagewayId,
    windowS: FlowState.shape.windowS,
    tMs: EpochMs,
    /** LWR shockwave speed at the band's upstream boundary, when the analyzer computed one. */
    shockwaveSpeedMps: FlowState.shape.shockwaves.element.shape.speedMps.optional(),
    expiresAt: ExpiresAt,
  })
  .refine((i) => i.pk === carriagewayKey(i.corridor, i.cw) && i.sk === i.band, {
    message: 'key does not match corridor/cw/band',
  });
export type FlowItem = z.infer<typeof FlowItem>;

/** Fog table: one item per carriageway band (the FogState band entry plus context). */
export const FogBandItem = FogState.shape.bands.element
  .extend({
    pk: CorridorId,
    sk: z.string(),
    corridor: CorridorId,
    tMs: EpochMs,
    expiresAt: ExpiresAt,
  })
  .refine((i) => i.pk === i.corridor && i.sk === fogBandSortKey(i.cw, i.band), {
    message: 'key does not match corridor/cw/band',
  });
export type FogBandItem = z.infer<typeof FogBandItem>;

/** Fog table: the METAR stations used for a corridor's latest estimate. */
export const FogStationsItem = z
  .object({
    pk: CorridorId,
    sk: z.literal(FOG_STATIONS_SORT_KEY),
    corridor: CorridorId,
    stations: FogState.shape.stations,
    tMs: EpochMs,
    expiresAt: ExpiresAt,
  })
  .refine((i) => i.pk === i.corridor, { message: 'key does not match corridor' });
export type FogStationsItem = z.infer<typeof FogStationsItem>;
