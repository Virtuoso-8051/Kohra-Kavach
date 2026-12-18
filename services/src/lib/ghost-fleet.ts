/**
 * Ghost Fleet logic (plan §6.8), free of I/O so it is unit-tested directly:
 *   - planFleet: place a core/sim road window on a REAL carriageway (simulator x -> chainage =
 *     offsetM + x) and size it from the requested vehicle count;
 *   - telemetryBatches: one TelemetryBatch per band (<= 250 vehicles each) from a snapshot;
 *   - FleetHistory + toHazardReport: HazardReports for the stops and hard brakes the simulator's
 *     equipped phones detect (the simulator decides who reports: equipped vehicles only).
 * Every message is validated against the shared protocol schema before it leaves.
 */
import { randomUUID } from 'node:crypto';
import { detectParams, eventConfidence } from '@kk/core/detect';
import { pointAtChainage } from '@kk/core/geo';
import { HazardReport, PROTOCOL_VERSION, TelemetryBatch, bandOf, topics } from '@kk/core/protocol';
import type { Carriageway, Corridor, HazardKind, ScenarioRequest, TelemetryBatchVehicle } from '@kk/core/protocol';
import { SIM_SCENARIO_PARAMS, buildScenario } from '@kk/core/sim';
import type { HazardReportEvent, SimConfig, SimSnapshot } from '@kk/core/sim';

/** Lanes per carriageway of the corridors we cover (Yamuna Expressway: 6-lane; Highway A test-highway-b: 4-lane divided). */
export const LANES_BY_CORRIDOR: Readonly<Record<string, number>> = { 'yamuna-exp': 3, 'test-highway-b': 2 };
export const DEFAULT_LANES = 2;

/** Initial density used to size the road window (the Fog Lab default, SIM_SCENARIO_PARAMS). */
export const FLEET_DENSITY_VEH_PER_KM_PER_LANE = SIM_SCENARIO_PARAMS.scenarioDensityVehPerKmPerLane.value;
/** Density cap when a short carriageway must hold many vehicles (still below jam density). */
export const FLEET_MAX_DENSITY = 60;
export const FLEET_MIN_ROAD_M = 1000;
/**
 * ENGINEERING: share of the window upstream of the stop. The simulator has no inflow, so most of
 * the fleet starts upstream and keeps arriving at the queue for the whole run (the Fog Lab uses
 * 1/3 because its runs are short).
 */
export const FLEET_TRIGGER_FRACTION = 0.75;
/** IMD: fog means visibility below 1000 m; the simulated phones run in fog mode below that. */
export const FOG_MODE_BELOW_M = 1000;
/** Seconds of history for "speed before" and "peak deceleration" of a report. */
export const REPORT_HISTORY_S = 10;
/** Telemetry vehicles per message (TelemetryBatch schema maximum). */
export const MAX_VEHICLES_PER_BATCH = 250;

export interface FleetPlan {
  corridor: string;
  cw: string;
  lanes: number;
  /** Chainage of simulator x = 0. */
  offsetM: number;
  roadLengthM: number;
  densityVehPerKmPerLane: number;
  triggerPositionM: number;
  fogMode: boolean;
  config: SimConfig;
}

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

export function planFleet(req: ScenarioRequest, corridor: Corridor, carriageway: Carriageway): FleetPlan {
  const lanes = LANES_BY_CORRIDOR[corridor.id] ?? DEFAULT_LANES;
  const cwLength = carriageway.lengthM;
  const wanted = (req.vehicles / (lanes * FLEET_DENSITY_VEH_PER_KM_PER_LANE)) * 1000;
  const roadLengthM = Math.floor(clamp(wanted, Math.min(FLEET_MIN_ROAD_M, cwLength), cwLength));
  const densityVehPerKmPerLane = clamp(req.vehicles / (lanes * (roadLengthM / 1000)), 1, FLEET_MAX_DENSITY);
  const offsetM = clamp(req.triggerChainageM - FLEET_TRIGGER_FRACTION * roadLengthM, 0, Math.max(0, cwLength - roadLengthM));
  const triggerPositionM = clamp(req.triggerChainageM - offsetM, Math.min(50, roadLengthM / 2), Math.max(roadLengthM - 50, roadLengthM / 2));
  const config = buildScenario({
    seed: req.seed,
    lanes,
    roadLengthM,
    densityVehPerKmPerLane,
    visibilityM: req.visibilityM,
    adoption: req.adoption,
    durationS: req.durationS,
    // Fleet-first demo: the stalled truck runs Kavach, so the scripted stop is always reported.
    trigger: { atS: req.triggerAtS, positionM: triggerPositionM, vclass: 'TRUCK', equipped: true },
    reporting: 'equipped',
  });
  return {
    corridor: corridor.id,
    cw: carriageway.id,
    lanes,
    offsetM,
    roadLengthM,
    densityVehPerKmPerLane,
    triggerPositionM,
    fogMode: req.visibilityM < FOG_MODE_BELOW_M,
    config,
  };
}

/** Anonymous per-run session ids: "gh" + last 8 run-id characters + vehicle number. */
export function sidPrefixOf(runId: string): string {
  return `gh${runId.replace(/[^A-Za-z0-9]/g, '').slice(-8)}v`;
}

const r6 = (x: number): number => Math.round(x * 1e6) / 1e6;
const r2 = (x: number): number => Math.round(x * 100) / 100;

export interface Published<T> {
  topic: string;
  payload: T;
}

/** Position of a simulated vehicle on the real road. */
export function placeOnRoad(plan: FleetPlan, carriageway: Carriageway, xM: number): { chainageM: number; lat: number; lon: number } {
  const chainageM = clamp(plan.offsetM + xM, 0, carriageway.lengthM);
  const p = pointAtChainage(carriageway, chainageM);
  return { chainageM: r2(chainageM), lat: r6(p.lat), lon: r6(p.lon) };
}

/** One TelemetryBatch per band and chunk of <= 250 vehicles; exited vehicles are left out. */
export function telemetryBatches(
  plan: FleetPlan,
  carriageway: Carriageway,
  snap: SimSnapshot,
  sidPrefix: string,
  tMs: number,
): Array<Published<TelemetryBatch>> {
  const byBand = new Map<number, TelemetryBatchVehicle[]>();
  for (const v of snap.vehicles) {
    if (v.exited) continue;
    const pos = placeOnRoad(plan, carriageway, v.xM);
    const band = bandOf(pos.chainageM);
    const list = byBand.get(band) ?? [];
    list.push({
      sid: `${sidPrefix}${v.id}`,
      chainageM: pos.chainageM,
      lat: pos.lat,
      lon: pos.lon,
      speedMps: r2(clamp(v.speedMps, 0, 80)),
      accelMps2: r2(clamp(v.accelMps2, -20, 20)),
      vclass: v.vclass,
      equipped: v.equipped,
      ...(v.crashed ? { crashed: true } : {}),
    });
    byBand.set(band, list);
  }
  const out: Array<Published<TelemetryBatch>> = [];
  for (const [band, vehicles] of [...byBand.entries()].sort((a, b) => a[0] - b[0])) {
    for (let k = 0; k < vehicles.length; k += MAX_VEHICLES_PER_BATCH) {
      const payload = TelemetryBatch.parse({
        v: PROTOCOL_VERSION,
        type: 'telb',
        src: 'ghost',
        corridor: plan.corridor,
        cw: plan.cw,
        band,
        demo: true,
        tMs,
        vehicles: vehicles.slice(k, k + MAX_VEHICLES_PER_BATCH),
      });
      out.push({ topic: topics.tel(plan.corridor, plan.cw, band), payload });
    }
  }
  return out;
}

/** Rolling per-vehicle history of speed and deceleration at 1 Hz (for report fields). */
export class FleetHistory {
  private readonly speed: Float32Array;
  private readonly decel: Float32Array;
  private slot = 0;

  constructor(
    private readonly vehicles: number,
    private readonly seconds: number = REPORT_HISTORY_S,
  ) {
    this.speed = new Float32Array(vehicles * seconds);
    this.decel = new Float32Array(vehicles * seconds);
  }

  /** Record one 1 Hz sample of every vehicle. */
  record(snap: SimSnapshot): void {
    this.slot = (this.slot + 1) % this.seconds;
    for (const v of snap.vehicles) {
      if (v.id >= this.vehicles) continue;
      const k = v.id * this.seconds;
      const prev = this.speed[k + ((this.slot + this.seconds - 1) % this.seconds)]!;
      this.speed[k + this.slot] = v.speedMps;
      this.decel[k + this.slot] = Math.max(0, -v.accelMps2, prev - v.speedMps);
    }
  }

  maxSpeed(id: number): number {
    let m = 0;
    for (let s = 0; s < this.seconds; s++) m = Math.max(m, this.speed[id * this.seconds + s] ?? 0);
    return m;
  }

  peakDecel(id: number): number {
    let m = 0;
    for (let s = 0; s < this.seconds; s++) m = Math.max(m, this.decel[id * this.seconds + s] ?? 0);
    return m;
  }
}

/** Simulator report kinds -> protocol kinds (a crashed vehicle is a stopped obstacle). */
export function reportKindOf(kind: HazardReportEvent['kind']): HazardKind {
  return kind === 'HARD_BRAKE' ? 'HARD_BRAKE' : 'STOPPED';
}

const DETECT = detectParams();

export function toHazardReport(
  plan: FleetPlan,
  carriageway: Carriageway,
  event: HazardReportEvent,
  snap: SimSnapshot,
  history: FleetHistory,
  sidPrefix: string,
  seq: number,
  tDetectMs: number,
): Published<HazardReport> {
  const pos = placeOnRoad(plan, carriageway, event.xM);
  const band = bandOf(pos.chainageM);
  const now = snap.vehicles[event.vehicleId];
  const speedNow = now?.speedMps ?? 0;
  const speedBeforeMps = clamp(Math.max(history.maxSpeed(event.vehicleId), speedNow), 0, 80);
  const peakDecelMps2 = clamp(history.peakDecel(event.vehicleId), 0, 20);
  const eventConf = eventConfidence(DETECT, { peakDecelMps2, speedDropMps: Math.max(0, speedBeforeMps - speedNow), matchConf: 1, fogMode: plan.fogMode });
  const payload = HazardReport.parse({
    v: PROTOCOL_VERSION,
    type: 'rep',
    eventId: randomUUID(),
    sid: `${sidPrefix}${event.vehicleId}`,
    src: 'ghost',
    kind: reportKindOf(event.kind),
    corridor: plan.corridor,
    cw: plan.cw,
    band,
    chainageM: pos.chainageM,
    lat: pos.lat,
    lon: pos.lon,
    speedBeforeMps: r2(speedBeforeMps),
    peakDecelMps2: r2(peakDecelMps2),
    matchConf: 1,
    eventConf: Math.round(eventConf * 1000) / 1000,
    fogMode: plan.fogMode,
    demo: true,
    tDetectMs,
    seq,
  });
  return { topic: topics.rep(plan.corridor, plan.cw, band), payload };
}
