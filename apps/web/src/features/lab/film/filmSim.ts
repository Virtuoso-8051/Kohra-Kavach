/**
 * The scripted traffic of the story film. A truck, a bus and an SUV stop in three lanes; every
 * follower runs the Intelligent Driver Model behind its leader, so the queue forms, brakes and
 * stops the way real traffic does. The whole run is precomputed once at 30 Hz (a few thousand
 * integration steps) and then sampled by the 3D scene, so the film is a pure function of time.
 * Everything here is SIMULATED and illustrative; it is not the Fog Lab simulation.
 */
export type FilmModel = 'sedan' | 'suv' | 'hatch' | 'luxury' | 'taxi' | 'truck' | 'bus';

export interface FilmVehicle {
  readonly id: string;
  readonly label: string;
  readonly lane: 0 | 1 | 2;
  readonly model: FilmModel;
  readonly color: string;
  readonly len: number;
  readonly s0: number;
  /** Scripted leaders brake between these times; followers use the car-following model. */
  readonly brake?: { readonly t0: number; readonly t1: number };
}

export const LANE_W_M = 3.7;
export const laneX = (lane: number): number => (lane - 1) * LANE_W_M;
export const CRUISE_MPS = 17.2; // 62 km/h
export const FILM_DT = 1 / 30;
export const FILM_END_S = 46;

export const FILM_VEHICLES: readonly FilmVehicle[] = [
  {
    id: 'truck',
    label: 'V-099',
    lane: 1,
    model: 'truck',
    color: '#e8ecef',
    len: 9,
    s0: 560,
    brake: { t0: 8, t1: 12.5 },
  },
  { id: 'v101', label: 'V-101', lane: 1, model: 'sedan', color: '#c8ccd2', len: 4.5, s0: 528 },
  { id: 'v102', label: 'V-102', lane: 1, model: 'suv', color: '#7d8d9b', len: 4.7, s0: 494 },
  { id: 'v103', label: 'V-103', lane: 1, model: 'hatch', color: '#d9a21b', len: 3.9, s0: 458 },
  { id: 'you', label: 'V-104', lane: 1, model: 'sedan', color: '#1e6dff', len: 4.5, s0: 300 },
  {
    id: 'bus',
    label: 'V-201',
    lane: 2,
    model: 'bus',
    color: '#e9ecef',
    len: 11,
    s0: 530,
    brake: { t0: 10, t1: 15 },
  },
  { id: 'b1', label: 'V-202', lane: 2, model: 'taxi', color: '#f2c230', len: 4.3, s0: 484 },
  { id: 'b2', label: 'V-203', lane: 2, model: 'luxury', color: '#2c3440', len: 4.9, s0: 436 },
  { id: 'b3', label: 'V-204', lane: 2, model: 'sedan', color: '#a9362f', len: 4.5, s0: 380 },
  {
    id: 'suv',
    label: 'V-301',
    lane: 0,
    model: 'suv',
    color: '#e4e6ea',
    len: 4.7,
    s0: 560,
    brake: { t0: 9, t1: 13.5 },
  },
  { id: 'c1', label: 'V-302', lane: 0, model: 'hatch', color: '#3d6a9e', len: 3.9, s0: 480 },
  { id: 'c2', label: 'V-303', lane: 0, model: 'sedan', color: '#b9bfc7', len: 4.5, s0: 430 },
  { id: 'c3', label: 'V-304', lane: 0, model: 'suv', color: '#5c6b4c', len: 4.7, s0: 372 },
];

export const YOU = FILM_VEHICLES.findIndex((v) => v.id === 'you');
export const TRUCK = 0;
export const FRONT_OF_YOU = FILM_VEHICLES.findIndex((v) => v.id === 'v103');
export const FIRST_FOLLOWER = FILM_VEHICLES.findIndex((v) => v.id === 'v101');

/** IDM constants: time headway, comfortable acceleration and braking, minimum bumper gap. */
const IDM = { T: 1.5, a: 1.4, b: 2.8, s0: 5, maxBrake: 9 } as const;

export interface FilmRun {
  readonly n: number;
  readonly steps: number;
  /** pos[k * n + i], vel[k * n + i], acc[k * n + i]: step k, vehicle i. */
  readonly pos: Float32Array;
  readonly vel: Float32Array;
  readonly acc: Float32Array;
  /** leader[i]: index of the vehicle directly ahead in the same lane, or -1. */
  readonly leader: Int16Array;
}

let cached: FilmRun | null = null;

export function runFilm(): FilmRun {
  if (cached) return cached;
  const n = FILM_VEHICLES.length;
  const steps = Math.ceil(FILM_END_S / FILM_DT) + 2;
  const pos = new Float32Array(steps * n);
  const vel = new Float32Array(steps * n);
  const acc = new Float32Array(steps * n);
  const leader = new Int16Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    let best = -1;
    for (let j = 0; j < n; j++) {
      if (j === i || FILM_VEHICLES[j]!.lane !== FILM_VEHICLES[i]!.lane) continue;
      if (
        FILM_VEHICLES[j]!.s0 > FILM_VEHICLES[i]!.s0 &&
        (best < 0 || FILM_VEHICLES[j]!.s0 < FILM_VEHICLES[best]!.s0)
      )
        best = j;
    }
    leader[i] = best;
  }
  const s = FILM_VEHICLES.map((v) => v.s0);
  const v = FILM_VEHICLES.map(() => CRUISE_MPS);
  const a = FILM_VEHICLES.map(() => 0);
  for (let k = 0; k < steps; k++) {
    const t = k * FILM_DT;
    for (let i = 0; i < n; i++) {
      pos[k * n + i] = s[i]!;
      vel[k * n + i] = v[i]!;
      acc[k * n + i] = a[i]!;
    }
    // Front to back so a follower sees its leader's new state of this step.
    const order = [...Array(n).keys()].sort((p, q) => s[q]! - s[p]!);
    for (const i of order) {
      const spec = FILM_VEHICLES[i]!;
      let acc_: number;
      if (spec.brake) {
        const { t0, t1 } = spec.brake;
        acc_ = t >= t0 && v[i]! > 0 ? -CRUISE_MPS / (t1 - t0) : 0;
      } else {
        const l = leader[i]!;
        const free = 1 - Math.pow(v[i]! / CRUISE_MPS, 4);
        let inter = 0;
        if (l >= 0) {
          const gap = s[l]! - FILM_VEHICLES[l]!.len / 2 - s[i]! - spec.len / 2;
          const dv = v[i]! - v[l]!;
          const want =
            IDM.s0 + Math.max(0, v[i]! * IDM.T + (v[i]! * dv) / (2 * Math.sqrt(IDM.a * IDM.b)));
          inter = Math.pow(want / Math.max(gap, 0.5), 2);
        }
        acc_ = Math.max(-IDM.maxBrake, IDM.a * (free - inter));
      }
      a[i] = acc_;
      v[i] = Math.max(0, v[i]! + acc_ * FILM_DT);
      s[i] = s[i]! + v[i]! * FILM_DT;
    }
  }
  cached = { n, steps, pos, vel, acc, leader };
  return cached;
}

export interface FilmSample {
  readonly s: Float32Array;
  readonly v: Float32Array;
  readonly a: Float32Array;
}

/** Linear sample of the precomputed run at film time t (clamped). */
export function sampleFilm(run: FilmRun, t: number, out?: FilmSample): FilmSample {
  const o = out ?? {
    s: new Float32Array(run.n),
    v: new Float32Array(run.n),
    a: new Float32Array(run.n),
  };
  const x = Math.min(Math.max(t / FILM_DT, 0), run.steps - 2);
  const k = Math.floor(x);
  const f = x - k;
  for (let i = 0; i < run.n; i++) {
    const p0 = k * run.n + i;
    const p1 = p0 + run.n;
    o.s[i] = run.pos[p0]! * (1 - f) + run.pos[p1]! * f;
    o.v[i] = run.vel[p0]! * (1 - f) + run.vel[p1]! * f;
    o.a[i] = run.acc[p0]! * (1 - f) + run.acc[p1]! * f;
  }
  return o;
}

export type Risk = 'high' | 'medium' | 'low';
export const RISK_COLOR: Record<Risk, string> = {
  high: '#ff3b3f',
  medium: '#ffb020',
  low: '#22c55e',
};

/** Time to collision with the vehicle ahead (s); Infinity when not closing. */
export function ttcOf(run: FilmRun, smp: FilmSample, i: number): number {
  const l = run.leader[i]!;
  if (l < 0) return Infinity;
  const gap = smp.s[l]! - FILM_VEHICLES[l]!.len / 2 - smp.s[i]! - FILM_VEHICLES[i]!.len / 2;
  const closing = smp.v[i]! - smp.v[l]!;
  if (closing < 0.3) return Infinity;
  return Math.max(0, gap) / closing;
}

export function riskOf(ttc: number): Risk {
  return ttc < 6 ? 'high' : ttc < 12 ? 'medium' : 'low';
}

/** Bumper-to-bumper gap (m) to the vehicle ahead, or null. */
export function gapOf(run: FilmRun, smp: FilmSample, i: number): number | null {
  const l = run.leader[i]!;
  if (l < 0) return null;
  return Math.max(0, smp.s[l]! - FILM_VEHICLES[l]!.len / 2 - smp.s[i]! - FILM_VEHICLES[i]!.len / 2);
}
