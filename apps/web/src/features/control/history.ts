/**
 * The 10-minute replay buffer: one frame per second of every vehicle and active hazard, held in
 * memory only (nothing is persisted or sent anywhere). The timeline scrubber replays it on the map.
 */
import type { HazardState } from '@kk/core/protocol';
import { lerp, lerpAngleDeg, type RenderVehicle } from './geometry';

export const HISTORY_WINDOW_MS = 10 * 60_000;
export const HISTORY_STEP_MS = 1000;
/** Do not show a vehicle that has no sample within this distance in time of the replay moment. */
const MAX_GAP_MS = 2500;

export interface HistoryVehicle extends RenderVehicle {
  corridor: string;
  cw: string;
}

export interface HistoryFrame {
  tMs: number;
  vehicles: HistoryVehicle[];
  hazards: HazardState[];
}

export interface HistoryMark {
  tMs: number;
  hazardId: string;
  status: HazardState['status'];
}

export class HistoryBuffer {
  private frames: HistoryFrame[] = [];

  constructor(
    private readonly windowMs = HISTORY_WINDOW_MS,
    private readonly stepMs = HISTORY_STEP_MS,
  ) {}

  get size(): number {
    return this.frames.length;
  }

  /** Seconds of history available (newest minus oldest). */
  spanS(): number {
    const f = this.frames;
    return f.length < 2 ? 0 : (f[f.length - 1]!.tMs - f[0]!.tMs) / 1000;
  }

  /** Add a frame; ignored if the previous one is less than a step old. Old frames are dropped. */
  capture(frame: HistoryFrame): boolean {
    const last = this.frames[this.frames.length - 1];
    if (last && frame.tMs - last.tMs < this.stepMs * 0.9) return false;
    this.frames.push(frame);
    const cutoff = frame.tMs - this.windowMs;
    let drop = 0;
    while (drop < this.frames.length - 1 && this.frames[drop]!.tMs < cutoff) drop++;
    if (drop > 0) this.frames.splice(0, drop);
    return true;
  }

  clear(): void {
    this.frames = [];
  }

  latestMs(): number | null {
    return this.frames[this.frames.length - 1]?.tMs ?? null;
  }

  /** Index of the last frame at or before tMs, or -1. */
  private indexAtOrBefore(tMs: number): number {
    let lo = 0;
    let hi = this.frames.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.frames[mid]!.tMs <= tMs) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  }

  /** The world at `tMs`: vehicles interpolated between the surrounding frames, hazards of the earlier one. */
  sample(
    tMs: number,
    corridor?: string,
  ): { vehicles: HistoryVehicle[]; hazards: HazardState[] } | null {
    const n = this.frames.length;
    if (n === 0) return null;
    const i = this.indexAtOrBefore(tMs);
    const a = this.frames[Math.max(0, i)]!;
    const b = this.frames[Math.min(n - 1, i + 1)]!;
    const span = b.tMs - a.tMs;
    const u = span > 0 ? Math.min(1, Math.max(0, (tMs - a.tMs) / span)) : 0;
    const next = new Map(b.vehicles.map((v) => [v.sid, v]));
    const out: HistoryVehicle[] = [];
    for (const v of a.vehicles) {
      if (corridor && v.corridor !== corridor) continue;
      const w = next.get(v.sid);
      if (!w || u === 0) {
        if (tMs - a.tMs <= MAX_GAP_MS) out.push(v);
        continue;
      }
      out.push({
        ...v,
        lat: lerp(v.lat, w.lat, u),
        lon: lerp(v.lon, w.lon, u),
        headingDeg: lerpAngleDeg(v.headingDeg, w.headingDeg, u),
        speedMps: lerp(v.speedMps, w.speedMps, u),
      });
    }
    const hazards = corridor ? a.hazards.filter((h) => h.corridor === corridor) : a.hazards;
    return { vehicles: out, hazards };
  }

  /** First frame in which each hazard appeared (and each status change), for timeline markers. */
  marks(corridor?: string): HistoryMark[] {
    const seen = new Map<string, HazardState['status']>();
    const out: HistoryMark[] = [];
    for (const f of this.frames) {
      for (const h of f.hazards) {
        if (corridor && h.corridor !== corridor) continue;
        if (seen.get(h.hazardId) !== h.status) {
          seen.set(h.hazardId, h.status);
          out.push({ tMs: f.tMs, hazardId: h.hazardId, status: h.status });
        }
      }
    }
    return out;
  }
}

export const history = new HistoryBuffer();
