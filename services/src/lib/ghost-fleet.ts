/**
 * Ghost Fleet logic (plan §6.8), free of I/O so it is unit-tested directly:
 *   - planFleet: place a core/sim road window on a REAL carriageway (simulator x -> chainage =
 *     offsetM + x) and size it from the requested vehicle count;
 *   - FleetSim: the demo scene is a BLOCKED CARRIAGEWAY (the classic fog pile-up on an expressway):
 *     the stalled truck stops in the middle lane and, seconds later, a vehicle in every other lane
 *     stops at the same spot. core/sim v1 has no lane changes, so lanes are independent and the
 *     fleet runs one single-lane simulation per lane, each with its own scripted stop. (With one
 *     blocked lane the free lanes keep passing the hazard at speed, and every pass is real
 *     "road open" evidence for fusion: the 19 Dec run split one queue into 8 short-lived hazards.)
 *     Telemetry positions are offset sideways by lane, like a phone in that lane would report;
 *   - telemetryBatches: one TelemetryBatch per band (<= 250 vehicles each) from a snapshot;
 *   - FleetHistory + toHazardReport: HazardReports for the stops and hard brakes the simulator's
 *     equipped phones detect (the simulator decides who reports: equipped vehicles only).
 * Every message is validated against the shared protocol schema before it leaves.
 */
import { randomUUID } from 'node:crypto';
import { detectParams, eventConfidence } from '@kk/core/detect';
import { destinationPoint, pointAtChainage } from '@kk/core/geo';
import { HazardReport, PROTOCOL_VERSION, TelemetryBatch, bandOf, topics } from '@kk/core/protocol';
import type { Carriageway, Corridor, HazardKind, ScenarioRequest, TelemetryBatchVehicle } from '@kk/core/protocol';
import { SIM_SCENARIO_PARAMS, buildScenario, createSimulation } from '@kk/core/sim';
import type { HazardReportEvent, SimConfig, SimMetrics, SimSnapshot, Simulation, VehicleSnapshot } from '@kk/core/sim';

/** Lanes per carriageway of the corridors we cover (Yamuna Expressway: 6-lane; Test Highway B: 4-lane divided). */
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
/** Lane width for the sideways offset of telemetry positions (IRC: 3.5 m expressway lanes). */
export const LANE_WIDTH_M = 3.5;
/**
 * ENGINEERING (demo scene): seconds after the first stop at which the next lane is blocked, and
 * the along-road spread of the stops. A pile-up closes the carriageway within seconds.
 */
export const LANE_BLOCK_STAGGER_S = 4;
export const LANE_BLOCK_SPREAD_M = [0, -9, 7, -15, 12, -20, 18, -25] as const;

export interface FleetPlan {
  corridor: string;
  cw: string;
  lanes: number;
  /** One single-lane simulation per lane (index = lane, 0 = leftmost); each blocks its lane. */
  laneConfigs: SimConfig[];
  /** Chainage of simulator x = 0. */
  offsetM: number;
  roadLengthM: number;
  densityVehPerKmPerLane: number;
  triggerPositionM: number;
  fogMode: boolean;
  /** Configuration of the lane with the first stop (the stalled truck). */
  config: SimConfig;
}

/** Order in which lanes are blocked: middle lane first, then outwards. */
export function laneBlockOrder(lanes: number): number[] {
  const mid = Math.floor((lanes - 1) / 2);
  const order = [mid];
  for (let d = 1; order.length < lanes; d++) {
    if (mid - d >= 0) order.push(mid - d);
    if (mid + d < lanes && order.length < lanes) order.push(mid + d);
  }
  return order;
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
  const order = laneBlockOrder(lanes);
  const laneConfigs: SimConfig[] = [];
  for (let lane = 0; lane < lanes; lane++) {
    const k = order.indexOf(lane);
    const first = k === 0;
    laneConfigs.push(
      buildScenario({
        seed: (req.seed + 7919 * lane) >>> 0,
        lanes: 1,
        roadLengthM,
        densityVehPerKmPerLane,
        visibilityM: req.visibilityM,
        adoption: req.adoption,
        durationS: req.durationS,
        trigger: {
          atS: Math.min(req.durationS, req.triggerAtS + k * LANE_BLOCK_STAGGER_S),
          lane: 0,
          positionM: clamp(triggerPositionM + (LANE_BLOCK_SPREAD_M[k] ?? 0), 1, roadLengthM - 1),
          // Fleet-first demo: the stalled truck (first stop) runs Kavach, so it is always reported.
          vclass: first || lane === 0 ? 'TRUCK' : 'CAR',
          ...(first ? { equipped: true } : {}),
        },
        reporting: 'equipped',
      }),
    );
  }
  const config = laneConfigs[order[0]!]!;
  return {
    corridor: corridor.id,
    cw: carriageway.id,
    lanes,
    laneConfigs,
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

/** Sideways offset (m, positive = left of the direction of travel) of a lane's centre from the carriageway line. */
export function laneOffsetM(lanes: number, lane: number): number {
  return ((lanes - 1) / 2 - lane) * LANE_WIDTH_M;
}

/** Position of a simulated vehicle on the real road (in its lane when `lane` is given). */
export function placeOnRoad(plan: FleetPlan, carriageway: Carriageway, xM: number, lane?: number): { chainageM: number; lat: number; lon: number } {
  const chainageM = clamp(plan.offsetM + xM, 0, carriageway.lengthM);
  const p = pointAtChainage(carriageway, chainageM);
  const off = lane === undefined ? 0 : laneOffsetM(plan.lanes, lane);
  if (off === 0) return { chainageM: r2(chainageM), lat: r6(p.lat), lon: r6(p.lon) };
  const q = destinationPoint(p.lat, p.lon, off > 0 ? p.bearingDeg - 90 : p.bearingDeg + 90, Math.abs(off));
  return { chainageM: r2(chainageM), lat: r6(q.lat), lon: r6(q.lon) };
}

/**
 * The multi-lane fleet: one single-lane core/sim per lane, presented as one simulation with
 * fleet-wide vehicle ids (lane offsets) so sids, history and reports stay unique.
 */
export class FleetSim {
  readonly sims: Simulation[];
  private readonly offsets: number[];
  private readonly logIdx: number[];
  readonly vehicleCount: number;
  readonly dtS: number;

  constructor(plan: FleetPlan) {
    this.sims = plan.laneConfigs.map((c) => createSimulation(c));
    this.offsets = [];
    let n = 0;
    for (const s of this.sims) {
      this.offsets.push(n);
      n += s.vehicles.length;
    }
    this.vehicleCount = n;
    this.logIdx = this.sims.map(() => 0);
    this.dtS = this.sims[0]!.params.dtS;
  }

  get done(): boolean {
    return this.sims.every((s) => s.done);
  }

  step(n: number): void {
    for (const s of this.sims) s.step(n);
  }

  snapshot(): SimSnapshot {
    const vehicles: VehicleSnapshot[] = [];
    let collisions = 0;
    let tS = 0;
    this.sims.forEach((s, lane) => {
      const snap = s.snapshot();
      tS = Math.max(tS, snap.tS);
      collisions += snap.collisions;
      for (const v of snap.vehicles) vehicles.push({ ...v, id: v.id + this.offsets[lane]!, lane });
    });
    return { tS, vehicles, hazards: [], collisions, triggerVehicleId: null };
  }

  /** Reports emitted since the previous call, with fleet-wide vehicle ids, in time order. */
  newReports(): HazardReportEvent[] {
    const out: HazardReportEvent[] = [];
    this.sims.forEach((s, lane) => {
      const log = s.reportLog();
      for (let i = this.logIdx[lane]!; i < log.length; i++) out.push({ ...log[i]!, vehicleId: log[i]!.vehicleId + this.offsets[lane]! });
      this.logIdx[lane] = log.length;
    });
    return out.sort((a, b) => a.tS - b.tS);
  }

  /** Lane of a fleet-wide vehicle id. */
  laneOf(vehicleId: number): number {
    let lane = 0;
    for (let i = 0; i < this.offsets.length; i++) if (vehicleId >= this.offsets[i]!) lane = i;
    return lane;
  }

  metrics(): FleetMetrics {
    const ms: SimMetrics[] = this.sims.map((s) => s.metrics());
    const sum = (f: (m: SimMetrics) => number) => ms.reduce((a, m) => a + f(m), 0);
    const minOf = (f: (m: SimMetrics) => number | null) => {
      const xs = ms.map(f).filter((x): x is number => x !== null);
      return xs.length ? Math.min(...xs) : null;
    };
    const arrivals = sum((m) => m.tailArrivals);
    const meanTail = arrivals > 0 ? sum((m) => (m.meanSpeedAtTailArrivalMps ?? 0) * m.tailArrivals) / arrivals : null;
    return {
      collisions: sum((m) => m.collisions),
      maxChainLength: Math.max(0, ...ms.map((m) => m.maxChainLength)),
      highEnergyCollisions: sum((m) => m.highEnergyCollisions),
      equippedVehicles: sum((m) => m.equippedVehicles),
      alertedVehicles: sum((m) => m.alertedVehicles),
      compliantVehicles: sum((m) => m.compliantVehicles),
      reports: sum((m) => m.reports),
      hazards: sum((m) => m.hazards),
      stoppedVehicles: sum((m) => m.stoppedVehicles),
      firstReportS: minOf((m) => m.firstReportS),
      firstCollisionS: minOf((m) => m.firstCollisionS),
      meanSpeedAtTailArrivalMps: meanTail,
    };
  }
}

export interface FleetMetrics {
  collisions: number;
  maxChainLength: number;
  highEnergyCollisions: number;
  equippedVehicles: number;
  alertedVehicles: number;
  compliantVehicles: number;
  reports: number;
  hazards: number;
  stoppedVehicles: number;
  firstReportS: number | null;
  firstCollisionS: number | null;
  meanSpeedAtTailArrivalMps: number | null;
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
    const pos = placeOnRoad(plan, carriageway, v.xM, plan.laneConfigs.length > 1 ? v.lane : undefined);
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
  const byIndex = snap.vehicles[event.vehicleId];
  const now = byIndex?.id === event.vehicleId ? byIndex : snap.vehicles.find((v) => v.id === event.vehicleId);
  const pos = placeOnRoad(plan, carriageway, event.xM, plan.laneConfigs.length > 1 ? now?.lane : undefined);
  const band = bandOf(pos.chainageM);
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
