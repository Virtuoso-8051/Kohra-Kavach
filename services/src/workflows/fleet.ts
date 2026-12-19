/**
 * Ghost Fleet Lambda (plan §6.8, §8.2; started by the Scenario state machine, at most 14 min of
 * simulated time). Runs core/sim on the real corridor geometry in wall-clock time and publishes,
 * through the IoT Data Plane (HTTPS, IAM: this function's role only):
 *   - one TelemetryBatch per band per second on kk/v1/tel/{corridor}/{cw}/{band} (QoS 0);
 *   - a HazardReport on kk/v1/rep/... for every stop / hard brake an equipped simulated phone
 *     detects (QoS 1), which drives the real fusion -> haz -> phones/Control Room path.
 * All messages carry demo:true and src:'ghost'. The fusion Lambda trusts src 'ghost' only from this
 * function's role (broker-asserted principal()), so the fleet is exempt from the per-phone rate
 * limit while a guest claiming 'ghost' is rejected.
 * Publish failures are counted, never thrown: a lost message must not end the demo.
 * Stop: POST /v1/runs/{runId}/stop sets `stopRequested` on the Runs row; the fleet reads it every
 * STOP_POLL_S seconds and ends the run cleanly (no more telemetry), then the Report step finishes it.
 */
import { PublishCommand } from '@aws-sdk/client-iot-data-plane';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import type { Context } from 'aws-lambda';
import { ddb } from '../lib/aws.js';
import { corridorById } from '../lib/corridors.js';
import { FleetHistory, FleetSim, planFleet, sidPrefixOf, telemetryBatches, toHazardReport } from '../lib/ghost-fleet.js';
import type { Published } from '../lib/ghost-fleet.js';
import { iotData, sleep } from '../lib/iot.js';
import { logger } from '../lib/log.js';
import { ScExecutionInput } from '../lib/workflows.js';

/** Stop publishing when less than this much Lambda time is left (summary + return). */
export const SAFETY_MARGIN_MS = 20_000;
/** At most this many reports per second leave the fleet (fusion also caps the fleet per minute). */
export const MAX_REPORTS_PER_S = 20;
/** Event ids kept for the scenario report's end-to-end check against the Reports table. */
export const EVENT_ID_SAMPLE = 100;

const encoder = new TextEncoder();

/** How often (simulated seconds) the fleet checks the Runs row for a stop request. */
export const STOP_POLL_S = 2;

/** Wall-clock pacing (one simulated second per second); tests replace `sleep` to run instantly. */
export const pacing = { sleep };

/** True when the run's row asks the fleet to stop. Errors count as "keep going" (logged). */
export async function stopRequested(table: string | undefined, runId: string): Promise<boolean> {
  if (!table) return false;
  try {
    const res = await ddb.send(new GetCommand({ TableName: table, Key: { pk: runId }, ProjectionExpression: 'stopRequested', ConsistentRead: true }));
    return res.Item?.stopRequested === true;
  } catch (err) {
    logger.warn('stop check failed; continuing', { runId, error: err instanceof Error ? err.name : String(err) });
    return false;
  }
}

export interface FleetSummary {
  runId: string;
  corridor: string;
  cw: string;
  vehicles: number;
  lanes: number;
  window: { offsetM: number; roadLengthM: number; densityVehPerKmPerLane: number; triggerChainageM: number };
  simulatedS: number;
  stoppedEarly: boolean;
  /** Ended by POST /v1/runs/{runId}/stop. */
  stoppedByUser: boolean;
  telemetryMessages: number;
  reportsPublished: number;
  reportsDropped: number;
  publishFailures: number;
  maxLagMs: number;
  metrics: {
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
  };
  eventIds: string[];
}

async function publish(msg: Published<unknown>, qos: 0 | 1): Promise<boolean> {
  try {
    await iotData().send(new PublishCommand({ topic: msg.topic, qos, payload: encoder.encode(JSON.stringify(msg.payload)), contentType: 'application/json' }));
    return true;
  } catch (err) {
    logger.warn('ghost publish failed', { topic: msg.topic, error: err instanceof Error ? err.name : String(err) });
    return false;
  }
}

export async function handler(event: unknown, context?: Context): Promise<FleetSummary> {
  if (context) logger.addContext(context);
  const { runId, request } = ScExecutionInput.parse(event);
  const corridor = corridorById(request.corridor);
  const carriageway = corridor?.carriageways.find((c) => c.id === request.cw);
  if (!corridor || !carriageway) throw new Error(`unknown corridor/carriageway ${request.corridor}/${request.cw}`);

  const plan = planFleet(request, corridor, carriageway);
  const sim = new FleetSim(plan);
  const sidPrefix = sidPrefixOf(runId);
  const history = new FleetHistory(sim.vehicleCount);
  const stepsPerS = Math.max(1, Math.round(1 / sim.dtS));
  const runsTable = process.env.RUNS_TABLE;
  let stoppedByUser = false;
  const seqBySid = new Map<number, number>();
  const eventIds: string[] = [];
  let telemetryMessages = 0;
  let reportsPublished = 0;
  let reportsDropped = 0;
  let publishFailures = 0;
  let maxLagMs = 0;
  let stoppedEarly = false;
  let second = 0;

  logger.info('ghost fleet starting', {
    runId,
    corridor: plan.corridor,
    cw: plan.cw,
    vehicles: sim.vehicleCount,
    lanes: plan.lanes,
    offsetM: plan.offsetM,
    roadLengthM: plan.roadLengthM,
    durationS: request.durationS,
  });

  const t0 = Date.now();
  history.record(sim.snapshot());
  while (!sim.done && second < request.durationS) {
    if (context && context.getRemainingTimeInMillis() < SAFETY_MARGIN_MS) {
      stoppedEarly = true;
      logger.warn('ghost fleet stopping early: Lambda time almost up', { runId, second });
      break;
    }
    if (second % STOP_POLL_S === 0 && (await stopRequested(runsTable, runId))) {
      stoppedByUser = true;
      logger.info('ghost fleet stopped on request', { runId, second });
      break;
    }
    sim.step(stepsPerS);
    second++;
    const nowMs = Date.now();
    const snap = sim.snapshot();

    const fresh = sim.newReports();
    const reports: Array<Published<unknown>> = [];
    for (const ev of fresh) {
      if (reports.length >= MAX_REPORTS_PER_S) {
        reportsDropped++;
        continue;
      }
      const seq = seqBySid.get(ev.vehicleId) ?? 0;
      seqBySid.set(ev.vehicleId, seq + 1);
      const tDetectMs = Math.min(nowMs, t0 + Math.round(ev.tS * 1000));
      const rep = toHazardReport(plan, carriageway, ev, snap, history, sidPrefix, seq, tDetectMs);
      if (eventIds.length < EVENT_ID_SAMPLE) eventIds.push(rep.payload.eventId);
      reports.push(rep);
    }
    history.record(snap);

    const tel = telemetryBatches(plan, carriageway, snap, sidPrefix, nowMs);
    const results = await Promise.all([...reports.map((r) => publish(r, 1)), ...tel.map((m) => publish(m, 0))]);
    const okReports = results.slice(0, reports.length).filter(Boolean).length;
    const okTel = results.slice(reports.length).filter(Boolean).length;
    reportsPublished += okReports;
    telemetryMessages += okTel;
    publishFailures += results.length - okReports - okTel;

    const lag = Date.now() - (t0 + second * 1000);
    maxLagMs = Math.max(maxLagMs, lag);
    if (second % 30 === 0) logger.info('ghost fleet progress', { runId, second, telemetryMessages, reportsPublished, publishFailures, lagMs: lag });
    if (lag < 0) await pacing.sleep(-lag);
  }

  const m = sim.metrics();
  const summary: FleetSummary = {
    runId,
    corridor: plan.corridor,
    cw: plan.cw,
    vehicles: sim.vehicleCount,
    lanes: plan.lanes,
    window: {
      offsetM: Math.round(plan.offsetM),
      roadLengthM: plan.roadLengthM,
      densityVehPerKmPerLane: Math.round(plan.densityVehPerKmPerLane * 100) / 100,
      triggerChainageM: Math.round(plan.offsetM + plan.triggerPositionM),
    },
    simulatedS: second,
    stoppedEarly,
    stoppedByUser,
    telemetryMessages,
    reportsPublished,
    reportsDropped,
    publishFailures,
    maxLagMs,
    metrics: {
      collisions: m.collisions,
      maxChainLength: m.maxChainLength,
      highEnergyCollisions: m.highEnergyCollisions,
      equippedVehicles: m.equippedVehicles,
      alertedVehicles: m.alertedVehicles,
      compliantVehicles: m.compliantVehicles,
      reports: m.reports,
      hazards: m.hazards,
      stoppedVehicles: m.stoppedVehicles,
      firstReportS: m.firstReportS,
      firstCollisionS: m.firstCollisionS,
      meanSpeedAtTailArrivalMps: m.meanSpeedAtTailArrivalMps,
    },
    eventIds,
  };
  logger.info('ghost fleet finished', { ...summary, eventIds: eventIds.length });
  return summary;
}
