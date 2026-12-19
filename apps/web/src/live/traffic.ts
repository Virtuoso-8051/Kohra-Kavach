/**
 * Other Kohra Kavach vehicles around me, for the Drive map. Subscribes (through the shared
 * transport: the app-wide RealtimeManager or the loopback broker) to the telemetry topics of my
 * carriageway from one band behind to two bands ahead, re-subscribing when my band changes.
 * Single-vehicle Telemetry and fleet TelemetryBatch messages are validated with the core schemas.
 */
import { lastBand } from '@kk/core/geo';
import { Telemetry, TelemetryBatch, topics, type Corridor } from '@kk/core/protocol';
import { z } from 'zod';
import { create } from 'zustand';
import type { LiveTransport } from './transport';

export const TRAFFIC_TUNING = {
  /** Bands behind / ahead of mine whose telemetry I listen to (bands are 2 km). */
  bandsBehind: 1,
  bandsAhead: 2,
  /** A vehicle not heard from for this long is dropped from the map. */
  staleMs: 6_000,
  /**
   * A telemetry message stamped (server time) longer ago than this is not shown at all: a message
   * delivered late after a link stall must not draw a vehicle where it was half a minute ago.
   */
  maxMessageAgeMs: 20_000,
  /** Most vehicles kept (nearest first). */
  max: 60,
} as const;

/** One other vehicle as last reported. */
export interface OtherVehicle {
  sid: string;
  cw: string;
  chainageM: number;
  lat: number;
  lon: number;
  speedMps: number;
  headingDeg: number | null;
  /** Device time (ms) the report arrived: drives the map's dead reckoning. */
  receivedMs: number;
  demo: boolean;
  /**
   * Another phone in my own vehicle (or right next to me, moving like me): shown as a "nearby"
   * count, never as the vehicle ahead and never an alarm source (see coLocation.ts).
   */
  coLocated?: boolean;
}

export const TelemetryMessage = z.discriminatedUnion('type', [Telemetry, TelemetryBatch]);
export type TelemetryMessage = z.infer<typeof TelemetryMessage>;

export interface TrafficState {
  vehicles: OtherVehicle[];
  bands: number[];
}

export const useTrafficStore = create<TrafficState>(() => ({ vehicles: [], bands: [] }));

export class TrafficWatcher {
  private readonly subs = new Map<string, () => void>();
  private readonly book = new Map<string, OtherVehicle>();
  private key: string | null = null;
  private disposed = false;

  constructor(
    private readonly o: {
      corridor: Corridor;
      sid: string;
      transport: LiveTransport;
      now?: () => number;
      /** Server-time estimate (ms): messages older than maxMessageAgeMs are ignored. */
      serverNow?: () => number;
    },
  ) {}

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  /** Follow my carriageway and band (null: keep the current subscriptions). */
  follow(pos: { cw: string; band: number } | null): void {
    if (this.disposed || !pos) return;
    const key = `${pos.cw}/${pos.band}`;
    if (key === this.key) return;
    this.key = key;
    const cw = this.o.corridor.carriageways.find((c) => c.id === pos.cw);
    if (!cw) return;
    const lo = Math.max(0, pos.band - TRAFFIC_TUNING.bandsBehind);
    const hi = Math.min(lastBand(cw), pos.band + TRAFFIC_TUNING.bandsAhead);
    const wanted: string[] = [];
    for (let b = lo; b <= hi; b++) wanted.push(topics.tel(this.o.corridor.id, pos.cw, b));
    for (const [topic, off] of this.subs)
      if (!wanted.includes(topic)) {
        off();
        this.subs.delete(topic);
      }
    for (const topic of wanted) {
      if (this.subs.has(topic)) continue;
      this.subs.set(
        topic,
        this.o.transport.subscribe(topic, TelemetryMessage, (m) => this.onMessage(m)),
      );
    }
  }

  get bands(): number[] {
    return [...this.subs.keys()].map((t) => Number(t.slice(t.lastIndexOf('/') + 1)));
  }

  onMessage(m: TelemetryMessage): void {
    if (this.disposed || m.corridor !== this.o.corridor.id) return;
    const receivedMs = this.now();
    const server = this.o.serverNow?.();
    if (server !== undefined && server - m.tMs > TRAFFIC_TUNING.maxMessageAgeMs) return;
    if (m.type === 'tel') {
      if (m.sid === this.o.sid) return;
      this.book.set(m.sid, {
        sid: m.sid,
        cw: m.cw,
        chainageM: m.chainageM,
        lat: m.lat,
        lon: m.lon,
        speedMps: m.speedMps,
        headingDeg: m.headingDeg,
        receivedMs,
        demo: m.demo,
      });
      return;
    }
    for (const v of m.vehicles) {
      if (v.sid === this.o.sid || v.crashed) continue;
      this.book.set(v.sid, {
        sid: v.sid,
        cw: m.cw,
        chainageM: v.chainageM,
        lat: v.lat,
        lon: v.lon,
        speedMps: v.speedMps,
        headingDeg: null,
        receivedMs,
        demo: m.demo,
      });
    }
  }

  /** Fresh vehicles, nearest to `nearChainageM` first. */
  list(nearChainageM: number | null = null): OtherVehicle[] {
    const now = this.now();
    const out: OtherVehicle[] = [];
    for (const [sid, v] of this.book) {
      if (now - v.receivedMs > TRAFFIC_TUNING.staleMs) this.book.delete(sid);
      else out.push(v);
    }
    if (nearChainageM !== null)
      out.sort(
        (a, b) => Math.abs(a.chainageM - nearChainageM) - Math.abs(b.chainageM - nearChainageM),
      );
    return out.slice(0, TRAFFIC_TUNING.max);
  }

  dispose(): void {
    this.disposed = true;
    for (const off of this.subs.values()) off();
    this.subs.clear();
    this.book.clear();
  }
}
