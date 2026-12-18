/**
 * Clock offset against the server (plan §6.9): Cristian's algorithm, best of 5 by round trip,
 * refreshed every 2 minutes. offset = serverMs - (sent + rtt/2); serverNow = Date.now() + offset.
 * Every successful sync is a `clock` line on the bus (flight recorder). Latency samples use the
 * offset so `tReceive - tDetect` compares two phones on one (server) time base.
 */
import { TimeResponse } from '@kk/core/protocol';
import { create } from 'zustand';
import type { EventBus } from '../lib/events/bus';

export interface ClockSample {
  sentMs: number;
  receivedMs: number;
  serverMs: number;
}

export interface ClockEstimate {
  offsetMs: number;
  rttMs: number;
  /** Device time of the sync. */
  atMs: number;
  samples: number;
}

export const CLOCK_SYNC = {
  samples: 5,
  refreshMs: 120_000,
  retryMs: 15_000,
  timeoutMs: 5_000,
} as const;

/** Offset and RTT of one exchange (NTP-style midpoint). */
export function offsetOf(s: ClockSample): { offsetMs: number; rttMs: number } {
  const rttMs = Math.max(0, s.receivedMs - s.sentMs);
  return { offsetMs: s.serverMs - (s.sentMs + rttMs / 2), rttMs };
}

/** Best (lowest round trip) of the samples, or null if there are none. */
export function bestOffset(
  samples: readonly ClockSample[],
): { offsetMs: number; rttMs: number } | null {
  let best: { offsetMs: number; rttMs: number } | null = null;
  for (const s of samples) {
    if (!(s.receivedMs >= s.sentMs) || !Number.isFinite(s.serverMs)) continue;
    const o = offsetOf(s);
    if (!best || o.rttMs < best.rttMs) best = o;
  }
  return best;
}

export interface ClockState {
  estimate: ClockEstimate | null;
  syncing: boolean;
  error: string | null;
}

export const useClockStore = create<ClockState>(() => ({
  estimate: null,
  syncing: false,
  error: null,
}));

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** GET {apiBaseUrl}/v1/time -> serverMs. */
export function timeFetcher(apiBaseUrl: string, fetchImpl: FetchLike = (i, n) => fetch(i, n)) {
  const url = `${apiBaseUrl.replace(/\/+$/, '')}/v1/time`;
  return async (): Promise<number> => {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => ctrl?.abort(), CLOCK_SYNC.timeoutMs);
    try {
      const res = await fetchImpl(url, {
        cache: 'no-store',
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      if (!res.ok) throw new Error(`/v1/time HTTP ${res.status}`);
      return TimeResponse.parse(await res.json()).serverMs;
    } finally {
      clearTimeout(timer);
    }
  };
}

export interface ClockSyncOptions {
  fetchServerMs: () => Promise<number>;
  bus?: EventBus;
  now?: () => number;
  samples?: number;
  refreshMs?: number;
  retryMs?: number;
}

export class ClockSync {
  private readonly opts: ClockSyncOptions;
  private readonly now: () => number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private current: ClockEstimate | null = null;

  constructor(opts: ClockSyncOptions) {
    this.opts = opts;
    this.now = opts.now ?? (() => Date.now());
  }

  get estimate(): ClockEstimate | null {
    return this.current;
  }

  /** Server-time estimate now (device time when the offset is not known yet). */
  serverNow(): number {
    return this.now() + (this.current?.offsetMs ?? 0);
  }

  /** One sync round: up to N sequential exchanges, keep the best. */
  async syncOnce(): Promise<ClockEstimate | null> {
    useClockStore.setState({ syncing: true });
    const samples: ClockSample[] = [];
    let lastError: string | null = null;
    const n = this.opts.samples ?? CLOCK_SYNC.samples;
    for (let i = 0; i < n; i++) {
      const sentMs = this.now();
      try {
        const serverMs = await this.opts.fetchServerMs();
        samples.push({ sentMs, receivedMs: this.now(), serverMs });
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    const best = bestOffset(samples);
    if (best) {
      this.current = { ...best, atMs: this.now(), samples: samples.length };
      this.opts.bus?.emit({
        type: 'clock',
        tMs: this.now(),
        offsetMs: Math.round(best.offsetMs),
        rttMs: Math.round(best.rttMs),
      });
      useClockStore.setState({ estimate: this.current, syncing: false, error: null });
    } else {
      useClockStore.setState({ syncing: false, error: lastError ?? 'no clock samples' });
    }
    return best ? this.current : null;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.loop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async loop(): Promise<void> {
    if (!this.running) return;
    const ok = await this.syncOnce().catch(() => null);
    if (!this.running) return;
    const wait = ok
      ? (this.opts.refreshMs ?? CLOCK_SYNC.refreshMs)
      : (this.opts.retryMs ?? CLOCK_SYNC.retryMs);
    this.timer = setTimeout(() => void this.loop(), wait);
  }
}
