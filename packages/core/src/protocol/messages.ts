/**
 * MQTT message contracts. Every publisher and subscriber validates against these schemas.
 * Changing a schema is a cross-team contract change: bump PROTOCOL_VERSION or keep it backward compatible.
 */
import { z } from 'zod';
import {
  BandIndex,
  CarriagewayId,
  ChainageM,
  CorridorId,
  EpochMs,
  Latitude,
  Longitude,
  PROTOCOL_VERSION,
  Probability,
  SessionId,
  Source,
  SpeedMps,
  VehicleClass,
} from './ids.js';

const version = z.literal(PROTOCOL_VERSION);

export const HazardKind = z.enum(['HARD_BRAKE', 'STOPPED', 'SLOWDOWN', 'MANUAL_FOG', 'OPS']);
export type HazardKind = z.infer<typeof HazardKind>;

export const HazardStatus = z.enum(['CANDIDATE', 'CONFIRMED', 'GROWING', 'CLEARING', 'CLEARED']);
export type HazardStatus = z.infer<typeof HazardStatus>;

export const AlertLevel = z.enum(['NONE', 'ADVISORY', 'WARNING', 'CRITICAL']);
export type AlertLevel = z.infer<typeof AlertLevel>;

/** IMD convention: shallow 500–1000 m, moderate 200–500 m, dense 50–200 m, very dense < 50 m. */
export const FogCategory = z.enum(['CLEAR', 'SHALLOW', 'MODERATE', 'DENSE', 'VERY_DENSE']);
export type FogCategory = z.infer<typeof FogCategory>;

export const FogSource = z.enum(['METAR', 'MODEL', 'CROWD', 'OPS']);
export type FogSource = z.infer<typeof FogSource>;

export const FlowCondition = z.enum(['FREE', 'SLOW', 'JAM']);
export type FlowCondition = z.infer<typeof FlowCondition>;

export const IncidentStatus = z.enum(['OPEN', 'ACKED', 'ESCALATED', 'CLOSED']);
export type IncidentStatus = z.infer<typeof IncidentStatus>;

export const LatencyPath = z.enum(['FAST', 'CONFIRM']);
export type LatencyPath = z.infer<typeof LatencyPath>;

/** Topic: kk/v1/rep/{corridor}/{cw}/{band}. A vehicle reports a hazard it detected. Not retained. */
export const HazardReport = z.object({
  v: version,
  type: z.literal('rep'),
  eventId: z.uuid(),
  sid: SessionId,
  src: Source,
  kind: HazardKind,
  corridor: CorridorId,
  cw: CarriagewayId,
  band: BandIndex,
  chainageM: ChainageM,
  lat: Latitude,
  lon: Longitude,
  speedBeforeMps: SpeedMps,
  peakDecelMps2: z.number().min(0).max(20),
  matchConf: Probability,
  eventConf: Probability,
  fogMode: z.boolean(),
  demo: z.boolean(),
  tDetectMs: EpochMs,
  seq: z.number().int().min(0),
});
export type HazardReport = z.infer<typeof HazardReport>;

/** Topic: kk/v1/tel/{corridor}/{cw}/{band}. One vehicle's state, about 1 Hz. Not retained. */
export const Telemetry = z.object({
  v: version,
  type: z.literal('tel'),
  sid: SessionId,
  src: Source,
  corridor: CorridorId,
  cw: CarriagewayId,
  band: BandIndex,
  chainageM: ChainageM,
  lat: Latitude,
  lon: Longitude,
  speedMps: SpeedMps,
  accelMps2: z.number().min(-20).max(20),
  headingDeg: z.number().min(0).lt(360),
  matchConf: Probability,
  fogMode: z.boolean(),
  demo: z.boolean(),
  tMs: EpochMs,
});
export type Telemetry = z.infer<typeof Telemetry>;

export const TelemetryBatchVehicle = z.object({
  sid: SessionId,
  chainageM: ChainageM,
  lat: Latitude,
  lon: Longitude,
  speedMps: SpeedMps,
  accelMps2: z.number().min(-20).max(20),
  vclass: VehicleClass.optional(),
  equipped: z.boolean().optional(),
  crashed: z.boolean().optional(),
});
export type TelemetryBatchVehicle = z.infer<typeof TelemetryBatchVehicle>;

/** Topic: kk/v1/tel/{corridor}/{cw}/{band}. Many vehicles in one message (Ghost Fleet, telematics). */
export const TelemetryBatch = z.object({
  v: version,
  type: z.literal('telb'),
  src: Source,
  corridor: CorridorId,
  cw: CarriagewayId,
  band: BandIndex,
  demo: z.boolean(),
  tMs: EpochMs,
  vehicles: z.array(TelemetryBatchVehicle).min(1).max(250),
});
export type TelemetryBatch = z.infer<typeof TelemetryBatch>;

/**
 * Fused state of one hazard. Chainage increases downstream, so the tail (most upstream stopped
 * vehicle, the first thing a follower would hit) has the smaller chainage: tail <= head.
 */
export const HazardState = z
  .object({
    hazardId: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/),
    corridor: CorridorId,
    cw: CarriagewayId,
    band: BandIndex,
    status: HazardStatus,
    headChainageM: ChainageM,
    tailChainageM: ChainageM,
    /** Speed of the tail along the carriageway: <= 0 means the queue grows upstream. */
    tailSpeedMps: z.number().min(-20).max(0),
    confidence: Probability,
    vehicles: z.number().int().min(0),
    kinds: z.array(HazardKind).max(5),
    /** Position of the tail, for maps. */
    lat: Latitude,
    lon: Longitude,
    firstSeenMs: EpochMs,
    updatedMs: EpochMs,
    expiresMs: EpochMs,
    /** tDetectMs and eventId of the report that last changed this hazard (confirm-path latency). */
    lastReportTDetectMs: EpochMs,
    lastEventId: z.uuid(),
    demo: z.boolean(),
    /** Session ids of the vehicles that reported this hazard, so a phone can ignore hazards it is part of. */
    reporterSids: z.array(SessionId).max(20).optional(),
  })
  .refine((h) => h.tailChainageM <= h.headChainageM, {
    message: 'tailChainageM must be <= headChainageM',
  });
export type HazardState = z.infer<typeof HazardState>;

/**
 * Topic: kk/v1/haz/{corridor}/{cw}/{band}. RETAINED snapshot of all active hazards whose tail is in
 * this band (a retained topic keeps only its last message, so it must carry the whole band).
 * Published with MQTT 5 message expiry; an empty list clears the band.
 */
export const HazardBand = z.object({
  v: version,
  type: z.literal('hazband'),
  corridor: CorridorId,
  cw: CarriagewayId,
  band: BandIndex,
  hazards: z.array(HazardState).max(20),
  publishedMs: EpochMs,
});
export type HazardBand = z.infer<typeof HazardBand>;

/** Topic: kk/v1/flow/{corridor}/{cw}. RETAINED. Traffic state per band from the flow analyzer. */
export const FlowState = z.object({
  v: version,
  type: z.literal('flow'),
  corridor: CorridorId,
  cw: CarriagewayId,
  windowS: z.number().positive().max(600),
  tMs: EpochMs,
  bands: z
    .array(
      z.object({
        band: BandIndex,
        meanSpeedMps: SpeedMps,
        n: z.number().int().min(0),
        condition: FlowCondition,
      }),
    )
    .max(1000),
  /** LWR shockwave speed at the upstream boundary of a band, m/s (negative = moving upstream). */
  shockwaves: z
    .array(z.object({ band: BandIndex, speedMps: z.number().min(-40).max(40) }))
    .max(1000),
});
export type FlowState = z.infer<typeof FlowState>;

export const FogStation = z.object({
  icao: z.string().regex(/^[A-Z]{4}$/),
  lat: Latitude,
  lon: Longitude,
  visibilityM: z.number().min(0).max(100_000),
  tempC: z.number().min(-60).max(60),
  dewpointC: z.number().min(-80).max(60),
  windMps: z.number().min(0).max(100),
  obsMs: EpochMs,
});
export type FogStation = z.infer<typeof FogStation>;

/** Topic: kk/v1/fog/{corridor}. RETAINED. Estimated visibility per carriageway band. */
export const FogState = z.object({
  v: version,
  type: z.literal('fog'),
  corridor: CorridorId,
  tMs: EpochMs,
  bands: z
    .array(
      z.object({
        cw: CarriagewayId,
        band: BandIndex,
        visibilityM: z.number().min(0).max(100_000),
        uncertaintyM: z.number().min(0).max(100_000),
        category: FogCategory,
        confidence: Probability,
        sources: z.array(FogSource).max(4),
      }),
    )
    .max(2000),
  stations: z.array(FogStation).max(30),
});
export type FogState = z.infer<typeof FogState>;

/** Topic: kk/v1/ops/incidents. Incident lifecycle events for the Control Room. Not retained. */
export const IncidentEvent = z.object({
  v: version,
  type: z.literal('inc'),
  incidentId: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/),
  hazardId: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/),
  corridor: CorridorId,
  cw: CarriagewayId,
  status: IncidentStatus,
  chainageM: ChainageM,
  lat: Latitude,
  lon: Longitude,
  vehicles: z.number().int().min(0),
  openedMs: EpochMs,
  updatedMs: EpochMs,
  ackBy: z.string().max(64).optional(),
  reportKey: z.string().max(256).optional(),
  demo: z.boolean(),
});
export type IncidentEvent = z.infer<typeof IncidentEvent>;

/** Topic: kk/v1/lat/{sid}. One measured alert latency, routed by an IoT Rule to CloudWatch. */
export const LatencySample = z.object({
  v: version,
  type: z.literal('lat'),
  sid: SessionId,
  path: LatencyPath,
  eventId: z.uuid(),
  /** Receive time minus detect time, corrected by the clock offset. Small negatives = clock error. */
  latencyMs: z.number().min(-5_000).max(120_000),
  clockOffsetMs: z.number().min(-3_600_000).max(3_600_000),
  rttMs: z.number().min(0).max(60_000),
  demo: z.boolean(),
  tMs: EpochMs,
});
export type LatencySample = z.infer<typeof LatencySample>;

/** Any message on a Kohra Kavach topic, discriminated by `type`. */
export const KkMessage = z.discriminatedUnion('type', [
  HazardReport,
  Telemetry,
  TelemetryBatch,
  HazardBand,
  FlowState,
  FogState,
  IncidentEvent,
  LatencySample,
]);
export type KkMessage = z.infer<typeof KkMessage>;
