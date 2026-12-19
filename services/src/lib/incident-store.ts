/**
 * Incidents table access and incident event publishing, shared by the incident workflow task
 * Lambda and the ack API. Every status change is a conditional write, so the workflow and an
 * operator acting at the same moment can never both win (see incident-model.ts for the states).
 */
import { PublishCommand } from '@aws-sdk/client-iot-data-plane';
import { SFNClient, SendTaskSuccessCommand } from '@aws-sdk/client-sfn';
import { GetCommand, PutCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { topics } from '@kk/core/protocol';
import { ddb } from './aws.js';
import { toIncidentEventX, type AccidentInfo, type IncidentEventX, type IncidentItem } from './incident-model.js';
import { iotData } from './iot.js';
import { logger } from './log.js';
import { tracer } from './trace.js';

let sfnClient: SFNClient | undefined;
const sfn = () => (sfnClient ??= tracer.captureAWSv3Client(new SFNClient({})));

const encoder = new TextEncoder();

export function isConditionFailure(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'ConditionalCheckFailedException';
}

/** Insert a new incident; false if one already exists for this hazard (dedupe). */
export async function putNewIncident(table: string, item: IncidentItem): Promise<boolean> {
  try {
    await ddb.send(new PutCommand({ TableName: table, Item: item, ConditionExpression: 'attribute_not_exists(pk)' }));
    return true;
  } catch (err) {
    if (isConditionFailure(err)) return false;
    throw err;
  }
}

export async function getIncident(table: string, incidentId: string): Promise<IncidentItem | undefined> {
  const res = await ddb.send(new GetCommand({ TableName: table, Key: { pk: incidentId }, ConsistentRead: true }));
  return res.Item as IncidentItem | undefined;
}

export interface Transition {
  /** Statuses the item must currently have. */
  from: readonly IncidentItem['status'][];
  set: Partial<Omit<IncidentItem, 'pk' | 'incidentId'>>;
  /** Attributes to remove (e.g. the used task token). */
  remove?: ReadonlyArray<keyof IncidentItem>;
}

export interface TransitionResult {
  ok: boolean;
  old?: IncidentItem;
  item?: IncidentItem;
}

/**
 * Conditional status change. Returns the item before and after, or ok:false when the incident is
 * missing or not in one of the `from` statuses.
 */
export async function transition(table: string, incidentId: string, t: Transition): Promise<TransitionResult> {
  const names: Record<string, string> = { '#status': 'status' };
  const values: Record<string, unknown> = {};
  const sets: string[] = [];
  for (const [k, v] of Object.entries(t.set)) {
    if (v === undefined) continue;
    names[`#${k}`] = k;
    values[`:${k}`] = v;
    sets.push(`#${k} = :${k}`);
  }
  const fromKeys = t.from.map((s, i) => {
    values[`:from${i}`] = s;
    return `:from${i}`;
  });
  let expr = `SET ${sets.join(', ')}`;
  if (t.remove?.length) {
    for (const k of t.remove) names[`#${k}`] = k;
    expr += ` REMOVE ${t.remove.map((k) => `#${k}`).join(', ')}`;
  }
  try {
    const res = await ddb.send(
      new UpdateCommand({
        TableName: table,
        Key: { pk: incidentId },
        UpdateExpression: expr,
        ConditionExpression: `attribute_exists(pk) AND #status IN (${fromKeys.join(', ')})`,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ReturnValues: 'ALL_OLD',
      }),
    );
    const old = res.Attributes as IncidentItem;
    const item = { ...old, ...stripUndefined(t.set) } as IncidentItem;
    for (const k of t.remove ?? []) delete item[k];
    return { ok: true, old, item };
  } catch (err) {
    if (isConditionFailure(err)) return { ok: false };
    throw err;
  }
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Store the AwaitAck task token while the incident is still OPEN. */
export async function storeTaskToken(table: string, incidentId: string, taskToken: string): Promise<boolean> {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: table,
        Key: { pk: incidentId },
        UpdateExpression: 'SET taskToken = :t',
        ConditionExpression: 'attribute_exists(pk) AND #status = :open',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':t': taskToken, ':open': 'OPEN' },
      }),
    );
    return true;
  } catch (err) {
    if (isConditionFailure(err)) return false;
    throw err;
  }
}

/** Recent incidents (newest first). The table holds 7 days at most (TTL), so a bounded scan is fine. */
export async function recentIncidents(table: string, limit: number, maxPages = 5): Promise<IncidentEventX[]> {
  const out: IncidentEventX[] = [];
  let start: Record<string, unknown> | undefined;
  for (let page = 0; page < maxPages; page++) {
    const res = await ddb.send(new ScanCommand({ TableName: table, ...(start ? { ExclusiveStartKey: start } : {}) }));
    for (const raw of res.Items ?? []) {
      try {
        out.push(toIncidentEventX(raw as IncidentItem));
      } catch {
        logger.warn('skipping malformed incident row', { pk: (raw as { pk?: unknown }).pk });
      }
    }
    start = res.LastEvaluatedKey;
    if (!start) break;
  }
  return out.sort((a, b) => b.updatedMs - a.updatedMs).slice(0, limit);
}

/** Publish an incident event on kk/v1/ops/incidents (not retained, QoS 1). Logged, never thrown. */
export async function publishIncident(event: IncidentEventX): Promise<boolean> {
  try {
    await iotData().send(
      new PublishCommand({ topic: topics.ops(), qos: 1, payload: encoder.encode(JSON.stringify(event)), contentType: 'application/json' }),
    );
    return true;
  } catch (err) {
    logger.error('incident publish failed', { incidentId: event.incidentId, status: event.status, error: err instanceof Error ? err.name : String(err) });
    return false;
  }
}

/** Errors meaning the token is no longer waiting (timed out, already answered, execution over). */
const STALE_TOKEN_ERRORS = new Set(['TaskTimedOut', 'TaskDoesNotExist', 'InvalidToken']);

/** Resume the workflow waiting on `taskToken`; false when the token was no longer waiting. */
export async function resumeWorkflow(taskToken: string, output: unknown): Promise<boolean> {
  try {
    await sfn().send(new SendTaskSuccessCommand({ taskToken, output: JSON.stringify(output) }));
    return true;
  } catch (err) {
    const name = (err as { name?: string } | null)?.name ?? '';
    if (STALE_TOKEN_ERRORS.has(name)) {
      logger.info('task token no longer waiting', { error: name });
      return false;
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Suspected-accident chain (nested `accident` map; every step is a conditional write)
// ---------------------------------------------------------------------------------------------

async function conditionalUpdate(
  table: string,
  incidentId: string,
  input: { update: string; condition: string; names: Record<string, string>; values: Record<string, unknown>; returnOld?: boolean },
): Promise<IncidentItem | null> {
  try {
    const res = await ddb.send(
      new UpdateCommand({
        TableName: table,
        Key: { pk: incidentId },
        UpdateExpression: input.update,
        ConditionExpression: `attribute_exists(pk) AND ${input.condition}`,
        ExpressionAttributeNames: input.names,
        ExpressionAttributeValues: input.values,
        ReturnValues: input.returnOld ? 'ALL_OLD' : 'ALL_NEW',
      }),
    );
    return (res.Attributes as IncidentItem | undefined) ?? null;
  } catch (err) {
    if (isConditionFailure(err)) return null;
    throw err;
  }
}

/** Mark a suspected accident once per incident (not on a CLOSED incident). Returns the new item or null. */
export function markAccidentSuspected(table: string, incidentId: string, accident: AccidentInfo, nowMs: number): Promise<IncidentItem | null> {
  return conditionalUpdate(table, incidentId, {
    update: 'SET #acc = :a, updatedMs = :now',
    condition: 'attribute_not_exists(#acc) AND #status <> :closed',
    names: { '#acc': 'accident', '#status': 'status' },
    values: { ':a': accident, ':now': nowMs, ':closed': 'CLOSED' },
  });
}

/** The officer email went out: SUSPECTED -> NOTIFIED, keep the AwaitOfficer task token. Null if no longer SUSPECTED. */
export function storeAccidentToken(table: string, incidentId: string, taskToken: string, nowMs: number): Promise<IncidentItem | null> {
  return conditionalUpdate(table, incidentId, {
    update: 'SET #acc.#stage = :notified, #acc.notifiedMs = :now, accidentToken = :t, updatedMs = :now',
    condition: '#acc.#stage = :suspected',
    names: { '#acc': 'accident', '#stage': 'stage' },
    values: { ':notified': 'NOTIFIED', ':suspected': 'SUSPECTED', ':t': taskToken, ':now': nowMs },
  });
}

/** Officer acknowledgement of a pending accident. Returns the item BEFORE the change (holds the token), or null. */
export function ackAccident(table: string, incidentId: string, ackBy: string, nowMs: number): Promise<IncidentItem | null> {
  return conditionalUpdate(table, incidentId, {
    update: 'SET #acc.#stage = :acked, #acc.ackedMs = :now, #acc.ackBy = :by, updatedMs = :now REMOVE accidentToken',
    condition: '#acc.#stage IN (:suspected, :notified)',
    names: { '#acc': 'accident', '#stage': 'stage' },
    values: { ':acked': 'ACKED', ':suspected': 'SUSPECTED', ':notified': 'NOTIFIED', ':by': ackBy, ':now': nowMs },
    returnOld: true,
  });
}

/** Emergency services requested: any earlier stage -> DISPATCHED. Null if already dispatched (or no accident). */
export function markDispatched(table: string, incidentId: string, by: 'officer' | 'auto', nowMs: number): Promise<IncidentItem | null> {
  return conditionalUpdate(table, incidentId, {
    update: 'SET #acc.#stage = :d, #acc.dispatchedMs = :now, #acc.dispatchBy = :by, updatedMs = :now REMOVE accidentToken',
    condition: '#acc.#stage IN (:suspected, :notified, :acked)',
    names: { '#acc': 'accident', '#stage': 'stage' },
    values: { ':d': 'DISPATCHED', ':suspected': 'SUSPECTED', ':notified': 'NOTIFIED', ':acked': 'ACKED', ':by': by, ':now': nowMs },
  });
}
