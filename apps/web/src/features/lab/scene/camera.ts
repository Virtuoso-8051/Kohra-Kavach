/** Camera presets as pure functions of the queue focus, the display visibility and the playback time. */

export type CameraPreset = 'drone' | 'flyin' | 'chase' | 'overhead' | 'orbit';

export interface Pose {
  readonly px: number;
  readonly py: number;
  readonly pz: number;
  readonly lx: number;
  readonly ly: number;
  readonly lz: number;
  /** True when the camera looks straight down (the road then runs left to right on screen). */
  readonly topDown: boolean;
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
export const smoothstep = (x: number): number => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/**
 * Low behind the queue tail, just off the right lane, looking down the road: arriving vehicles
 * pass under the camera. In thick fog the camera closes in so the tail stays inside what can be seen.
 */
export function chasePose(focus: number, displayVisibilityM: number): Pose {
  const back = Math.min(24, Math.max(8, displayVisibilityM * 0.42));
  return {
    px: focus - back,
    py: 2.6 + back * 0.24,
    pz: 5.4,
    lx: focus + 9,
    ly: 0.9,
    lz: -0.4,
    topDown: false,
  };
}

/**
 * The default view: a drone behind and beside the queue tail, looking down the road at an angle.
 * Arriving vehicles enter from the near left, the tail is in the middle of the picture and the
 * queue runs away to the right (the same left-to-right direction as the strip map under it).
 */
export function dronePose(focus: number): Pose {
  return {
    px: focus - DRONE_BACK_M,
    py: 10,
    pz: 13,
    lx: focus + 8,
    ly: 0.6,
    lz: -1,
    topDown: false,
  };
}
export const DRONE_BACK_M = 27;

/** Straight down; the road runs left to right. */
export function overheadPose(focus: number): Pose {
  const cx = focus - 10;
  return { px: cx, py: 58, pz: 0.01, lx: cx, ly: 0, lz: 0, topDown: true };
}

/**
 * Visibility the fog is DRAWN with. With "See through fog" on it is thinned for the viewer (never
 * thicker than the truth); the simulated drivers always see only `visibilityM`. Off = Koschmieder
 * exact, what a driver sees.
 */
export function displayVisibilityM(visibilityM: number, seeThrough: boolean): number {
  return seeThrough ? Math.max(visibilityM, SEE_THROUGH_BASE_M + 3 * visibilityM) : visibilityM;
}
export const SEE_THROUGH_BASE_M = 300;

/** Opening shot: high and far back, descending through the fog into the chase position. */
export function flyInPose(focus: number, displayVisibilityM: number, u: number): Pose {
  const e = smoothstep(u);
  const end = chasePose(focus, displayVisibilityM);
  const start: Pose = {
    px: focus - 170,
    py: 58,
    pz: 34,
    lx: focus + 30,
    ly: 0,
    lz: 0,
    topDown: false,
  };
  return {
    px: lerp(start.px, end.px, e),
    py: lerp(start.py, end.py, e),
    pz: lerp(start.pz, end.pz, e),
    lx: lerp(start.lx, end.lx, e),
    ly: lerp(start.ly, end.ly, e),
    lz: lerp(start.lz, end.lz, e),
    topDown: false,
  };
}

/** Slow orbit around the pile-up (used by the story's closing shot). */
export function cinematicOrbitPose(focus: number, angleRad: number): Pose {
  const r = 34;
  return {
    px: focus + 6 + Math.cos(angleRad) * r,
    py: 13,
    pz: Math.sin(angleRad) * r,
    lx: focus + 6,
    ly: 1,
    lz: 0,
    topDown: false,
  };
}

/** Seconds of playback the fly-in takes. */
export const FLY_IN_S = 12;
