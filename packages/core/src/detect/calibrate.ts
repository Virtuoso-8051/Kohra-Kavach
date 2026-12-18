/**
 * Vehicle forward-axis calibration for a phone mounted in any orientation (plan §6.1 item 1).
 *
 * Least squares w = argmin Σ (w·a_k - vdot_k)² + λ|w|² over GPS intervals with |vdot| above a
 * threshold, where a_k is the mean gravity-free acceleration in the phone frame over the interval
 * and vdot_k the GPS speed change rate. The forward axis is u = w / |w|; the fit quality is the
 * uncentred R² = 1 - SSE / Σ vdot² (the model has no intercept). The fit restarts when the gravity
 * vector in the phone frame rotates by more than gravityResetDeg (the phone was moved).
 */
import type { DetectParams } from './params.js';

export type Vec3 = readonly [number, number, number];

export const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const norm3 = (a: Vec3): number => Math.sqrt(dot3(a, a));

/** Angle between two vectors in degrees (0 if either is zero). */
export function angleBetweenDeg(a: Vec3, b: Vec3): number {
  const na = norm3(a);
  const nb = norm3(b);
  if (na === 0 || nb === 0) return 0;
  const c = Math.max(-1, Math.min(1, dot3(a, b) / (na * nb)));
  return (Math.acos(c) * 180) / Math.PI;
}

/** Solve the symmetric 3x3 system M x = b (M given as [m00, m01, m02, m11, m12, m22]). Null if singular. */
export function solveSym3(m: readonly number[], b: Vec3): Vec3 | null {
  const [a, bb, c, d, e, f] = m as [number, number, number, number, number, number];
  // Cofactors of [[a, bb, c], [bb, d, e], [c, e, f]]
  const c00 = d * f - e * e;
  const c01 = -(bb * f - c * e);
  const c02 = bb * e - c * d;
  const det = a * c00 + bb * c01 + c * c02;
  const scale = Math.max(Math.abs(a), Math.abs(d), Math.abs(f), Number.MIN_VALUE);
  if (!(Math.abs(det) > 1e-12 * scale * scale * scale)) return null;
  const c11 = a * f - c * c;
  const c12 = -(a * e - bb * c);
  const c22 = a * d - bb * bb;
  return [
    (c00 * b[0] + c01 * b[1] + c02 * b[2]) / det,
    (c01 * b[0] + c11 * b[1] + c12 * b[2]) / det,
    (c02 * b[0] + c12 * b[1] + c22 * b[2]) / det,
  ];
}

export interface AxisFit {
  /** Unit forward axis in the phone frame. */
  readonly axis: Vec3;
  readonly r2: number;
  readonly pairs: number;
}

export class AxisCalibrator {
  private ata = [0, 0, 0, 0, 0, 0];
  private atb: [number, number, number] = [0, 0, 0];
  private btb = 0;
  private n = 0;
  private gravityRef: Vec3 | null = null;
  private fitCache: AxisFit | null | undefined;
  private readonly p: Pick<DetectParams, 'calibMinAbsAccelMps2' | 'calibMinPairs' | 'calibMinR2' | 'calibRidge' | 'gravityResetDeg'>;
  /** Number of resets caused by the phone moving (for the UI status chip). */
  resets = 0;

  constructor(params: Pick<DetectParams, 'calibMinAbsAccelMps2' | 'calibMinPairs' | 'calibMinR2' | 'calibRidge' | 'gravityResetDeg'>) {
    this.p = params;
  }

  get pairs(): number {
    return this.n;
  }

  reset(): void {
    this.ata = [0, 0, 0, 0, 0, 0];
    this.atb = [0, 0, 0];
    this.btb = 0;
    this.n = 0;
    this.gravityRef = null;
    this.fitCache = undefined;
  }

  /**
   * Track the gravity direction. Returns true when it rotated beyond the threshold, in which case
   * the fit was reset and the new direction becomes the reference.
   */
  observeGravity(g: Vec3): boolean {
    if (norm3(g) === 0) return false;
    if (this.gravityRef === null) {
      this.gravityRef = g;
      return false;
    }
    if (angleBetweenDeg(g, this.gravityRef) > this.p.gravityResetDeg) {
      this.reset();
      this.gravityRef = g;
      this.resets++;
      return true;
    }
    return false;
  }

  /** Add one GPS interval: mean phone-frame acceleration and the GPS speed change rate. */
  add(meanAccel: Vec3, vdotMps2: number): boolean {
    if (!Number.isFinite(vdotMps2) || Math.abs(vdotMps2) <= this.p.calibMinAbsAccelMps2) return false;
    if (!meanAccel.every(Number.isFinite)) return false;
    const [x, y, z] = meanAccel;
    this.ata[0]! += x * x;
    this.ata[1]! += x * y;
    this.ata[2]! += x * z;
    this.ata[3]! += y * y;
    this.ata[4]! += y * z;
    this.ata[5]! += z * z;
    this.atb[0] += x * vdotMps2;
    this.atb[1] += y * vdotMps2;
    this.atb[2] += z * vdotMps2;
    this.btb += vdotMps2 * vdotMps2;
    this.n++;
    this.fitCache = undefined;
    return true;
  }

  /** Current least-squares fit, or null with no pairs / a singular system. */
  fit(): AxisFit | null {
    if (this.fitCache !== undefined) return this.fitCache;
    let out: AxisFit | null = null;
    if (this.n > 0) {
      const lam = this.p.calibRidge;
      const m = [this.ata[0]! + lam, this.ata[1]!, this.ata[2]!, this.ata[3]! + lam, this.ata[4]!, this.ata[5]! + lam];
      const w = solveSym3(m, this.atb);
      const nw = w ? norm3(w) : 0;
      if (w && nw > 0) {
        // SSE = Σb² - 2 wᵀAᵀb + wᵀAᵀA w (computed from the sufficient statistics, without the ridge)
        const [a0, a1, a2, a3, a4, a5] = this.ata as [number, number, number, number, number, number];
        const Aw: Vec3 = [a0 * w[0] + a1 * w[1] + a2 * w[2], a1 * w[0] + a3 * w[1] + a4 * w[2], a2 * w[0] + a4 * w[1] + a5 * w[2]];
        const sse = Math.max(0, this.btb - 2 * dot3(w, this.atb) + dot3(w, Aw));
        const r2 = this.btb > 0 ? Math.max(0, Math.min(1, 1 - sse / this.btb)) : 0;
        out = { axis: [w[0] / nw, w[1] / nw, w[2] / nw], r2, pairs: this.n };
      }
    }
    this.fitCache = out;
    return out;
  }

  /** The fit, if it has enough pairs and a good enough R² to be used. */
  ready(): AxisFit | null {
    const f = this.fit();
    return f && f.pairs >= this.p.calibMinPairs && f.r2 >= this.p.calibMinR2 ? f : null;
  }
}
