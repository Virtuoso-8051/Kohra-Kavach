/** Messages between the Fog Lab page and its simulation Web Worker. */
import type { CollisionEvent } from '@kk/core/sim';
import type { VehicleClass } from '@kk/core/protocol';

export type SideId = 'without' | 'with';

/** What the user controls; both sides share all of it except adoption (0 vs `adoption`). */
export interface LabSettings {
  readonly seed: number;
  readonly visibilityM: number;
  readonly densityVehPerKmPerLane: number;
  /** Share of vehicles with Kavach on the right-hand side, 0..1. */
  readonly adoption: number;
  /** Median alert latency in seconds. */
  readonly alertLatencyS: number;
}

export const DEFAULT_SETTINGS: LabSettings = Object.freeze({
  seed: 7,
  visibilityM: 30,
  densityVehPerKmPerLane: 20,
  adoption: 1,
  alertLatencyS: 0.6,
});

export const SETTING_LIMITS = Object.freeze({
  visibilityM: { min: 20, max: 300, step: 5 },
  densityVehPerKmPerLane: { min: 8, max: 30, step: 1 },
  adoption: { min: 0, max: 100, step: 5 },
  alertLatencyS: { min: 0.1, max: 2, step: 0.1 },
});

/** Seconds between recorded frames. 0.1 s keeps motion smooth with linear interpolation. */
export const FRAME_DT_S = 0.1;

export type WorkerRequest =
  | { readonly type: 'run'; readonly runId: number; readonly settings: LabSettings }
  | { readonly type: 'cancel'; readonly runId: number };

export interface VehicleStatic {
  readonly lane: number;
  readonly vclass: VehicleClass;
  readonly lengthM: number;
}

/** Recorded frames of one side, structure-of-arrays: index = frame * vehicleCount + vehicle. */
export interface SideRecording {
  readonly side: SideId;
  readonly adoption: number;
  readonly vehicleCount: number;
  readonly frameCount: number;
  readonly vehicles: readonly VehicleStatic[];
  readonly x: Float32Array;
  readonly speed: Float32Array;
  /** VEHICLE_FLAG bits (core). */
  readonly flags: Uint8Array;
  /** Smoothed camera focus (queue tail) per frame, metres along the road. */
  readonly focusX: Float32Array;
  /** Furthest upstream extent of an announced hazard per frame (NaN = none) and its first report time. */
  readonly hazardTailM: Float32Array;
  readonly hazardFirstReportS: Float32Array;
  readonly collisions: readonly CollisionEvent[];
  readonly lanes: number;
  readonly roadLengthM: number;
  /** Where the trigger vehicle came to rest (metres along the road). */
  readonly triggerM: number;
  readonly highEnergyDeltaVMps: number;
}

export type WorkerResponse =
  | { readonly type: 'started'; readonly runId: number }
  | { readonly type: 'side'; readonly runId: number; readonly recording: SideRecording }
  | { readonly type: 'done'; readonly runId: number; readonly elapsedMs: number }
  | { readonly type: 'error'; readonly runId: number; readonly message: string };
