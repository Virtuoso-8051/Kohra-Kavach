/**
 * Seeded random numbers for the simulator. No Math.random anywhere: every draw comes from a
 * xoshiro128** stream whose seed is derived from (run seed, labels...). Independent substreams per
 * vehicle make COMMON RANDOM NUMBERS hold: a vehicle gets the same draws whatever the adoption
 * rate, visibility or the other vehicles do, so paired comparisons isolate the effect of Kavach.
 */

/** Stream labels (first label of every substream). Never renumber: results depend on them. */
export const STREAM = Object.freeze({
  vehicle: 1,
  customVehicle: 2,
  bootstrap: 3,
  monteCarloSeed: 4,
});

/** 32-bit integer finaliser (lowbias32, C. Wellons): every input bit affects every output bit. */
export function mix32(x: number): number {
  let h = x | 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** FNV-1a hash of a string to an unsigned 32-bit integer (for string labels such as config keys). */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function assertUint32(name: string, x: number): void {
  if (!Number.isInteger(x) || x < 0 || x > 0xffffffff) {
    throw new RangeError(`${name} must be an integer in [0, 2^32 - 1], got ${x}`);
  }
}

/** Derive a 32-bit seed for the substream (seed, ...labels). Order of labels matters. */
export function deriveSeed(seed: number, ...labels: readonly number[]): number {
  assertUint32('seed', seed);
  let h = mix32(seed ^ 0x9e3779b9);
  for (const label of labels) {
    assertUint32('label', label);
    h = mix32(h ^ mix32((label + 0x632be5ab) >>> 0));
  }
  return h;
}

const rotl = (x: number, k: number): number => (x << k) | (x >>> (32 - k));
const TWO_POW_32 = 4294967296;

/** xoshiro128** (Blackman & Vigna 2018), 32-bit output, period 2^128 - 1. */
export class Xoshiro128 {
  private s0: number;
  private s1: number;
  private s2: number;
  private s3: number;

  /** Seed the four state words with splitmix32 from one 32-bit seed. */
  constructor(seed: number) {
    assertUint32('seed', seed);
    let state = seed;
    const next = (): number => {
      state = (state + 0x9e3779b9) >>> 0;
      let z = state;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
      return (z ^ (z >>> 16)) >>> 0;
    };
    this.s0 = next();
    this.s1 = next();
    this.s2 = next();
    this.s3 = next();
    if ((this.s0 | this.s1 | this.s2 | this.s3) === 0) this.s0 = 1; // the all-zero state is a fixed point
  }

  /** Create a generator with an explicit state (used for the reference-vector test). */
  static fromState(a: number, b: number, c: number, d: number): Xoshiro128 {
    const g = new Xoshiro128(0);
    g.s0 = a >>> 0;
    g.s1 = b >>> 0;
    g.s2 = c >>> 0;
    g.s3 = d >>> 0;
    if ((g.s0 | g.s1 | g.s2 | g.s3) === 0) throw new RangeError('xoshiro128** state must not be all zero');
    return g;
  }

  /** Next unsigned 32-bit integer. */
  nextU32(): number {
    const s0 = this.s0;
    const s1 = this.s1;
    const result = Math.imul(rotl(Math.imul(s1, 5), 7), 9) >>> 0;
    const t = s1 << 9;
    let s2 = this.s2 ^ s0;
    let s3 = this.s3 ^ s1;
    this.s1 = (s1 ^ s2) >>> 0;
    this.s0 = (s0 ^ s3) >>> 0;
    s2 ^= t;
    s3 = rotl(s3, 11);
    this.s2 = s2 >>> 0;
    this.s3 = s3 >>> 0;
    return result;
  }

  /** Uniform in the open interval (0, 1): never exactly 0 or 1, so log() is always finite. */
  uniform(): number {
    return (this.nextU32() + 0.5) / TWO_POW_32;
  }

  /** Standard normal (Box-Muller). Always consumes exactly two uniforms, so draw counts are fixed. */
  normal(): number {
    const u1 = this.uniform();
    const u2 = this.uniform();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  /** Integer in [0, n). */
  int(n: number): number {
    if (!Number.isInteger(n) || n <= 0) throw new RangeError(`n must be a positive integer, got ${n}`);
    return Math.floor(this.uniform() * n);
  }
}

/** Generator for the substream (seed, ...labels). */
export function rngFor(seed: number, ...labels: readonly number[]): Xoshiro128 {
  return new Xoshiro128(deriveSeed(seed, ...labels));
}

/** Clip a standard-normal draw to ± limitSd. */
export function clipSd(z: number, limitSd: number): number {
  return z < -limitSd ? -limitSd : z > limitSd ? limitSd : z;
}

/** Log-normal value with the given median and log-space spread, from a standard-normal draw. */
export function lognormalFrom(z: number, median: number, sdLn: number): number {
  return median * Math.exp(sdLn * z);
}
