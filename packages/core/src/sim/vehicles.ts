/**
 * Vehicle classes, driver heterogeneity and initial placement. Every vehicle draws its attributes
 * from its own random substream (seed, lane, slot) in a fixed order, so the same seed gives the same
 * vehicles and drivers whatever the adoption rate (common random numbers), and the equipped set at a
 * lower adoption is always a subset of the equipped set at a higher one (one uniform per vehicle).
 */
import type { VehicleClass } from '../protocol/ids.js';
import type { SimConfig, SimVehicleSpec } from './config.js';
import { equilibriumSpeedMps, fogDesiredSpeedMps } from './idm.js';
import type { IdmParams } from './idm.js';
import type { SimParamValues } from './params.js';
import { STREAM, clipSd, lognormalFrom, rngFor } from './rng.js';
import type { Xoshiro128 } from './rng.js';
import type { VehicleInfo } from './types.js';

export interface ClassParams {
  readonly lengthM: number;
  readonly desiredSpeedMps: number;
  readonly timeGapS: number;
  readonly accelMps2: number;
  readonly comfortDecelMps2: number;
  readonly maxDecelMeanMps2: number;
  readonly maxDecelSdMps2: number;
}

/** Class-level parameters resolved from SIM_PARAMS. */
export function classParams(p: SimParamValues, vclass: VehicleClass): ClassParams {
  switch (vclass) {
    case 'CAR':
      return {
        lengthM: p.carLengthM,
        desiredSpeedMps: p.carDesiredSpeedMps,
        timeGapS: p.carTimeGapS,
        accelMps2: p.carAccelMps2,
        comfortDecelMps2: p.carComfortDecelMps2,
        maxDecelMeanMps2: p.carMaxDecelMeanMps2,
        maxDecelSdMps2: p.maxDecelSdMps2,
      };
    case 'TRUCK':
      return {
        lengthM: p.truckLengthM,
        desiredSpeedMps: p.truckDesiredSpeedMps,
        timeGapS: p.truckTimeGapS,
        accelMps2: p.truckAccelMps2,
        comfortDecelMps2: p.truckComfortDecelMps2,
        maxDecelMeanMps2: p.carMaxDecelMeanMps2 * p.heavyMaxDecelFactor,
        maxDecelSdMps2: p.maxDecelSdMps2 * p.heavyMaxDecelFactor,
      };
    case 'BUS':
      return {
        lengthM: p.busLengthM,
        desiredSpeedMps: p.busDesiredSpeedMps,
        timeGapS: p.busTimeGapS,
        accelMps2: p.busAccelMps2,
        comfortDecelMps2: p.busComfortDecelMps2,
        maxDecelMeanMps2: p.carMaxDecelMeanMps2 * p.heavyMaxDecelFactor,
        maxDecelSdMps2: p.maxDecelSdMps2 * p.heavyMaxDecelFactor,
      };
    case 'TWO_WHEELER':
      return {
        lengthM: p.twoWheelerLengthM,
        desiredSpeedMps: p.twoWheelerDesiredSpeedMps,
        timeGapS: p.twoWheelerTimeGapS,
        accelMps2: p.twoWheelerAccelMps2,
        comfortDecelMps2: p.twoWheelerComfortDecelMps2,
        maxDecelMeanMps2: p.carMaxDecelMeanMps2 * p.twoWheelerMaxDecelFactor,
        maxDecelSdMps2: p.maxDecelSdMps2 * p.twoWheelerMaxDecelFactor,
      };
  }
}

/** Class probabilities of one lane. */
export interface LaneMix {
  readonly car: number;
  readonly truck: number;
  readonly bus: number;
  readonly twoWheeler: number;
}

/**
 * Per-lane class mix: heavy vehicles keep left (share in lane j ∝ heavyLaneDecay^j, lane 0 = leftmost)
 * while the carriageway-wide heavy share stays truckShare + busShare (unless a lane saturates).
 */
export function laneMixes(p: SimParamValues, lanes: number): LaneMix[] {
  const heavy = p.truckShare + p.busShare;
  const weights: number[] = [];
  let sum = 0;
  for (let l = 0; l < lanes; l++) {
    const w = Math.pow(p.heavyLaneDecay, l);
    weights.push(w);
    sum += w;
  }
  return weights.map((w) => {
    const laneHeavy = heavy > 0 ? Math.min(1 - p.twoWheelerShare, (heavy * lanes * w) / sum) : 0;
    const truck = heavy > 0 ? (laneHeavy * p.truckShare) / heavy : 0;
    const bus = heavy > 0 ? (laneHeavy * p.busShare) / heavy : 0;
    return { truck, bus, twoWheeler: p.twoWheelerShare, car: Math.max(0, 1 - truck - bus - p.twoWheelerShare) };
  });
}

/** Map one uniform draw to a class. */
export function pickClass(mix: LaneMix, u: number): VehicleClass {
  if (u < mix.truck) return 'TRUCK';
  if (u < mix.truck + mix.bus) return 'BUS';
  if (u < mix.truck + mix.bus + mix.twoWheeler) return 'TWO_WHEELER';
  return 'CAR';
}

/** The fixed set of draws every vehicle makes, always in this order. */
interface DriverDraws {
  readonly uClass: number;
  readonly zSpeed: number;
  readonly zTimeGap: number;
  readonly zReaction: number;
  readonly zMaxDecel: number;
  readonly uSpacing: number;
  readonly uEquip: number;
  readonly uComply: number;
  readonly zLatency: number;
  readonly uCloseUp: number;
}

function drawDriver(rng: Xoshiro128): DriverDraws {
  const uClass = rng.uniform();
  const zSpeed = rng.normal();
  const zTimeGap = rng.normal();
  const zReaction = rng.normal();
  const zMaxDecel = rng.normal();
  const uSpacing = rng.uniform();
  const uEquip = rng.uniform();
  const uComply = rng.uniform();
  const zLatency = rng.normal();
  // Appended last: earlier draws keep their values when new draws are added.
  const uCloseUp = rng.uniform();
  return { uClass, zSpeed, zTimeGap, zReaction, zMaxDecel, uSpacing, uEquip, uComply, zLatency, uCloseUp };
}

/** What the simulated app uses for the safe speed (from ALERT_PARAMS). */
export interface FogContext {
  readonly visibilityM: number;
  readonly safeReactionTimeS: number;
  readonly safeDecelMps2: number;
}

export interface BuiltVehicle {
  readonly info: VehicleInfo;
  readonly xM: number;
  readonly speedMps: number;
  readonly stalled: boolean;
}

type DriverAttributes = Omit<VehicleInfo, 'id' | 'lane'>;

function makeDriver(
  p: SimParamValues,
  fog: FogContext,
  adoption: number,
  vclass: VehicleClass,
  d: DriverDraws,
  spec?: SimVehicleSpec,
): DriverAttributes {
  const cp = classParams(p, vclass);
  const c = p.normalTruncationSd;
  const speedFactor = 1 + p.desiredSpeedCv * clipSd(d.zSpeed, c);
  const fogSpeed = (clear: number) =>
    fogDesiredSpeedMps(clear, fog.visibilityM, p.fogSpeedFactor, fog.safeReactionTimeS, fog.safeDecelMps2);
  const desiredSpeedMps = spec?.desiredSpeedMps ?? cp.desiredSpeedMps * speedFactor;
  const fogDesiredSpeed =
    spec?.desiredSpeedMps !== undefined ? fogSpeed(spec.desiredSpeedMps) : fogSpeed(cp.desiredSpeedMps) * speedFactor;
  const reactionTimeS =
    spec?.reactionTimeS ??
    Math.min(p.reactionMaxS, Math.max(p.reactionMinS, lognormalFrom(clipSd(d.zReaction, c), p.reactionMedianS, p.reactionSdLn)));
  const comfortDecelMps2 = spec?.comfortDecelMps2 ?? cp.comfortDecelMps2;
  // Braking capability is never below the comfortable deceleration.
  const maxDecelMps2 =
    spec?.maxDecelMps2 ?? Math.max(comfortDecelMps2, cp.maxDecelMeanMps2 + cp.maxDecelSdMps2 * clipSd(d.zMaxDecel, c));
  // Fog close-up (Broughton et al. 2007): a share of drivers shorten their time gap so the leader stays
  // well inside the visible range; it never lengthens a gap and does nothing in clear air.
  const closesUp = d.uCloseUp < p.fogCloseUpShare;
  const clearTimeGapS = cp.timeGapS * Math.exp(p.timeGapSdLn * clipSd(d.zTimeGap, c));
  const timeGapS =
    spec?.timeGapS ??
    (closesUp
      ? Math.min(clearTimeGapS, Math.max(p.fogCloseUpMinTimeGapS, (p.fogCloseUpGapFraction * fog.visibilityM) / fogDesiredSpeed))
      : clearTimeGapS);
  return {
    vclass,
    lengthM: spec?.lengthM ?? cp.lengthM,
    desiredSpeedMps,
    fogDesiredSpeedMps: fogDesiredSpeed,
    timeGapS,
    closesUpInFog: closesUp,
    accelMps2: spec?.accelMps2 ?? cp.accelMps2,
    comfortDecelMps2,
    maxDecelMps2,
    reactionTimeS,
    warnedReactionTimeS: (reactionTimeS * p.warnedReactionMedianS) / p.reactionMedianS,
    latencyS: spec?.latencyS ?? lognormalFrom(clipSd(d.zLatency, c), p.alertLatencyMedianS, p.alertLatencySdLn),
    equipped: spec?.equipped ?? d.uEquip < adoption,
    complies: spec?.complies ?? d.uComply < p.compliance,
  };
}

/** IDM parameters of a driver in the simulated fog. */
export function idmParamsOf(info: VehicleInfo, p: SimParamValues): IdmParams {
  return {
    desiredSpeedMps: info.fogDesiredSpeedMps,
    timeGapS: info.timeGapS,
    minGapM: p.minGapM,
    accelMps2: info.accelMps2,
    comfortDecelMps2: info.comfortDecelMps2,
    delta: p.idmDelta,
  };
}

interface Placed {
  attrs: DriverAttributes;
  /** Index in cfg.vehicles (explicit placement) or -1. */
  specIndex: number;
  lane: number;
  xM: number;
  speedMps: number | undefined;
  stalled: boolean;
}

/**
 * Initial speeds near equilibrium: a driver who cannot see a leader drives at the fog desired speed;
 * otherwise at the IDM equilibrium speed for the gap, never faster than the leader.
 */
function initialSpeeds(lane: Placed[], p: SimParamValues, visibilityM: number): void {
  for (let k = 0; k < lane.length; k++) {
    const veh = lane[k]!;
    if (veh.stalled) {
      veh.speedMps = 0;
      continue;
    }
    if (veh.speedMps !== undefined) continue;
    const idm: IdmParams = {
      desiredSpeedMps: veh.attrs.fogDesiredSpeedMps,
      timeGapS: veh.attrs.timeGapS,
      minGapM: p.minGapM,
      accelMps2: veh.attrs.accelMps2,
      comfortDecelMps2: veh.attrs.comfortDecelMps2,
      delta: p.idmDelta,
    };
    const leader = k > 0 ? lane[k - 1]! : undefined;
    if (leader === undefined) {
      veh.speedMps = idm.desiredSpeedMps;
      continue;
    }
    const gap = leader.xM - leader.attrs.lengthM - veh.xM;
    veh.speedMps =
      gap > visibilityM ? idm.desiredSpeedMps : Math.min(equilibriumSpeedMps(idm, gap), leader.speedMps ?? Infinity);
  }
}

/**
 * Build the vehicles of a run: explicit `vehicles` if given, otherwise lanes filled at the configured
 * density (front-to-front spacing 1000/density ± jitter, never closer than s0). Returns vehicles with
 * ids 0..n-1 and, per lane, vehicle ids ordered downstream -> upstream.
 */
export function buildVehicles(
  cfg: SimConfig,
  p: SimParamValues,
  fog: FogContext,
): { vehicles: BuiltVehicle[]; laneOrders: number[][] } {
  const lanes: Placed[][] = Array.from({ length: cfg.lanes }, () => []);
  if (cfg.vehicles !== undefined) {
    cfg.vehicles.forEach((spec, s) => {
      if (spec.lane >= cfg.lanes) throw new RangeError(`vehicle ${s}: lane ${spec.lane} >= lanes ${cfg.lanes}`);
      if (spec.xM > cfg.roadLengthM) throw new RangeError(`vehicle ${s}: xM ${spec.xM} beyond roadLengthM`);
      const d = drawDriver(rngFor(cfg.seed, STREAM.customVehicle, s));
      const attrs = makeDriver(p, fog, cfg.adoption, spec.vclass, d, spec);
      lanes[spec.lane]!.push({
        attrs,
        specIndex: s,
        lane: spec.lane,
        xM: spec.xM,
        speedMps: spec.speedMps,
        stalled: spec.stalled,
      });
    });
  } else if (cfg.densityVehPerKmPerLane > 0) {
    const mixes = laneMixes(p, cfg.lanes);
    const spacing = 1000 / cfg.densityVehPerKmPerLane;
    for (let l = 0; l < cfg.lanes; l++) {
      const out = lanes[l]!;
      for (let slot = 0; ; slot++) {
        const d = drawDriver(rngFor(cfg.seed, STREAM.vehicle, l, slot));
        const attrs = makeDriver(p, fog, cfg.adoption, pickClass(mixes[l]!, d.uClass), d);
        const prev = out[out.length - 1];
        const xM =
          prev === undefined
            ? cfg.roadLengthM - spacing * d.uSpacing
            : prev.xM -
              Math.max(prev.attrs.lengthM + p.minGapM, spacing * (1 + p.spacingJitter * (2 * d.uSpacing - 1)));
        if (xM - attrs.lengthM < 0) break;
        out.push({ attrs, specIndex: -1, lane: l, xM, speedMps: undefined, stalled: false });
      }
    }
  }

  // Order each lane downstream -> upstream (stable for equal positions), check for overlaps.
  const laneLists: Placed[][] = lanes.map((list) =>
    list.map((v, k) => ({ v, k })).sort((a, b) => b.v.xM - a.v.xM || a.k - b.k).map((e) => e.v),
  );
  laneLists.forEach((list, l) => {
    for (let k = 1; k < list.length; k++) {
      const lead = list[k - 1]!;
      const gap = lead.xM - lead.attrs.lengthM - list[k]!.xM;
      if (gap < 0) throw new RangeError(`lane ${l}: vehicles overlap (gap ${gap.toFixed(2)} m)`);
    }
    initialSpeeds(list, p, fog.visibilityM);
  });

  // Ids: explicit vehicles keep their spec index; generated ones are numbered lane by lane, downstream first.
  const order: Placed[] =
    cfg.vehicles !== undefined ? lanes.flat().sort((a, b) => a.specIndex - b.specIndex) : laneLists.flat();
  const idOf = new Map<Placed, number>(order.map((v, id) => [v, id]));

  const vehicles: BuiltVehicle[] = order.map((v, id) => ({
    info: { id, lane: v.lane, ...v.attrs },
    xM: v.xM,
    speedMps: v.speedMps ?? 0,
    stalled: v.stalled,
  }));
  const laneOrders = laneLists.map((list) => list.map((v) => idOf.get(v)!));
  return { vehicles, laneOrders };
}
