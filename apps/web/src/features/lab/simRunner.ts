/**
 * Runs the two Fog Lab simulations (same seed and configuration, adoption 0 vs the slider) with the
 * core engine and packs the frames into typed arrays. Pure and synchronous per side so it is unit
 * tested without a Worker; sim.worker.ts only wires it to postMessage.
 */
import { VEHICLE_FLAG, buildScenario, createSimulation } from '@kk/core/sim';
import type { SimConfig, SimFrame } from '@kk/core/sim';
import {
  FRAME_DT_S,
  type LabSettings,
  type SideId,
  type SideRecording,
  type VehicleStatic,
  type WorkerRequest,
  type WorkerResponse,
} from './protocol';

/** Time constant of the camera focus smoothing, seconds. */
const FOCUS_TAU_S = 1.2;
/** Vehicles slower than this (and not exited) count as part of the queue for the camera focus. */
const QUEUE_SPEED_MPS = 0.5;
/** Only vehicles this far upstream/downstream of the trigger vehicle define the focus (ignores far-away jams). */
const FOCUS_WINDOW_UP_M = 900;
const FOCUS_WINDOW_DOWN_M = 5;

export function buildLabConfig(settings: LabSettings, adoption: number): SimConfig {
  return buildScenario({
    seed: settings.seed,
    visibilityM: settings.visibilityM,
    densityVehPerKmPerLane: settings.densityVehPerKmPerLane,
    adoption,
    params: {
      alertLatencyMedianS: settings.alertLatencyS,
      fogSpeedFactor: settings.fogSpeedFactor,
    },
  });
}

/** Run one side to the end and record a frame every FRAME_DT_S. */
export function runSide(settings: LabSettings, side: SideId): SideRecording {
  const adoption = side === 'without' ? 0 : settings.adoption;
  const config = buildLabConfig(settings, adoption);
  const sim = createSimulation(config);
  const everySteps = Math.max(1, Math.round(FRAME_DT_S / sim.params.dtS));
  const frameDtS = everySteps * sim.params.dtS;
  const frames: SimFrame[] = [sim.frame()];
  // The engine's own running statistics, sampled with every frame (no re-derivation in the UI).
  const arrivalSpeed: number[] = [NaN];
  const arrivalCount: number[] = [0];
  while (!sim.done) {
    sim.step(everySteps);
    frames.push(sim.frame());
    const live = sim.metrics();
    arrivalSpeed.push(live.meanSpeedAtTailArrivalMps ?? NaN);
    arrivalCount.push(live.tailArrivals);
  }
  const n = sim.vehicles.length;
  const vehicles: VehicleStatic[] = sim.vehicles.map((v) => ({
    lane: v.lane,
    vclass: v.vclass,
    lengthM: v.lengthM,
  }));
  const frameCount = frames.length;
  const x = new Float32Array(frameCount * n);
  const speed = new Float32Array(frameCount * n);
  const flags = new Uint8Array(frameCount * n);
  const focusX = new Float32Array(frameCount);
  const hazardTailM = new Float32Array(frameCount);
  const hazardFirstReportS = new Float32Array(frameCount);
  const warnedCum = new Uint16Array(frameCount);
  const everWarned = new Uint8Array(n);
  let warned = 0;
  const metrics = sim.metrics();
  const triggerId = metrics.triggerVehicleId;
  const nominalTriggerM = config.trigger?.positionM ?? config.roadLengthM / 3;
  /** Where the camera starts: the vehicle that will make the emergency stop. */
  const anchorAt = (fr: SimFrame): number =>
    triggerId !== null && triggerId < n ? (fr.xM[triggerId] ?? nominalTriggerM) : nominalTriggerM;
  const triggerM = anchorAt(frames[frameCount - 1]!);
  const alpha = 1 - Math.exp(-frameDtS / FOCUS_TAU_S);
  let focus = anchorAt(frames[0]!);
  for (let f = 0; f < frameCount; f++) {
    const fr = frames[f]!;
    const anchor = anchorAt(fr);
    let tail = Infinity;
    for (let i = 0; i < n; i++) {
      const xi = fr.xM[i] ?? 0;
      const fl = fr.flags[i] ?? 0;
      x[f * n + i] = xi;
      speed[f * n + i] = fr.speedMps[i] ?? 0;
      flags[f * n + i] = fl;
      if ((fl & VEHICLE_FLAG.ALERTED) !== 0 && everWarned[i] === 0) {
        everWarned[i] = 1;
        warned++;
      }
      if (fl & VEHICLE_FLAG.EXITED) continue;
      const stopped =
        (fl & (VEHICLE_FLAG.CRASHED | VEHICLE_FLAG.STALLED)) !== 0 ||
        (fr.speedMps[i] ?? 0) < QUEUE_SPEED_MPS;
      if (!stopped) continue;
      if (xi < anchor - FOCUS_WINDOW_UP_M || xi > anchor + FOCUS_WINDOW_DOWN_M) continue;
      const rear = xi - vehicles[i]!.lengthM;
      if (rear < tail) tail = rear;
    }
    const target = Number.isFinite(tail) ? tail : anchor - (vehicles[triggerId ?? 0]?.lengthM ?? 0);
    focus += (target - focus) * alpha;
    focusX[f] = focus;
    warnedCum[f] = warned;
    let hTail = Infinity;
    let hFirst = Infinity;
    for (const h of fr.hazards) {
      if (h.tailM < hTail) hTail = h.tailM;
      if (h.firstReportS < hFirst) hFirst = h.firstReportS;
    }
    hazardTailM[f] = Number.isFinite(hTail) ? hTail : NaN;
    hazardFirstReportS[f] = Number.isFinite(hFirst) ? hFirst : NaN;
  }
  return {
    side,
    adoption,
    vehicleCount: n,
    frameCount,
    vehicles,
    x,
    speed,
    flags,
    focusX,
    hazardTailM,
    hazardFirstReportS,
    collisions: metrics.collisionEvents,
    lanes: config.lanes,
    roadLengthM: config.roadLengthM,
    triggerM,
    highEnergyDeltaVMps: sim.params.highEnergyDeltaVMps,
    warnedCum,
    triggerId: triggerId ?? -1,
    triggerTimeS: metrics.triggerTimeS ?? -1,
    arrivalSpeedMps: Float32Array.from(arrivalSpeed),
    arrivals: Uint16Array.from(arrivalCount),
  };
}

export type Post = (message: WorkerResponse, transfer?: Transferable[]) => void;

export function transferablesOf(r: SideRecording): Transferable[] {
  return [
    r.x.buffer,
    r.speed.buffer,
    r.flags.buffer,
    r.focusX.buffer,
    r.hazardTailM.buffer,
    r.hazardFirstReportS.buffer,
    r.warnedCum.buffer,
    r.arrivalSpeedMps.buffer,
    r.arrivals.buffer,
  ];
}

/**
 * Worker request handler. Each run has an id; a later 'run' or a 'cancel' makes an earlier one
 * stop before its next side.
 */
export function createRunner(post: Post): (request: WorkerRequest) => void {
  let current = 0;
  return (request) => {
    if (request.type === 'cancel') {
      if (request.runId >= current) current = request.runId + 1;
      return;
    }
    const runId = request.runId;
    current = runId;
    const t0 = Date.now();
    try {
      post({ type: 'started', runId });
      for (const side of ['without', 'with'] as const) {
        if (current !== runId) return;
        const recording = runSide(request.settings, side);
        post({ type: 'side', runId, recording }, transferablesOf(recording));
      }
      post({ type: 'done', runId, elapsedMs: Date.now() - t0 });
    } catch (err) {
      post({ type: 'error', runId, message: err instanceof Error ? err.message : String(err) });
    }
  };
}
