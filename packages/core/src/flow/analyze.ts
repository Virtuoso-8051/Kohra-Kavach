/**
 * Flow analysis (plan §6.5) over a window of Telemetry / TelemetryBatch messages:
 * - per band space-mean speed v_s = n / sum(1/v_i) (harmonic mean), vehicle count n, condition;
 * - LWR shockwave speed between adjacent bands w = (q2 - q1) / (k2 - k1), q = k v, with density k
 *   estimated from equipped counts divided by an assumed penetration (labelled as an estimate);
 * - pass and sighting observations over hazard heads for fusion.applyPassing.
 * Pure and deterministic: the caller passes nowMs.
 */
import { FlowState } from '../protocol/messages.js';
import type { FlowCondition, HazardState, Telemetry, TelemetryBatch } from '../protocol/messages.js';
import { BAND_LENGTH_M, bandOf } from '../protocol/topics.js';
import type { FusionObservation } from '../fusion/reducer.js';
import { isIgnoredCorridor } from '../fusion/params.js';
import { flowParams } from './params.js';
import type { FlowParams } from './params.js';

export interface FlowSample {
  readonly sid: string;
  readonly corridor: string;
  readonly cw: string;
  readonly chainageM: number;
  readonly lat: number;
  readonly lon: number;
  readonly speedMps: number;
  readonly tMs: number;
}

export interface BandFlow {
  readonly band: number;
  readonly n: number;
  readonly meanSpeedMps: number;
  readonly condition: FlowCondition;
  /** ESTIMATE: equipped vehicles / (penetration x band length), vehicles per metre. */
  readonly densityVehPerM: number;
  /** ESTIMATE: q = k v, vehicles per second. */
  readonly flowVehPerS: number;
}

export interface Shockwave {
  /** The downstream band of the pair: the shock sits at this band's upstream boundary. */
  readonly band: number;
  readonly speedMps: number;
}

/** Flatten Telemetry and TelemetryBatch messages into one sample per vehicle position. */
export function flowSamples(messages: Iterable<Telemetry | TelemetryBatch>): FlowSample[] {
  const out: FlowSample[] = [];
  for (const m of messages) {
    if (m.type === 'tel') {
      out.push({ sid: m.sid, corridor: m.corridor, cw: m.cw, chainageM: m.chainageM, lat: m.lat, lon: m.lon, speedMps: m.speedMps, tMs: m.tMs });
    } else {
      for (const v of m.vehicles) {
        out.push({ sid: v.sid, corridor: m.corridor, cw: m.cw, chainageM: v.chainageM, lat: v.lat, lon: v.lon, speedMps: v.speedMps, tMs: m.tMs });
      }
    }
  }
  return out;
}

/** Harmonic mean n / sum(1/v_i), each speed floored at floorMps. Empty input -> NaN. */
export function harmonicMeanSpeed(speedsMps: readonly number[], floorMps: number): number {
  if (speedsMps.length === 0) return NaN;
  let inv = 0;
  for (const v of speedsMps) inv += 1 / Math.max(floorMps, v);
  return speedsMps.length / inv;
}

export function flowCondition(meanSpeedMps: number, params: FlowParams = flowParams()): FlowCondition {
  if (meanSpeedMps < params.jamSpeedMps) return 'JAM';
  if (meanSpeedMps <= params.slowSpeedMps) return 'SLOW';
  return 'FREE';
}

/**
 * LWR shock speed between an upstream state (k1, v1) and a downstream state (k2, v2):
 * w = (k2 v2 - k1 v1) / (k2 - k1). Null when |k2 - k1| < minDensityDiff (no defined shock).
 */
export function lwrShockSpeed(k1: number, v1: number, k2: number, v2: number, minDensityDiff = 0): number | null {
  const dk = k2 - k1;
  if (Math.abs(dk) < Math.max(minDensityDiff, 1e-12)) return null;
  return (k2 * v2 - k1 * v1) / dk;
}

function inWindow(s: FlowSample, nowMs: number, params: FlowParams): boolean {
  return s.tMs <= nowMs && s.tMs >= nowMs - params.windowS * 1000;
}

/**
 * Per band statistics of one carriageway. Each vehicle's samples in a band are first reduced to
 * their harmonic mean (so a vehicle reporting more often does not weigh more), then the band speed
 * is the harmonic mean over vehicles. `lengthM` clips the last band of a shorter carriageway.
 */
export function bandFlows(
  samples: readonly FlowSample[],
  corridor: string,
  cw: string,
  nowMs: number,
  params: FlowParams = flowParams(),
  lengthM?: number,
): BandFlow[] {
  const perBand = new Map<number, Map<string, number[]>>();
  for (const s of samples) {
    if (s.corridor !== corridor || s.cw !== cw || !inWindow(s, nowMs, params)) continue;
    const band = bandOf(s.chainageM);
    const vehicles = perBand.get(band) ?? new Map<string, number[]>();
    const speeds = vehicles.get(s.sid) ?? [];
    speeds.push(s.speedMps);
    vehicles.set(s.sid, speeds);
    perBand.set(band, vehicles);
  }
  const out: BandFlow[] = [];
  for (const band of [...perBand.keys()].sort((a, b) => a - b)) {
    const vehicles = perBand.get(band) as Map<string, number[]>;
    const n = vehicles.size;
    if (n < params.minVehiclesPerBand) continue;
    const perVehicle = [...vehicles.values()].map((v) => harmonicMeanSpeed(v, params.harmonicFloorMps));
    const meanSpeedMps = harmonicMeanSpeed(perVehicle, params.harmonicFloorMps);
    const bandStart = band * BAND_LENGTH_M;
    const bandLen = lengthM === undefined ? BAND_LENGTH_M : Math.max(1, Math.min(BAND_LENGTH_M, lengthM - bandStart));
    const densityVehPerM = n / (params.penetrationAssumed * bandLen);
    out.push({ band, n, meanSpeedMps, condition: flowCondition(meanSpeedMps, params), densityVehPerM, flowVehPerS: densityVehPerM * meanSpeedMps });
  }
  return out;
}

/** Shock speeds between adjacent (index i, i+1) bands, clamped to the protocol's [-40, 40] m/s. */
export function shockwaves(bands: readonly BandFlow[], params: FlowParams = flowParams()): Shockwave[] {
  const sorted = [...bands].sort((a, b) => a.band - b.band);
  const out: Shockwave[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const up = sorted[i - 1] as BandFlow;
    const down = sorted[i] as BandFlow;
    if (down.band !== up.band + 1) continue;
    const w = lwrShockSpeed(up.densityVehPerM, up.meanSpeedMps, down.densityVehPerM, down.meanSpeedMps, params.minDensityDiffVehPerM);
    if (w === null) continue;
    out.push({ band: down.band, speedMps: Math.min(40, Math.max(-40, w)) });
  }
  return out;
}

/** FlowState for one carriageway, validated against the schema. */
export function analyzeFlow(
  messages: Iterable<Telemetry | TelemetryBatch>,
  corridor: string,
  cw: string,
  nowMs: number,
  params: FlowParams = flowParams(),
  lengthM?: number,
): FlowState {
  const bands = bandFlows(flowSamples(messages), corridor, cw, nowMs, params, lengthM);
  return FlowState.parse({
    v: 1,
    type: 'flow',
    corridor,
    cw,
    windowS: params.windowS,
    tMs: Math.round(nowMs),
    bands: bands.map((b) => ({ band: b.band, meanSpeedMps: Math.min(80, b.meanSpeedMps), n: b.n, condition: b.condition })),
    shockwaves: shockwaves(bands, params),
  });
}

export type HazardHead = Pick<HazardState, 'hazardId' | 'corridor' | 'cw' | 'headChainageM' | 'status'>;

/**
 * Observations for fusion.applyPassing from the window:
 * - `pass`: consecutive samples of one vehicle (at most maxPassGapS apart) bracket a hazard head
 *   (before < head <= after) with both speeds > passMinSpeedMps; speed = the lower of the two;
 * - `sighting`: the latest sample of every vehicle (fusion decides whether it is a member).
 * CLEARED hazards and ignored test corridors are skipped. Sorted by time, then sid.
 */
export function detectPasses(
  messages: Iterable<Telemetry | TelemetryBatch>,
  hazards: readonly HazardHead[],
  nowMs: number,
  params: FlowParams = flowParams(),
): FusionObservation[] {
  const bySid = new Map<string, FlowSample[]>();
  for (const s of flowSamples(messages)) {
    if (isIgnoredCorridor(s.corridor) || !inWindow(s, nowMs, params)) continue;
    const key = `${s.corridor}|${s.cw}|${s.sid}`;
    const list = bySid.get(key) ?? [];
    list.push(s);
    bySid.set(key, list);
  }
  const out: FusionObservation[] = [];
  const open = hazards.filter((h) => h.status !== 'CLEARED');
  for (const list of bySid.values()) {
    list.sort((a, b) => a.tMs - b.tMs);
    const last = list[list.length - 1] as FlowSample;
    out.push({ type: 'sighting', sid: last.sid, corridor: last.corridor, cw: last.cw, chainageM: last.chainageM, lat: last.lat, lon: last.lon, speedMps: last.speedMps, tMs: last.tMs });
    const reported = new Set<string>();
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1] as FlowSample;
      const b = list[i] as FlowSample;
      if (b.tMs - a.tMs > params.maxPassGapS * 1000) continue;
      const speed = Math.min(a.speedMps, b.speedMps);
      if (speed <= params.passMinSpeedMps) continue;
      for (const h of open) {
        if (h.corridor !== b.corridor || h.cw !== b.cw || reported.has(h.hazardId)) continue;
        if (a.chainageM < h.headChainageM && b.chainageM >= h.headChainageM) {
          reported.add(h.hazardId);
          out.push({ type: 'pass', hazardId: h.hazardId, sid: b.sid, speedMps: speed, tMs: b.tMs });
        }
      }
    }
  }
  return out.sort((x, y) => x.tMs - y.tMs || x.sid.localeCompare(y.sid) || x.type.localeCompare(y.type));
}
