/**
 * Scripted traffic for the landing scenes (pure, unit-tested). A truck brakes to a stop in fog; a
 * warning wave starts at its position at `waveStartS` and travels back along the road at WAVE_MPS,
 * faster than the cars. Each follower is placed so that the wave overtakes it at a chosen point;
 * from then on it brakes at the constant deceleration that stops it exactly at its queue slot.
 * Units: metres, seconds, m/s. The road runs along z; vehicles drive towards -z.
 */
export const CRUISE_MPS = 12;
export const WAVE_MPS = 22;
export const TRUCK_STOP_Z = -30;
export const TRUCK_HALF_LEN = 5.5;
const TRUCK_BRAKE_START_S = 1.5;
const TRUCK_DECEL = 6;

export type VehicleKind = 'truck' | 'car';

export interface VehicleSpec {
  id: string;
  kind: VehicleKind;
  color: string;
  /** Lateral position (x) of the lane centre. */
  x: number;
  z0: number;
  speedMps: number;
  brakeStartS: number;
  decelMps2: number;
  /** When the warning wave reaches this vehicle (null: it is the one that raises the alarm). */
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

/** Time at which the truck has stopped. */
export const TRUCK_STOPPED_S = TRUCK_BRAKE_START_S + CRUISE_MPS / TRUCK_DECEL;

export function waveZ(t: number, waveStartS: number): number | null {
  return t < waveStartS ? null : TRUCK_STOP_Z + WAVE_MPS * (t - waveStartS);
}

interface FollowerPlan {
  id: string;
  color: string;
  x: number;
  /** Where the wave overtakes the follower. */
  meetZ: number;
  /** Where it ends up (centre). */
  slotZ: number;
}

const FOLLOWERS: readonly FollowerPlan[] = [
  { id: 'f1', color: '#e8eef8', x: -1.9, meetZ: 10, slotZ: -20.8 },
  { id: 'f2', color: '#2d6cdf', x: 1.9, meetZ: 20, slotZ: -22 },
  { id: 'f3', color: '#f2b84b', x: -1.9, meetZ: 31, slotZ: -14.6 },
];

export interface Scenario {
  waveStartS: number;
  vehicles: readonly VehicleSpec[];
  /** Length of one loop. */
  loopS: number;
}

export function buildScenario(waveStartS: number, followers = 3): Scenario {
  const truck: VehicleSpec = {
    id: 'truck',
    kind: 'truck',
    color: '#f4f6fa',
    x: -1.9,
    z0:
      TRUCK_STOP_Z +
      (CRUISE_MPS * CRUISE_MPS) / (2 * TRUCK_DECEL) +
      CRUISE_MPS * TRUCK_BRAKE_START_S,
    speedMps: CRUISE_MPS,
    brakeStartS: TRUCK_BRAKE_START_S,
    decelMps2: TRUCK_DECEL,
    warnedAtS: null,
  };
  const rest = FOLLOWERS.slice(0, followers).map<VehicleSpec>((f) => {
    const meetS = waveStartS + (f.meetZ - TRUCK_STOP_Z) / WAVE_MPS;
    const d = f.meetZ - f.slotZ;
    return {
      id: f.id,
      kind: 'car',
      color: f.color,
      x: f.x,
      z0: f.meetZ + CRUISE_MPS * meetS,
      speedMps: CRUISE_MPS,
      brakeStartS: meetS,
      decelMps2: (CRUISE_MPS * CRUISE_MPS) / (2 * d),
      warnedAtS: meetS,
    };
  });
  const last = rest.reduce(
    (m, v) => Math.max(m, v.brakeStartS + v.speedMps / v.decelMps2),
    TRUCK_STOPPED_S,
  );
  return { waveStartS, vehicles: [truck, ...rest], loopS: last + 4.5 };
}

/** Fog visibility (m) -> exponential fog density: contrast falls to 2 % at the visibility distance. */
export function fogDensityFor(visibilityM: number): number {
  return 1.98 / Math.max(5, visibilityM);
}
