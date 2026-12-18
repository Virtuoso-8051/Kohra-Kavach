/**
 * Crash particles as a pure function of time (so scrubbing and replay are exact): a short burst of
 * sparks and a puff of dust at every collision contact point.
 */
import type { CollisionEvent } from '@kk/core/sim';

export const BURST_SECONDS = 1.5;
export const SPARKS_PER_EVENT = 26;
export const DUST_PER_EVENT = 10;
export const MAX_EVENTS = 12;
export const MAX_SPARKS = SPARKS_PER_EVENT * MAX_EVENTS;
export const MAX_DUST = DUST_PER_EVENT * MAX_EVENTS;

const GRAVITY = 9.8;

const hash01 = (a: number, b: number, c: number): number => {
  let h = Math.imul(a + 1, 2654435761) ^ Math.imul(b + 17, 40503) ^ Math.imul(c + 3, 2246822519);
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
};

export interface ParticleBuffers {
  readonly sparkPos: Float32Array;
  readonly sparkCol: Float32Array;
  readonly dustPos: Float32Array;
  readonly dustCol: Float32Array;
}

export function createParticleBuffers(): ParticleBuffers {
  return {
    sparkPos: new Float32Array(MAX_SPARKS * 3),
    sparkCol: new Float32Array(MAX_SPARKS * 3),
    dustPos: new Float32Array(MAX_DUST * 3),
    dustCol: new Float32Array(MAX_DUST * 3),
  };
}

/** Colours the particles fade towards as they age (the haze, so they dissolve into the fog). */
export interface FadeTo {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/**
 * Fill the buffers for time `timeS`. `laneZ` maps a lane to the lateral position. Returns how many
 * sparks and dust particles are alive (use as the draw range).
 */
export function fillBursts(
  events: readonly CollisionEvent[],
  timeS: number,
  laneZ: (lane: number) => number,
  fade: FadeTo,
  buf: ParticleBuffers,
): { sparks: number; dust: number } {
  let s = 0;
  let d = 0;
  let used = 0;
  for (let ei = events.length - 1; ei >= 0 && used < MAX_EVENTS; ei--) {
    const e = events[ei]!;
    const age = timeS - e.tS;
    if (age < 0 || age >= BURST_SECONDS) continue;
    used++;
    const k = age / BURST_SECONDS;
    const x0 = e.xM - 0.4;
    const z0 = laneZ(e.lane);
    for (let p = 0; p < SPARKS_PER_EVENT; p++) {
      const theta = hash01(ei, p, 1) * Math.PI * 2;
      const elev = 0.25 + hash01(ei, p, 2) * 1.1;
      const speed = 3 + hash01(ei, p, 3) * 8;
      const vx = Math.cos(theta) * Math.cos(elev) * speed;
      const vz = Math.sin(theta) * Math.cos(elev) * speed;
      const vy = Math.sin(elev) * speed;
      const y = Math.max(0.05, 0.9 + vy * age - 0.5 * GRAVITY * age * age);
      sparkWrite(
        buf,
        s++,
        x0 + vx * age,
        y,
        z0 + vz * age,
        1,
        0.55 + 0.35 * (1 - k),
        0.12,
        k,
        fade,
      );
    }
    for (let p = 0; p < DUST_PER_EVENT; p++) {
      const theta = hash01(ei, p, 4) * Math.PI * 2;
      const speed = 0.8 + hash01(ei, p, 5) * 2.2;
      const rise = 0.6 + hash01(ei, p, 6) * 1.4;
      dustWrite(
        buf,
        d++,
        x0 + Math.cos(theta) * speed * age,
        0.8 + rise * age,
        z0 + Math.sin(theta) * speed * age,
        0.42,
        k,
        fade,
      );
    }
  }
  return { sparks: s, dust: d };
}

function sparkWrite(
  buf: ParticleBuffers,
  i: number,
  x: number,
  y: number,
  z: number,
  r: number,
  g: number,
  b: number,
  k: number,
  fade: FadeTo,
): void {
  const f = k * k;
  buf.sparkPos[i * 3] = x;
  buf.sparkPos[i * 3 + 1] = y;
  buf.sparkPos[i * 3 + 2] = z;
  buf.sparkCol[i * 3] = r + (fade.r - r) * f;
  buf.sparkCol[i * 3 + 1] = g + (fade.g - g) * f;
  buf.sparkCol[i * 3 + 2] = b + (fade.b - b) * f;
}

function dustWrite(
  buf: ParticleBuffers,
  i: number,
  x: number,
  y: number,
  z: number,
  grey: number,
  k: number,
  fade: FadeTo,
): void {
  buf.dustPos[i * 3] = x;
  buf.dustPos[i * 3 + 1] = y;
  buf.dustPos[i * 3 + 2] = z;
  buf.dustCol[i * 3] = grey + (fade.r - grey) * k;
  buf.dustCol[i * 3 + 1] = grey + (fade.g - grey) * k;
  buf.dustCol[i * 3 + 2] = grey + (fade.b - grey) * k;
}
