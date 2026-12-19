/**
 * Camera script of the explainer film: a list of shots, each a smooth move between two or three
 * keyframes, anchored either to the world or to a vehicle (so chase shots stay glued to their car).
 * Cuts happen between shots. Each shot also carries the display fog (visibility in metres) so the
 * ground shots are thick and the overview shots are thin enough to read. Pure functions of film time.
 */
import { FIRST, HERO } from './filmSim';
import { CUTS } from './timeline';

type V3 = readonly [number, number, number];

interface Key {
  /** 0..1 inside the shot. */
  readonly u: number;
  readonly p: V3;
  readonly l: V3;
  readonly fov: number;
  /** Display visibility in metres. */
  readonly vis: number;
}

export interface Shot {
  readonly id: string;
  readonly t0: number;
  readonly t1: number;
  /** Vehicle index the z coordinates are relative to, or null for world coordinates. */
  readonly anchor: number | null;
  readonly keys: readonly Key[];
  /** Handheld sway amplitude in metres (ground shots). */
  readonly sway: number;
  /** Ease at the start/end of the shot; false keeps the camera moving through the cut. */
  readonly ease?: 'both' | 'out' | 'none';
  /** What the lens is focused on (same frame as the keys); defaults to the look-at point. */
  readonly focus?: V3;
}

const k = (u: number, p: V3, l: V3, fov: number, vis: number): Key => ({ u, p, l, fov, vis });

export const SHOTS: readonly Shot[] = [
  {
    // Traffic comes out of the fog, headlamps first.
    id: 'approach',
    t0: 0,
    t1: CUTS.chase,
    anchor: HERO,
    sway: 0.03,
    ease: 'none',
    focus: [0, 1, 2],
    keys: [
      k(0, [4.9, 1.15, 25], [-0.5, 1.05, 0], 31, 82),
      k(1, [3.6, 1.35, 14.5], [-0.7, 1.0, -5], 31, 82),
    ],
  },
  {
    // Behind the blue car: tail lamps ahead dissolve into white.
    id: 'chase',
    t0: CUTS.chase,
    t1: CUTS.truck,
    anchor: HERO,
    sway: 0.04,
    ease: 'none',
    focus: [0, 1, 0],
    keys: [
      k(0, [1.5, 1.55, -8.5], [-0.4, 1.25, 30], 50, 70),
      k(1, [0.7, 1.9, -11], [-0.2, 1.3, 30], 50, 70),
    ],
  },
  {
    // The stopped truck, hazards flashing, seen from where the next driver will arrive.
    id: 'truck',
    t0: CUTS.truck,
    t1: CUTS.impact,
    anchor: null,
    sway: 0.02,
    ease: 'none',
    keys: [
      k(0, [-1.6, 1.5, -27], [0.4, 2.0, 0], 40, 64),
      k(1, [-1.3, 1.45, -23], [0.4, 2.0, 0], 40, 64),
    ],
  },
  {
    // Driver's view: the truck appears at 30 m. Too late.
    id: 'impact',
    t0: CUTS.impact,
    t1: CUTS.pileup,
    anchor: FIRST,
    sway: 0.05,
    ease: 'none',
    focus: [0, 1, 4],
    keys: [
      k(0, [-1.0, 1.5, -7.4], [0.2, 1.4, 22], 56, 58),
      k(1, [-1.5, 1.7, -8.6], [0.3, 1.3, 18], 56, 62),
    ],
  },
  {
    // Over the median, rising: one car after another runs into the back of the queue.
    id: 'pileup',
    t0: CUTS.pileup,
    t1: CUTS.detect,
    anchor: null,
    sway: 0.03,
    ease: 'out',
    keys: [
      k(0, [-6.2, 2.2, -27], [0.6, 1.2, -5], 44, 112),
      k(1, [-6.6, 7.4, -39], [0.4, 1.0, -13], 44, 128),
    ],
  },
  {
    // Same road, with Kohra Kavach: the truck stops facing us; its phone wakes up.
    id: 'detect',
    t0: CUTS.detect,
    t1: CUTS.publish,
    anchor: null,
    sway: 0.02,
    ease: 'both',
    keys: [
      k(0, [-6.4, 2.6, 21], [0.3, 3.3, 1], 40, 120),
      k(1, [-5.2, 3.6, 16.5], [0.2, 4.2, 1.5], 40, 130),
    ],
  },
  {
    // Rise with the message to the AWS node high above the road.
    id: 'publish',
    t0: CUTS.publish,
    t1: CUTS.fanout,
    anchor: null,
    sway: 0,
    ease: 'both',
    keys: [
      k(0, [-5.2, 3.6, 16.5], [0.2, 4.2, 1.5], 40, 130),
      k(1, [-22, 62, 118], [0, 40, -40], 44, 760),
    ],
  },
  {
    // Overview: the warning fans down to every phone behind; the other carriageway hears nothing.
    id: 'fanout',
    t0: CUTS.fanout,
    t1: CUTS.spoken,
    anchor: null,
    sway: 0,
    ease: 'both',
    keys: [
      k(0, [-22, 62, 118], [0, 40, -40], 44, 760),
      k(0.5, [-27, 80, 150], [3, 0, -165], 40, 1150),
      k(1, [-25, 84, 158], [3, 0, -170], 40, 1150),
    ],
  },
  {
    // In the blue car, 300 m back: the phone speaks, the brake lamps come on.
    id: 'spoken',
    t0: CUTS.spoken,
    t1: CUTS.stop,
    anchor: HERO,
    sway: 0.03,
    ease: 'none',
    focus: [0, 1.4, 0],
    keys: [
      k(0, [-2.5, 1.75, -8.2], [0.1, 1.5, 3], 44, 120),
      k(1, [-2.9, 2.1, -9.6], [0.1, 1.4, 3], 44, 120),
    ],
  },
  {
    // The same angle as the pile-up: this time they stop.
    id: 'stop',
    t0: CUTS.stop,
    t1: CUTS.aerial,
    anchor: null,
    sway: 0.02,
    ease: 'none',
    keys: [
      k(0, [-6.3, 2.8, -38], [0.5, 1.2, -9], 44, 150),
      k(1, [-6.7, 6.0, -47], [0.4, 1.0, -15], 44, 170),
    ],
  },
  {
    // Up: the whole queue, standing, and the operator's side of the story.
    id: 'aerial',
    t0: CUTS.aerial,
    t1: CUTS.result,
    anchor: null,
    sway: 0,
    ease: 'both',
    keys: [k(0, [15, 26, 26], [-1, 0, -34], 42, 430), k(1, [21, 74, 8], [-2.5, 0, -52], 40, 560)],
  },
  {
    id: 'result',
    t0: CUTS.result,
    t1: CUTS.result + 10,
    anchor: null,
    sway: 0,
    ease: 'out',
    keys: [k(0, [21, 74, 8], [-2.5, 0, -52], 40, 560), k(1, [23, 96, 2], [-3, 0, -58], 40, 300)],
  },
];

export interface FilmPose {
  px: number;
  py: number;
  pz: number;
  lx: number;
  ly: number;
  lz: number;
  fov: number;
  vis: number;
  /** Focus point of the lens. */
  fx: number;
  fy: number;
  fz: number;
  shot: string;
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const smooth = (x: number): number => x * x * (3 - 2 * x);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

export function shotAt(t: number): Shot {
  for (const s of SHOTS) if (t < s.t1) return s;
  return SHOTS[SHOTS.length - 1]!;
}

/**
 * Camera pose at film time t. `anchorZ(i)` returns the road position of vehicle i right now.
 * `shake` (0..1) adds an impact jolt on top of the handheld sway.
 */
export function filmPose(
  t: number,
  anchorZ: (i: number) => number,
  shake = 0,
  out: FilmPose = newPose(),
): FilmPose {
  const s = shotAt(t);
  const raw = clamp01((t - s.t0) / (s.t1 - s.t0));
  const mode = s.ease ?? 'both';
  const u = mode === 'both' ? smooth(raw) : mode === 'out' ? raw * (2 - raw) : raw;
  let i = 0;
  while (i < s.keys.length - 2 && u > s.keys[i + 1]!.u) i++;
  const a = s.keys[i]!;
  const b = s.keys[i + 1]!;
  const f = clamp01((u - a.u) / (b.u - a.u));
  const z0 = s.anchor === null ? 0 : anchorZ(s.anchor);
  const sw = s.sway;
  const jolt = shake * 0.22;
  out.px = mix(a.p[0], b.p[0], f) + Math.sin(t * 0.9) * sw + Math.sin(t * 47) * jolt;
  out.py = mix(a.p[1], b.p[1], f) + Math.sin(t * 1.3 + 1) * sw * 0.6 + Math.sin(t * 61 + 2) * jolt;
  out.pz = mix(a.p[2], b.p[2], f) + z0;
  out.lx = mix(a.l[0], b.l[0], f) + Math.sin(t * 0.7 + 2) * sw * 0.5;
  out.ly = mix(a.l[1], b.l[1], f) + Math.sin(t * 53 + 1) * jolt * 0.6;
  out.lz = mix(a.l[2], b.l[2], f) + z0;
  out.fov = mix(a.fov, b.fov, f);
  // Visibility is interpolated in log space so thick-to-thin fades look even.
  out.vis = Math.exp(mix(Math.log(a.vis), Math.log(b.vis), f));
  if (s.focus) {
    out.fx = s.focus[0];
    out.fy = s.focus[1];
    out.fz = s.focus[2] + z0;
  } else {
    out.fx = out.lx;
    out.fy = out.ly;
    out.fz = out.lz;
  }
  out.shot = s.id;
  return out;
}

export function newPose(): FilmPose {
  return {
    px: 0,
    py: 2,
    pz: 0,
    lx: 0,
    ly: 1,
    lz: 10,
    fov: 45,
    vis: 100,
    fx: 0,
    fy: 1,
    fz: 10,
    shot: '',
  };
}

/** FogExp2 density for a display visibility: 5% contrast is left at the visibility distance. */
export function fogDensityFor(visM: number): number {
  return Math.sqrt(-Math.log(0.05)) / visM;
}
