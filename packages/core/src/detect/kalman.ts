/**
 * Kalman filter on x = [v, a] (longitudinal speed and acceleration).
 *
 *   predict:  F = [[1, dt], [0, 1]],  Q = q [[dt³/3, dt²/2], [dt²/2, dt]],  q = sigma_jerk²
 *             (exact discretisation of continuous white jerk, so 50 small steps equal one big step)
 *   speed:    z = v(t_meas) = v - a·lag  =>  H = [1, -lag]   (lag = how far the measurement is
 *             behind the filter time; a speed averaged over an interval counts from its midpoint)
 *   accel:    z = a                       =>  H = [0, 1]
 */
import type { DetectParams } from './params.js';

export class SpeedKalman {
  private v = 0;
  private a = 0;
  private pvv = 0;
  private pva = 0;
  private paa = 0;
  private t: number | null = null;
  private readonly q: number;
  private readonly initAccelVar: number;

  constructor(params: Pick<DetectParams, 'jerkSigmaMps3' | 'kfInitAccelSigmaMps2'>) {
    this.q = params.jerkSigmaMps3 ** 2;
    this.initAccelVar = params.kfInitAccelSigmaMps2 ** 2;
  }

  get initialised(): boolean {
    return this.t !== null;
  }
  /** Filter time (epoch ms of the latest predict/update), or null before the first speed. */
  get timeMs(): number | null {
    return this.t;
  }
  get speedMps(): number {
    return this.v;
  }
  get accelMps2(): number {
    return this.a;
  }
  get speedSigmaMps(): number {
    return Math.sqrt(Math.max(0, this.pvv));
  }
  get accelSigmaMps2(): number {
    return Math.sqrt(Math.max(0, this.paa));
  }

  reset(): void {
    this.t = null;
    this.v = 0;
    this.a = 0;
    this.pvv = 0;
    this.pva = 0;
    this.paa = 0;
  }

  /** Propagate the state to tMs (no-op if tMs is not later than the filter time). */
  predict(tMs: number): void {
    if (this.t === null || !(tMs > this.t)) return;
    const dt = (tMs - this.t) / 1000;
    const q = this.q;
    this.v += this.a * dt;
    this.pvv += 2 * dt * this.pva + dt * dt * this.paa + (q * dt * dt * dt) / 3;
    this.pva += dt * this.paa + (q * dt * dt) / 2;
    this.paa += q * dt;
    this.t = tMs;
  }

  /**
   * Fuse a speed measurement taken at measTMs. avgWindowS > 0 marks a speed averaged over the
   * preceding window (derived from two fixes), which corresponds to the window's midpoint.
   * The first measurement initialises the filter.
   */
  updateSpeed(measTMs: number, speedMps: number, sigmaMps: number, avgWindowS = 0): void {
    if (!Number.isFinite(speedMps) || !(sigmaMps > 0) || !Number.isFinite(measTMs)) return;
    if (this.t === null) {
      this.t = measTMs;
      this.v = speedMps;
      this.a = 0;
      this.pvv = sigmaMps * sigmaMps;
      this.pva = 0;
      this.paa = this.initAccelVar;
      return;
    }
    this.predict(measTMs);
    const lag = Math.max(0, (this.t - measTMs) / 1000) + avgWindowS / 2;
    this.update(1, -lag, speedMps, sigmaMps * sigmaMps);
  }

  /** Fuse a longitudinal acceleration measurement (ignored until a speed has initialised the filter). */
  updateAccel(tMs: number, accelMps2: number, sigmaMps2: number): void {
    if (this.t === null || !Number.isFinite(accelMps2) || !(sigmaMps2 > 0)) return;
    this.predict(tMs);
    this.update(0, 1, accelMps2, sigmaMps2 * sigmaMps2);
  }

  private update(h1: number, h2: number, z: number, r: number): void {
    const n1 = h1 * this.pvv + h2 * this.pva;
    const n2 = h1 * this.pva + h2 * this.paa;
    const s = h1 * n1 + h2 * n2 + r;
    if (!(s > 0)) return;
    const y = z - (h1 * this.v + h2 * this.a);
    this.v += (n1 / s) * y;
    this.a += (n2 / s) * y;
    this.pvv = Math.max(0, this.pvv - (n1 * n1) / s);
    this.paa = Math.max(0, this.paa - (n2 * n2) / s);
    const lim = Math.sqrt(this.pvv * this.paa);
    this.pva = Math.max(-lim, Math.min(lim, this.pva - (n1 * n2) / s));
  }
}
