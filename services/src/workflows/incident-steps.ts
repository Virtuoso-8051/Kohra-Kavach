/**
 * Task Lambda of the IncidentWorkflow state machine (KkIncidents). One function, one `action` per
 * state, so the whole lifecycle shares one least-privilege role:
 *
 *   record    IncidentOpened detail -> Incidents row (conditional: one incident per hazard)
 *             -> IncidentEvent OPEN on kk/v1/ops/incidents -> email text for SNS
 *   awaitAck  store the task token (waitForTaskToken); if an operator already acked, resume at once
 *   escalate  OPEN -> ESCALATED (only if still OPEN) -> event + escalation email text
 *   check     read the fused hazard (Hazards #fusion item): cleared yet? suspected accident (rule in
 *             incident-model assessAccident)? -> accident block SUSPECTED + officer email text
 *   awaitOfficer  accident email sent: NOTIFIED + store the token (waitForTaskToken, timeout
 *             accidentAckTimeoutS); resumes at once if the officer was faster
 *   dispatch  NOTIFIED/ACKED -> DISPATCHED (by officer or auto) -> event + dispatch email text
 *   close     after-action summary -> s3://assets/incidents/{id}.json -> CLOSED -> event
 *
 * SNS emails are published by the state machine itself (native SNS integration).
 */
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { toHazardState } from '@kk/core/fusion';
import { CarriagewayId, CorridorId, HazardState } from '@kk/core/protocol';
import type { Context } from 'aws-lambda';
import { z } from 'zod';
import { requireEnv } from '../lib/env.js';
import { loadFusion } from '../lib/fusion-store.js';
import {
  MAX_MONITOR_LOOPS,
  accidentEmail,
  afterActionReport,
  alertEmail,
  assessAccident,
  dispatchEmail,
  newIncidentItem,
  reportKeyOf,
  toIncidentEventX as toIncidentEvent,
  type AccidentInfo,
  type AlertEmail,
  type CloseReason,
} from '../lib/incident-model.js';
import {
  getIncident,
  markAccidentSuspected,
  markDispatched,
  publishIncident,
  putNewIncident,
  resumeWorkflow,
  storeAccidentToken,
  storeTaskToken,
  transition,
} from '../lib/incident-store.js';
import { logger } from '../lib/log.js';
import { s3 } from '../lib/s3.js';

const Id = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/);

const RecordInput = z.object({
  action: z.literal('record'),
  detail: z.object({ hazard: z.unknown(), openedMs: z.number().optional() }),
});
const AwaitAckInput = z.object({ action: z.literal('awaitAck'), incidentId: Id, taskToken: z.string().min(1).max(4096) });
const EscalateInput = z.object({ action: z.literal('escalate'), incidentId: Id });
const CheckInput = z.object({
  action: z.literal('check'),
  incidentId: Id,
  hazardId: Id,
  corridor: CorridorId,
  cw: CarriagewayId,
  loops: z.number().int().min(0).default(0),
  peakVehicles: z.number().int().min(0).default(0),
});
const CloseInput = z.object({
  action: z.literal('close'),
  incidentId: Id,
  cleared: z.boolean(),
  peakVehicles: z.number().int().min(0).default(0),
});
const AwaitOfficerInput = z.object({ action: z.literal('awaitOfficer'), incidentId: Id, taskToken: z.string().min(1).max(4096) });
const DispatchInput = z.object({ action: z.literal('dispatch'), incidentId: Id, by: z.enum(['officer', 'auto']) });
export const StepInput = z.discriminatedUnion('action', [RecordInput, AwaitAckInput, EscalateInput, CheckInput, CloseInput, AwaitOfficerInput, DispatchInput]);
export type StepInput = z.input<typeof StepInput>;

export type RecordOutput =
  | { duplicate: true; incidentId: string }
  | { duplicate: false; incidentId: string; hazardId: string; corridor: string; cw: string; vehicles: number; alert: AlertEmail };
export interface EscalateOutput {
  escalated: boolean;
  alert?: AlertEmail;
}
export interface CheckOutput {
  cleared: boolean;
  loops: number;
  peakVehicles: number;
  done: boolean;
  /** The suspected-accident rule fired just now (once per incident): send accidentAlert. */
  accidentNew: boolean;
  accidentAlert?: AlertEmail;
}
export interface DispatchOutput {
  dispatched: boolean;
  alert?: AlertEmail;
}
export interface CloseOutput {
  reportKey: string;
  status: 'CLOSED';
}

const env = () => ({
  table: requireEnv('INCIDENTS_TABLE'),
  controlRoomUrl: requireEnv('CONTROL_ROOM_URL'),
});

export async function handler(event: unknown, context?: Context): Promise<unknown> {
  if (context) logger.addContext(context);
  const input = StepInput.parse(event);
  logger.appendKeys({ action: input.action, ...('incidentId' in input ? { incidentId: input.incidentId } : {}) });
  switch (input.action) {
    case 'record':
      return record(input.detail.hazard);
    case 'awaitAck':
      return awaitAck(input.incidentId, input.taskToken);
    case 'escalate':
      return escalate(input.incidentId);
    case 'check':
      return check(input);
    case 'close':
      return close(input.incidentId, input.cleared ? 'CLEARED' : 'MONITOR_LIMIT', input.peakVehicles);
    case 'awaitOfficer':
      return awaitOfficer(input.incidentId, input.taskToken);
    case 'dispatch':
      return dispatch(input.incidentId, input.by);
  }
}

async function record(rawHazard: unknown, nowMs = Date.now()): Promise<RecordOutput> {
  const { table, controlRoomUrl } = env();
  const hazard = HazardState.parse(rawHazard);
  const item = newIncidentItem(hazard, nowMs);
  if (!(await putNewIncident(table, item))) {
    logger.info('incident already exists for this hazard; nothing to do', { hazardId: hazard.hazardId });
    return { duplicate: true, incidentId: item.incidentId };
  }
  await publishIncident(toIncidentEvent(item));
  logger.info('incident opened', { hazardId: hazard.hazardId, demo: item.demo, vehicles: item.vehicles });
  return {
    duplicate: false,
    incidentId: item.incidentId,
    hazardId: item.hazardId,
    corridor: item.corridor,
    cw: item.cw,
    vehicles: item.vehicles,
    alert: alertEmail('OPEN', item, controlRoomUrl, nowMs),
  };
}

async function awaitAck(incidentId: string, taskToken: string): Promise<{ waiting: boolean }> {
  const { table } = env();
  if (await storeTaskToken(table, incidentId, taskToken)) return { waiting: true };
  // Acknowledged before the token was stored (the ack API found no token): resume immediately.
  const item = await getIncident(table, incidentId);
  logger.info('incident no longer OPEN while waiting for ack; resuming', { status: item?.status });
  await resumeWorkflow(taskToken, { ackBy: item?.ackBy ?? null, ackMs: item?.ackMs ?? null, early: true });
  return { waiting: false };
}

async function escalate(incidentId: string, nowMs = Date.now()): Promise<EscalateOutput> {
  const { table, controlRoomUrl } = env();
  const r = await transition(table, incidentId, { from: ['OPEN'], set: { status: 'ESCALATED', escalatedMs: nowMs, updatedMs: nowMs }, remove: ['taskToken'] });
  if (!r.ok || !r.item) {
    logger.info('not escalating: incident is no longer OPEN');
    return { escalated: false };
  }
  await publishIncident(toIncidentEvent(r.item));
  logger.warn('incident escalated: no acknowledgement in time');
  return { escalated: true, alert: alertEmail('ESCALATED', r.item, controlRoomUrl, nowMs) };
}

async function check(input: z.infer<typeof CheckInput>, nowMs = Date.now()): Promise<CheckOutput> {
  const hazardsTable = requireEnv('HAZARDS_TABLE');
  const fusion = await loadFusion(hazardsTable, input.corridor, input.cw);
  const h = fusion.state.hazards[input.hazardId];
  const cleared = !h || h.status === 'CLEARED' || h.clearedMs !== null;
  const vehicles = h && !cleared ? toHazardState(h, nowMs).vehicles : 0;
  const loops = input.loops + 1;
  const peakVehicles = Math.max(input.peakVehicles, vehicles);
  const done = cleared || loops >= MAX_MONITOR_LOOPS;
  const out: CheckOutput = { cleared, loops, peakVehicles, done, accidentNew: false };
  if (done) return out;

  const assessment = assessAccident(h, nowMs);
  if (!assessment.suspected) return out;
  const { table, controlRoomUrl } = env();
  const accident: AccidentInfo = { stage: 'SUSPECTED', suspectedMs: Math.round(nowMs), vehicles: assessment.stoppedVehicles, rule: assessment.rule };
  const item = await markAccidentSuspected(table, input.incidentId, accident, Math.round(nowMs));
  if (!item) return out; // already suspected earlier (one accident chain per incident) or closed
  await publishIncident(toIncidentEvent(item));
  logger.warn('suspected accident', { hazardId: input.hazardId, stoppedVehicles: assessment.stoppedVehicles, stationaryS: assessment.stationaryS });
  return { ...out, accidentNew: true, accidentAlert: accidentEmail(item, accident, controlRoomUrl) };
}

async function awaitOfficer(incidentId: string, taskToken: string, nowMs = Date.now()): Promise<{ waiting: boolean }> {
  const { table } = env();
  const item = await storeAccidentToken(table, incidentId, taskToken, Math.round(nowMs));
  if (item) {
    await publishIncident(toIncidentEvent(item));
    return { waiting: true };
  }
  // The officer acknowledged before the token was stored: continue at once.
  logger.info('accident already acknowledged while sending the officer email; resuming');
  await resumeWorkflow(taskToken, { early: true });
  return { waiting: false };
}

async function dispatch(incidentId: string, by: 'officer' | 'auto', nowMs = Date.now()): Promise<DispatchOutput> {
  const { table } = env();
  const item = await markDispatched(table, incidentId, by, Math.round(nowMs));
  if (!item?.accident) {
    logger.info('dispatch already requested or no accident; nothing to send');
    return { dispatched: false };
  }
  await publishIncident(toIncidentEvent(item));
  logger.warn('emergency services dispatch requested (demo routing)', { by });
  return { dispatched: true, alert: dispatchEmail(item, item.accident, by, nowMs) };
}

async function close(incidentId: string, reason: CloseReason, peakVehicles: number, nowMs = Date.now()): Promise<CloseOutput> {
  const { table } = env();
  const bucket = requireEnv('ASSETS_BUCKET');
  const current = await getIncident(table, incidentId);
  if (!current) throw new Error(`incident ${incidentId} not found`);
  const reportKey = reportKeyOf(incidentId);
  if (current.status === 'CLOSED') return { reportKey: current.reportKey ?? reportKey, status: 'CLOSED' };

  const report = afterActionReport(current, nowMs, reason, peakVehicles);
  await s3().send(
    new PutObjectCommand({ Bucket: bucket, Key: reportKey, Body: JSON.stringify(report, null, 2), ContentType: 'application/json; charset=utf-8' }),
  );
  const r = await transition(table, incidentId, {
    from: ['OPEN', 'ACKED', 'ESCALATED'],
    set: { status: 'CLOSED', closedMs: nowMs, updatedMs: nowMs, closeReason: reason, reportKey, vehicles: report.vehicles },
    remove: ['taskToken'],
  });
  if (r.ok && r.item) await publishIncident(toIncidentEvent(r.item));
  logger.info('incident closed', { reason, reportKey, durationS: report.durationS });
  return { reportKey, status: 'CLOSED' };
}
