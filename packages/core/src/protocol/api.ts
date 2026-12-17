/**
 * HTTP API (API Gateway, /v1) request/response contracts and the web app's runtime config.
 * Nothing environment-specific is hard-coded in the app: endpoints arrive via /config.json,
 * generated from CloudFormation outputs after each deploy.
 */
import { z } from 'zod';
import { CarriagewayId, ChainageM, CorridorId, EpochMs, Probability } from './ids.js';
import { FlowState, FogState, HazardBand, IncidentEvent } from './messages.js';

/** /config.json served next to the web app. */
export const RuntimeConfig = z.object({
  stage: z.string().min(1).max(32),
  region: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/),
  /** AWS IoT Core ATS data endpoint host, e.g. xxxx-ats.iot.ap-south-1.amazonaws.com */
  iotEndpoint: z.string().min(10).max(255),
  identityPoolId: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d:[0-9a-f-]{36}$/),
  apiBaseUrl: z.url(),
  /** Amazon Location Maps style descriptor URL (Standard, light), including the referrer-restricted API key. */
  mapStyleUrl: z.url(),
  /** Amazon Location satellite imagery style with roads and labels (Hybrid), same key. */
  satelliteStyleUrl: z.url().optional(),
  /** Optional operator sign-in (Cognito User Pool). */
  userPoolId: z.string().optional(),
  userPoolClientId: z.string().optional(),
  buildId: z.string().max(64).optional(),
});
export type RuntimeConfig = z.infer<typeof RuntimeConfig>;

export const TimeResponse = z.object({ serverMs: EpochMs });
export type TimeResponse = z.infer<typeof TimeResponse>;

/** GET /v1/state: current retained state, for clients that subscribe with wildcards. */
export const StateSnapshot = z.object({
  tMs: EpochMs,
  hazardBands: z.array(HazardBand),
  flows: z.array(FlowState),
  fog: z.array(FogState),
});
export type StateSnapshot = z.infer<typeof StateSnapshot>;

export const IncidentList = z.object({ incidents: z.array(IncidentEvent) });
export type IncidentList = z.infer<typeof IncidentList>;

export const AckRequest = z.object({ note: z.string().max(280).optional() });
export type AckRequest = z.infer<typeof AckRequest>;

/** POST /v1/ops/hazards: operator-injected hazard (e.g. seen on CCTV). */
export const ManualHazardRequest = z.object({
  corridor: CorridorId,
  cw: CarriagewayId,
  chainageM: ChainageM,
  note: z.string().max(280).optional(),
  demo: z.boolean().default(false),
});
export type ManualHazardRequest = z.infer<typeof ManualHazardRequest>;

/** POST /v1/telematics: fleet GPS trackers (AIS-140 style) pushing positions. */
export const TelematicsPoint = z.object({
  deviceId: z.string().regex(/^[A-Za-z0-9_-]{4,64}$/),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  speedKmh: z.number().min(0).max(250),
  headingDeg: z.number().min(0).lt(360),
  tMs: EpochMs,
  vclass: z.enum(['CAR', 'TRUCK', 'BUS', 'TWO_WHEELER']).optional(),
});
export const TelematicsRequest = z.object({ points: z.array(TelematicsPoint).min(1).max(500) });
export type TelematicsRequest = z.infer<typeof TelematicsRequest>;

/** POST /v1/scenarios: start a Ghost Fleet run (simulated vehicles through the real backend). */
export const ScenarioRequest = z.object({
  corridor: CorridorId,
  cw: CarriagewayId,
  vehicles: z.number().int().min(10).max(600),
  durationS: z.number().int().min(30).max(840),
  visibilityM: z.number().min(10).max(5000),
  adoption: Probability,
  /** Chainage where the scripted stop happens, and when (seconds after start). */
  triggerChainageM: ChainageM,
  triggerAtS: z.number().min(5).max(600),
  seed: z.number().int().min(0).max(2 ** 31 - 1),
});
export type ScenarioRequest = z.infer<typeof ScenarioRequest>;

/** POST /v1/montecarlo: start a batch of simulations (Step Functions Distributed Map). */
export const MonteCarloRequest = z.object({
  adoption: z.array(Probability).min(1).max(12),
  visibilityM: z.array(z.number().min(10).max(5000)).min(1).max(8),
  densityVehPerKmPerLane: z.array(z.number().min(2).max(80)).min(1).max(6),
  seedsPerConfig: z.number().int().min(10).max(1000),
  lanes: z.number().int().min(1).max(4).default(3),
  roadLengthM: z.number().min(1000).max(20_000).default(6000),
});
export type MonteCarloRequest = z.infer<typeof MonteCarloRequest>;

export const RunKind = z.enum(['SCENARIO', 'MONTE_CARLO']);
export const RunStatusValue = z.enum(['RUNNING', 'SUCCEEDED', 'FAILED']);

/** GET /v1/runs/{id} */
export const RunStatus = z.object({
  runId: z.string().regex(/^[A-Za-z0-9_-]{6,80}$/),
  kind: RunKind,
  status: RunStatusValue,
  startedMs: EpochMs,
  finishedMs: EpochMs.optional(),
  progress: Probability.optional(),
  /** Public URL or S3 key of the JSON result, when finished. */
  resultUrl: z.string().max(1024).optional(),
  error: z.string().max(1024).optional(),
});
export type RunStatus = z.infer<typeof RunStatus>;

/** Uniform error body for every non-2xx response. */
export const ApiError = z.object({
  error: z.string().max(64),
  message: z.string().max(1024),
  requestId: z.string().max(128).optional(),
});
export type ApiError = z.infer<typeof ApiError>;
