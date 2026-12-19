/**
 * Scripted traffic of the explainer film. One road, one fog, the same vehicles twice:
 *
 *  - `without`: a driver only reacts to what is inside the fog visibility (30 m), after a reaction
 *    time. From highway speed that is too late, so the queue behind the stopped truck piles up.
 *  - `with`: the stopped truck's phone raises an alert; every follower on the carriageway gets it a
 *    quarter of a second later, reacts, and brakes on the Intelligent Driver Model with full knowledge
 *    of the vehicle ahead. Nobody touches.
 *
 * Both runs are integrated once at 60 Hz and then sampled, so the film is a pure function of time and
 * plays identically every time. Everything here is SIMULATED and illustrative (it is not the Fog Lab
 * Monte Carlo model, whose results the film quotes at the end).
 */
export type VehicleKind = 'sedan' | 'hatch' | 'suv' | 'van' | 'truck' | 'bus';

export interface FilmVehicle {
  readonly id: string;
  /** 0 is the lane beside the median, 2 the outer lane. */
  readonly lane: 0 | 1 | 2;
  readonly kind: VehicleKind;
  readonly color: string;
  readonly len: number;
  readonly massT: number;
  readonly s0: number;
  /** Scripted leaders brake to a stop between these sim times. */
  readonly brake?: { readonly t0: number; readonly t1: number };
  /** Driver reaction time in seconds. */
  readonly react: number;
}

export const LANE_W_M = 3.7;
export const laneX = (lane: number): number => (lane - 1) * LANE_W_M;
/** 65 km/h: quick for 30 m of visibility, which is the point. */
export const CRUISE_MPS = 18;
export const VISIBILITY_M = 30;
export const SIM_DT = 1 / 60;
export const SIM_END_S = 34;
/** The truck is at rest from this sim time on. */
export const TRUCK_STOP_S = 6.5;
/** The truck's phone decides "stopped" this long after standstill, then publishes. */
export const DETECT_DELAY_S = 0.5;
/** Phone to AWS IoT Core to phone, as measured on the deployed stack (190 to 290 ms). */
export const DELIVERY_S = 0.25;
export const ALERT_S = TRUCK_STOP_S + DETECT_DELAY_S + DELIVERY_S;

const LEN: Record<VehicleKind, number> = {
  sedan: 4.6,
  hatch: 4.0,
  suv: 4.8,
  van: 5.2,
  truck: 9.6,
  bus: 11.4,
};
const MASS: Record<VehicleKind, number> = {
  sedan: 1.4,
  hatch: 1.1,
  suv: 2.0,
  van: 2.4,
  truck: 16,
  bus: 13,
};

function veh(
  id: string,
  lane: 0 | 1 | 2,
  kind: VehicleKind,
  color: string,
  s0: number,
  react: number,
  brake?: { t0: number; t1: number },
): FilmVehicle {
  return {
    id,
    lane,
    kind,
    color,
    len: LEN[kind],
    massT: MASS[kind],
    s0,
    react,
    ...(brake ? { brake } : {}),
  };
}

const STOP_DIST = (CRUISE_MPS * 4.5) / 2;
/** Start position of a leader that brakes from t0 for 4.5 s and stops with its centre at `stopS`. */
const leadS0 = (stopS: number, t0: number): number => stopS - STOP_DIST - CRUISE_MPS * t0;

export const FILM_VEHICLES: readonly FilmVehicle[] = [
  veh('truck', 1, 'truck', '#27496d', leadS0(0, 2), 1, { t0: 2, t1: 6.5 }),
  veh('a1', 1, 'sedan', '#3a4350', -217.5, 0.8),
  veh('a2', 1, 'suv', '#e6e9ec', -266, 0.95),
  veh('a3', 1, 'hatch', '#b3261e', -327, 0.85),
  veh('hero', 1, 'sedan', '#1456d6', -430.5, 1.0),
  veh('a5', 1, 'suv', '#e9ecef', -492, 1.1),
  veh('bus', 2, 'bus', '#a92f27', leadS0(-7, 2.6), 1, { t0: 2.6, t1: 7.1 }),
  veh('b1', 2, 'hatch', '#e3b21a', -252, 0.9),
  veh('b2', 2, 'sedan', '#1d6f73', -305, 1.0),
  veh('b3', 2, 'van', '#dfe3e8', -372, 0.9),
  veh('b4', 2, 'sedan', '#3b4654', -455, 1.05),
  veh('lead0', 0, 'suv', '#eef0f2', leadS0(-3, 2.3), 1, { t0: 2.3, t1: 6.8 }),
  veh('c1', 0, 'sedan', '#6b1f2a', -237, 0.85),
  veh('c2', 0, 'hatch', '#8f99a5', -292, 1.0),
  veh('c3', 0, 'suv', '#5b6b52', -357, 0.9),
  veh('c4', 0, 'sedan', '#c9ced4', -418, 1.0),
];

export const N = FILM_VEHICLES.length;
export const TRUCK = 0;
export const HERO = FILM_VEHICLES.findIndex((v) => v.id === 'hero');
export const FIRST = FILM_VEHICLES.findIndex((v) => v.id === 'a1');

const IDM = { T: 1.4, a: 1.4, b: 2.6, s0: 6.5, maxBrake: 7.5 } as const;
const PANIC_BRAKE = 7.5;
const SKID = 6.5;
/** Bodies overlap by this much after an impact (crumple). */
const CRUSH_M = 0.45;

export interface Impact {
  readonly t: number;
  /** The vehicle that ran in, and the one it hit. */
  readonly hitter: number;
  readonly hit: number;
  /** Closing speed at contact, m/s. */
  readonly dv: number;
  /** Road position of the contact point. */
  readonly s: number;
}

export interface FilmRun {
  readonly kind: 'without' | 'with';
  readonly steps: number;
  readonly pos: Float32Array;
  readonly vel: Float32Array;
  readonly acc: Float32Array;
  readonly leader: Int16Array;
  readonly impacts: readonly Impact[];
  /** First sim time each vehicle was in a collision (Infinity if never). */
  readonly crashT: Float32Array;
  /** Sim time each vehicle's phone received the alert (Infinity in the `without` run and for leaders). */
  readonly alertT: Float32Array;
  /** Distance to the stopped truck when the alert arrived, metres (0 if none). */
  readonly alertDistM: Float32Array;
  /** Sim time each vehicle came to rest for good. */
  readonly stopT: Float32Array;
}

function leaders(): Int16Array {
  const out = new Int16Array(N).fill(-1);
  for (let i = 0; i < N; i++) {
    let best = -1;
    for (let j = 0; j < N; j++) {
      if (j === i || FILM_VEHICLES[j]!.lane !== FILM_VEHICLES[i]!.lane) continue;
      if (
        FILM_VEHICLES[j]!.s0 > FILM_VEHICLES[i]!.s0 &&
        (best < 0 || FILM_VEHICLES[j]!.s0 < FILM_VEHICLES[best]!.s0)
      )
        best = j;
    }
    out[i] = best;
  }
  return out;
}

function simulate(kind: 'without' | 'with'): FilmRun {
  const steps = Math.ceil(SIM_END_S / SIM_DT) + 2;
  const pos = new Float32Array(steps * N);
  const vel = new Float32Array(steps * N);
  const acc = new Float32Array(steps * N);
  const leader = leaders();
  const impacts: Impact[] = [];
  const crashT = new Float32Array(N).fill(Infinity);
  const alertT = new Float32Array(N).fill(Infinity);
  const alertDistM = new Float32Array(N);
  const stopT = new Float32Array(N).fill(Infinity);
  const seenT = new Float32Array(N).fill(Infinity);

  const s = FILM_VEHICLES.map((v) => v.s0);
  const v = FILM_VEHICLES.map(() => CRUISE_MPS);
  const a = FILM_VEHICLES.map(() => 0);
  const order = [...Array(N).keys()].sort((p, q) => s[q]! - s[p]!);
  const gapTo = (i: number, l: number): number =>
    s[l]! - FILM_VEHICLES[l]!.len / 2 - s[i]! - FILM_VEHICLES[i]!.len / 2;

  for (let k = 0; k < steps; k++) {
    const t = k * SIM_DT;
    for (let i = 0; i < N; i++) {
      pos[k * N + i] = s[i]!;
      vel[k * N + i] = v[i]!;
      acc[k * N + i] = a[i]!;
    }
    if (kind === 'with' && t >= ALERT_S) {
      for (let i = 0; i < N; i++) {
        if (FILM_VEHICLES[i]!.brake || alertT[i]! < Infinity) continue;
        alertT[i] = ALERT_S;
        alertDistM[i] = s[TRUCK]! - FILM_VEHICLES[TRUCK]!.len / 2 - s[i]!;
      }
    }
    // Front to back, so a follower sees its leader's state of this step.
    for (const i of order) {
      const spec = FILM_VEHICLES[i]!;
      const l = leader[i]!;
      let acc_ = 0;
      if (crashT[i]! < Infinity) {
        acc_ = v[i]! > 0 ? -SKID : 0;
      } else if (spec.brake) {
        const { t0, t1 } = spec.brake;
        acc_ = t >= t0 && v[i]! > 0 ? -CRUISE_MPS / (t1 - t0) : 0;
      } else if (l >= 0) {
        const gap = gapTo(i, l);
        const dv = v[i]! - v[l]!;
        const warned = t >= alertT[i]! + spec.react;
        if (warned) {
          const want =
            IDM.s0 + Math.max(0, v[i]! * IDM.T + (v[i]! * dv) / (2 * Math.sqrt(IDM.a * IDM.b)));
          const free = 1 - Math.pow(v[i]! / CRUISE_MPS, 4);
          acc_ = Math.max(-IDM.maxBrake, IDM.a * (free - Math.pow(want / Math.max(gap, 0.5), 2)));
        } else {
          // Fog: the driver knows nothing about the vehicle ahead until it is inside the visibility.
          if (seenT[i]! === Infinity && gap <= VISIBILITY_M && dv > 1) seenT[i] = t;
          acc_ = t >= seenT[i]! + spec.react ? -PANIC_BRAKE : 0;
        }
      }
      a[i] = acc_;
      v[i] = Math.max(0, v[i]! + acc_ * SIM_DT);
      s[i] = s[i]! + v[i]! * SIM_DT;
      if (l >= 0) {
        const gap = gapTo(i, l);
        if (gap <= 0) {
          const dv = v[i]! - v[l]!;
          if (dv > 0.3) {
            // One recorded impact per contact: the shoves that follow in the same pile are not news.
            const again = impacts.some((m) => m.hitter === i && m.hit === l && t - m.t < 1.2);
            if (dv > 2 && !again)
              impacts.push({ t, hitter: i, hit: l, dv, s: s[l]! - FILM_VEHICLES[l]!.len / 2 });
            if (crashT[i]! === Infinity) crashT[i] = t;
            if (crashT[l]! === Infinity) crashT[l] = t;
            // Plastic impact: both leave at the common speed, then skid to rest.
            const mi = spec.massT;
            const ml = FILM_VEHICLES[l]!.massT;
            const vc = (mi * v[i]! + ml * v[l]!) / (mi + ml);
            v[i] = vc;
            v[l] = vc;
          }
          if (gap < -CRUSH_M) s[i] = s[i]! + gap + CRUSH_M;
          if (v[i]! > v[l]!) v[i] = v[l]!;
        }
      }
      if (v[i]! <= 0.02) {
        if (stopT[i]! === Infinity) stopT[i] = t;
      } else stopT[i] = Infinity;
    }
  }
  return { kind, steps, pos, vel, acc, leader, impacts, crashT, alertT, alertDistM, stopT };
}

const cache: Partial<Record<'without' | 'with', FilmRun>> = {};

export function runFilm(kind: 'without' | 'with'): FilmRun {
  return (cache[kind] ??= simulate(kind));
}

export interface FilmSample {
  readonly s: Float32Array;
  readonly v: Float32Array;
  readonly a: Float32Array;
}

export function newSample(): FilmSample {
  return { s: new Float32Array(N), v: new Float32Array(N), a: new Float32Array(N) };
}

/** Linear sample of a precomputed run at sim time t (clamped). */
export function sampleFilm(run: FilmRun, t: number, out: FilmSample = newSample()): FilmSample {
  const x = Math.min(Math.max(t / SIM_DT, 0), run.steps - 2);
  const k = Math.floor(x);
  const f = x - k;
  for (let i = 0; i < N; i++) {
    const p0 = k * N + i;
    const p1 = p0 + N;
    out.s[i] = run.pos[p0]! * (1 - f) + run.pos[p1]! * f;
    out.v[i] = run.vel[p0]! * (1 - f) + run.vel[p1]! * f;
    out.a[i] = run.acc[p0]! * (1 - f) + run.acc[p1]! * f;
  }
  return out;
}

/** Bumper-to-bumper gap (m) to the vehicle ahead in the same lane, or null for a leader. */
export function gapOf(run: FilmRun, smp: FilmSample, i: number): number | null {
  const l = run.leader[i]!;
  if (l < 0) return null;
  return smp.s[l]! - FILM_VEHICLES[l]!.len / 2 - smp.s[i]! - FILM_VEHICLES[i]!.len / 2;
}

/** Deterministic pseudo-random in 0..1 from an integer (for crash yaw, mist, scenery). */
export function hash01(n: number): number {
  let x = (n | 0) * 374761393 + 668265263;
  x = (x ^ (x >>> 13)) * 1274126177;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}
