import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { IoTDataPlaneClient, PublishCommand } from '@aws-sdk/client-iot-data-plane';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { SFNClient, SendTaskSuccessCommand } from '@aws-sdk/client-sfn';
import { DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ApiError, IncidentEvent, IncidentList, topics } from '@kk/core/protocol';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { handler as ackHandler } from '../src/api/incident-ack.js';
import { handler as listHandler } from '../src/api/incidents.js';
import { encodeState, FUSION_SORT_KEY } from '../src/lib/fusion-store.js';
import {
  MAX_MONITOR_LOOPS,
  afterActionReport,
  alertEmail,
  asciiSubject,
  groupsFromClaims,
  ackByFromClaims,
  newIncidentItem,
  toIncidentEvent,
  type IncidentItem,
} from '../src/lib/incident-model.js';
import { CORRIDOR_GEOMETRY } from '../src/lib/corridors.js';
import { resetIotClient } from '../src/lib/iot.js';
import { handler as steps } from '../src/workflows/incident-steps.js';
import { NOW, context, hazardState, httpEvent, parseBody } from './fixtures.js';

const ENV = {
  INCIDENTS_TABLE: 'incidents',
  HAZARDS_TABLE: 'hazards',
  ASSETS_BUCKET: 'kk-assets',
  IOT_ENDPOINT: 'test-ats.iot.ap-south-1.amazonaws.com',
  CONTROL_ROOM_URL: 'https://main.example.amplifyapp.com/control',
};
const URL = ENV.CONTROL_ROOM_URL;
// Any committed corridor works; take the first so the test follows data/corridors.
const ROAD = CORRIDOR_GEOMETRY[0]!;
const CID = ROAD.id;
const CW = ROAD.carriageways[0]!;

const ddb = mockClient(DynamoDBDocumentClient);
const iot = mockClient(IoTDataPlaneClient);
const sfn = mockClient(SFNClient);
const s3 = mockClient(S3Client);

const conditionFailed = () => Object.assign(new Error('The conditional request failed'), { name: 'ConditionalCheckFailedException' });

function item(over: Partial<IncidentItem> = {}): IncidentItem {
  return { ...newIncidentItem(hazardState({ corridor: 'test-highway-b', cw: 'nb', demo: true }), NOW), ...over };
}

function publishedEvents(): IncidentEvent[] {
  return iot.commandCalls(PublishCommand).map((c) => {
    expect(c.args[0].input.topic).toBe(topics.ops());
    expect(c.args[0].input.retain).toBeFalsy();
    return IncidentEvent.parse(JSON.parse(new TextDecoder().decode(c.args[0].input.payload as Uint8Array)));
  });
}

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW + 5_000);
  ddb.reset();
  iot.reset();
  sfn.reset();
  s3.reset();
  iot.on(PublishCommand).resolves({});
  sfn.on(SendTaskSuccessCommand).resolves({});
  s3.on(PutObjectCommand).resolves({});
  resetIotClient();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('incident model', () => {
  it('writes an ASCII, < 100 character email subject with [DEMO] for demo incidents and the details in the body', () => {
    const inc = item({ vehicles: 4, chainageM: 12_345 });
    const open = alertEmail('OPEN', inc, URL, NOW);
    expect(open.subject.startsWith('[DEMO] Kohra Kavach: stopped traffic on ')).toBe(true);
    expect(open.subject).toMatch(/^[\x20-\x7e]{1,99}$/);
    expect(open.subject).toContain('km 12.3');
    expect(open.subject).toContain('4 vehicles');
    expect(open.message).toContain('northbound');
    expect(open.message).toContain(URL);
    expect(open.message).toMatch(/IST/);
    const esc = alertEmail('ESCALATED', inc, URL, NOW + 120_000);
    expect(esc.subject.startsWith('[DEMO] ESCALATED:')).toBe(true);
    expect(alertEmail('OPEN', item({ demo: false }), URL, NOW).subject.startsWith('Kohra Kavach:')).toBe(true);
    expect(asciiSubject('Test Highway B – road ' + 'x'.repeat(200))).toHaveLength(99);
  });

  it('reads groups from flattened and array JWT claims, and never uses the email as the ack name', () => {
    expect(groupsFromClaims({ 'cognito:groups': '[operators admins]' })).toEqual(['operators', 'admins']);
    expect(groupsFromClaims({ 'cognito:groups': ['operators'] })).toEqual(['operators']);
    expect(groupsFromClaims({})).toEqual([]);
    expect(ackByFromClaims({ name: 'Duty Officer 1', email: 'x@example.com' })).toBe('Duty Officer 1');
    expect(ackByFromClaims({ email: 'x@example.com' })).toBe('Operator');
  });

  it('summarises the incident timeline after it closes', () => {
    const inc = item({ ackMs: NOW + 38_000, ackBy: 'Duty Officer 1' });
    const r = afterActionReport(inc, NOW + 400_000, 'CLEARED', 6);
    expect(r.vehicles).toBe(6);
    expect(r.timeToAckS).toBe(38);
    expect(r.durationS).toBe(400);
    expect(r.summary).toMatch(/Acknowledged by Duty Officer 1 after 38 s/);
    expect(r.summary).toMatch(/closed after 6 min 40 s/);
  });

  it('never exposes the task token', () => {
    const ev = toIncidentEvent(item({ taskToken: 'secret-token' }));
    expect(JSON.stringify(ev)).not.toContain('secret-token');
  });
});

describe('IncidentWorkflow steps', () => {
  const detail = () => ({ hazard: hazardState({ corridor: 'test-highway-b', cw: 'nb', demo: true }), corridor: 'test-highway-b', cw: 'nb', openedMs: NOW });

  it('record: opens one incident per hazard, publishes OPEN and returns the email', async () => {
    ddb.on(PutCommand).resolves({});
    const out = (await steps({ action: 'record', detail: detail() })) as { duplicate: boolean; alert: { subject: string } };
    expect(out.duplicate).toBe(false);
    expect(out.alert.subject).toMatch(/^\[DEMO\]/);
    const put = ddb.commandCalls(PutCommand)[0]!.args[0].input;
    expect(put.ConditionExpression).toBe('attribute_not_exists(pk)');
    expect(put.Item).toMatchObject({ pk: 'hz-0001', status: 'OPEN', demo: true });
    expect(publishedEvents().map((e) => e.status)).toEqual(['OPEN']);
  });

  it('record: a second IncidentOpened for the same hazard is a no-op', async () => {
    ddb.on(PutCommand).rejects(conditionFailed());
    const out = (await steps({ action: 'record', detail: detail() })) as { duplicate: boolean };
    expect(out.duplicate).toBe(true);
    expect(iot.commandCalls(PublishCommand)).toHaveLength(0);
  });

  it('awaitAck: stores the token while OPEN, or resumes at once if an operator was faster', async () => {
    ddb.on(UpdateCommand).resolves({});
    expect(await steps({ action: 'awaitAck', incidentId: 'hz-0001', taskToken: 'tok' })).toEqual({ waiting: true });
    expect(sfn.commandCalls(SendTaskSuccessCommand)).toHaveLength(0);

    ddb.on(UpdateCommand).rejects(conditionFailed());
    ddb.on(GetCommand).resolves({ Item: item({ status: 'ACKED', ackBy: 'Duty Officer 1', ackMs: NOW + 1 }) });
    expect(await steps({ action: 'awaitAck', incidentId: 'hz-0001', taskToken: 'tok' })).toEqual({ waiting: false });
    expect(sfn.commandCalls(SendTaskSuccessCommand)[0]!.args[0].input.taskToken).toBe('tok');
  });

  it('escalate: only an OPEN incident escalates, with an event and an escalation email', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: item({ taskToken: 'tok' }) });
    const out = (await steps({ action: 'escalate', incidentId: 'hz-0001' })) as { escalated: boolean; alert?: { subject: string } };
    expect(out.escalated).toBe(true);
    expect(out.alert?.subject).toMatch(/ESCALATED/);
    const upd = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(upd.ConditionExpression).toContain('#status IN (:from0)');
    expect(upd.ExpressionAttributeValues).toMatchObject({ ':from0': 'OPEN', ':status': 'ESCALATED' });
    expect(upd.UpdateExpression).toContain('REMOVE #taskToken');
    expect(publishedEvents().map((e) => e.status)).toEqual(['ESCALATED']);

    iot.resetHistory();
    ddb.on(UpdateCommand).rejects(conditionFailed());
    expect(await steps({ action: 'escalate', incidentId: 'hz-0001' })).toEqual({ escalated: false });
    expect(iot.commandCalls(PublishCommand)).toHaveLength(0);
  });

  it('check: cleared when the hazard is gone from fusion state; still active otherwise; done at the loop cap', async () => {
    const base = { action: 'check', incidentId: 'hz-0001', hazardId: 'hz-0001', corridor: 'test-highway-b', cw: 'nb' } as const;
    ddb.on(GetCommand).resolves({});
    expect(await steps({ ...base, loops: 3, peakVehicles: 4 })).toEqual({ cleared: true, loops: 4, peakVehicles: 4, done: true, accidentNew: false });

    const hazard = {
      hazardId: 'hz-0001', corridor: 'test-highway-b', cw: 'nb', status: 'CONFIRMED', headChainageM: 1200, tailChainageM: 1100, tailSpeedMps: 0,
      lat: 25.3, lon: 85.1, firstSeenMs: NOW, updatedMs: NOW, lastReportMs: NOW, lastReportTDetectMs: NOW, lastEventId: '3f1c2b9e-8d4a-4c1e-9b7a-2e5d6f7a8b9c',
      demo: true, clearedMs: null, evidence: {}, members: {}, tailTrack: [], publishedConfidence: 0.9, publishedSig: '', version: 1,
    };
    const blob = encodeState({ hazards: { 'hz-0001': hazard }, seen: {}, vacated: [] } as never);
    ddb.on(GetCommand).resolves({ Item: { pk: 'test-highway-b#nb', sk: FUSION_SORT_KEY, version: 2, blob, pub: {}, inc: {}, expiresAt: NOW / 1000 + 3600 } });
    expect(await steps({ ...base, loops: 0, peakVehicles: 0 })).toMatchObject({ cleared: false, loops: 1, done: false });
    expect(await steps({ ...base, loops: MAX_MONITOR_LOOPS - 1, peakVehicles: 0 })).toMatchObject({ cleared: false, done: true });
  });

  it('close: writes the after-action summary to S3, marks CLOSED and publishes it', async () => {
    ddb.on(GetCommand).resolves({ Item: item({ status: 'ACKED', ackBy: 'Duty Officer 1', ackMs: NOW + 30_000 }) });
    ddb.on(UpdateCommand).resolves({ Attributes: item({ status: 'ACKED', ackBy: 'Duty Officer 1', ackMs: NOW + 30_000 }) });
    expect(await steps({ action: 'close', incidentId: 'hz-0001', cleared: true, peakVehicles: 5 })).toEqual({ reportKey: 'incidents/hz-0001.json', status: 'CLOSED' });
    const put = s3.commandCalls(PutObjectCommand)[0]!.args[0].input;
    expect(put).toMatchObject({ Bucket: 'kk-assets', Key: 'incidents/hz-0001.json' });
    const report = JSON.parse(String(put.Body)) as { closeReason: string; vehicles: number; timeToAckS: number };
    expect(report).toMatchObject({ closeReason: 'CLEARED', vehicles: 5, timeToAckS: 30 });
    const ev = publishedEvents();
    expect(ev.map((e) => e.status)).toEqual(['CLOSED']);
    expect(ev[0]!.reportKey).toBe('incidents/hz-0001.json');
  });

  it('rejects unknown actions', async () => {
    await expect(steps({ action: 'explode' })).rejects.toThrow();
  });
});

describe('POST /v1/incidents/{id}/ack', () => {
  const operator = { sub: 'user-1', name: 'Duty Officer 1', email: 'ops@example.com', 'cognito:groups': '[operators]' };
  const ackEvent = (claims: Record<string, unknown> | null, id = 'hz-0001', body?: string): APIGatewayProxyEventV2 =>
    httpEvent({
      routeKey: 'POST /v1/incidents/{id}/ack',
      pathParameters: { id },
      ...(body ? { body } : {}),
      requestContext: (claims ? { authorizer: { jwt: { claims, scopes: null } } } : {}) as APIGatewayProxyEventV2['requestContext'],
    });

  it('401 without a token, 403 outside the operators group', async () => {
    expect((await ackHandler(ackEvent(null), context)).statusCode).toBe(401);
    const res = await ackHandler(ackEvent({ ...operator, 'cognito:groups': '[viewers]' }), context);
    expect(res.statusCode).toBe(403);
    ApiError.parse(parseBody(res));
  });

  it('acks an OPEN incident: conditional update, resumes the workflow with the stored token, publishes ACKED', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: item({ taskToken: 'tok-1' }) });
    const res = await ackHandler(ackEvent(operator, 'hz-0001', JSON.stringify({ note: 'Patrol sent' })), context);
    expect(res.statusCode).toBe(200);
    const ev = IncidentEvent.parse(parseBody(res));
    expect(ev).toMatchObject({ status: 'ACKED', ackBy: 'Duty Officer 1' });
    const call = sfn.commandCalls(SendTaskSuccessCommand)[0]!.args[0].input;
    expect(call.taskToken).toBe('tok-1');
    expect(JSON.parse(call.output!)).toMatchObject({ ackBy: 'Duty Officer 1' });
    expect(publishedEvents().map((e) => e.status)).toEqual(['ACKED']);
    expect(JSON.stringify(parseBody(res))).not.toContain('ops@example.com');
  });

  it('acks an ESCALATED incident without resuming anything; a stale token is not an error', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: item({ status: 'ESCALATED' }) });
    expect((await ackHandler(ackEvent(operator), context)).statusCode).toBe(200);
    expect(sfn.commandCalls(SendTaskSuccessCommand)).toHaveLength(0);

    sfn.on(SendTaskSuccessCommand).rejects(Object.assign(new Error('timed out'), { name: 'TaskTimedOut' }));
    ddb.on(UpdateCommand).resolves({ Attributes: item({ taskToken: 'old' }) });
    expect((await ackHandler(ackEvent(operator), context)).statusCode).toBe(200);
  });

  it('is idempotent for ACKED, 409 for CLOSED, 404 for unknown, 400 for bad ids', async () => {
    ddb.on(UpdateCommand).rejects(conditionFailed());
    ddb.on(GetCommand).resolves({ Item: item({ status: 'ACKED', ackBy: 'Duty Officer 1' }) });
    expect((await ackHandler(ackEvent(operator), context)).statusCode).toBe(200);
    ddb.on(GetCommand).resolves({ Item: item({ status: 'CLOSED' }) });
    expect((await ackHandler(ackEvent(operator), context)).statusCode).toBe(409);
    ddb.on(GetCommand).resolves({});
    expect((await ackHandler(ackEvent(operator), context)).statusCode).toBe(404);
    expect((await ackHandler(ackEvent(operator, 'bad id!'), context)).statusCode).toBe(400);
  });
});

describe('GET /v1/incidents', () => {
  it('lists recent incidents newest first, without internal fields', async () => {
    ddb.on(ScanCommand).resolves({
      Items: [
        item({ pk: 'inc-old-1', incidentId: 'inc-old-1', updatedMs: NOW - 60_000, taskToken: 'secret' }),
        item({ pk: 'inc-new-1', incidentId: 'inc-new-1', updatedMs: NOW, status: 'ESCALATED' }),
        { pk: 'broken' },
      ],
    });
    const res = await listHandler(httpEvent({ routeKey: 'GET /v1/incidents' }), context);
    expect(res.statusCode).toBe(200);
    const body = IncidentList.parse(parseBody(res));
    expect(body.incidents.map((i) => i.incidentId)).toEqual(['inc-new-1', 'inc-old-1']);
    expect(res.body).not.toContain('secret');
  });
});
