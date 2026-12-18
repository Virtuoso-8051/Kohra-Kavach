/**
 * Scenario builder with sensible defaults (SIM_SCENARIO_PARAMS): 3 lanes, 6 km, 20 veh/km/lane,
 * visibility 50 m, a truck in the middle lane stops at one third of the road after 20 s.
 */
import { valuesOf } from '../params/registry.js';
import type { VehicleClass } from '../protocol/ids.js';
import { parseSimConfig } from './config.js';
import type { AlertParamOverrides, SimConfig, SimVehicleSpecInput } from './config.js';
import { SIM_SCENARIO_PARAMS } from './params.js';
import type { SimParamOverrides } from './params.js';

export interface ScenarioTriggerOptions {
  readonly atS?: number;
  readonly lane?: number;
  /** Absolute position; default: SIM_SCENARIO_PARAMS.scenarioTriggerPositionFraction × road length. */
  readonly positionM?: number;
  readonly vclass?: VehicleClass;
  readonly decelMps2?: number;
  readonly equipped?: boolean;
}

export interface ScenarioOptions {
  readonly seed?: number;
  readonly lanes?: number;
  readonly roadLengthM?: number;
  readonly densityVehPerKmPerLane?: number;
  readonly visibilityM?: number;
  readonly adoption?: number;
  readonly durationS?: number;
  /** Trigger overrides, or null for no trigger (free traffic). */
  readonly trigger?: ScenarioTriggerOptions | null;
  readonly reporting?: 'equipped' | 'all';
  readonly vehicles?: SimVehicleSpecInput[];
  readonly params?: SimParamOverrides;
  readonly alertParams?: AlertParamOverrides;
}

/** Default seed of hand-built scenarios (any value works; Monte Carlo seeds come from expandGrid). */
export const DEFAULT_SCENARIO_SEED = 1;

/** Build a complete, validated SimConfig from a few overrides. */
export function buildScenario(options: ScenarioOptions = {}): SimConfig {
  const d = valuesOf(SIM_SCENARIO_PARAMS);
  const roadLengthM = options.roadLengthM ?? d.scenarioRoadLengthM;
  const trigger =
    options.trigger === null
      ? null
      : {
          atS: options.trigger?.atS ?? d.scenarioTriggerAtS,
          lane: options.trigger?.lane ?? Math.min(d.scenarioTriggerLane, (options.lanes ?? d.scenarioLanes) - 1),
          positionM: options.trigger?.positionM ?? roadLengthM * d.scenarioTriggerPositionFraction,
          vclass: options.trigger?.vclass ?? 'TRUCK',
          decelMps2: options.trigger?.decelMps2,
          equipped: options.trigger?.equipped,
        };
  return parseSimConfig({
    seed: options.seed ?? DEFAULT_SCENARIO_SEED,
    lanes: options.lanes ?? d.scenarioLanes,
    roadLengthM,
    densityVehPerKmPerLane: options.densityVehPerKmPerLane ?? d.scenarioDensityVehPerKmPerLane,
    visibilityM: options.visibilityM ?? d.scenarioVisibilityM,
    adoption: options.adoption ?? 0,
    durationS: options.durationS ?? d.scenarioDurationS,
    trigger,
    reporting: options.reporting ?? 'equipped',
    vehicles: options.vehicles,
    params: options.params,
    alertParams: options.alertParams,
  });
}
