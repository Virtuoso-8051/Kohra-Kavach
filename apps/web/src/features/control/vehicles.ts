/**
 * Live vehicle tracks for the Control Room. Deliberately NOT React state: telemetry arrives at up to
 * hundreds of messages per second (Ghost Fleet), and the map reads the book every frame while the
 * side panel samples it once per second.
 */
import { carriagewayOf, pointAtChainage } from '@kk/core/geo';
import type { Corridor, Telemetry, TelemetryBatch } from '@kk/core/protocol';
import { ingestSample, type VehicleTrack } from './geometry';

export type { VehicleTrack };

/** A vehicle silent for this long is dropped from the map. */
export const VEHICLE_STALE_MS = 20_000;
/** A vehicle counts as "online" if heard from within this window. */
export const VEHICLE_ONLINE_MS = 10_000;

const corridors = new Map<string, Corridor>();

/** Register loaded geometry so batch vehicles (no heading) can be oriented along the road. */
export function registerCorridor(corridor: Corridor): void {
  corridors.set(corridor.id, corridor);
}

/** Loaded corridor geometry by id (undefined until it has been loaded). */
export function corridorOf(id: string): Corridor | undefined {
  return corridors.get(id);
}

export function roadBearingAt(
  corridorId: string,
  cw: string,
  chainageM: number,
): number | undefined {
  const c = corridors.get(corridorId);
  const w = c ? carriagewayOf(c, cw) : undefined;
  if (!w) return undefined;
  try {
    return pointAtChainage(w, chainageM).bearingDeg;
  } catch {
    return undefined;
  }
}

export class VehicleBook {
  private readonly tracks = new Map<string, VehicleTrack>();

  ingestTelemetry(t: Telemetry, nowMs: number): void {
    this.put(
      {
        sid: t.sid,
        corridor: t.corridor,
        cw: t.cw,
        chainageM: t.chainageM,
        lat: t.lat,
        lon: t.lon,
        speedMps: t.speedMps,
        accelMps2: t.accelMps2,
        headingDeg: t.headingDeg,
        src: t.src,
        demo: t.demo,
      },
      nowMs,
    );
  }

  ingestBatch(b: TelemetryBatch, nowMs: number): void {
    for (const v of b.vehicles) {
      this.put(
        {
          sid: v.sid,
          corridor: b.corridor,
          cw: b.cw,
          chainageM: v.chainageM,
          lat: v.lat,
          lon: v.lon,
          speedMps: v.speedMps,
          accelMps2: v.accelMps2,
          roadBearingDeg: roadBearingAt(b.corridor, b.cw, v.chainageM),
          src: b.src,
          demo: b.demo,
          crashed: v.crashed,
          vclass: v.vclass,
        },
        nowMs,
      );
    }
  }

  private put(sample: Parameters<typeof ingestSample>[1], nowMs: number): void {
    this.tracks.set(sample.sid, ingestSample(this.tracks.get(sample.sid), sample, nowMs));
  }

  /** Drop silent vehicles; returns how many were removed. */
  prune(nowMs: number): number {
    let n = 0;
    for (const [sid, t] of this.tracks) {
      if (nowMs - t.recvMs > VEHICLE_STALE_MS) {
        this.tracks.delete(sid);
        n++;
      }
    }
    return n;
  }

  values(): IterableIterator<VehicleTrack> {
    return this.tracks.values();
  }

  get(sid: string): VehicleTrack | undefined {
    return this.tracks.get(sid);
  }

  get size(): number {
    return this.tracks.size;
  }

  onlineCount(nowMs: number): number {
    let n = 0;
    for (const t of this.tracks.values()) if (nowMs - t.recvMs <= VEHICLE_ONLINE_MS) n++;
    return n;
  }

  /** Online vehicles split into real devices and virtual (Ghost Fleet) ones, optionally filtered. */
  protectedNow(
    nowMs: number,
    keep?: (t: VehicleTrack) => boolean,
  ): { real: number; virtual: number } {
    let real = 0;
    let virtual = 0;
    for (const t of this.tracks.values()) {
      if (nowMs - t.recvMs > VEHICLE_ONLINE_MS) continue;
      if (keep && !keep(t)) continue;
      if (t.src === 'ghost' || t.demo) virtual++;
      else real++;
    }
    return { real, virtual };
  }

  clear(): void {
    this.tracks.clear();
  }
}

export const vehicleBook = new VehicleBook();
