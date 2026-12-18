/** Camera presets as pure functions of the queue focus, the display visibility and the playback time. */

export type CameraPreset = 'flyin' | 'chase' | 'overhead' | 'orbit';

export interface Pose {
  readonly px: number;
  readonly py: number;
  readonly pz: number;
  readonly lx: number;
  readonly ly: number;
  readonly lz: number;
  /** True when the camera looks straight down (up vector along the road). */
  readonly topDown: boolean;
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
export const smoothstep = (x: number): number => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Behind the platoon, above the right lane, looking down the road. */
export function chasePose(focus: number, displayVisibilityM: number): Pose {
  const back = Math.min(40, Math.max(14, displayVisibilityM * 0.55));
  return {
    px: focus - back,
    py: 5.6 + back * 0.12,
    pz: 4.4,
    lx: focus + 8,
    ly: 0.8,
    lz: 0,
    topDown: false,
  };
}

/** Straight down, aligned with the road. */
export function overheadPose(focus: number): Pose {
  return { px: focus + 6, py: 42, pz: 0.01, lx: focus + 6, ly: 0, lz: 0, topDown: true };
}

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
