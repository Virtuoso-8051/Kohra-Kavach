/**
 * The explainer film's script: beats, the mapping from film time to simulation time (the "how it
 * works" part runs in slow motion, the stopping queue slightly faster than real time), subtitle cues
 * and the windows in which each visual cue is on screen. Pure data and pure functions, so the film
 * is identical on every play and can be seeked and tested.
 */
import { ALERT_S, TRUCK_STOP_S } from './filmSim';

export const FILM_END_S = 45.6;

export type BeatId = 'fog' | 'without' | 'reset' | 'how' | 'operator' | 'result';

export interface Beat {
  readonly id: BeatId;
  readonly t0: number;
  readonly t1: number;
}

export const BEATS: readonly Beat[] = [
  { id: 'fog', t0: 0, t1: 5 },
  { id: 'without', t0: 5, t1: 12.9 },
  { id: 'reset', t0: 12.9, t1: 16.5 },
  { id: 'how', t0: 16.5, t1: 33 },
  { id: 'operator', t0: 33, t1: 37.6 },
  { id: 'result', t0: 37.6, t1: FILM_END_S },
];

export function beatAt(t: number): Beat {
  for (const b of BEATS) if (t < b.t1) return b;
  return BEATS[BEATS.length - 1]!;
}

/** The scene swaps from the crash run to the Kohra Kavach run inside the white-out. */
export const SWAP_S = 13.6;

/** Where the camera cuts to each shot (film seconds). The first shot starts at 0. */
export const CUTS = {
  chase: 2.6,
  truck: 5,
  impact: 6.2,
  pileup: 8.9,
  detect: SWAP_S,
  publish: 19.8,
  fanout: 23.2,
  spoken: 29.3,
  stop: 31.4,
  aerial: 33,
  result: 37.6,
} as const;

type Knot = readonly [film: number, sim: number];

/** Without Kohra Kavach the film runs in real time, 3.9 s into the simulation. */
const WITHOUT_OFFSET_S = 3.9;

/**
 * With Kohra Kavach: the truck comes to rest at 16.9 s; the next ten seconds of film cover the
 * three quarters of a second in which the alert is raised and delivered (slow motion); after that
 * the queue brakes and stops at 1.6x to 2x.
 */
const WITH_KNOTS: readonly Knot[] = [
  [SWAP_S, 4.8],
  [16.9, TRUCK_STOP_S],
  [27.2, ALERT_S],
  [29.6, 8.2],
  [CUTS.aerial, 13.64],
  [CUTS.result, 22.9],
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

/** One line at a time, never overlapping. Each line is on screen while it is spoken. */
export const CUES: readonly Cue[] = [
  { id: 'fog', t0: 0.3, t1: 4.9, style: 'line' },
  { id: 'tooLate', t0: 5.05, t1: 9.15, style: 'line' },
  { id: 'pileups', t0: 9.3, t1: 12.95, style: 'line' },
  { id: 'reset', t0: 13.1, t1: 16.6, style: 'title' },
  { id: 'detect', t0: 16.75, t1: 19.75, style: 'line' },
  { id: 'publish', t0: 19.9, t1: 24.65, style: 'line' },
  { id: 'fanout', t0: 24.8, t1: 29.2, style: 'line' },
  { id: 'spoken', t0: 29.35, t1: 32.95, style: 'voice' },
  { id: 'operator', t0: 33.1, t1: 37.45, style: 'line' },
  { id: 'result', t0: 37.6, t1: 43.25, style: 'line' },
];

/** The wordmark is spoken at the very end; it has no subtitle (the name is on screen). */
export const OUTRO_VOICE_S = 43.75;

export function cueAt(t: number): Cue | null {
  for (const c of CUES) if (t >= c.t0 && t < c.t1) return c;
  return null;
}

/** Visual cue windows in film seconds: [fade-in start, fully on, fade-out start, gone]. */
export type Window4 = readonly [number, number, number, number];

export const FX = {
  /** Phone marker in the stopped truck. */
  truckPhone: [16.9, 17.3, 32.7, 33.1],
  gps: [17.1, 17.6, 19.4, 20.0],
  labelDetect: [17.4, 17.8, 19.4, 19.8],
  iotNode: [19.5, 20.2, 32.6, 33.0],
  uplink: [20.0, 21.0, 32.6, 33.0],
  labelIot: [20.8, 21.2, 29.0, 29.3],
  labelLatency: [21.4, 21.8, 29.0, 29.3],
  lambdaNode: [23.0, 23.5, 29.0, 29.3],
  labelLambda: [23.5, 23.9, 29.0, 29.3],
  downlinks: [25.0, 26.4, 29.0, 29.3],
  /** The blue car's own beam stays for its close-up. */
  heroLink: [25.0, 26.4, 31.0, 31.4],
  followerPhones: [24.9, 25.3, 32.7, 33.1],
  labelSame: [26.1, 26.5, 29.0, 29.3],
  labelOther: [26.4, 26.8, 29.0, 29.3],
  slowMo: [17.2, 17.6, 28.9, 29.3],
  /** Speaker waves and screen flash on the phones behind. */
  speak: [29.4, 29.6, 32.6, 33.0],
  wave: [29.8, 30.3, 33.6, 34.4],
  incident: [33.3, 33.8, 37.2, 37.6],
  email: [34.2, 35.4, 37.2, 37.6],
  ack: [35.9, 36.3, 37.2, 37.6],
  /** "Stopped with room to spare", over the standing queue in the aerial shot. */
  labelGap: [35.4, 35.8, 37.1, 37.5],
  result: [37.8, 38.5, 42.9, 43.3],
  outro: [43.3, 44.0, 99, 100],
  whiteout: [12.6, 13.3, 15.4, 16.6],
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
