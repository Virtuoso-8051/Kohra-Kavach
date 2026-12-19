/**
 * Geometry helpers of the landing background: a winding elevated highway through a misty valley.
 * Pure functions (deterministic noise, no randomness) so the scene is identical on every load.
 */
import * as THREE from 'three';

function hash(ix: number, iz: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ 0x5bd1e995;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function vnoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz);
  const b = hash(ix + 1, iz);
  const c = hash(ix, iz + 1);
  const d = hash(ix + 1, iz + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

export function fbm(x: number, z: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let f = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * vnoise(x * f, z * f);
    f *= 2.03;
    amp *= 0.5;
  }
  return sum;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Centre line of the highway; it winds along -z and rises and falls gently. */
export const ROAD_POINTS: readonly THREE.Vector3[] = Array.from({ length: 28 }, (_, i) => {
  const z = -i * 42;
  const x = 46 * Math.sin(i * 0.5) + 14 * Math.sin(i * 1.27 + 1);
  const y = 16 + 4 * Math.sin(i * 0.37) + 2 * Math.sin(i * 0.9);
  return new THREE.Vector3(x, y, z);
});
export const ROAD_CURVE = new THREE.CatmullRomCurve3([...ROAD_POINTS], false, 'catmullrom', 0.5);
export const ROAD_LEN = ROAD_CURVE.getLength();
export const Z_MIN = ROAD_POINTS[ROAD_POINTS.length - 1]!.z - 220;
export const Z_MAX = 260;

const TABLE = (() => {
  const n = 600;
  const xs = new Float32Array(n + 1);
  const ys = new Float32Array(n + 1);
  const zs = new Float32Array(n + 1);
  for (let i = 0; i <= n; i++) {
    const p = ROAD_CURVE.getPoint(i / n);
    xs[i] = p.x;
    ys[i] = p.y;
    zs[i] = p.z;
  }
  return { xs, ys, zs, n };
})();

/** Road centre (x, y) at a given z (the road is monotonic in z). Beyond the ends it is extended straight. */
export function roadAtZ(z: number): { x: number; y: number } {
  const { xs, ys, zs, n } = TABLE;
  if (z >= zs[0]!) return { x: xs[0]!, y: ys[0]! };
  if (z <= zs[n]!) return { x: xs[n]!, y: ys[n]! };
  let lo = 0;
  let hi = n;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (zs[mid]! > z) lo = mid;
    else hi = mid;
  }
  const f = (zs[lo]! - z) / (zs[lo]! - zs[hi]!);
  return { x: xs[lo]! + (xs[hi]! - xs[lo]!) * f, y: ys[lo]! + (ys[hi]! - ys[lo]!) * f };
}

/** Ground height: a flat valley floor under the road rising to frosted ridges either side. */
export function heightAt(x: number, z: number): number {
  const r = roadAtZ(z);
  const d = Math.abs(x - r.x);
  const floor = r.y - 11 + 3 * fbm(x * 0.02, z * 0.02, 2);
  const ramp = smooth(24, 230, d);
  const ridge = 1 - Math.abs(2 * fbm(x * 0.012 + 7, z * 0.012, 4) - 1);
  const mass = 60 + 150 * ridge * ridge + 50 * fbm(x * 0.03, z * 0.03, 3);
  return floor + ramp * mass + smooth(6, 40, d) * 4 * fbm(x * 0.09, z * 0.09, 2);
}

/** Scroll progress (0..1) to a position along the highway. */
export function cameraStop(u: number): { pos: THREE.Vector3; look: THREE.Vector3 } {
  const a = Math.min(Math.max(u, 0), 0.985);
  const p = ROAD_CURVE.getPointAt(a);
  const q = ROAD_CURVE.getPointAt(Math.min(0.999, a + 0.07));
  return {
    pos: p.clone().add(new THREE.Vector3(0, 15, 0)),
    look: q.clone().add(new THREE.Vector3(0, 1, 0)),
  };
}
