/**
 * The film's shared per-frame state. The player owns the clock; the Director component (first in
 * the scene) advances it and fills in everything the other scene parts read: simulation sample,
 * camera pose, fog.
 */
import * as THREE from 'three';
import { filmPose, fogDensityFor, newPose, type FilmPose } from './filmCamera';
import {
  FILM_VEHICLES,
  N,
  hash01,
  laneX,
  newSample,
  runFilm,
  sampleFilm,
  type FilmRun,
  type FilmSample,
} from './filmSim';
import { FILM_END_S, FX, presence, simClock } from './timeline';

export interface FilmClock {
  /** Film time in seconds. */
  t: number;
  playing: boolean;
  /** Called on every rendered frame (for overlays that must move smoothly). */
  onFrame: ((t: number, deltaS: number) => void) | null;
  /** Called about twelve times a second while the time moves (for React state). */
  onTick: ((t: number) => void) | null;
  onEnd: (() => void) | null;
  /** Time of the sound track while it is audibly playing (then it leads the picture), else null. */
  audioTime: (() => number | null) | null;
}

export function newClock(): FilmClock {
  return { t: 0, playing: false, onFrame: null, onTick: null, onEnd: null, audioTime: null };
}

export interface Frame {
  t: number;
  run: FilmRun;
  simT: number;
  rate: number;
  smp: FilmSample;
  pose: FilmPose;
  fogDensity: number;
  /** World position and heading of every scripted vehicle this frame. */
  x: Float32Array;
  z: Float32Array;
  yaw: Float32Array;
  shake: number;
}

export function newFrame(): Frame {
  return {
    t: 0,
    run: runFilm('without'),
    simT: 0,
    rate: 1,
    smp: newSample(),
    pose: newPose(),
    fogDensity: 0.02,
    x: new Float32Array(N),
    z: new Float32Array(N),
    yaw: new Float32Array(N),
    shake: 0,
  };
}

const easeOut = (x: number): number => {
  const c = Math.min(1, Math.max(0, x));
  return 1 - (1 - c) * (1 - c);
};

/** After an impact a car is knocked a little sideways and out of line (deterministic per car). */
export function crashOffset(run: FilmRun, i: number, simT: number): { yaw: number; dx: number } {
  const ct = run.crashT[i]!;
  if (!(simT > ct)) return { yaw: 0, dx: 0 };
  const heavy = FILM_VEHICLES[i]!.massT > 8;
  const k = easeOut((simT - ct) / 0.9);
  const sign = hash01(i * 17 + 3) > 0.5 ? 1 : -1;
  const mag = heavy ? 0.012 : 0.07 + hash01(i * 17 + 5) * 0.13;
  return { yaw: sign * mag * k, dx: sign * (heavy ? 0.03 : 0.25 + hash01(i * 17 + 7) * 0.4) * k };
}

/** Fills the frame for film time t (pure: the same t always gives the same frame). */
export function computeFrame(f: Frame, t: number): Frame {
  const tt = Math.min(Math.max(t, 0), FILM_END_S);
  const c = simClock(tt);
  f.t = tt;
  f.run = runFilm(c.run);
  f.simT = c.simT;
  f.rate = c.rate;
  sampleFilm(f.run, c.simT, f.smp);
  let shake = 0;
  for (let i = 0; i < N; i++) {
    const off = crashOffset(f.run, i, c.simT);
    f.x[i] = laneX(FILM_VEHICLES[i]!.lane) + off.dx;
    f.z[i] = f.smp.s[i]!;
    f.yaw[i] = off.yaw;
  }
  filmPose(tt, (i) => f.smp.s[i]!, 0, f.pose);
  for (const m of f.run.impacts) {
    const dt = c.simT - m.t;
    if (dt < 0 || dt > 1.2 || m.dv < 4) continue;
    const dist = Math.hypot(f.pose.px - laneX(FILM_VEHICLES[m.hit]!.lane), f.pose.pz - m.s);
    shake += Math.min(1, m.dv / 11) * Math.exp(-dt * 4.5) * (1 / (1 + dist / 14));
  }
  f.shake = Math.min(1, shake);
  if (f.shake > 0.001) filmPose(tt, (i) => f.smp.s[i]!, f.shake, f.pose);
  // White-out between the two runs: the fog closes in completely, then opens on the same road.
  const w = presence(FX.whiteout, tt);
  const vis = Math.exp(Math.log(f.pose.vis) * (1 - w) + Math.log(9) * w);
  f.fogDensity = fogDensityFor(vis);
  return f;
}

export const FOG_COLOR = new THREE.Color('#d6dde5');
