/**
 * Camera script of the story film: a ground-level push-in behind the first follower, a rise over the
 * queue, then an aerial view that drifts slowly. Pure functions of film time and the follower's position.
 */
export interface FilmPose {
  readonly px: number;
  readonly py: number;
  readonly pz: number;
  readonly lx: number;
  readonly ly: number;
  readonly lz: number;
  readonly fov: number;
}

type V = readonly [number, number, number];
interface Key {
  readonly t: number;
  readonly p: V;
  readonly l: V;
  readonly fov: number;
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
export const ease = (x: number): number => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, k: number): number => a + (b - a) * k;

/** Shot A and B: relative to the first follower (x, y absolute, z relative to its position). */
const FOLLOW: readonly Key[] = [
  { t: 0, p: [-2.0, 1.9, -19], l: [0.3, 1.5, 46], fov: 58 },
  { t: 8.5, p: [-2.4, 2.4, -20], l: [0.2, 1.7, 36], fov: 58 },
  { t: 13, p: [-2.6, 5.2, -27], l: [0.4, 1.8, 14], fov: 56 },
];

/** Shot C and D: absolute world positions over the stopped queue. */
const ABSOLUTE: readonly Key[] = [
  { t: 13, p: [-2.6, 5.2, 688], l: [0.4, 1.8, 729], fov: 56 },
  { t: 20, p: [-22, 46, 622], l: [-1, 0, 702], fov: 50 },
  { t: 37, p: [20, 40, 652], l: [-1, 0, 716], fov: 50 },
  { t: 47, p: [12, 48, 640], l: [-1, 0, 716], fov: 50 },
];

function along(keys: readonly Key[], t: number, anchor: number): FilmPose {
  const first = keys[0]!;
  const last = keys[keys.length - 1]!;
  const tt = Math.min(Math.max(t, first.t), last.t);
  let i = 0;
  while (i < keys.length - 2 && tt > keys[i + 1]!.t) i++;
  const a = keys[i]!;
  const b = keys[i + 1]!;
  // Ease only the end of the very first and the very last segment so the camera never stops mid-film.
  const u = clamp01((tt - a.t) / (b.t - a.t));
  const k = i === 0 ? u * (2 - u) : i === keys.length - 2 ? u * u * (3 - 2 * u) : u;
  return {
    px: mix(a.p[0], b.p[0], k),
    py: mix(a.p[1], b.p[1], k),
    pz: mix(a.p[2], b.p[2], k) + anchor,
    lx: mix(a.l[0], b.l[0], k),
    ly: mix(a.l[1], b.l[1], k),
    lz: mix(a.l[2], b.l[2], k) + anchor,
    fov: mix(a.fov, b.fov, k),
  };
}

export function filmPose(t: number, followerS: number): FilmPose {
  const f = along(FOLLOW, t, followerS);
  const a = along(ABSOLUTE, t, 0);
  const w = ease((t - 13) / 6.5);
  // Small handheld sway while on the ground.
  const sway = (1 - w) * 0.05;
  return {
    px: mix(f.px, a.px, w) + Math.sin(t * 0.9) * sway,
    py: mix(f.py, a.py, w) + Math.sin(t * 1.3) * sway * 0.6,
    pz: mix(f.pz, a.pz, w),
    lx: mix(f.lx, a.lx, w),
    ly: mix(f.ly, a.ly, w),
    lz: mix(f.lz, a.lz, w),
    fov: mix(f.fov, a.fov, w),
  };
}

/** Display visibility in metres: ground fog first, thinned for the aerial so the queue can be seen. */
export function filmVisibility(t: number): number {
  return mix(mix(210, 300, ease((t - 9) / 10)), 1100, ease((t - 16) / 6));
}

/** Shot boundaries in seconds (also the caption boundaries in story.ts). */
export const SHOT = { ground: 0, truck: 8, v2v: 11.5, aerial: 20, compare: 37, end: 46 } as const;
