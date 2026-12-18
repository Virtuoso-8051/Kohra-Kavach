/**
 * Multi-lane microscopic traffic simulator for fog chain collisions (plan §6.7).
 *
 * Model, per vehicle and time step (ballistic update, dt = SIM_PARAMS.dtS):
 * - IDM car-following, braking capped at the vehicle's capability b_max (plain IDM never crashes).
 * - Visibility-limited perception: the leader is seen only while the gap is <= V; otherwise the
 *   driver behaves as on a free road at their fog desired speed.
 * - Reaction delay: the driver perceives the leader as it was t_r ago, extrapolated at its then
 *   speed and, with brake-light anticipation, its then deceleration (so steady following is unbiased
 *   and only changes reach the driver late). A leader that comes into view is reacted to t_r after
 *   it became visible.
 * - Multi-anticipation over up to SIM_PARAMS.anticipationVehicles vehicles ahead, limited by
 *   visibility and blocked by trucks and buses (nothing beyond a heavy vehicle is visible).
 * - Collision when a gap becomes negative: both vehicles stop dead and stay as fixed obstacles; the
 *   chain continues. No lane changes, so vehicles never overtake within a lane.
 * - Trigger: at triggerAtS one chosen vehicle (a truck by default) makes an emergency stop and stays.
 * - Kavach: equipped phones report hard braking (CUSUM), stops and crashes; reports are clustered
 *   into hazards (tail = most upstream report). Equipped vehicles receive reports after their network
 *   latency; when a hazard is ahead within the advisory range the phone warns, and a complying driver
 *   (after a warned reaction time) caps speed at the app's fog safe speed and brakes for a virtual
 *   stationary obstacle at the announced tail until that spot is within their own sight.
 * Fully deterministic for a given configuration: no clocks, no Math.random.
 */
import { ALERT_PARAMS } from '../alert/params.js';
import { safeSpeedMps } from '../alert/physics.js';
import { valuesOf } from '../params/registry.js';
import { parseSimConfig } from './config.js';
import type { SimConfig, SimConfigInput } from './config.js';
import { ballisticDisplacementM, ballisticSpeedMps, idmAccelMps2, idmFreeAccelMps2 } from './idm.js';
import { simParams } from './params.js';
import type { SimParamValues } from './params.js';
import { VEHICLE_FLAG } from './types.js';
import type {
  CollisionEvent,
  HazardReportEvent,
  HazardReportKind,
  HazardSnapshot,
  SimFrame,
  SimMetrics,
  SimSnapshot,
  Simulation,
  VehicleInfo,
  VehicleSnapshot,
} from './types.js';
import { buildVehicles } from './vehicles.js';

/** Tolerance for comparing simulated times built from k * dt. */
const EPS_T = 1e-9;

interface HazardTrack {
  readonly id: number;
  tailM: number;
  headM: number;
  readonly firstReportS: number;
  reports: number;
}

const roundTo = (x: number, decimals: number): number => {
  const f = 10 ** decimals;
  return Math.round(x * f) / f;
};

/** Create a simulation from a configuration (validated, defaults applied). */
export function createSimulation(input: SimConfigInput): Simulation {
  return new SimulationEngine(parseSimConfig(input));
}

class SimulationEngine implements Simulation {
  readonly config: SimConfig;
  readonly params: SimParamValues;
  readonly vehicles: readonly VehicleInfo[];
  private readonly info: VehicleInfo[];
  private readonly n: number;
  private readonly dt: number;
  private readonly visibilityM: number;
  private readonly roadLengthM: number;
  /** Fog safe speed shown by the app (alert/physics with ALERT_PARAMS). */
  private readonly appSafeSpeedMps: number;
  private readonly advisoryRangeM: number;
  private readonly totalSteps: number;
  private k = 0;

  // Static per-vehicle attributes.
  private readonly len: Float64Array;
  private readonly v0: Float64Array;
  private readonly timeGap: Float64Array;
  private readonly aMax: Float64Array;
  private readonly bComf: Float64Array;
  private readonly bMax: Float64Array;
  private readonly delaySteps: Int32Array;
  private readonly latency: Float64Array;
  private readonly warnedRt: Float64Array;
  private readonly equipped: Uint8Array;
  /** 1 for trucks and buses (they block the view of the lane ahead). */
  private readonly opaque: Uint8Array;
  private readonly complies: Uint8Array;
  private readonly reportCapable: Uint8Array;

  // Dynamic state.
  private readonly x: Float64Array;
  private readonly v: Float64Array;
  private readonly acc: Float64Array;
  private readonly prevV: Float64Array;
  private readonly fixed: Uint8Array;
  private readonly crashed: Uint8Array;
  private readonly stalled: Uint8Array;
  private readonly exited: Uint8Array;
  private readonly triggered: Uint8Array;
  private readonly alerted: Uint8Array;
  private readonly complyAtS: Float64Array;
  private readonly crashStep: Int32Array;
  private readonly cusumG: Float64Array;
  private readonly cusumStartV: Float64Array;
  private readonly stoppedSinceS: Float64Array;
  private readonly reportedBrake: Uint8Array;
  private readonly reportedStop: Uint8Array;
  private readonly reportedCrash: Uint8Array;
  private readonly arrived: Uint8Array;
  private readonly reportPtr: Int32Array;
  /** Per equipped vehicle: [tail0, head0, tail1, head1, ...] of hazards as received so far. */
  private readonly views: (number[] | undefined)[];

  // Lanes: vehicle ids downstream -> upstream; vehicles before laneHead have left the road.
  private readonly laneOrder: Int32Array[];
  private readonly laneHead: Int32Array;

  // State history (ring buffer of R slots per vehicle) for delayed perception: position and speed.
  private readonly R: number;
  private readonly histX: Float64Array;
  private readonly histV: Float64Array;
  /** Deceleration shown by brake lights (min(a, 0)) at each recorded time. */
  private readonly histB: Float64Array;

  // Events and outputs.
  private readonly events: CollisionEvent[] = [];
  private readonly reports: HazardReportEvent[] = [];
  private readonly hazards: HazardTrack[] = [];
  private arrivalSpeedSum = 0;
  private arrivals = 0;

  // Trigger.
  private readonly triggerStep: number;
  private triggerFired = false;
  private triggerVehicle = -1;
  private triggerTimeS: number | null = null;
  private triggerDecel = 0;

  constructor(cfg: SimConfig) {
    this.config = cfg;
    const p = simParams(cfg.params ?? {});
    this.params = p;
    const ap = valuesOf(ALERT_PARAMS, cfg.alertParams ?? {});
    if (cfg.trigger !== null && cfg.trigger.lane >= cfg.lanes) {
      throw new RangeError(`trigger lane ${cfg.trigger.lane} >= lanes ${cfg.lanes}`);
    }
    this.dt = p.dtS;
    this.visibilityM = cfg.visibilityM;
    this.roadLengthM = cfg.roadLengthM;
    this.appSafeSpeedMps = safeSpeedMps(cfg.visibilityM, ap.reactionTimeS, ap.decelSafeSpeedMps2);
    this.advisoryRangeM = ap.advisoryRangeM;
    this.totalSteps = Math.round(cfg.durationS / this.dt);
    this.triggerStep = cfg.trigger === null ? -1 : Math.round(cfg.trigger.atS / this.dt);

    const { vehicles, laneOrders } = buildVehicles(cfg, p, {
      visibilityM: cfg.visibilityM,
      safeReactionTimeS: ap.reactionTimeS,
      safeDecelMps2: ap.decelSafeSpeedMps2,
    });
    const n = vehicles.length;
    this.n = n;
    this.info = vehicles.map((b) => b.info);
    this.vehicles = this.info;

    this.len = new Float64Array(n);
    this.v0 = new Float64Array(n);
    this.timeGap = new Float64Array(n);
    this.aMax = new Float64Array(n);
    this.bComf = new Float64Array(n);
    this.bMax = new Float64Array(n);
    this.delaySteps = new Int32Array(n);
    this.latency = new Float64Array(n);
    this.warnedRt = new Float64Array(n);
    this.equipped = new Uint8Array(n);
    this.opaque = new Uint8Array(n);
    this.complies = new Uint8Array(n);
    this.reportCapable = new Uint8Array(n);
    this.x = new Float64Array(n);
    this.v = new Float64Array(n);
    this.acc = new Float64Array(n);
    this.prevV = new Float64Array(n);
    this.fixed = new Uint8Array(n);
    this.crashed = new Uint8Array(n);
    this.stalled = new Uint8Array(n);
    this.exited = new Uint8Array(n);
    this.triggered = new Uint8Array(n);
    this.alerted = new Uint8Array(n);
    this.complyAtS = new Float64Array(n).fill(Number.POSITIVE_INFINITY);
    this.crashStep = new Int32Array(n).fill(-1);
    this.cusumG = new Float64Array(n);
    this.cusumStartV = new Float64Array(n);
    this.stoppedSinceS = new Float64Array(n).fill(Number.NaN);
    this.reportedBrake = new Uint8Array(n);
    this.reportedStop = new Uint8Array(n);
    this.reportedCrash = new Uint8Array(n);
    this.arrived = new Uint8Array(n);
    this.reportPtr = new Int32Array(n);
    this.views = new Array<number[] | undefined>(n).fill(undefined);

    let maxDelay = 0;
    vehicles.forEach((b, i) => {
      const inf = b.info;
      this.len[i] = inf.lengthM;
      this.v0[i] = inf.fogDesiredSpeedMps;
      this.timeGap[i] = inf.timeGapS;
      this.aMax[i] = inf.accelMps2;
      this.bComf[i] = inf.comfortDecelMps2;
      this.bMax[i] = inf.maxDecelMps2;
      const d = Math.round(inf.reactionTimeS / this.dt);
      this.delaySteps[i] = d;
      if (d > maxDelay) maxDelay = d;
      this.latency[i] = inf.latencyS;
      this.warnedRt[i] = inf.warnedReactionTimeS;
      this.equipped[i] = inf.equipped ? 1 : 0;
      this.opaque[i] = p.heavyVehicleOcclusion && (inf.vclass === 'TRUCK' || inf.vclass === 'BUS') ? 1 : 0;
      this.complies[i] = inf.complies ? 1 : 0;
      this.reportCapable[i] = cfg.reporting === 'all' || inf.equipped ? 1 : 0;
      this.x[i] = b.xM;
      this.v[i] = b.speedMps;
      this.prevV[i] = b.speedMps;
      if (b.stalled) {
        this.stalled[i] = 1;
        this.fixed[i] = 1;
        this.v[i] = 0;
        this.prevV[i] = 0;
      }
    });

    this.laneOrder = laneOrders.map((ids) => Int32Array.from(ids));
    this.laneHead = new Int32Array(cfg.lanes);

    // History before t = 0: everybody has been driving at their initial speed.
    const R = maxDelay + 1;
    this.R = R;
    this.histX = new Float64Array(n * R);
    this.histV = new Float64Array(n * R);
    this.histB = new Float64Array(n * R);
    for (let i = 0; i < n; i++) {
      for (let m = 0; m < R; m++) {
        const w = i * R + ((R - (m % R)) % R); // slot of time -m dt
        this.histX[w] = this.x[i]! - this.v[i]! * m * this.dt;
        this.histV[w] = this.v[i]!;
      }
    }
  }

  get timeS(): number {
    return roundTo(this.k * this.dt, 9);
  }

  get done(): boolean {
    return this.k >= this.totalSteps;
  }

  step(n = 1): number {
    let taken = 0;
    while (taken < n && this.k < this.totalSteps) {
      this.stepOnce();
      taken++;
    }
    return taken;
  }

  reportLog(): readonly HazardReportEvent[] {
    return this.reports;
  }

  private stepOnce(): void {
    const k = this.k;
    const dt = this.dt;
    const t = k * dt;
    const tEnd = (k + 1) * dt;
    if (this.triggerStep >= 0 && !this.triggerFired && k >= this.triggerStep) this.fireTrigger(t);

    const { x, v, acc, len, v0, timeGap, aMax, bComf, bMax, delaySteps, fixed, triggered, arrived } = this;
    const { complyAtS, histX, histV, histB, views, prevV, exited, stalled } = this;
    const brakeLights = this.params.brakeLightAnticipation;
    const R = this.R;
    const V = this.visibilityM;
    const s0 = this.params.minGapM;
    const delta = this.params.idmDelta;
    const nAnticipate = this.params.anticipationVehicles;
    const stoppedSpeed = this.params.stoppedSpeedMps;
    const advisory = this.advisoryRangeM;
    const vCap = this.appSafeSpeedMps;
    const lanes = this.laneOrder.length;

    // 0. Record the state at time t (read back later as delayed perception).
    const slot = k % R;
    for (let i = 0; i < this.n; i++) {
      histX[i * R + slot] = x[i]!;
      histV[i * R + slot] = v[i]!;
      const ai = fixed[i] === 1 || exited[i] === 1 ? 0 : acc[i]!;
      histB[i * R + slot] = ai < 0 ? ai : 0;
    }

    // 1. Perception and acceleration.
    for (let l = 0; l < lanes; l++) {
      const ord = this.laneOrder[l]!;
      const head = this.laneHead[l]!;
      for (let idx = head; idx < ord.length; idx++) {
        const i = ord[idx]!;
        if (fixed[i] === 1) {
          acc[i] = 0;
          continue;
        }
        const xi = x[i]!;
        const vi = v[i]!;
        if (arrived[i] === 0 && idx > head) {
          // Metric: speed when a stopped vehicle ahead first comes into sight (true state).
          const j = ord[idx - 1]!;
          if (x[j]! - len[j]! - xi <= V && (fixed[j] === 1 || v[j]! < stoppedSpeed)) {
            arrived[i] = 1;
            this.arrivalSpeedSum += vi;
            this.arrivals++;
          }
        }
        if (triggered[i] === 1) {
          acc[i] = -this.triggerDecel;
          continue;
        }

        // The driver acts on the scene as it was t_r ago, extrapolated at the speeds seen then.
        const d = delaySteps[i]!;
        const tau = d * dt;
        let r = (k - d) % R;
        if (r < 0) r += R;
        const xiSeen = histX[i * R + r]!; // own position when the scene was seen
        let v0e = v0[i]!;
        let virtualTailM = Number.POSITIVE_INFINITY;
        if (complyAtS[i]! <= t + EPS_T) {
          const view = views[i];
          if (view !== undefined) {
            const horizon = xiSeen + V; // anything closer than this the driver has already seen
            let cap = false;
            for (let h = 0; h < view.length; h += 2) {
              const tail = view[h]!;
              if (!(tail - xi <= advisory)) continue; // unknown (NaN) or beyond the advisory range
              if (view[h + 1]! > xi) cap = true;
              if (tail > xi && tail > horizon && tail < virtualTailM) virtualTailM = tail;
            }
            if (cap && vCap < v0e) v0e = vCap;
          }
        }

        // Multi-anticipation: the most restrictive response to the visible vehicles ahead. For the m-th
        // vehicle ahead, the gap is reduced by the length + s0 of each vehicle in between.
        let a = Number.POSITIVE_INFINITY;
        let between = 0;
        for (let m = 1; m <= nAnticipate && idx - m >= head; m++) {
          const j = ord[idx - m]!;
          const rearSeen = histX[j * R + r]! - len[j]!;
          if (rearSeen - xiSeen > V) break; // out of sight then (and so is everything beyond)
          // Extrapolate the leader over the delay: at its seen speed, or (brake-light anticipation) at
          // its seen deceleration until it would stop.
          let vjSeen = histV[j * R + r]!;
          let ahead = vjSeen * tau;
          if (brakeLights) {
            const bj = histB[j * R + r]!;
            if (bj < 0) {
              if (vjSeen + bj * tau > 0) {
                ahead += 0.5 * bj * tau * tau;
                vjSeen += bj * tau;
              } else {
                ahead = -(vjSeen * vjSeen) / (2 * bj);
                vjSeen = 0;
              }
            }
          }
          const gap = rearSeen + ahead - xi - between;
          const am = idmAccelMps2(vi, v0e, gap, vi - vjSeen, timeGap[i]!, s0, aMax[i]!, bComf[i]!, delta);
          if (am < a) a = am;
          if (this.opaque[j] === 1) break; // nothing beyond a truck or bus is visible
          between += len[j]! + s0;
        }
        if (a === Number.POSITIVE_INFINITY) a = idmFreeAccelMps2(vi, v0e, aMax[i]!, delta);
        if (virtualTailM !== Number.POSITIVE_INFINITY) {
          const av = idmAccelMps2(vi, v0e, virtualTailM - xi, vi, timeGap[i]!, s0, aMax[i]!, bComf[i]!, delta);
          if (av < a) a = av;
        }
        const bm = bMax[i]!;
        acc[i] = a < -bm ? -bm : a;
      }
    }

    // 2. Ballistic update (speeds never negative).
    for (let i = 0; i < this.n; i++) {
      const vi = v[i]!;
      prevV[i] = vi;
      if (fixed[i] === 1 || exited[i] === 1) continue;
      const ai = acc[i]!;
      x[i] = x[i]! + ballisticDisplacementM(vi, ai, dt);
      const vn = ballisticSpeedMps(vi, ai, dt);
      v[i] = vn;
      if (triggered[i] === 1 && vn === 0) {
        triggered[i] = 0;
        stalled[i] = 1;
        fixed[i] = 1;
      }
    }

    // 3. Collisions, downstream -> upstream so chains inside one step resolve in order.
    for (let l = 0; l < lanes; l++) {
      const ord = this.laneOrder[l]!;
      for (let idx = this.laneHead[l]! + 1; idx < ord.length; idx++) {
        const i = ord[idx]!;
        const j = ord[idx - 1]!;
        const contact = x[j]! - len[j]!;
        const gap = contact - x[i]!;
        if (gap < 0) this.collide(i, j, l, -gap, contact, k, tEnd);
      }
    }

    // 4. Vehicles that have completely left the road.
    for (let l = 0; l < lanes; l++) {
      const ord = this.laneOrder[l]!;
      let head = this.laneHead[l]!;
      while (head < ord.length) {
        const i = ord[head]!;
        if (fixed[i] === 0 && x[i]! - len[i]! > this.roadLengthM) {
          exited[i] = 1;
          head++;
        } else break;
      }
      this.laneHead[l] = head;
    }

    // 5. Phones detect events and report them.
    for (let i = 0; i < this.n; i++) {
      if (this.reportCapable[i] === 1 && exited[i] === 0) this.detect(i, k, tEnd);
    }

    // 6. Phones receive reports after their latency and warn when a hazard is ahead.
    if (this.reports.length > 0) {
      for (let i = 0; i < this.n; i++) {
        if (this.equipped[i] === 1 && exited[i] === 0 && fixed[i] === 0) this.receive(i, tEnd);
      }
    }

    this.k = k + 1;
  }

  private fireTrigger(t: number): void {
    this.triggerFired = true;
    const trig = this.config.trigger;
    if (trig === null) return;
    const ord = this.laneOrder[trig.lane]!;
    let best = -1;
    let bestD = Number.POSITIVE_INFINITY;
    let any = -1;
    let anyD = Number.POSITIVE_INFINITY;
    for (let idx = this.laneHead[trig.lane]!; idx < ord.length; idx++) {
      const i = ord[idx]!;
      if (this.fixed[i] === 1) continue;
      const d = Math.abs(this.x[i]! - trig.positionM);
      if (this.info[i]!.vclass === trig.vclass && d < bestD) {
        best = i;
        bestD = d;
      }
      if (d < anyD) {
        any = i;
        anyD = d;
      }
    }
    const chosen = best >= 0 ? best : any;
    if (chosen < 0) return;
    this.triggerVehicle = chosen;
    this.triggerTimeS = roundTo(t, 9);
    this.triggered[chosen] = 1;
    this.triggerDecel = trig.decelMps2 ?? this.bMax[chosen]!;
    if (trig.equipped !== undefined) {
      this.equipped[chosen] = trig.equipped ? 1 : 0;
      this.info[chosen]!.equipped = trig.equipped;
      this.reportCapable[chosen] = this.config.reporting === 'all' || trig.equipped ? 1 : 0;
    }
  }

  private collide(i: number, j: number, lane: number, overlapM: number, contactM: number, k: number, tEnd: number): void {
    const { v, prevV, dt } = this;
    // A leader that crashed earlier in this step was already standing when the follower arrived.
    const leaderJustCrashed = this.crashStep[j] === k;
    const vL = leaderJustCrashed ? 0 : v[j]!;
    const vLStart = leaderJustCrashed ? 0 : prevV[j]!;
    const vF = v[i]!;
    const vFStart = prevV[i]!;
    const aL = (vL - vLStart) / dt;
    const aF = (vF - vFStart) / dt;
    // Closing speed at contact: wind back the overlap with the step's relative deceleration.
    const uEnd = vF - vL;
    let u = Math.sqrt(Math.max(0, uEnd * uEnd + 2 * (aL - aF) * overlapM));
    const uMax = Math.max(vFStart - vLStart, uEnd, 0);
    if (u > uMax) u = uMax;

    this.x[i] = contactM;
    v[i] = 0;
    v[j] = 0;
    this.crashed[i] = 1;
    this.crashed[j] = 1;
    this.fixed[i] = 1;
    this.fixed[j] = 1;
    this.triggered[i] = 0;
    this.triggered[j] = 0;
    this.crashStep[i] = k;
    this.crashStep[j] = k;
    this.events.push({
      tS: roundTo(tEnd, 9),
      followerId: i,
      leaderId: j,
      lane,
      deltaVMps: u,
      xM: contactM,
      followerClass: this.info[i]!.vclass,
      leaderClass: this.info[j]!.vclass,
    });
  }

  /** Phone-side detection for one vehicle at the end of step k (noise-free kinematics). */
  private detect(i: number, k: number, tEnd: number): void {
    const p = this.params;
    if (this.crashStep[i] === k) {
      if (this.reportedCrash[i] === 0) {
        this.reportedCrash[i] = 1;
        this.emit(i, 'CRASH', tEnd);
      }
      return;
    }
    if (this.crashed[i] === 1) return;
    const vi = this.v[i]!;
    if (p.reportHardBraking) {
      // CUSUM hard-brake detector (plan §6.1): g += (decel - κ) dt, alarm when g > h.
      const pv = this.prevV[i]!;
      const g0 = this.cusumG[i]!;
      let g = g0 + (pv - vi) - p.cusumKappaMps2 * this.dt;
      if (g <= 0) g = 0;
      else if (g0 === 0) this.cusumStartV[i] = pv;
      this.cusumG[i] = g;
      if (g > p.cusumThresholdMps && this.reportedBrake[i] === 0 && this.cusumStartV[i]! >= p.hardBrakeMinSpeedMps) {
        if (!(p.suppressBrakeReportsWhenAlerted && this.alerted[i] === 1 && this.hazardAhead(i))) {
          this.reportedBrake[i] = 1;
          this.emit(i, 'HARD_BRAKE', tEnd);
        }
      }
    }
    // Stopped on the carriageway for stoppedHoldS.
    if (vi < p.stoppedSpeedMps) {
      const since = this.stoppedSinceS[i]!;
      if (since !== since) this.stoppedSinceS[i] = tEnd;
      else if (this.reportedStop[i] === 0 && tEnd - since >= p.stoppedHoldS - EPS_T) {
        this.reportedStop[i] = 1;
        this.emit(i, 'STOPPED', tEnd);
      }
    } else {
      this.stoppedSinceS[i] = Number.NaN;
    }
  }

  /** Publish a report at the vehicle's rear bumper and associate it with a hazard (plan §6.4 rule). */
  private emit(i: number, kind: HazardReportKind, tS: number): void {
    const xM = this.x[i]! - this.len[i]!;
    const assoc = this.params.hazardAssociationM;
    let best: HazardTrack | undefined;
    let bestD = Number.POSITIVE_INFINITY;
    for (const h of this.hazards) {
      const d = xM < h.tailM ? h.tailM - xM : xM > h.headM ? xM - h.headM : 0;
      if (d <= assoc && d < bestD) {
        best = h;
        bestD = d;
      }
    }
    if (best === undefined) {
      best = { id: this.hazards.length, tailM: xM, headM: xM, firstReportS: roundTo(tS, 9), reports: 0 };
      this.hazards.push(best);
    } else {
      if (xM < best.tailM) best.tailM = xM;
      if (xM > best.headM) best.headM = xM;
    }
    best.reports++;
    this.reports.push({ tS: roundTo(tS, 9), vehicleId: i, kind, xM, hazardId: best.id });
  }

  /** Deliver reports whose latency has elapsed; warn the driver when a hazard is ahead. */
  private receive(i: number, tEnd: number): void {
    const reports = this.reports;
    let ptr = this.reportPtr[i]!;
    if (ptr < reports.length) {
      const lat = this.latency[i]!;
      let view = this.views[i];
      while (ptr < reports.length) {
        const r = reports[ptr]!;
        if (r.tS + lat > tEnd + EPS_T) break;
        if (view === undefined) {
          view = [];
          this.views[i] = view;
        }
        const h = 2 * r.hazardId;
        while (view.length < h + 2) view.push(Number.NaN);
        const tail = view[h]!;
        if (tail !== tail) {
          view[h] = r.xM;
          view[h + 1] = r.xM;
        } else {
          if (r.xM < tail) view[h] = r.xM;
          if (r.xM > view[h + 1]!) view[h + 1] = r.xM;
        }
        ptr++;
      }
      this.reportPtr[i] = ptr;
    }
    if (this.alerted[i] === 0 && this.views[i] !== undefined && this.hazardAhead(i)) {
      this.alerted[i] = 1;
      if (this.complies[i] === 1) this.complyAtS[i] = tEnd + this.warnedRt[i]!;
    }
  }

  /** A known hazard extends ahead of the vehicle and its tail is within the advisory range. */
  private hazardAhead(i: number): boolean {
    const view = this.views[i];
    if (view === undefined) return false;
    const xi = this.x[i]!;
    for (let h = 0; h < view.length; h += 2) {
      if (view[h]! - xi <= this.advisoryRangeM && view[h + 1]! > xi) return true;
    }
    return false;
  }

  private flagsOf(i: number, t: number): number {
    let f = 0;
    if (this.crashed[i] === 1) f |= VEHICLE_FLAG.CRASHED;
    if (this.stalled[i] === 1) f |= VEHICLE_FLAG.STALLED;
    if (this.exited[i] === 1) f |= VEHICLE_FLAG.EXITED;
    if (this.equipped[i] === 1) f |= VEHICLE_FLAG.EQUIPPED;
    if (this.alerted[i] === 1) f |= VEHICLE_FLAG.ALERTED;
    if (this.complyAtS[i]! <= t + EPS_T) f |= VEHICLE_FLAG.COMPLYING;
    if (this.triggered[i] === 1) f |= VEHICLE_FLAG.TRIGGERED;
    return f;
  }

  private hazardSnapshots(): HazardSnapshot[] {
    return this.hazards.map((h) => ({
      id: h.id,
      tailM: h.tailM,
      headM: h.headM,
      firstReportS: h.firstReportS,
      reports: h.reports,
    }));
  }

  snapshot(): SimSnapshot {
    const t = this.k * this.dt;
    const vehicles: VehicleSnapshot[] = this.info.map((inf, i) => ({
      id: i,
      lane: inf.lane,
      xM: this.x[i]!,
      speedMps: this.v[i]!,
      accelMps2: this.fixed[i] === 1 || this.exited[i] === 1 ? 0 : this.acc[i]!,
      vclass: inf.vclass,
      lengthM: inf.lengthM,
      equipped: this.equipped[i] === 1,
      crashed: this.crashed[i] === 1,
      stalled: this.stalled[i] === 1,
      exited: this.exited[i] === 1,
      alerted: this.alerted[i] === 1,
      complying: this.complyAtS[i]! <= t + EPS_T,
    }));
    return {
      tS: this.timeS,
      vehicles,
      hazards: this.hazardSnapshots(),
      collisions: this.events.length,
      triggerVehicleId: this.triggerVehicle >= 0 ? this.triggerVehicle : null,
    };
  }

  frame(): SimFrame {
    const t = this.k * this.dt;
    const xM = new Array<number>(this.n);
    const speedMps = new Array<number>(this.n);
    const flags = new Array<number>(this.n);
    for (let i = 0; i < this.n; i++) {
      xM[i] = roundTo(this.x[i]!, 2);
      speedMps[i] = roundTo(this.v[i]!, 2);
      flags[i] = this.flagsOf(i, t);
    }
    return { tS: this.timeS, xM, speedMps, flags, hazards: this.hazardSnapshots() };
  }

  metrics(): SimMetrics {
    const p = this.params;
    const t = this.k * this.dt;
    const events = this.events.slice();
    const deltaVsMps = events.map((e) => e.deltaVMps);

    // Pile-up size: largest group of vehicles connected by collisions (union-find).
    const parent = new Map<number, number>();
    const find = (a: number): number => {
      let root = a;
      while (parent.get(root) !== root) root = parent.get(root)!;
      let c = a;
      while (c !== root) {
        const next = parent.get(c)!;
        parent.set(c, root);
        c = next;
      }
      return root;
    };
    for (const e of events) {
      if (!parent.has(e.followerId)) parent.set(e.followerId, e.followerId);
      if (!parent.has(e.leaderId)) parent.set(e.leaderId, e.leaderId);
      const ra = find(e.followerId);
      const rb = find(e.leaderId);
      if (ra !== rb) parent.set(ra, rb);
    }
    const sizes = new Map<number, number>();
    for (const id of parent.keys()) {
      const r = find(id);
      sizes.set(r, (sizes.get(r) ?? 0) + 1);
    }
    let maxChainLength = 0;
    for (const s of sizes.values()) if (s > maxChainLength) maxChainLength = s;

    let stoppedVehicles = 0;
    let equippedVehicles = 0;
    let alertedVehicles = 0;
    let compliantVehicles = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.exited[i] === 0 && this.crashed[i] === 0 && this.v[i]! < p.stoppedSpeedMps) stoppedVehicles++;
      if (this.equipped[i] === 1) equippedVehicles++;
      if (this.alerted[i] === 1) {
        alertedVehicles++;
        if (this.complies[i] === 1) compliantVehicles++;
      }
    }
    const sum = deltaVsMps.reduce((s, d) => s + d, 0);
    return {
      tS: roundTo(t, 9),
      vehicles: this.n,
      collisions: events.length,
      vehiclesInvolved: parent.size,
      maxChainLength,
      deltaVsMps,
      meanDeltaVMps: events.length > 0 ? sum / events.length : null,
      maxDeltaVMps: events.length > 0 ? Math.max(...deltaVsMps) : null,
      highEnergyCollisions: deltaVsMps.filter((d) => d > p.highEnergyDeltaVMps).length,
      firstCollisionS: events[0]?.tS ?? null,
      meanSpeedAtTailArrivalMps: this.arrivals > 0 ? this.arrivalSpeedSum / this.arrivals : null,
      tailArrivals: this.arrivals,
      stoppedVehicles,
      equippedVehicles,
      alertedVehicles,
      compliantVehicles,
      reports: this.reports.length,
      hazards: this.hazards.length,
      firstReportS: this.reports[0]?.tS ?? null,
      triggerVehicleId: this.triggerVehicle >= 0 ? this.triggerVehicle : null,
      triggerTimeS: this.triggerTimeS,
      collisionEvents: events,
    };
  }
}
