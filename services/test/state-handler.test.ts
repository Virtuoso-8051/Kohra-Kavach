import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ApiError, StateSnapshot } from '@kk/core/protocol';
import { handler } from '../src/api/state.js';
import { CORRIDORS } from '../src/lib/corridors.js';
import { ACTIVE_ZONE_PK } from '../src/lib/zone-active.js';
import { NOW, context, flowItem, fogBandItem, hazardItem, hazardState, httpEvent, parseBody } from './fixtures.js';

const ddb = mockClient(DynamoDBDocumentClient);
const TABLES = { HAZARDS_TABLE: 'test-hazards', FLOW_TABLE: 'test-flow', FOG_TABLE: 'test-fog' };

beforeEach(() => {
  ddb.reset();
  ddb.on(QueryCommand).resolves({ Items: [] });
  for (const [k, v] of Object.entries(TABLES)) vi.stubEnv(k, v);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const query = (TableName: string, pk: string) => ({ TableName, ExpressionAttributeValues: { ':pk': pk } });

describe('GET /v1/state', () => {
  it('serves an empty snapshot when the tables are empty, using Query per partition only', async () => {
    const res = await handler(httpEvent(), context);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(StateSnapshot.parse(parseBody(res))).toEqual({ tMs: NOW, hazardBands: [], flows: [], fog: [] });

    const carriageways = CORRIDORS.reduce((n, c) => n + c.carriageways.length, 0);
    const calls = ddb.commandCalls(QueryCommand);
    // + 1: the nodal-zone active-street register (one Query), instead of one per zone street.
    expect(calls).toHaveLength(carriageways * 2 + CORRIDORS.length + 1);
    for (const call of calls) {
      expect(call.args[0].input.KeyConditionExpression).toBe('pk = :pk');
    }
  });

  it('adds the hazard and flow partitions of active nodal-zone streets (expired entries ignored)', async () => {
    const nowS = Math.floor(NOW / 1000);
    ddb.on(QueryCommand, query('test-hazards', ACTIVE_ZONE_PK)).resolves({
      Items: [
        { pk: ACTIVE_ZONE_PK, sk: 'z1-s0001#fwd', corridor: 'z1-s0001', cw: 'fwd', lastMs: NOW - 1000, expiresAt: nowS + 3600 },
        { pk: ACTIVE_ZONE_PK, sk: 'z1-s0002#rev', corridor: 'z1-s0002', cw: 'rev', lastMs: NOW - 9e6, expiresAt: nowS - 10 },
      ],
    });
    ddb
      .on(QueryCommand, query('test-hazards', 'z1-s0001#fwd'))
      .resolves({ Items: [hazardItem(hazardState({ hazardId: 'hz-zone', corridor: 'z1-s0001', cw: 'fwd', band: 0, headChainageM: 200, tailChainageM: 120 }))] });
    const res = await handler(httpEvent(), context);
    expect(res.statusCode).toBe(200);
    const pks = ddb.commandCalls(QueryCommand).map((c) => `${c.args[0].input.TableName} ${String(c.args[0].input.ExpressionAttributeValues?.[':pk'])}`);
    expect(pks).toContain('test-hazards z1-s0001#fwd');
    expect(pks).toContain('test-flow z1-s0001#fwd');
    expect(pks.some((k) => k.includes('z1-s0002'))).toBe(false);
    const body = StateSnapshot.parse(parseBody(res));
    expect(body.hazardBands.flatMap((b) => b.hazards.map((h) => h.hazardId))).toContain('hz-zone');
  });

  it('assembles hazards, flow and fog from all tables and follows pagination', async () => {
    ddb
      .on(QueryCommand, query('test-hazards', 'yamuna-exp#nb'))
      .resolvesOnce({ Items: [hazardItem(hazardState({ hazardId: 'hz-page1' }))], LastEvaluatedKey: { pk: 'yamuna-exp#nb', sk: 'hz-page1' } })
      .resolvesOnce({ Items: [hazardItem(hazardState({ hazardId: 'hz-page2', tailChainageM: 84_000 }))] });
    ddb.on(QueryCommand, query('test-flow', 'yamuna-exp#nb')).resolves({ Items: [flowItem()] });
    ddb.on(QueryCommand, query('test-fog', 'yamuna-exp')).resolves({ Items: [fogBandItem()] });

    const res = await handler(httpEvent(), context);
    expect(res.statusCode).toBe(200);
    const body = StateSnapshot.parse(parseBody(res));
    expect(body.hazardBands).toHaveLength(1);
    expect(body.hazardBands[0]?.hazards.map((h) => h.hazardId)).toEqual(['hz-page2', 'hz-page1']);
    expect(body.flows.map((f) => f.cw)).toEqual(['nb']);
    expect(body.fog[0]?.bands).toHaveLength(1);

    const second = ddb
      .commandCalls(QueryCommand)
      .find((c) => c.args[0].input.ExclusiveStartKey !== undefined);
    expect(second?.args[0].input.ExclusiveStartKey).toEqual({ pk: 'yamuna-exp#nb', sk: 'hz-page1' });
  });

  it('skips malformed items instead of failing the whole snapshot', async () => {
    ddb.on(QueryCommand, query('test-hazards', 'yamuna-exp#sb')).resolves({ Items: [{ pk: 'yamuna-exp#sb', sk: 'x', state: 42 }] });
    const res = await handler(httpEvent(), context);
    expect(res.statusCode).toBe(200);
    expect(StateSnapshot.parse(parseBody(res)).hazardBands).toEqual([]);
  });

  it('fails closed with 503 when a table cannot be read', async () => {
    ddb.on(QueryCommand, { TableName: 'test-fog' }).rejects(new Error('AccessDeniedException'));
    const res = await handler(httpEvent(), context);
    expect(res.statusCode).toBe(503);
    expect(ApiError.parse(parseBody(res))).toMatchObject({ error: 'state_unavailable', requestId: context.awsRequestId });
  });

  it('returns 500 when its configuration is missing', async () => {
    vi.stubEnv('FLOW_TABLE', '');
    const res = await handler(httpEvent(), context);
    expect(res.statusCode).toBe(500);
    expect(ApiError.parse(parseBody(res)).error).toBe('internal_error');
  });
});
