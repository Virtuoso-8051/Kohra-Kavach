import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DescribeExecutionCommand, DescribeMapRunCommand, ListMapRunsCommand, SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { IoTDataPlaneClient, PublishCommand } from '@aws-sdk/client-iot-data-plane';
import { BatchGetCommand, DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ApiError, HazardReport, RunStatus, TelemetryBatch, bandOf, topics } from '@kk/core/protocol';
import { MonteCarloItem, MonteCarloRunResult, expandGrid, runBatch } from '@kk/core/sim';
import { handler as startMonteCarlo } from '../src/api/montecarlo.js';
import { handler as startScenario, scenarioProblem } from '../src/api/scenarios.js';
import { executionArnOf, handler as runStatus } from '../src/api/run-status.js';
import { handler as runResult } from '../src/api/run-result.js';
import { handler as prepare, itemsKeyOf } from '../src/workflows/mc-prepare.js';
import { handler as simBatch } from '../src/workflows/sim-batch.js';
import { MonteCarloResultDocument, handler as aggregateHandler, parseResultFile } from '../src/workflows/mc-aggregate.js';
import { handler as fleetHandler, pacing } from '../src/workflows/fleet.js';
import { handler as reportHandler } from '../src/workflows/scenario-report.js';
import { FleetHistory, planFleet, sidPrefixOf, telemetryBatches, toHazardReport } from '../src/lib/ghost-fleet.js';
import { corridorById } from '../src/lib/corridors.js';
import { resetIotClient } from '../src/lib/iot.js';
import { lockKeyOf, newRunId, toRunStatus } from '../src/lib/runs.js';
import { DEMO_MONTE_CARLO, DEMO_SCENARIO, demoKeyAccepted, plannedRuns } from '../src/lib/workflows.js';
import { handler as fusionHandler, GHOST_RATE_KEY, isGhostFleetPrincipal } from '../src/fusion/handler.js';
import { createSimulation } from '@kk/core/sim';
import { rateLimitKey } from '@kk/core/fusion';
import { CW, CORRIDOR, fakeDynamo, report, ruleEvent } from './pipeline-fixtures.js';
import { NOW, context, httpEvent, parseBody } from './fixtures.js';

const MC_ARN = 'arn:aws:states:ap-south-1:123456789012:stateMachine:MonteCarlo-abc';
const SC_ARN = 'arn:aws:states:ap-south-1:123456789012:stateMachine:Scenario-abc';
const ENV = {
  RUNS_TABLE: 'runs',
  REPORTS_TABLE: 'rep',
  ASSETS_BUCKET: 'kk-assets',
  MONTE_CARLO_STATE_MACHINE_ARN: MC_ARN,
  SCENARIO_STATE_MACHINE_ARN: SC_ARN,
  IOT_ENDPOINT: 'test-ats.iot.ap-south-1.amazonaws.com',
  HAZARDS_TABLE: 'hz',
  RATE_LIMIT_TABLE: 'rl',
  EVENT_BUS_NAME: 'kavach-events',
};

const sfn = mockClient(SFNClient);
const s3 = mockClient(S3Client);
const iot = mockClient(IoTDataPlaneClient);
let ddb = mockClient(DynamoDBDocumentClient);

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  sfn.reset();
  s3.reset();
  iot.reset();
  iot.on(PublishCommand).resolves({});
  ddb = mockClient(DynamoDBDocumentClient);
  ddb.on(PutCommand).resolves({});
  ddb.on(UpdateCommand).resolves({});
  ddb.on(DeleteCommand).resolves({});
  resetIotClient();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const body = (text: string) => ({ transformToString: async () => text }) as never;
const conditionalFailure = (item?: Record<string, unknown>) => Object.assign(new Error('conditional'), { name: 'ConditionalCheckFailedException', Item: item });

describe('run ids, rows and demo presets', () => {
  it('makes execution-name-safe run ids that match RunStatus', () => {
    const id = newRunId('MONTE_CARLO', NOW);
    expect(id).toMatch(/^mc-202612180000-[0-9a-f]{8}$/);
    expect(RunStatus.shape.runId.safeParse(id).success).toBe(true);
    expect(newRunId('SCENARIO', NOW)).toMatch(/^sc-/);
  });

  it('expands the demo Monte Carlo grid to 16,800 runs in 84 configurations', () => {
    expect(plannedRuns(DEMO_MONTE_CARLO)).toBe(16_800);
    const items = expandGrid(DEMO_MONTE_CARLO);
    expect(items).toHaveLength(16_800);
    expect(new Set(items.map((i) => i.configKey)).size).toBe(84);
  });

  it('maps rows to RunStatus (ISO finish time from the state machine, result path only on success)', () => {
    const failed = toRunStatus({ pk: 'mc-1234567', kind: 'MONTE_CARLO', status: 'FAILED', startedMs: NOW, finishedAt: '2026-12-18T00:05:00.000Z', error: 'Workflow failed: States.Timeout' });
    expect(failed).toMatchObject({ finishedMs: NOW + 300_000, error: 'Workflow failed: States.Timeout' });
    expect(failed.resultUrl).toBeUndefined();
    const done = toRunStatus({ pk: 'mc-1234567', kind: 'MONTE_CARLO', status: 'SUCCEEDED', startedMs: NOW, finishedMs: NOW + 1, resultKey: 'results/mc-1234567.json' });
    expect(done).toMatchObject({ progress: 1, resultUrl: '/v1/runs/mc-1234567/result' });
  });

  it('checks the optional demo key against its SHA-256 only', () => {
    const hash = createHash('sha256').update('fog-key').digest('hex');
    expect(demoKeyAccepted(httpEvent(), undefined)).toBe(true);
    expect(demoKeyAccepted(httpEvent(), hash)).toBe(false);
    expect(demoKeyAccepted(httpEvent({ headers: { 'X-KK-Demo-Key': 'fog-key' } }), hash)).toBe(true);
    expect(demoKeyAccepted(httpEvent({ headers: { 'x-kk-demo-key': 'wrong' } }), hash)).toBe(false);
  });
});

describe('POST /v1/montecarlo', () => {
  const post = (b?: unknown, headers: Record<string, string> = {}) =>
    startMonteCarlo(httpEvent({ routeKey: 'POST /v1/montecarlo', headers, ...(b === undefined ? {} : { body: JSON.stringify(b) }) }), context);

  it('starts the demo grid on an empty body: lock, RUNNING row, execution named after the run', async () => {
    sfn.on(StartExecutionCommand).resolves({ executionArn: `${MC_ARN}:x`, startDate: new Date() });
    const res = await post();
    expect(res.statusCode).toBe(202);
    const status = RunStatus.parse(parseBody(res));
    expect(status).toMatchObject({ kind: 'MONTE_CARLO', status: 'RUNNING', progress: 0 });

    const puts = ddb.commandCalls(PutCommand).map((c) => c.args[0].input);
    expect(puts[0]?.Item).toMatchObject({ pk: lockKeyOf('MONTE_CARLO'), runId: status.runId });
    expect(puts[0]?.ConditionExpression).toContain('untilMs < :now');
    expect(puts[1]?.Item).toMatchObject({ pk: status.runId, status: 'RUNNING', totalRuns: 16_800 });
    const start = sfn.commandCalls(StartExecutionCommand)[0]!.args[0].input;
    expect(start).toMatchObject({ stateMachineArn: MC_ARN, name: status.runId });
    expect(JSON.parse(start.input!)).toEqual({ runId: status.runId, request: DEMO_MONTE_CARLO });
  });

  it('accepts a custom grid and refuses oversized, invalid and concurrent runs', async () => {
    sfn.on(StartExecutionCommand).resolves({});
    const small = { adoption: [0, 0.5], visibilityM: [50], densityVehPerKmPerLane: [20], seedsPerConfig: 10 };
    expect((await post(small)).statusCode).toBe(202);

    const big = await post({ ...small, adoption: [0, 0.2, 0.4, 0.6, 0.8, 1], visibilityM: [30, 50, 100, 200], seedsPerConfig: 1000 });
    expect(big.statusCode).toBe(422);
    expect(ApiError.parse(parseBody(big)).error).toBe('too_many_runs');
    expect((await post({ adoption: [] })).statusCode).toBe(400);

    ddb.on(PutCommand).rejects(conditionalFailure({ runId: 'mc-202612180000-aaaaaaaa' }));
    const busy = await post();
    expect(busy.statusCode).toBe(409);
    expect(ApiError.parse(parseBody(busy)).message).toContain('mc-202612180000-aaaaaaaa');
  });

  it('requires the demo key when one is configured', async () => {
    vi.stubEnv('DEMO_KEY_SHA256', createHash('sha256').update('fog-key').digest('hex'));
    sfn.on(StartExecutionCommand).resolves({});
    expect((await post()).statusCode).toBe(401);
    expect((await post(undefined, { 'x-kk-demo-key': 'fog-key' })).statusCode).toBe(202);
  });

  it('marks the run FAILED and frees the lock when the workflow cannot start', async () => {
    sfn.on(StartExecutionCommand).rejects(new Error('boom'));
    const res = await post();
    expect(res.statusCode).toBe(503);
    expect(ddb.commandCalls(UpdateCommand)[0]?.args[0].input.ExpressionAttributeValues).toMatchObject({ ':s': 'FAILED' });
    expect(ddb.commandCalls(DeleteCommand)[0]?.args[0].input).toMatchObject({ Key: { pk: lockKeyOf('MONTE_CARLO') }, ConditionExpression: 'runId = :id' });
  });
});

describe('POST /v1/scenarios', () => {
  const post = (b?: unknown) => startScenario(httpEvent({ routeKey: 'POST /v1/scenarios', ...(b === undefined ? {} : { body: JSON.stringify(b) }) }), context);

  it('validates against the real corridor geometry', () => {
    expect(scenarioProblem(DEMO_SCENARIO)).toBeNull();
    expect(scenarioProblem({ ...DEMO_SCENARIO, corridor: 'nowhere' })).toMatch(/Unknown corridor/);
    expect(scenarioProblem({ ...DEMO_SCENARIO, cw: 'xx' })).toMatch(/no carriageway/);
    expect(scenarioProblem({ ...DEMO_SCENARIO, triggerChainageM: 1_000_000 })).toMatch(/below the carriageway length/);
    expect(scenarioProblem({ ...DEMO_SCENARIO, triggerAtS: 400 })).toMatch(/before the end/);
    expect(scenarioProblem({ ...DEMO_SCENARIO, corridor: 'smoke-test' })).toMatch(/test corridor/);
  });

  it('starts the demo fleet and rejects bad requests', async () => {
    sfn.on(StartExecutionCommand).resolves({});
    const ok = await post({ preset: 'demo' });
    expect(ok.statusCode).toBe(202);
    const row = ddb.commandCalls(PutCommand)[1]?.args[0].input.Item;
    expect(row).toMatchObject({ kind: 'SCENARIO', expectedDurationMs: 300_000 });
    expect(ddb.commandCalls(PutCommand)[0]?.args[0].input.Item?.untilMs).toBeGreaterThan(Date.now() + 300_000);
    expect((await post({ ...DEMO_SCENARIO, cw: 'zz' })).statusCode).toBe(422);
    expect((await post({ ...DEMO_SCENARIO, vehicles: 5 })).statusCode).toBe(400);
  });
});

describe('GET /v1/runs/{runId}', () => {
  const get = (runId: string) => runStatus(httpEvent({ routeKey: 'GET /v1/runs/{runId}', pathParameters: { runId } }), context);
  const row = (over: Record<string, unknown> = {}) => ({ pk: 'mc-202612180000-abcdef12', kind: 'MONTE_CARLO', status: 'RUNNING', startedMs: Date.now() - 60_000, progress: 0, ...over });

  it('rejects bad ids and unknown runs', async () => {
    expect((await get('a#b')).statusCode).toBe(400);
    ddb.on(GetCommand).resolves({});
    expect((await get('mc-unknown-run')).statusCode).toBe(404);
  });

  it('reports Monte Carlo progress from the Map Run counters', async () => {
    ddb.on(GetCommand).resolves({ Item: row() });
    sfn.on(DescribeExecutionCommand).resolves({ status: 'RUNNING' });
    sfn.on(ListMapRunsCommand).resolves({ mapRuns: [{ mapRunArn: 'arn:aws:states:ap-south-1:1:mapRun:MonteCarlo-abc/SimBatches:1', executionArn: 'x', stateMachineArn: 'y', startDate: new Date() }] });
    sfn.on(DescribeMapRunCommand).resolves({ itemCounts: { total: 16_800, succeeded: 8_400 } as never });
    const status = RunStatus.parse(parseBody(await get('mc-202612180000-abcdef12')));
    expect(status.progress).toBeCloseTo(0.05 + 0.9 * 0.5, 5);
    expect(sfn.commandCalls(DescribeExecutionCommand)[0]?.args[0].input.executionArn).toBe(executionArnOf(MC_ARN, 'mc-202612180000-abcdef12'));
    expect(executionArnOf(MC_ARN, 'r1')).toBe('arn:aws:states:ap-south-1:123456789012:execution:MonteCarlo-abc:r1');
  });

  it('reports a timed-out execution as FAILED and survives Step Functions errors', async () => {
    ddb.on(GetCommand).resolves({ Item: row() });
    sfn.on(DescribeExecutionCommand).resolves({ status: 'TIMED_OUT', stopDate: new Date(NOW) });
    expect(RunStatus.parse(parseBody(await get('mc-202612180000-abcdef12')))).toMatchObject({ status: 'FAILED', error: 'Workflow timed_out.' });
    sfn.on(DescribeExecutionCommand).rejects(new Error('throttled'));
    expect(RunStatus.parse(parseBody(await get('mc-202612180000-abcdef12')))).toMatchObject({ status: 'RUNNING' });
  });

  it('estimates scenario progress from elapsed time and returns finished rows as stored', async () => {
    ddb.on(GetCommand).resolves({ Item: row({ pk: 'sc-202612180000-abcdef12', kind: 'SCENARIO', expectedDurationMs: 120_000 }) });
    sfn.on(DescribeExecutionCommand).resolves({ status: 'RUNNING' });
    expect(RunStatus.parse(parseBody(await get('sc-202612180000-abcdef12'))).progress).toBeCloseTo(0.5, 1);
    ddb.on(GetCommand).resolves({ Item: row({ status: 'SUCCEEDED', finishedMs: Date.now(), resultKey: 'results/x.json' }) });
    expect(RunStatus.parse(parseBody(await get('mc-202612180000-abcdef12')))).toMatchObject({ status: 'SUCCEEDED', resultUrl: '/v1/runs/mc-202612180000-abcdef12/result' });
    expect(sfn.commandCalls(DescribeExecutionCommand)).toHaveLength(1);
  });
});

describe('GET /v1/runs/{runId}/result', () => {
  const get = (runId: string) => runResult(httpEvent({ routeKey: 'GET /v1/runs/{runId}/result', pathParameters: { runId } }), context);

  it('serves a finished result from the private bucket and refuses unfinished runs', async () => {
    ddb.on(GetCommand).resolves({ Item: { pk: 'mc-202612180000-abcdef12', kind: 'MONTE_CARLO', status: 'RUNNING', startedMs: NOW } });
    expect((await get('mc-202612180000-abcdef12')).statusCode).toBe(409);

    ddb.on(GetCommand).resolves({ Item: { pk: 'mc-202612180000-abcdef12', kind: 'MONTE_CARLO', status: 'SUCCEEDED', startedMs: NOW, resultKey: 'results/mc-202612180000-abcdef12.json' } });
    s3.on(GetObjectCommand).resolves({ ContentLength: 11, Body: body('{"ok":true}') });
    const res = await get('mc-202612180000-abcdef12');
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('{"ok":true}');
    expect(res.headers['cache-control']).toContain('max-age=300');
    expect(s3.commandCalls(GetObjectCommand)[0]?.args[0].input).toEqual({ Bucket: 'kk-assets', Key: 'results/mc-202612180000-abcdef12.json' });

    s3.on(GetObjectCommand).resolves({ ContentLength: 9_000_000, Body: body('') });
    expect((await get('mc-202612180000-abcdef12')).statusCode).toBe(502);
  });
});

describe('Monte Carlo workflow Lambdas', () => {
  const runId = 'mc-202612180000-abcdef12';
  const small = { adoption: [0, 1], visibilityM: [50], densityVehPerKmPerLane: [12], seedsPerConfig: 10, lanes: 3, roadLengthM: 6000 };

  it('Prepare writes the item list the Distributed Map reads', async () => {
    s3.on(PutObjectCommand).resolves({});
    const out = await prepare({ runId, request: DEMO_MONTE_CARLO });
    expect(out).toEqual({ bucket: 'kk-assets', key: itemsKeyOf(runId), totalRuns: 16_800, configs: 84 });
    const put = s3.commandCalls(PutObjectCommand)[0]!.args[0].input;
    const items = JSON.parse(put.Body as string) as unknown[];
    expect(items).toHaveLength(16_800);
    expect(MonteCarloItem.parse(items[0])).toBeTruthy();
  });

  it('SimBatch runs a batch deterministically and returns valid results', async () => {
    const items = expandGrid(small).slice(0, 2);
    const a = await simBatch({ Items: items, BatchInput: {} });
    expect(a).toHaveLength(2);
    for (const r of a) MonteCarloRunResult.parse(r);
    expect(await simBatch({ Items: items })).toEqual(a);
    await expect(simBatch({ Items: [] })).rejects.toThrow();
  });

  it('parses every ResultWriter format', () => {
    const results = runBatch(expandGrid(small).slice(0, 2));
    const flatten = results.map((r) => JSON.stringify(r)).join('\n');
    const compact = JSON.stringify([results]);
    const none = JSON.stringify([{ ExecutionArn: 'x', Status: 'SUCCEEDED', Output: JSON.stringify(results) }]);
    for (const text of [flatten, compact, none]) expect(parseResultFile(text).results.map((r) => r.id)).toEqual(results.map((r) => r.id));
    expect(parseResultFile('{"nope":1}')).toEqual({ results: [], rejected: 1 });
    expect(parseResultFile('')).toEqual({ results: [], rejected: 0 });
  });

  it('Aggregate reads the manifest, writes the result document and finishes the run', async () => {
    const results = runBatch(expandGrid(small));
    const manifestKey = 'montecarlo/map/abc/manifest.json';
    s3.on(GetObjectCommand, { Key: manifestKey }).resolves({
      Body: body(JSON.stringify({ DestinationBucket: 'kk-assets', ResultFiles: { SUCCEEDED: [{ Key: 'montecarlo/map/abc/SUCCEEDED_0.json', Size: 1 }, { Key: 'montecarlo/map/abc/SUCCEEDED_1.json', Size: 1 }], FAILED: [], PENDING: [] } })),
    });
    s3.on(GetObjectCommand, { Key: 'montecarlo/map/abc/SUCCEEDED_0.json' }).resolves({ Body: body(results.slice(0, 12).map((r) => JSON.stringify(r)).join('\n')) });
    // The second file repeats one result (a retried child): it is counted once.
    s3.on(GetObjectCommand, { Key: 'montecarlo/map/abc/SUCCEEDED_1.json' }).resolves({ Body: body(results.slice(11).map((r) => JSON.stringify(r)).join('\n')) });
    s3.on(PutObjectCommand).resolves({});

    const out = await aggregateHandler({ runId, request: small, totalRuns: 20, resultWriterDetails: { Bucket: 'kk-assets', Key: manifestKey } });
    expect(out).toEqual({ resultKey: `results/${runId}.json`, totalRuns: 20, completedRuns: 20, configs: 2 });
    const doc = MonteCarloResultDocument.parse(JSON.parse(s3.commandCalls(PutObjectCommand)[0]!.args[0].input.Body as string));
    expect(doc.aggregate.configs).toHaveLength(2);
    expect(doc.aggregate.configs.find((c) => c.adoption === 1)?.vsBaseline?.collisions.n).toBe(10);
    expect(ddb.commandCalls(UpdateCommand)[0]?.args[0].input.ExpressionAttributeValues).toMatchObject({ ':s': 'SUCCEEDED', ':k': `results/${runId}.json` });
    expect(ddb.commandCalls(DeleteCommand)[0]?.args[0].input.Key).toEqual({ pk: lockKeyOf('MONTE_CARLO') });
  });

  it('Aggregate fails loudly when the map produced nothing', async () => {
    s3.on(GetObjectCommand).resolves({ Body: body(JSON.stringify({ ResultFiles: { SUCCEEDED: [], FAILED: [{ Key: 'f' }] } })) });
    await expect(aggregateHandler({ runId, request: small, totalRuns: 20, resultWriterDetails: { Bucket: 'kk-assets', Key: 'm' } })).rejects.toThrow(/no simulation results/);
  });
});

describe('Ghost Fleet', () => {
  const corridor = corridorById('yamuna-exp')!;
  const cw = corridor.carriageways.find((c) => c.id === 'nb')!;
  const runId = 'sc-202612180000-abcdef12';
  const longContext = { ...context, getRemainingTimeInMillis: () => 600_000 };

  it('places the simulated road on the real carriageway around the trigger chainage', () => {
    const plan = planFleet(DEMO_SCENARIO, corridor, cw);
    expect(plan.lanes).toBe(3);
    expect(plan.roadLengthM).toBe(5000);
    expect(plan.densityVehPerKmPerLane).toBeCloseTo(20, 5);
    expect(plan.offsetM + plan.triggerPositionM).toBeCloseTo(DEMO_SCENARIO.triggerChainageM, 5);
    expect(plan.config.trigger).toMatchObject({ atS: 30, equipped: true, vclass: 'TRUCK' });
    expect(plan.fogMode).toBe(true);
    // near the end of the road the window is clamped inside the carriageway
    const end = planFleet({ ...DEMO_SCENARIO, triggerChainageM: cw.lengthM - 10 }, corridor, cw);
    expect(end.offsetM + end.roadLengthM).toBeLessThanOrEqual(cw.lengthM + 1e-6);
    // a short corridor caps the density
    const City = corridorById('test-highway-b')!;
    const short = planFleet({ ...DEMO_SCENARIO, corridor: 'test-highway-b', cw: 'sb', vehicles: 600, triggerChainageM: 3000 }, City, City.carriageways[0]!);
    expect(short.roadLengthM).toBeLessThanOrEqual(City.carriageways[0]!.lengthM);
    expect(short.densityVehPerKmPerLane).toBeLessThanOrEqual(60);
  });

  it('builds valid per-band telemetry batches and hazard reports', () => {
    const plan = planFleet(DEMO_SCENARIO, corridor, cw);
    const sim = createSimulation(plan.config);
    const history = new FleetHistory(sim.vehicles.length);
    sim.step(20);
    const snap = sim.snapshot();
    history.record(snap);
    const prefix = sidPrefixOf(runId);
    expect(prefix).toBe('ghabcdef12v');
    const batches = telemetryBatches(plan, cw, snap, prefix, NOW);
    const vehicles = batches.reduce((n, b) => n + b.payload.vehicles.length, 0);
    expect(vehicles).toBe(snap.vehicles.filter((v) => !v.exited).length);
    for (const b of batches) {
      TelemetryBatch.parse(b.payload);
      expect(b.topic).toBe(topics.tel('yamuna-exp', 'nb', b.payload.band));
      for (const v of b.payload.vehicles) expect(bandOf(v.chainageM)).toBe(b.payload.band);
      expect(b.payload).toMatchObject({ src: 'ghost', demo: true });
    }
    const rep = toHazardReport(plan, cw, { tS: 1, vehicleId: 0, kind: 'CRASH', xM: 1000, hazardId: 0 }, snap, history, prefix, 0, NOW);
    expect(HazardReport.parse(rep.payload)).toMatchObject({ kind: 'STOPPED', src: 'ghost', demo: true, sid: `${prefix}0`, chainageM: plan.offsetM + 1000 });
    expect(rep.topic).toBe(topics.rep('yamuna-exp', 'nb', bandOf(plan.offsetM + 1000)));
  });

  it('runs a short fleet, publishing telemetry every second and reports for the stop', async () => {
    pacing.sleep = async () => undefined;
    const request = { ...DEMO_SCENARIO, vehicles: 120, durationS: 60, triggerAtS: 5, adoption: 1 };
    const out = await fleetHandler({ runId, request }, longContext);
    expect(out.simulatedS).toBe(60);
    expect(out.publishFailures).toBe(0);
    const calls = iot.commandCalls(PublishCommand).map((c) => c.args[0].input);
    const tel = calls.filter((c) => c.topic!.startsWith('kk/v1/tel/'));
    const reps = calls.filter((c) => c.topic!.startsWith('kk/v1/rep/'));
    expect(tel.length).toBe(out.telemetryMessages);
    expect(tel.length).toBeGreaterThanOrEqual(60);
    expect(reps.length).toBe(out.reportsPublished);
    expect(reps.length).toBeGreaterThan(0);
    expect(out.eventIds.length).toBe(Math.min(100, reps.length));
    for (const r of reps) {
      expect(r.qos).toBe(1);
      expect(r.retain).toBeUndefined();
      const msg = HazardReport.parse(JSON.parse(new TextDecoder().decode(r.payload as Uint8Array)));
      expect(msg).toMatchObject({ src: 'ghost', demo: true });
    }
  });

  it('keeps going when publishes fail', async () => {
    pacing.sleep = async () => undefined;
    iot.on(PublishCommand).rejects(new Error('throttled'));
    const out = await fleetHandler({ runId, request: { ...DEMO_SCENARIO, vehicles: 30, durationS: 30, triggerAtS: 5 } }, longContext);
    expect(out.simulatedS).toBe(30);
    expect(out.telemetryMessages).toBe(0);
    expect(out.publishFailures).toBeGreaterThan(0);
  });

  it('stops early, before the Lambda timeout', async () => {
    pacing.sleep = async () => undefined;
    const out = await fleetHandler({ runId, request: { ...DEMO_SCENARIO, vehicles: 30, durationS: 30, triggerAtS: 5 } }, context);
    expect(out).toMatchObject({ stoppedEarly: true, simulatedS: 0 });
  });

  it('scenario report checks fusion audit rows and finishes the run', async () => {
    s3.on(PutObjectCommand).resolves({});
    const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
    ddb.on(BatchGetCommand).resolves({ Responses: { rep: [{ pk: ids[0], outcome: 'NEW_HAZARD' }, { pk: ids[1], outcome: 'MERGED' }] } });
    const fleet = { vehicles: 300, simulatedS: 300, telemetryMessages: 900, reportsPublished: 3, publishFailures: 0, metrics: { collisions: 1 }, eventIds: ids };
    const out = await reportHandler({ runId, request: DEMO_SCENARIO, fleet });
    expect(out.resultKey).toBe(`results/${runId}.json`);
    const doc = JSON.parse(s3.commandCalls(PutObjectCommand)[0]!.args[0].input.Body as string) as { fusion: { outcomes: Record<string, number> }; fleet: Record<string, unknown> };
    expect(doc.fusion.outcomes).toEqual({ NEW_HAZARD: 1, MERGED: 1, missing: 1 });
    expect(doc.fleet.eventIds).toBeUndefined();
    expect(ddb.commandCalls(UpdateCommand)[0]?.args[0].input.ExpressionAttributeValues?.[':sum']).toMatchObject({ reportsFused: 2, reportsSampled: 3 });
    expect(ddb.commandCalls(DeleteCommand)[0]?.args[0].input.Key).toEqual({ pk: lockKeyOf('SCENARIO') });
  });
});

describe('fusion trusts the Ghost Fleet only by principal', () => {
  const ROLE = 'AROAEXAMPLEFLEETROLE';
  const ghost = () => report({ src: 'ghost', sid: 'ghabcdef12v7' });
  const ev = (r: ReturnType<typeof report>, principal?: string) => ({ ...ruleEvent(r, topics.rep(CORRIDOR, CW, r.band), 'n/a'), ...(principal ? { kkPrincipal: principal } : {}) });

  it('matches the fleet role id with any session', () => {
    expect(isGhostFleetPrincipal(`${ROLE}:kk-ghost-fleet`, ROLE)).toBe(true);
    expect(isGhostFleetPrincipal(ROLE, ROLE)).toBe(true);
    expect(isGhostFleetPrincipal(`${ROLE}X:s`, ROLE)).toBe(false);
    expect(isGhostFleetPrincipal(`${ROLE}:s`, undefined)).toBe(false);
    expect(isGhostFleetPrincipal(undefined, ROLE)).toBe(false);
  });

  it('rejects src ghost from anyone else and exempts the fleet from the per-phone limit', async () => {
    vi.stubEnv('GHOST_FLEET_ROLE_ID', ROLE);
    const db = fakeDynamo();
    expect((await fusionHandler(ev(ghost(), 'AROAGUESTROLE:CognitoIdentityCredentials'))).outcome).toBe('PRIVILEGED');
    expect((await fusionHandler(ev(ghost()))).outcome).toBe('PRIVILEGED');

    // the shared "n/a" client id is already over the per-phone limit; the fleet is unaffected
    db.table('rl').set(`${rateLimitKey('n/a', Date.now())}|`, { pk: rateLimitKey('n/a', Date.now()), count: 500 });
    const ok = await fusionHandler(ev(ghost(), `${ROLE}:kk-ghost-fleet`));
    expect(ok.kind).toBe('report');
    expect(ok.outcome).not.toBe('RATE_LIMITED');
    expect(db.table('rl').get(`${rateLimitKey(GHOST_RATE_KEY, Date.now())}|`)).toMatchObject({ count: 1 });

    // ... but has its own fleet-wide allowance
    db.table('rl').set(`${rateLimitKey(GHOST_RATE_KEY, Date.now())}|`, { pk: rateLimitKey(GHOST_RATE_KEY, Date.now()), count: 600 });
    expect((await fusionHandler(ev(ghost(), `${ROLE}:kk-ghost-fleet`))).outcome).toBe('RATE_LIMITED');
  });
});
