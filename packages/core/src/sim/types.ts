/**
 * Output types of the simulator: static vehicle info, live snapshots, compact frames for replay,
 * collision and hazard events, and the run metrics.
 */
import type { VehicleClass } from '../protocol/ids.js';
import type { SimConfig } from './config.js';
import type { SimParamValues } from './params.js';

/** Static attributes of one simulated vehicle and its driver. */
export interface VehicleInfo {
  readonly id: number;
  readonly lane: number;
  readonly vclass: VehicleClass;
  readonly lengthM: number;
  /** Clear-weather desired speed. */
  readonly desiredSpeedMps: number;
  /** Desired speed in the simulated fog (what the driver actually aims for). */
  readonly fogDesiredSpeedMps: number;
  /** Desired time gap in the simulated weather (after any fog close-up). */
  readonly timeGapS: number;
  /** One of the drivers who close up in fog (only shortens the gap when visibility is low). */
  readonly closesUpInFog: boolean;
  readonly accelMps2: number;
  readonly comfortDecelMps2: number;
  /** Braking capability: hard cap on deceleration. */
  readonly maxDecelMps2: number;
  /** Perception-reaction delay to what happens ahead (unwarned). */
  readonly reactionTimeS: number;
  /** Reaction time to a Kavach voice warning. */
  readonly warnedReactionTimeS: number;
  /** Delay from a report to this vehicle's phone announcing it. */
  readonly latencyS: number;
  /** Runs Kavach. May be forced for the trigger vehicle (SimTrigger.equipped). */
  equipped: boolean;
  /** Would act on a warning (drawn for every vehicle, used only if equipped). */
  readonly complies: boolean;
}

export interface VehicleSnapshot {
  readonly id: number;
  readonly lane: number;
  /** Front bumper position along the carriageway. */
  readonly xM: number;
  readonly speedMps: number;
  readonly accelMps2: number;
  readonly vclass: VehicleClass;
  readonly lengthM: number;
  readonly equipped: boolean;
  readonly crashed: boolean;
  /** The trigger vehicle after its stop. */
  readonly stalled: boolean;
  /** Left the simulated road at the downstream end. */
  readonly exited: boolean;
  /** Its phone has announced a hazard ahead. */
  readonly alerted: boolean;
  /** The driver is acting on the warning (capped speed, braking for the announced queue tail). */
  readonly complying: boolean;
}

/** A hazard as the network knows it: reports clustered by the fusion association rule. */
export interface HazardSnapshot {
  readonly id: number;
  /** Most upstream reported position (queue tail). */
  readonly tailM: number;
  /** Most downstream reported position. */
  readonly headM: number;
  readonly firstReportS: number;
  readonly reports: number;
}

export interface SimSnapshot {
  readonly tS: number;
  readonly vehicles: VehicleSnapshot[];
  readonly hazards: HazardSnapshot[];
  readonly collisions: number;
  readonly triggerVehicleId: number | null;
}

/** Bit flags of SimFrame.flags. */
export const VEHICLE_FLAG = Object.freeze({
  CRASHED: 1,
  STALLED: 2,
  EXITED: 4,
  EQUIPPED: 8,
  ALERTED: 16,
  COMPLYING: 32,
  TRIGGERED: 64,
});

/** Compact state for rendering and replay: arrays indexed by vehicle id. */
export interface SimFrame {
  readonly tS: number;
  readonly xM: number[];
  readonly speedMps: number[];
  readonly flags: number[];
  readonly hazards: HazardSnapshot[];
}

export interface SimRecording {
  readonly config: SimConfig;
  readonly dtS: number;
  readonly recordEveryS: number;
  readonly vehicles: readonly VehicleInfo[];
  readonly frames: SimFrame[];
  readonly collisions: CollisionEvent[];
}

export interface CollisionEvent {
  readonly tS: number;
  /** The striking (upstream) vehicle. */
  readonly followerId: number;
  /** The struck vehicle. */
  readonly leaderId: number;
  readonly lane: number;
  /** Closing speed at contact. */
  readonly deltaVMps: number;
  /** Contact position (rear bumper of the struck vehicle). */
  readonly xM: number;
  readonly followerClass: VehicleClass;
  readonly leaderClass: VehicleClass;
}

export type HazardReportKind = 'HARD_BRAKE' | 'STOPPED' | 'CRASH';

export interface HazardReportEvent {
  readonly tS: number;
  readonly vehicleId: number;
  readonly kind: HazardReportKind;
  /** Rear bumper of the reporting vehicle when the event was detected. */
  readonly xM: number;
  readonly hazardId: number;
}

export interface SimMetrics {
  readonly tS: number;
  readonly vehicles: number;
  readonly collisions: number;
  /** Distinct vehicles in any collision (including struck stationary vehicles). */
  readonly vehiclesInvolved: number;
  /** Size (vehicles) of the largest group connected by collisions: the pile-up size. */
  readonly maxChainLength: number;
  /** Impact closing speeds, in collision order. */
  readonly deltaVsMps: number[];
  readonly meanDeltaVMps: number | null;
  readonly maxDeltaVMps: number | null;
  /** Collisions with Δv above SIM_PARAMS.highEnergyDeltaVMps (30 km/h). */
  readonly highEnergyCollisions: number;
  readonly firstCollisionS: number | null;
  /**
   * Mean speed of vehicles at the moment a stopped vehicle ahead in their lane first came within
   * visibility (their arrival at the queue tail). Kavach should lower it.
   */
  readonly meanSpeedAtTailArrivalMps: number | null;
  readonly tailArrivals: number;
  /** Vehicles on the road, not crashed, slower than the stopped threshold at the end. */
  readonly stoppedVehicles: number;
  readonly equippedVehicles: number;
  /** Equipped vehicles whose phone announced a hazard ahead. */
  readonly alertedVehicles: number;
  /** Alerted vehicles whose driver acted on the warning. */
  readonly compliantVehicles: number;
  readonly reports: number;
  readonly hazards: number;
  readonly firstReportS: number | null;
  readonly triggerVehicleId: number | null;
  readonly triggerTimeS: number | null;
  readonly collisionEvents: CollisionEvent[];
}

/** A running simulation (Fog Lab Web Worker, Ghost Fleet, Monte Carlo). */
export interface Simulation {
  readonly config: SimConfig;
  readonly params: SimParamValues;
  readonly vehicles: readonly VehicleInfo[];
  /** Current simulated time. */
  readonly timeS: number;
  /** True once durationS is reached; further step() calls do nothing. */
  readonly done: boolean;
  /** Advance up to n steps of dtS (default 1); returns the number of steps taken. */
  step(n?: number): number;
  snapshot(): SimSnapshot;
  /** Compact state (cheaper than snapshot) for rendering and recordings. */
  frame(): SimFrame;
  metrics(): SimMetrics;
  /** Reports sent so far by (simulated) phones. */
  reportLog(): readonly HazardReportEvent[];
}
