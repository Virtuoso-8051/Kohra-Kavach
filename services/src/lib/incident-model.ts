/**
 * Incident lifecycle model (plan §8: incident workflow). Pure functions only, so the Step Functions
 * task Lambda, the ack API and the tests share one definition of:
 *   - the Incidents table item (pk = incidentId = hazardId: one incident, one workflow per hazard),
 *   - the public IncidentEvent derived from it (never the task token),
 *   - the operator email (SNS subject must be ASCII, < 100 characters, one line),
 *   - the after-action summary written to S3 when the incident closes.
 *
 * Status machine: OPEN -> ACKED | ESCALATED; ESCALATED -> ACKED; any -> CLOSED (hazard cleared).
 */
import { fusionParams } from '@kk/core/fusion';
import type { FusedHazard, FusionParams } from '@kk/core/fusion';
import { IncidentEvent, PROTOCOL_VERSION } from '@kk/core/protocol';
import type { HazardState, IncidentStatus } from '@kk/core/protocol';
import { z } from 'zod';
import { corridorById } from './corridors.js';
import { TTL_S, expiresAt } from './keys.js';

/** Operator has this long to acknowledge before the incident escalates (Step Functions task timeout). */
export const ACK_TIMEOUT_S = 120;
/** Monitor loop: re-read the hazard every 15 s until it clears (also the suspected-accident check). */
export const MONITOR_INTERVAL_S = 15;
/** Safety cap on the monitor loop (2 hours), so a stuck hazard can never keep a workflow alive forever. */
export const MAX_MONITOR_LOOPS = 480;
/** Officer's window to acknowledge a suspected accident before dispatch is requested automatically. */
export const ACCIDENT_ACK_TIMEOUT_S = fusionParams().accidentAckTimeoutS;
/** S3 prefix (assets bucket) of after-action summaries. */
export const INCIDENT_REPORT_PREFIX = 'incidents/';
/** Operators must be in this Cognito group to acknowledge. */
export const OPERATORS_GROUP = 'operators';

/** One row of the Incidents table. Only the fields of IncidentEvent ever leave the server. */
export interface IncidentItem {
  pk: string;
  incidentId: string;
  hazardId: string;
  corridor: string;
  cw: string;
  status: IncidentStatus;
  chainageM: number;
  lat: number;
  lon: number;
  vehicles: number;
  kinds: string[];
  openedMs: number;
  updatedMs: number;
  demo: boolean;
  expiresAt: number;
  ackBy?: string;
  ackMs?: number;
  ackNote?: string;
  escalatedMs?: number;
  closedMs?: number;
  closeReason?: string;
  reportKey?: string;
  /** Step Functions task token of the AwaitAck state (internal; removed once used). */
  taskToken?: string;
  /** Suspected-accident chain (absent for ordinary stopped-traffic incidents). */
  accident?: AccidentInfo;
  /** Task token of the AwaitOfficer state of the accident chain (internal; removed once used). */
  accidentToken?: string;
}

// ---------------------------------------------------------------------------------------------
// Suspected accident (heavier flow: officer email -> acknowledge or timeout -> dispatch email)
// ---------------------------------------------------------------------------------------------

/**
 * SUSPECTED: rule met, officer email being sent; NOTIFIED: email sent, waiting for the officer;
 * ACKED: officer acknowledged (dispatch request follows at once); DISPATCHED: dispatch email sent.
 */
export const AccidentStage = z.enum(['SUSPECTED', 'NOTIFIED', 'ACKED', 'DISPATCHED']);
export type AccidentStage = z.infer<typeof AccidentStage>;

/**
 * Public accident block carried next to the IncidentEvent fields on kk/v1/ops/incidents and in
 * GET /v1/incidents. The core IncidentEvent contract is unchanged (its parser strips this block, so
 * older clients simply ignore it); the Control Room parses it with the same shape.
 */
export const AccidentPublic = z.object({
  stage: AccidentStage,
  suspectedMs: z.number().int().positive(),
  notifiedMs: z.number().int().positive().optional(),
  ackedMs: z.number().int().positive().optional(),
  ackBy: z.string().max(64).optional(),
  dispatchedMs: z.number().int().positive().optional(),
  dispatchBy: z.enum(['officer', 'auto']).optional(),
  vehicles: z.number().int().min(0),
  rule: z.string().max(200),
});
export type AccidentInfo = z.infer<typeof AccidentPublic>;

export const IncidentEventX = IncidentEvent.extend({ accident: AccidentPublic.optional() });
export type IncidentEventX = z.infer<typeof IncidentEventX>;
export const IncidentListX = z.object({ incidents: z.array(IncidentEventX) });

export interface AccidentAssessment {
  suspected: boolean;
  stoppedVehicles: number;
  stationaryS: number;
  rule: string;
}

/** Human-readable statement of the rule with its thresholds (stored on the incident, shown in emails). */
export function accidentRuleText(p: Pick<FusionParams, 'accidentMinStoppedVehicles' | 'accidentStationaryS'> = fusionParams()): string {
  return `${p.accidentMinStoppedVehicles}+ reporting vehicles stopped at the same spot for ${p.accidentStationaryS}+ s`;
}

/**
 * The suspected-accident rule (thresholds in the fusion parameter registry, provenance "design
 * choice"): the hazard is CONFIRMED or GROWING, at least accidentMinStoppedVehicles of its reporting
 * vehicles are still stopped (not seen moving again), and it has existed for accidentStationaryS.
 * Phones cannot sense an impact: this is a suspicion for the nodal officer to confirm.
 */
export function assessAccident(h: FusedHazard | undefined, nowMs: number, p: FusionParams = fusionParams()): AccidentAssessment {
  const rule = accidentRuleText(p);
  if (!h) return { suspected: false, stoppedVehicles: 0, stationaryS: 0, rule };
  const stoppedVehicles = Object.values(h.members).filter((m) => m.stopped && !m.moving).length;
  const stationaryS = Math.max(0, (nowMs - h.firstSeenMs) / 1000);
  const active = h.status === 'CONFIRMED' || h.status === 'GROWING';
  const suspected = active && h.clearedMs === null && stoppedVehicles >= p.accidentMinStoppedVehicles && stationaryS >= p.accidentStationaryS;
  return { suspected, stoppedVehicles, stationaryS: Math.round(stationaryS), rule };
}

/** One workflow per hazard: the incident id is the hazard id (same 6-64 character id format). */
export function incidentIdFor(hazardId: string): string {
  return hazardId;
}

export function newIncidentItem(h: HazardState, nowMs: number): IncidentItem {
  const id = incidentIdFor(h.hazardId);
  return {
    pk: id,
    incidentId: id,
    hazardId: h.hazardId,
    corridor: h.corridor,
    cw: h.cw,
    status: 'OPEN',
    chainageM: h.tailChainageM,
    lat: h.lat,
    lon: h.lon,
    vehicles: h.vehicles,
    kinds: [...h.kinds],
    openedMs: Math.round(nowMs),
    updatedMs: Math.round(nowMs),
    demo: h.demo,
    expiresAt: expiresAt(nowMs, TTL_S.incidents),
  };
}

/** Public event plus the accident block (kk/v1/ops/incidents, GET /v1/incidents, ack response). */
export function toIncidentEventX(item: IncidentItem): IncidentEventX {
  const base = toIncidentEvent(item);
  if (!item.accident) return base;
  const a = item.accident;
  return IncidentEventX.parse({
    ...base,
    accident: {
      stage: a.stage,
      suspectedMs: Math.round(a.suspectedMs),
      ...(a.notifiedMs !== undefined ? { notifiedMs: Math.round(a.notifiedMs) } : {}),
      ...(a.ackedMs !== undefined ? { ackedMs: Math.round(a.ackedMs) } : {}),
      ...(a.ackBy ? { ackBy: a.ackBy.slice(0, 64) } : {}),
      ...(a.dispatchedMs !== undefined ? { dispatchedMs: Math.round(a.dispatchedMs) } : {}),
      ...(a.dispatchBy ? { dispatchBy: a.dispatchBy } : {}),
      vehicles: Math.max(0, Math.round(a.vehicles)),
      rule: a.rule.slice(0, 200),
    },
  });
}

/** Public event for kk/v1/ops/incidents and GET /v1/incidents (validated against the contract). */
export function toIncidentEvent(item: IncidentItem): IncidentEvent {
  return IncidentEvent.parse({
    v: PROTOCOL_VERSION,
    type: 'inc',
    incidentId: item.incidentId,
    hazardId: item.hazardId,
    corridor: item.corridor,
    cw: item.cw,
    status: item.status,
    chainageM: item.chainageM,
    lat: item.lat,
    lon: item.lon,
    vehicles: Math.max(0, Math.round(item.vehicles)),
    openedMs: Math.round(item.openedMs),
    updatedMs: Math.round(item.updatedMs),
    ...(item.ackBy ? { ackBy: item.ackBy.slice(0, 64) } : {}),
    ...(item.reportKey ? { reportKey: item.reportKey.slice(0, 256) } : {}),
    demo: item.demo,
  });
}

// ---------------------------------------------------------------------------------------------
// Human-readable text
// ---------------------------------------------------------------------------------------------

export interface RoadInfo {
  /** Full corridor name, e.g. "Test Highway B (divided)". */
  name: string;
  /** Short name without the parenthesised stretch. */
  short: string;
  /** Direction, e.g. "northbound". */
  towards: string;
}

export function roadOf(corridor: string, cw: string): RoadInfo {
  const c = corridorById(corridor);
  const name = c?.name ?? corridor;
  const towards = c?.carriageways.find((w) => w.id === cw)?.towards ?? cw.toUpperCase();
  return { name, short: name.replace(/\s*\(.*\)\s*$/, ''), towards };
}

export function kmText(chainageM: number): string {
  return `km ${(chainageM / 1000).toFixed(1)}`;
}

const IST = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

export function istText(ms: number): string {
  return `${IST.format(new Date(ms))} IST`;
}

export function durationText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** SNS email subjects: printable ASCII, no line breaks, fewer than 100 characters. */
export function asciiSubject(text: string): string {
  const ascii = text
    .normalize('NFKD')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return ascii.length <= 99 ? ascii : `${ascii.slice(0, 96).trimEnd()}...`;
}

export type AlertKind = 'OPEN' | 'ESCALATED';

export interface AlertEmail {
  subject: string;
  message: string;
}

/** The operator email for a new or escalated incident. Demo incidents start with "[DEMO]". */
export function alertEmail(kind: AlertKind, item: IncidentItem, controlRoomUrl: string, nowMs: number): AlertEmail {
  const road = roadOf(item.corridor, item.cw);
  const where = `${road.short}, ${kmText(item.chainageM)}`;
  const vehicles = `${item.vehicles} ${item.vehicles === 1 ? 'vehicle' : 'vehicles'}`;
  const prefix = item.demo ? '[DEMO] ' : '';
  const subject =
    kind === 'OPEN'
      ? asciiSubject(`${prefix}Kohra Kavach: stopped traffic on ${where} (${vehicles})`)
      : asciiSubject(`${prefix}ESCALATED: no acknowledgement for ${where}`);
  const status =
    kind === 'OPEN'
      ? `OPEN. Waiting for an operator to acknowledge; escalates in ${ACK_TIMEOUT_S / 60} minutes.`
      : `ESCALATED. Nobody acknowledged within ${ACK_TIMEOUT_S / 60} minutes of ${istText(item.openedMs)}.`;
  const lines = [
    kind === 'OPEN' ? 'Kohra Kavach incident alert' : 'Kohra Kavach incident ESCALATED',
    ...(item.demo ? ['DEMO: generated by a simulation or rehearsal, not by real traffic.'] : []),
    '',
    `Status:    ${status}`,
    `Road:      ${road.name}, ${road.towards}`,
    `Location:  ${kmText(item.chainageM)} (${item.lat.toFixed(5)}, ${item.lon.toFixed(5)})`,
    `Map:       https://www.google.com/maps?q=${item.lat.toFixed(6)},${item.lon.toFixed(6)}`,
    `Vehicles:  ${vehicles} stopped or braking hard`,
    ...(item.kinds.length ? [`Signals:   ${item.kinds.join(', ')}`] : []),
    `Opened:    ${istText(item.openedMs)}`,
    ...(kind === 'ESCALATED' ? [`Escalated: ${istText(nowMs)}`] : []),
    `Incident:  ${item.incidentId}`,
    '',
    'Open the Control Room to see the queue live and acknowledge:',
    controlRoomUrl,
    '',
    'Sent by the Kohra Kavach incident workflow (AWS Step Functions and Amazon SNS).',
  ];
  return { subject, message: lines.join('\n') };
}

/** Google Maps link of a position (opens on any phone). */
export function mapLink(lat: number, lon: number): string {
  return `https://www.google.com/maps?q=${lat.toFixed(6)},${lon.toFixed(6)}`;
}

/** Email 1 of the accident chain: to the nodal officer, asks for acknowledgement. */
export function accidentEmail(item: IncidentItem, accident: AccidentInfo, controlRoomUrl: string): AlertEmail {
  const road = roadOf(item.corridor, item.cw);
  const where = `${road.short} ${kmText(item.chainageM)} ${road.towards}`;
  const vehicles = `${accident.vehicles} ${accident.vehicles === 1 ? 'vehicle' : 'vehicles'}`;
  const prefix = item.demo ? '[DEMO] ' : '';
  const lines = [
    'Kohra Kavach: SUSPECTED ACCIDENT',
    ...(item.demo ? ['DEMO: generated by the Ghost Fleet (virtual vehicles), not by real traffic.'] : []),
    '',
    `Location:  ${road.name}, ${kmText(item.chainageM)}, ${road.towards} (${item.lat.toFixed(5)}, ${item.lon.toFixed(5)})`,
    `Map:       ${mapLink(item.lat, item.lon)}`,
    `Time:      ${istText(accident.suspectedMs)}`,
    `Vehicles:  ${vehicles} involved (stopped at the same spot)`,
    `Rule:      ${accident.rule}`,
    `Incident:  ${item.incidentId}`,
    '',
    `Acknowledge in the Control Room within ${ACCIDENT_ACK_TIMEOUT_S} s. When you acknowledge, or automatically if nobody does,`,
    'a dispatch request for fire brigade and ambulance is emailed (see the follow-up message).',
    'Phones cannot sense an impact: this is a suspicion from stopped vehicles. Please verify (CCTV, patrol).',
    '',
    controlRoomUrl,
    '',
    'Sent by the Kohra Kavach incident workflow (AWS Step Functions and Amazon SNS).',
  ];
  return { subject: asciiSubject(`${prefix}SUSPECTED ACCIDENT at ${where} (${vehicles})`), message: lines.join('\n') };
}

/** Email 2 of the accident chain: confirmation that emergency services were requested (demo routing). */
export function dispatchEmail(item: IncidentItem, accident: AccidentInfo, by: 'officer' | 'auto', nowMs: number): AlertEmail {
  const road = roadOf(item.corridor, item.cw);
  const where = `${road.short} ${kmText(item.chainageM)} ${road.towards}`;
  const prefix = item.demo ? '[DEMO] ' : '';
  const reason =
    by === 'officer'
      ? `Requested after acknowledgement by ${accident.ackBy ?? 'the nodal officer'} at ${istText(accident.ackedMs ?? nowMs)}.`
      : `Requested automatically: nobody acknowledged within ${ACCIDENT_ACK_TIMEOUT_S} s of the suspected-accident alert.`;
  const lines = [
    'Kohra Kavach: EMERGENCY SERVICES NOTIFIED',
    'Dispatch request (demo routing: this inbox stands in for the emergency control room).',
    'No real fire brigade or ambulance service was contacted.',
    ...(item.demo ? ['DEMO: generated by the Ghost Fleet (virtual vehicles), not by real traffic.'] : []),
    '',
    'Requested:  fire brigade and ambulance',
    `Location:   ${road.name}, ${kmText(item.chainageM)}, ${road.towards} (${item.lat.toFixed(5)}, ${item.lon.toFixed(5)})`,
    `Map:        ${mapLink(item.lat, item.lon)}`,
    `Vehicles:   ${accident.vehicles} involved`,
    `Suspected:  ${istText(accident.suspectedMs)}`,
    `Requested:  ${istText(nowMs)}`,
    `Why:        ${reason}`,
    `Incident:   ${item.incidentId}`,
    '',
    'Sent by the Kohra Kavach incident workflow (AWS Step Functions and Amazon SNS).',
  ];
  return {
    subject: asciiSubject(`${prefix}Emergency services notified: fire brigade and ambulance requested to ${where}`),
    message: lines.join('\n'),
  };
}

// ---------------------------------------------------------------------------------------------
// After-action summary
// ---------------------------------------------------------------------------------------------

export type CloseReason = 'CLEARED' | 'MONITOR_LIMIT';

export interface AfterActionReport {
  v: 1;
  incidentId: string;
  hazardId: string;
  demo: boolean;
  road: { corridor: string; name: string; cw: string; towards: string };
  location: { chainageM: number; lat: number; lon: number };
  vehicles: number;
  kinds: string[];
  timeline: { openedMs: number; ackedMs?: number; escalatedMs?: number; closedMs: number };
  ackBy?: string;
  timeToAckS?: number;
  durationS: number;
  closeReason: CloseReason;
  /** Suspected-accident chain, when the rule fired. */
  accident?: AccidentInfo;
  summary: string;
}

export function reportKeyOf(incidentId: string): string {
  return `${INCIDENT_REPORT_PREFIX}${incidentId}.json`;
}

export function afterActionReport(item: IncidentItem, closedMs: number, reason: CloseReason, peakVehicles: number): AfterActionReport {
  const road = roadOf(item.corridor, item.cw);
  const vehicles = Math.max(item.vehicles, peakVehicles);
  const timeToAck = item.ackMs !== undefined ? item.ackMs - item.openedMs : undefined;
  const parts = [
    `${item.demo ? '[DEMO] ' : ''}Stopped traffic on ${road.name} ${road.towards} at ${kmText(item.chainageM)}, up to ${vehicles} ${vehicles === 1 ? 'vehicle' : 'vehicles'}.`,
    `Opened ${istText(item.openedMs)}.`,
  ];
  if (item.escalatedMs !== undefined) parts.push(`Escalated after ${durationText(item.escalatedMs - item.openedMs)} without acknowledgement.`);
  if (timeToAck !== undefined) parts.push(`Acknowledged by ${item.ackBy ?? 'an operator'} after ${durationText(timeToAck)}.`);
  else parts.push('Never acknowledged.');
  if (item.accident) {
    const a = item.accident;
    parts.push(`Suspected accident (${a.rule}) at ${istText(a.suspectedMs)}, ${a.vehicles} vehicles.`);
    if (a.dispatchedMs !== undefined)
      parts.push(`Emergency services requested (demo routing) ${a.dispatchBy === 'auto' ? 'automatically after no acknowledgement' : `after acknowledgement by ${a.ackBy ?? 'the officer'}`} at ${istText(a.dispatchedMs)}.`);
  }
  parts.push(
    reason === 'CLEARED'
      ? `Traffic cleared; incident closed after ${durationText(closedMs - item.openedMs)}.`
      : `Closed after ${durationText(closedMs - item.openedMs)} by the monitoring limit while the hazard was still active.`,
  );
  return {
    v: 1,
    incidentId: item.incidentId,
    hazardId: item.hazardId,
    demo: item.demo,
    road: { corridor: item.corridor, name: road.name, cw: item.cw, towards: road.towards },
    location: { chainageM: item.chainageM, lat: item.lat, lon: item.lon },
    vehicles,
    kinds: item.kinds,
    timeline: {
      openedMs: item.openedMs,
      ...(item.ackMs !== undefined ? { ackedMs: item.ackMs } : {}),
      ...(item.escalatedMs !== undefined ? { escalatedMs: item.escalatedMs } : {}),
      closedMs,
    },
    ...(item.ackBy ? { ackBy: item.ackBy } : {}),
    ...(timeToAck !== undefined ? { timeToAckS: Math.round(timeToAck / 1000) } : {}),
    durationS: Math.round((closedMs - item.openedMs) / 1000),
    closeReason: reason,
    ...(item.accident ? { accident: item.accident } : {}),
    summary: parts.join(' '),
  };
}

/** Name shown for the acknowledging operator: the Cognito `name` claim, never the email address. */
export function ackByFromClaims(claims: Record<string, unknown>): string {
  const name = typeof claims.name === 'string' ? claims.name.trim() : '';
  return (name || 'Operator').slice(0, 64);
}

/**
 * Cognito groups from HTTP API JWT claims. API Gateway flattens array claims to a string such as
 * "[operators admins]"; direct invocations (tests) may pass a real array.
 */
export function groupsFromClaims(claims: Record<string, unknown>): string[] {
  const raw = claims['cognito:groups'];
  if (Array.isArray(raw)) return raw.filter((g): g is string => typeof g === 'string');
  if (typeof raw !== 'string') return [];
  return raw
    .replace(/^\[|\]$/g, '')
    .split(/[\s,]+/)
    .map((g) => g.replace(/^"|"$/g, ''))
    .filter(Boolean);
}
