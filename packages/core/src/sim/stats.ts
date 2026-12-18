/**
 * Small, deterministic statistics helpers for the Monte Carlo: mean, quantiles and percentile
 * bootstrap confidence intervals (plain and paired). Randomness only through an injected generator.
 */
import type { Xoshiro128 } from './rng.js';

export interface Interval {
  readonly low: number;
  readonly high: number;
}

export function mean(xs: ArrayLike<number>): number {
  if (xs.length === 0) return Number.NaN;
  let s = 0;
  for (let i = 0; i < xs.length; i++) s += xs[i]!;
  return s / xs.length;
}

/** Quantile of sorted data with linear interpolation (Hyndman & Fan type 7, as R and NumPy default). */
export function quantileSorted(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  if (!(q >= 0 && q <= 1)) throw new RangeError(`q must be in [0, 1], got ${q}`);
  const h = (n - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.min(n - 1, lo + 1);
  return sorted[lo]! + (h - lo) * (sorted[hi]! - sorted[lo]!);
}

export function median(xs: readonly number[]): number {
  return quantileSorted([...xs].sort((a, b) => a - b), 0.5);
}

function checkBootstrapArgs(resamples: number, confidence: number): void {
  if (!Number.isInteger(resamples) || resamples < 1) throw new RangeError(`resamples must be a positive integer`);
  if (!(confidence > 0 && confidence < 1)) throw new RangeError(`confidence must be in (0, 1)`);
}

/** Percentile bootstrap confidence interval of the mean. */
export function bootstrapMeanCi(
  xs: readonly number[],
  rng: Xoshiro128,
  resamples: number,
  confidence: number,
): Interval {
  checkBootstrapArgs(resamples, confidence);
  const n = xs.length;
  if (n === 0) return { low: Number.NaN, high: Number.NaN };
  const means = new Float64Array(resamples);
  for (let b = 0; b < resamples; b++) {
    let s = 0;
    for (let k = 0; k < n; k++) s += xs[rng.int(n)]!;
    means[b] = s / n;
  }
  means.sort();
  const alpha = (1 - confidence) / 2;
  return { low: quantileSorted(means, alpha), high: quantileSorted(means, 1 - alpha) };
}

export interface PairedInterval {
  /** CI of mean(treated - base). */
  readonly diff: Interval;
  /** CI of mean(treated) / mean(base) - 1, or null when the baseline mean is 0. */
  readonly relative: Interval | null;
}

/**
 * Paired percentile bootstrap: resample pair indices (common random numbers keep the pairs together),
 * so the run-to-run variance shared by both arms cancels.
 */
export function pairedBootstrapCi(
  base: readonly number[],
  treated: readonly number[],
  rng: Xoshiro128,
  resamples: number,
  confidence: number,
): PairedInterval {
  checkBootstrapArgs(resamples, confidence);
  if (base.length !== treated.length) throw new RangeError('paired samples must have equal length');
  const n = base.length;
  if (n === 0) return { diff: { low: Number.NaN, high: Number.NaN }, relative: null };
  const diffs = new Float64Array(resamples);
  const rels: number[] = [];
  for (let b = 0; b < resamples; b++) {
    let sb = 0;
    let st = 0;
    for (let k = 0; k < n; k++) {
      const idx = rng.int(n);
      sb += base[idx]!;
      st += treated[idx]!;
    }
    diffs[b] = (st - sb) / n;
    if (sb !== 0) rels.push(st / sb - 1);
  }
  diffs.sort();
  const alpha = (1 - confidence) / 2;
  const diff = { low: quantileSorted(diffs, alpha), high: quantileSorted(diffs, 1 - alpha) };
  if (mean(base) === 0 || rels.length === 0) return { diff, relative: null };
  rels.sort((a, c) => a - c);
  return { diff, relative: { low: quantileSorted(rels, alpha), high: quantileSorted(rels, 1 - alpha) } };
}
