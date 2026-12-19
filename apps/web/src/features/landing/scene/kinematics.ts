/**
 * Scripted traffic for the landing scene (pure, unit-tested). A truck brakes to a stop in fog; the cars
 * right behind it brake late, by sight, and a queue forms. The truck's phone then reports the stop; a
 * warning wave starts at the truck at `WAVE_START_S` and travels back along the road at WAVE_MPS, faster
 * than the cars. Each warned follower is placed so that the wave overtakes it at a chosen point; from
 * then on it brakes at a gentle constant deceleration that stops it exactly at its queue slot.
 * Units: metres, seconds, m/s. The road runs along z; vehicles drive towards -z.
 */
export const CRUISE_MPS = 12;
export const WAVE_MPS = 22;
/** Gap between stopped vehicles. */
export const GAP_M = 2.6;
export const TRUCK_STOP_Z = -30;

/** The truck starts braking here; before this the whole convoy cruises. */
export const TRUCK_BRAKE_START_S = 4;
const TRUCK_DECEL = 6;
export const TRUCK_STOPPED_S = TRUCK_BRAKE_START_S + CRUISE_MPS / TRUCK_DECEL;
/** The truck's phone has confirmed the stop: it pulses up to AWS IoT Core. */
export const PULSE_START_S = 7.3;
/** The hazard report has reached IoT Core and the warning wave starts back down the road. */
export const WAVE_START_S = 8.3;
/** Distance before the queue at which the wave reaches each follower: smooth, comfortable braking. */
const FOLLOWER_BRAKE_DISTANCE_M = 26;

export type VehicleModel = 'sedan' | 'suv' | 'hatch' | 'luxury' | 'taxi' | 'truck' | 'bus';
export type VehicleRole = 'lead' | 'queue' | 'follower';

/** Real-world length (m) of each model, used to place bumper-to-bumper queue slots. */
export const MODEL_LENGTH_M: Record<VehicleModel, number> = {
  sedan: 4.5,
  suv: 4.7,
  hatch: 3.9,
  luxury: 4.9,
  taxi: 4.3,
  truck: 9,
  bus: 11,
};

export interface VehicleSpec {
  id: string;
  model: VehicleModel;
  role: VehicleRole;
  color: string;
  /** Lateral position (x) of the lane centre. */
  x: number;
  lengthM: number;
  z0: number;
  speedMps: number;
  brakeStartS: number;
  decelMps2: number;
  /** Final centre z. */
  slotZ: number;
  /** When the warning wave reaches this vehicle (null: it is not warned by the wave). */
  warnedAtS: number | null;
}

export interface Pose {
  z: number;
  speedMps: number;
  braking: boolean;
}

export function vehiclePose(v: VehicleSpec, t: number): Pose {
  if (t < v.brakeStartS) return { z: v.z0 - v.speedMps * t, speedMps: v.speedMps, braking: false };
  const zb = v.z0 - v.speedMps * v.brakeStartS;
  const tau = t - v.brakeStartS;
  const tStop = v.speedMps / v.decelMps2;
  if (tau < tStop) {
    return {
      z: zb - (v.speedMps * tau - 0.5 * v.decelMps2 * tau * tau),
      speedMps: v.speedMps - v.decelMps2 * tau,
      braking: true,
    };
  }
  return { z: zb - (v.speedMps * v.speedMps) / (2 * v.decelMps2), speedMps: 0, braking: true };
}

/** Time at which the vehicle is at rest. */
export function stoppedAtS(v: VehicleSpec): number {
  return v.brakeStartS + v.speedMps / v.decelMps2;
}

export function waveZ(t: number, waveStartS: number = WAVE_START_S): number | null {
  return t < waveStartS ? null : TRUCK_STOP_Z + WAVE_MPS * (t - waveStartS);
}

/** Vehicle that brakes by sight at `brakeStartS` and stops (centre) at `slotZ`, braking over `d` m. */
function bySight(
  base: Pick<VehicleSpec, 'id' | 'model' | 'role' | 'color' | 'x'>,
  slotZ: number,
  brakeStartS: number,
  brakeDistanceM: number,
): VehicleSpec {
  return {
    ...base,
    lengthM: MODEL_LENGTH_M[base.model],
    z0: slotZ + brakeDistanceM + CRUISE_MPS * brakeStartS,
    speedMps: CRUISE_MPS,
    brakeStartS,
    decelMps2: (CRUISE_MPS * CRUISE_MPS) / (2 * brakeDistanceM),
    slotZ,
    warnedAtS: null,
  };
}

/** Vehicle that the wave overtakes at `meetZ`; it brakes from there to its slot. */
function warned(
  base: Pick<VehicleSpec, 'id' | 'model' | 'role' | 'color' | 'x'>,
  slotZ: number,
): VehicleSpec {
  const meetZ = slotZ + FOLLOWER_BRAKE_DISTANCE_M;
  const meetS = WAVE_START_S + (meetZ - TRUCK_STOP_Z) / WAVE_MPS;
  return {
    ...base,
    lengthM: MODEL_LENGTH_M[base.model],
    z0: meetZ + CRUISE_MPS * meetS,
    speedMps: CRUISE_MPS,
    brakeStartS: meetS,
    decelMps2: (CRUISE_MPS * CRUISE_MPS) / (2 * FOLLOWER_BRAKE_DISTANCE_M),
    slotZ,
    warnedAtS: meetS,
  };
}

const LANE_L = -1.9;
const LANE_R = 1.9;

export interface Scenario {
  vehicles: readonly VehicleSpec[];
  /** Script time at which every vehicle has stopped. */
  settledS: number;
}

/** Slot (centre z) of a vehicle queued right behind `ahead` in the same lane. */
function behind(ahead: VehicleSpec, lengthM: number): number {
  return ahead.slotZ + ahead.lengthM / 2 + GAP_M + lengthM / 2;
}

/**
 * The full scene. `followers` is how many warned cars (0..4) to include: phones draw fewer.
 * Order matters for the camera: vehicles[0] is the truck, vehicles[2] the car the camera follows.
 */
export function buildScenario(followers = 4): Scenario {
  const truck: VehicleSpec = {
    id: 'truck',
    model: 'truck',
    role: 'lead',
    color: '#f2f4f7',
    x: LANE_L,
    lengthM: MODEL_LENGTH_M.truck,
    z0:
      TRUCK_STOP_Z +
      (CRUISE_MPS * CRUISE_MPS) / (2 * TRUCK_DECEL) +
      CRUISE_MPS * TRUCK_BRAKE_START_S,
    speedMps: CRUISE_MPS,
    brakeStartS: TRUCK_BRAKE_START_S,
    decelMps2: TRUCK_DECEL,
    slotZ: TRUCK_STOP_Z,
    warnedAtS: null,
  };
  const bus = bySight(
    { id: 'bus', model: 'bus', role: 'lead', color: '#e8edf5', x: LANE_R },
    TRUCK_STOP_Z - 4,
    TRUCK_BRAKE_START_S + 0.5,
    11,
  );
  const q1 = bySight(
    { id: 'q1', model: 'sedan', role: 'queue', color: '#d9dde4', x: LANE_L },
    behind(truck, MODEL_LENGTH_M.sedan),
    TRUCK_BRAKE_START_S + 1.1,
    12,
  );
  const q2 = bySight(
    { id: 'q2', model: 'hatch', role: 'queue', color: '#2a4a8f', x: LANE_R },
    behind(bus, MODEL_LENGTH_M.hatch),
    TRUCK_BRAKE_START_S + 1.2,
    11.5,
  );
  const f2 = warned(
    { id: 'f2', model: 'taxi', role: 'follower', color: '#f2b21a', x: LANE_R },
    behind(q2, MODEL_LENGTH_M.taxi),
  );
  const f1 = warned(
    { id: 'f1', model: 'suv', role: 'follower', color: '#ecebe7', x: LANE_L },
    behind(q1, MODEL_LENGTH_M.suv),
  );
  const f4 = warned(
    { id: 'f4', model: 'sedan', role: 'follower', color: '#6b1f2a', x: LANE_R },
    behind(f2, MODEL_LENGTH_M.sedan),
  );
  const f3 = warned(
    { id: 'f3', model: 'luxury', role: 'follower', color: '#22262e', x: LANE_L },
    behind(f1, MODEL_LENGTH_M.luxury),
  );
  const all = [truck, bus, q1, q2, f2, f1, f4, f3];
  const vehicles = all.slice(0, 4 + Math.max(0, Math.min(4, followers)));
  const settledS = vehicles.reduce((m, v) => Math.max(m, stoppedAtS(v)), 0);
  return { vehicles, settledS };
}

/** Fog visibility (m) -> exponential fog density: contrast falls to 2 % at the visibility distance. */
export function fogDensityFor(visibilityM: number): number {
  return 1.98 / Math.max(5, visibilityM);
}
