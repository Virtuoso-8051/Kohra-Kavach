/** Suspected-accident chain (rule, two emails, acknowledgement) and the Ghost Fleet stop route. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { IoTDataPlaneClient, PublishCommand } from '@aws-sdk/client-iot-data-plane';
import { SFNClient, SendTaskSuccessCommand } from '@aws-sdk/client-sfn';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { FusedHazard } from '@kk/core/fusion';
import { fusionParams } from '@kk/core/fusion';
import { RunStatus } from '@kk/core/protocol';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { handler as ackHandler } from '../src/api/incident-ack.js';
import { handler as stopHandler } from '../src/api/run-stop.js';
import { encodeState, FUSION_SORT_KEY } from '../src/lib/fusion-store.js';
import { FleetSim, laneBlockOrder, laneOffsetM, planFleet, placeOnRoad, telemetryBatches, sidPrefixOf } from '../src/lib/ghost-fleet.js';
import {
  IncidentEventX,
  accidentEmail,
  assessAccident,
  dispatchEmail,
  newIncidentItem,
  type AccidentInfo,
  type IncidentItem,
} from '../src/lib/incident-model.js';
import { corridorById } from '../src/lib/corridors.js';
import { resetIotClient } from '../src/lib/iot.js';
import { DEMO_SCENARIO } from '../src/lib/workflows.js';
import { handler as fleetHandler, pacing } from '../src/workflows/fleet.js';
import { handler as steps } from '../src/workflows/incident-steps.js';
import { NOW, context, hazardState, httpEvent, parseBody } from './fixtures.js';

const ENV = {
  INCIDENTS_TABLE: 'incidents',
  HAZARDS_TABLE: 'hazards',
  ASSETS_BUCKET: 'kk-assets',
  IOT_ENDPOINT: 'test-ats.iot.ap-south-1.amazonaws.com',
  CONTROL_ROOM_URL: 'https://main.example.amplifyapp.com/control',
  RUNS_TABLE: 'runs',
};
const ddb = mockClient(DynamoDBDocumentClient);
const iot = mockClient(IoTDataPlaneClient);
const sfn = mockClient(SFNClient);
const P = fusionParams();

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW + 120_000);
  ddb.reset();
  iot.reset();
  sfn.reset();
  iot.on(PublishCommand).resolves({});
  sfn.on(SendTaskSuccessCommand).resolves({});
  resetIotClient();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function fused(stopped: number, over: Partial<FusedHazard> = {}): FusedHazard {
  const members: Record<string, FusedHazard['members'][string]> = {};
  for (let i = 0; i < stopped; i++) {
    members[`ghtestv${i}`] = { sid: `ghtestv${i}`, kind: 'STOPPED', chainageM: 20_000 - i * 8, lat: 27.9, lon: 77.6, tMs: NOW, stopped: true, moving: false };
  }
  return {
    hazardId: 'hz-0001', corridor: 'yamuna-exp', cw: 'nb', status: 'CONFIRMED', headChainageM: 20_000, tailChainageM: 20_000 - stopped * 8, tailSpeedMps: 0,
    lat: 27.9, lon: 77.6, firstSeenMs: NOW, updatedMs: NOW, lastReportMs: NOW, lastReportTDetectMs: NOW, lastEventId: '3f1c2b9e-8d4a-4c1e-9b7a-2e5d6f7a8b9c',
    demo: true, clearedMs: null, evidence: {}, members, tailTrack: [], publishedConfidence: 0.9, publishedSig: '', version: 1, ...over,
  };
}

const item = (over: Partial<IncidentItem> = {}): IncidentItem => ({ ...newIncidentItem(hazardState({ demo: true }), NOW), ...over });
const accident = (over: Partial<AccidentInfo> = {}): AccidentInfo => ({ stage: 'SUSPECTED', suspectedMs: NOW + 60_000, vehicles: 4, rule: '3+ reporting vehicles stopped at the same spot for 60+ s', ...over });

function published(): IncidentEventX[] {
  return iot.commandCalls(PublishCommand).map((c) => IncidentEventX.parse(JSON.parse(new TextDecoder().decode(c.args[0].input.payload as Uint8Array))));
}

describe('suspected-accident rule', () => {
  it('needs enough stopped vehicles, for long enough, on an active hazard', () => {
    const t = NOW + P.accidentStationaryS * 1000;
    expect(assessAccident(fused(P.accidentMinStoppedVehicles), t).suspected).toBe(true);
    expect(assessAccident(fused(P.accidentMinStoppedVehicles - 1), t).suspected).toBe(false);
    expect(assessAccident(fused(P.accidentMinStoppedVehicles), t - 1000).suspected).toBe(false);
    expect(assessAccident(fused(5, { status: 'CLEARING' }), t).suspected).toBe(false);
    expect(assessAccident(fused(5, { status: 'GROWING' }), t)).toMatchObject({ suspected: true, stoppedVehicles: 5 });
    // vehicles that drove off do not count
    const h = fused(3);
    const moved = { ...h, members: { ...h.members, ghtestv0: { ...h.members.ghtestv0!, moving: true } } };
    expect(assessAccident(moved, t).suspected).toBe(false);
    expect(assessAccident(undefined, t).suspected).toBe(false);
  });

  it('writes both honest emails: officer alert, then the dispatch request with demo routing', () => {
    const inc = item({ accident: accident({ stage: 'ACKED', ackBy: 'Duty Officer 1', ackedMs: NOW + 70_000 }) });
    const a = accidentEmail(inc, inc.accident!, ENV.CONTROL_ROOM_URL);
    expect(a.subject).toMatch(/^\[DEMO\] SUSPECTED ACCIDENT at .*km .*\(4 vehicles\)$/);
    expect(a.subject.length).toBeLessThan(100);
    expect(a.message).toContain('https://www.google.com/maps?q=');
    expect(a.message).toMatch(/IST/);
    const d = dispatchEmail(inc, inc.accident!, 'officer', NOW + 71_000);
    expect(d.subject).toMatch(/Emergency services notified: fire brigade and ambulance requested to/);
    expect(d.message).toContain('Dispatch request (demo routing: this inbox stands in for the emergency control room)');
    expect(d.message).toContain('Duty Officer 1');
    expect(dispatchEmail(inc, inc.accident!, 'auto', NOW).message).toMatch(/automatically/);
  });
});

describe('IncidentWorkflow accident chain', () => {
  const base = { action: 'check', incidentId: 'hz-0001', hazardId: 'hz-0001', corridor: 'yamuna-exp', cw: 'nb', loops: 0, peakVehicles: 0 } as const;
  const fusionItem = (h: FusedHazard) => ({
    Item: { pk: 'yamuna-exp#nb', sk: FUSION_SORT_KEY, version: 2, blob: encodeState({ hazards: { 'hz-0001': h }, seen: {}, vacated: [] }), pub: {}, inc: {}, expiresAt: NOW / 1000 + 3600 },
  });

  it('check: fires once when the rule is met, marks SUSPECTED and returns the officer email', async () => {
    ddb.on(GetCommand).resolves(fusionItem(fused(4)));
    ddb.on(UpdateCommand).resolves({ Attributes: item({ accident: accident() }) });
    const out = (await steps(base)) as { accidentNew: boolean; accidentAlert?: { subject: string }; done: boolean };
    expect(out).toMatchObject({ accidentNew: true, done: false });
    expect(out.accidentAlert?.subject).toMatch(/SUSPECTED ACCIDENT/);
    const upd = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(upd.ConditionExpression).toContain('attribute_not_exists(#acc)');
    expect(upd.ExpressionAttributeValues?.[':a']).toMatchObject({ stage: 'SUSPECTED', vehicles: 4 });
    expect(published()[0]!.accident?.stage).toBe('SUSPECTED');

    // a second check after it fired (condition fails): no second email
    ddb.on(UpdateCommand).rejects(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }));
    expect(await steps(base)).toMatchObject({ accidentNew: false });
    // below the threshold: no write at all
    ddb.reset();
    ddb.on(GetCommand).resolves(fusionItem(fused(2)));
    expect(await steps(base)).toMatchObject({ accidentNew: false });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('awaitOfficer stores the token (NOTIFIED); dispatch sends the second email once', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: item({ accident: accident({ stage: 'NOTIFIED', notifiedMs: NOW + 61_000 }) }) });
    expect(await steps({ action: 'awaitOfficer', incidentId: 'hz-0001', taskToken: 'acc-tok' })).toEqual({ waiting: true });
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input.ExpressionAttributeValues).toMatchObject({ ':t': 'acc-tok', ':notified': 'NOTIFIED' });

    ddb.on(UpdateCommand).resolves({ Attributes: item({ accident: accident({ stage: 'DISPATCHED', dispatchedMs: NOW + 150_000, dispatchBy: 'auto' }) }) });
    const out = (await steps({ action: 'dispatch', incidentId: 'hz-0001', by: 'auto' })) as { dispatched: boolean; alert?: { message: string } };
    expect(out.dispatched).toBe(true);
    expect(out.alert?.message).toContain('demo routing');
    expect(published().at(-1)!.accident).toMatchObject({ stage: 'DISPATCHED', dispatchBy: 'auto' });

    ddb.on(UpdateCommand).rejects(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }));
    expect(await steps({ action: 'dispatch', incidentId: 'hz-0001', by: 'officer' })).toEqual({ dispatched: false });
  });

  it('the Acknowledge button also acknowledges a pending accident and resumes its chain', async () => {
    const operator = { sub: 'user-1', name: 'Duty Officer 1', 'cognito:groups': '[operators]' };
    const ev: APIGatewayProxyEventV2 = httpEvent({
      routeKey: 'POST /v1/incidents/{id}/ack',
      pathParameters: { id: 'hz-0001' },
      requestContext: { authorizer: { jwt: { claims: operator, scopes: null } } } as unknown as APIGatewayProxyEventV2['requestContext'],
    });
    // status already ACKED (first transition fails), accident NOTIFIED with its token
    ddb
      .on(UpdateCommand)
      .rejectsOnce(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }))
      .resolves({ Attributes: item({ status: 'ACKED', accident: accident({ stage: 'NOTIFIED', notifiedMs: NOW + 61_000 }), accidentToken: 'acc-tok' }) });
    const res = await ackHandler(ev, context);
    expect(res.statusCode).toBe(200);
    const body = IncidentEventX.parse(parseBody(res));
    expect(body.accident).toMatchObject({ stage: 'ACKED', ackBy: 'Duty Officer 1' });
    expect(sfn.commandCalls(SendTaskSuccessCommand)[0]!.args[0].input.taskToken).toBe('acc-tok');
    expect(JSON.stringify(body)).not.toContain('acc-tok');
  });
});

describe('Ghost Fleet: blocked carriageway and stop', () => {
  const corridor = corridorById('yamuna-exp')!;
  const cw = corridor.carriageways.find((c) => c.id === 'nb')!;

  it('blocks every lane (middle first, staggered) and offsets telemetry sideways by lane', () => {
    expect(laneBlockOrder(3)).toEqual([1, 0, 2]);
    expect(laneBlockOrder(2)).toEqual([0, 1]);
    const plan = planFleet(DEMO_SCENARIO, corridor, cw);
    expect(plan.laneConfigs).toHaveLength(3);
    for (const c of plan.laneConfigs) expect(c.lanes).toBe(1);
    expect(plan.laneConfigs.map((c) => c.trigger!.atS)).toEqual([34, 30, 38]);
    expect(plan.laneConfigs[1]!.trigger).toMatchObject({ vclass: 'TRUCK', equipped: true });
    expect(laneOffsetM(3, 0)).toBeCloseTo(3.5);
    expect(laneOffsetM(3, 2)).toBeCloseTo(-3.5);
    const a = placeOnRoad(plan, cw, 1000, 0);
    const b = placeOnRoad(plan, cw, 1000, 2);
    const dM = Math.hypot((a.lat - b.lat) * 111_320, (a.lon - b.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180));
    expect(dM).toBeGreaterThan(6.5);
    expect(dM).toBeLessThan(7.5);
    expect(a.chainageM).toBe(b.chainageM);

    const sim = new FleetSim(plan);
    expect(sim.vehicleCount).toBeGreaterThan(250);
    sim.step(20);
    const snap = sim.snapshot();
    expect(new Set(snap.vehicles.map((v) => v.id)).size).toBe(snap.vehicles.length);
    expect(new Set(snap.vehicles.map((v) => v.lane))).toEqual(new Set([0, 1, 2]));
    const sids = telemetryBatches(plan, cw, snap, sidPrefixOf('sc-202612200000-abcdef12'), NOW).flatMap((m) => m.payload.vehicles.map((v) => v.sid));
    expect(new Set(sids).size).toBe(sids.length);
  });

  it('every lane queues behind its stop: nobody drives past the blockage', () => {
    const plan = planFleet({ ...DEMO_SCENARIO, durationS: 150 }, corridor, cw);
    const sim = new FleetSim(plan);
    sim.step(Math.round(150 / sim.dtS));
    const snap = sim.snapshot();
    const block = plan.triggerPositionM;
    for (let lane = 0; lane < 3; lane++) {
      const stopped = snap.vehicles.filter((v) => v.lane === lane && !v.exited && v.speedMps < 1 && v.xM <= block + 30 && v.xM > block - 2000);
      expect(stopped.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('stops publishing when the run row asks for it', async () => {
    pacing.sleep = async () => undefined;
    let polls = 0;
    ddb.on(GetCommand).callsFake(() => ({ Item: { stopRequested: ++polls >= 3 } }));
    const out = await fleetHandler(
      { runId: 'sc-202612200000-abcdef12', request: { ...DEMO_SCENARIO, vehicles: 60, durationS: 60, triggerAtS: 5 } },
      { ...context, getRemainingTimeInMillis: () => 600_000 },
    );
    expect(out.stoppedByUser).toBe(true);
    expect(out.simulatedS).toBe(4);
    const tel = iot.commandCalls(PublishCommand).filter((c) => c.args[0].input.topic!.startsWith('kk/v1/tel/'));
    expect(tel.length).toBe(out.telemetryMessages);
  });

  it('POST /v1/runs/{runId}/stop: 202 for a running scenario, 409 when finished, 404 unknown', async () => {
    const ev = (runId: string) => httpEvent({ routeKey: 'POST /v1/runs/{runId}/stop', pathParameters: { runId } });
    ddb.on(UpdateCommand).resolves({ Attributes: { pk: 'sc-202612200000-abcdef12', kind: 'SCENARIO', status: 'RUNNING', startedMs: NOW, stopRequested: true } });
    const res = await stopHandler(ev('sc-202612200000-abcdef12'), context);
    expect(res.statusCode).toBe(202);
    expect(RunStatus.parse(parseBody(res)).status).toBe('RUNNING');
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input.ConditionExpression).toContain('#s = :running');

    ddb.on(UpdateCommand).rejects(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }));
    ddb.on(GetCommand).resolves({ Item: { pk: 'sc-202612200000-abcdef12', kind: 'SCENARIO', status: 'SUCCEEDED', startedMs: NOW } });
    expect((await stopHandler(ev('sc-202612200000-abcdef12'), context)).statusCode).toBe(409);
    ddb.on(GetCommand).resolves({});
    expect((await stopHandler(ev('sc-202612200000-abcdef99'), context)).statusCode).toBe(404);
    expect((await stopHandler(ev('bad id!'), context)).statusCode).toBe(400);
  });
});
