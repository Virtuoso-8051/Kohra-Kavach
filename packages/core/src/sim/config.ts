/**
 * Simulation configuration: a zod schema (validated in the Web Worker, the Ghost Fleet and the
 * Monte Carlo Lambdas) plus its TypeScript types. Units are SI; x is metres along the carriageway in
 * the direction of travel (like chainage), lane 0 is the leftmost (slow) lane.
 */
import { z } from 'zod';
import type { ALERT_PARAMS } from '../alert/params.js';
import { VehicleClass } from '../protocol/ids.js';
import type { ParamValuesOf } from '../params/registry.js';
import type { SimParamOverrides } from './params.js';

/** The scripted event: one vehicle makes an emergency stop and stays there ("stalled truck in fog"). */
export const SimTrigger = z.object({
  /** Simulated time of the stop. */
  atS: z.number().min(0).max(36_000),
  lane: z.number().int().min(0).max(7),
  /** The vehicle of class `vclass` in `lane` nearest to this position at `atS` is chosen. */
  positionM: z.number().min(0).max(200_000),
  vclass: VehicleClass.default('TRUCK'),
  /** Braking of the stopping vehicle; default: its own emergency braking capability. */
  decelMps2: z.number().min(0.5).max(15).optional(),
  /** Force the trigger vehicle's Kavach status (e.g. fleet-first: the stalled truck runs Kavach). Default: its own draw. */
  equipped: z.boolean().optional(),
});
export type SimTrigger = z.output<typeof SimTrigger>;

/** Explicit vehicle placement (tests and scripted Fog Lab scenes). Unset attributes are drawn as usual. */
export const SimVehicleSpec = z.object({
  lane: z.number().int().min(0).max(7),
  /** Front bumper position. */
  xM: z.number().min(0).max(200_000),
  /** Initial speed; default: IDM equilibrium speed for the initial gap. */
  speedMps: z.number().min(0).max(80).optional(),
  vclass: VehicleClass.default('CAR'),
  /** A fixed obstacle from t = 0 (e.g. an already stalled truck). */
  stalled: z.boolean().default(false),
  equipped: z.boolean().optional(),
  complies: z.boolean().optional(),
  /** Clear-weather desired speed (the fog rule still applies). */
  desiredSpeedMps: z.number().gt(0).max(80).optional(),
  timeGapS: z.number().gt(0).max(10).optional(),
  reactionTimeS: z.number().min(0).max(10).optional(),
  maxDecelMps2: z.number().gt(0).max(15).optional(),
  accelMps2: z.number().gt(0).max(10).optional(),
  comfortDecelMps2: z.number().gt(0).max(15).optional(),
  lengthM: z.number().gt(0).max(30).optional(),
  latencyS: z.number().min(0).max(60).optional(),
});
export type SimVehicleSpec = z.output<typeof SimVehicleSpec>;
export type SimVehicleSpecInput = z.input<typeof SimVehicleSpec>;

const ParamOverrides = z.record(z.string(), z.union([z.number(), z.boolean()]));

export const SimConfig = z.object({
  /** Run seed (unsigned 32-bit). Same seed => same vehicles, drivers and trigger (common random numbers). */
  seed: z.number().int().min(0).max(0xffff_ffff),
  lanes: z.number().int().min(1).max(8),
  roadLengthM: z.number().min(100).max(200_000),
  /** Initial density; ignored when `vehicles` is given. */
  densityVehPerKmPerLane: z.number().min(0).max(150),
  visibilityM: z.number().min(5).max(20_000),
  /** Share of vehicles running Kavach (equipped sets are nested across adoption values). */
  adoption: z.number().min(0).max(1),
  durationS: z.number().min(0).max(36_000),
  trigger: SimTrigger.nullable().default(null),
  /**
   * Who reports hazards: 'equipped' (default, honest) = only Kavach phones detect and report stops,
   * crashes and hard braking; 'all' = every vehicle reports (an upper bound, e.g. a future connected fleet).
   * Only equipped vehicles receive alerts in both modes.
   */
  reporting: z.enum(['equipped', 'all']).default('equipped'),
  vehicles: z.array(SimVehicleSpec).max(10_000).optional(),
  /** Overrides of SIM_PARAMS (validated against their ranges). */
  params: ParamOverrides.optional(),
  /** Overrides of ALERT_PARAMS used by the simulated app (safe speed, advisory range). */
  alertParams: ParamOverrides.optional(),
});

export type AlertParamOverrides = Partial<ParamValuesOf<typeof ALERT_PARAMS>>;

type WithTypedOverrides<T> = Omit<T, 'params' | 'alertParams'> & {
  params?: SimParamOverrides | undefined;
  alertParams?: AlertParamOverrides | undefined;
};

/** A fully resolved configuration (defaults applied). */
export type SimConfig = WithTypedOverrides<z.output<typeof SimConfig>>;
/** What callers may pass (defaults optional). */
export type SimConfigInput = WithTypedOverrides<z.input<typeof SimConfig>>;

/** Validate a configuration and apply defaults. Throws a ZodError on invalid input. */
export function parseSimConfig(input: SimConfigInput): SimConfig {
  return SimConfig.parse(input) as SimConfig;
}
