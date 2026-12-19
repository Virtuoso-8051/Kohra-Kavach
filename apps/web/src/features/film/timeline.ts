/**
 * The explainer film's script: beats, the mapping from film time to simulation time (the "how it
 * works" part runs in slow motion, the stopping queue slightly faster than real time), subtitle cues
 * and the windows in which each visual cue is on screen. Pure data and pure functions, so the film
 * is identical on every play and can be seeked and tested.
 */
import { ALERT_S, TRUCK_STOP_S } from './filmSim';

export const FILM_END_S = 54;

export type BeatId = 'fog' | 'without' | 'reset' | 'how' | 'operator' | 'result';

export interface Beat {
  readonly id: BeatId;
  readonly t0: number;
  readonly t1: number;
}

export const BEATS: readonly Beat[] = [
  { id: 'fog', t0: 0, t1: 7 },
  { id: 'without', t0: 7, t1: 16.4 },
  { id: 'reset', t0: 16.4, t1: 20 },
  { id: 'how', t0: 20, t1: 38 },
  { id: 'operator', t0: 38, t1: 46 },
  { id: 'result', t0: 46, t1: FILM_END_S },
];

export function beatAt(t: number): Beat {
  for (const b of BEATS) if (t < b.t1) return b;
  return BEATS[BEATS.length - 1]!;
}

/** The scene swaps from the crash run to the Kohra Kavach run inside the white-out. */
export const SWAP_S = 18;

type Knot = readonly [film: number, sim: number];

/** Without Kohra Kavach the film runs in real time, 1.2 s into the simulation. */
const WITHOUT_OFFSET_S = 1.2;

/**
 * With Kohra Kavach: the truck comes to rest at 21.5 s; the next ten seconds of film cover the
 * three quarters of a second in which the alert is raised and delivered (slow motion); from 33.3 s
 * the queue brakes and stops at 1.5x.
 */
const WITH_KNOTS: readonly Knot[] = [
  [SWAP_S, 4.5],
  [21.5, TRUCK_STOP_S],
  [31.2, ALERT_S],
  [33.3, 8.2],
  [38, 15.25],
  [46, 27.25],
  [FILM_END_S, 33],
];

export interface SimClock {
  readonly run: 'without' | 'with';
  readonly simT: number;
  /** Simulation seconds per film second right now. */
  readonly rate: number;
}

export function simClock(t: number): SimClock {
  if (t < SWAP_S) return { run: 'without', simT: Math.max(0, t) + WITHOUT_OFFSET_S, rate: 1 };
  const last = WITH_KNOTS[WITH_KNOTS.length - 1]!;
  if (t >= last[0]) return { run: 'with', simT: last[1], rate: 0 };
  let i = 0;
  while (i < WITH_KNOTS.length - 2 && t >= WITH_KNOTS[i + 1]![0]) i++;
  const a = WITH_KNOTS[i]!;
  const b = WITH_KNOTS[i + 1]!;
  const rate = (b[1] - a[1]) / (b[0] - a[0]);
  return { run: 'with', simT: a[1] + (t - a[0]) * rate, rate };
}

/** Film time of a simulation time in the Kohra Kavach run. */
export function filmTimeOfWithSim(simT: number): number {
  for (let i = 0; i < WITH_KNOTS.length - 1; i++) {
    const a = WITH_KNOTS[i]!;
    const b = WITH_KNOTS[i + 1]!;
    if (simT <= b[1]) return a[0] + ((simT - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
  }
  return FILM_END_S;
}

/** Film time of a simulation time in the run without Kohra Kavach. */
export const filmTimeOfWithoutSim = (simT: number): number => simT - WITHOUT_OFFSET_S;

export type CaptionId =
  | 'fog'
  | 'tooLate'
  | 'pileups'
  | 'reset'
  | 'detect'
  | 'publish'
  | 'fanout'
  | 'spoken'
  | 'operator'
  | 'result';

export interface Cue {
  readonly id: CaptionId;
  readonly t0: number;
  readonly t1: number;
  /** `title` is the centred line of the reset beat; `voice` is the phone speaking. */
  readonly style: 'line' | 'title' | 'voice';
}

/** One line at a time, never overlapping. */
export const CUES: readonly Cue[] = [
  { id: 'fog', t0: 0.6, t1: 6.7, style: 'line' },
  { id: 'tooLate', t0: 7.1, t1: 11.3, style: 'line' },
  { id: 'pileups', t0: 11.6, t1: 16.0, style: 'line' },
  { id: 'reset', t0: 16.7, t1: 19.7, style: 'title' },
  { id: 'detect', t0: 20.3, t1: 24.4, style: 'line' },
  { id: 'publish', t0: 24.7, t1: 28.0, style: 'line' },
  { id: 'fanout', t0: 28.3, t1: 32.3, style: 'line' },
  { id: 'spoken', t0: 32.6, t1: 37.7, style: 'voice' },
  { id: 'operator', t0: 38.3, t1: 45.7, style: 'line' },
  { id: 'result', t0: 46.4, t1: 50.6, style: 'line' },
];

export function cueAt(t: number): Cue | null {
  for (const c of CUES) if (t >= c.t0 && t < c.t1) return c;
  return null;
}

/** Visual cue windows in film seconds: [fade-in start, fully on, fade-out start, gone]. */
export type Window4 = readonly [number, number, number, number];

export const FX = {
  /** Phone marker in the stopped truck. */
  truckPhone: [21.5, 22.0, 37.6, 38.1],
  gps: [21.9, 22.5, 25.0, 25.8],
  labelDetect: [22.3, 22.8, 24.9, 25.4],
  iotNode: [24.2, 25.0, 37.2, 38.0],
  uplink: [24.9, 26.1, 37.2, 38.0],
  labelIot: [25.6, 26.1, 32.2, 32.5],
  labelLatency: [26.3, 26.8, 32.2, 32.5],
  lambdaNode: [27.2, 27.8, 32.2, 32.5],
  labelLambda: [27.8, 28.3, 32.2, 32.5],
  downlinks: [28.5, 30.2, 32.2, 32.5],
  followerPhones: [28.4, 28.9, 37.6, 38.1],
  labelSame: [29.6, 30.1, 32.2, 32.5],
  labelOther: [29.9, 30.4, 32.2, 32.5],
  slowMo: [21.8, 22.3, 32.0, 32.5],
  /** Speaker waves and screen flash on the phones behind. */
  speak: [32.6, 32.8, 37.2, 37.9],
  wave: [33.2, 33.8, 38.6, 39.6],
  incident: [38.6, 39.2, 45.6, 46.2],
  email: [40.4, 42.0, 45.6, 46.2],
  ack: [43.2, 43.7, 45.6, 46.2],
  result: [46.5, 47.3, 50.5, 51.0],
  outro: [51.0, 51.8, 99, 100],
  whiteout: [16.4, 17.5, 18.5, 20.0],
} as const satisfies Record<string, Window4>;

export type FxId = keyof typeof FX;

const smooth = (x: number): number => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

/** 0..1 presence of a windowed cue at film time t. */
export function presence(w: Window4, t: number): number {
  if (t <= w[0] || t >= w[3]) return 0;
  return smooth((t - w[0]) / (w[1] - w[0])) * (1 - smooth((t - w[2]) / (w[3] - w[2])));
}

/** 0..1 linear progress through the fade-in of a cue (used to draw beams on). */
export function drawOn(w: Window4, t: number): number {
  return Math.min(1, Math.max(0, (t - w[0]) / (w[1] - w[0])));
}

/** Chapter list for the scrubber and the text alternative. */
export const CHAPTERS: readonly { id: BeatId; t: number }[] = BEATS.map((b) => ({
  id: b.id,
  t: b.t0,
}));
