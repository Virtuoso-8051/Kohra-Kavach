import { randomUUID } from 'node:crypto';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand, BatchWriteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { bandOf } from '@kk/core/protocol';
import type { HazardReport, Telemetry } from '@kk/core/protocol';

export const CORRIDOR = 'test-highway-b';
export const CW = 'sb';

export function report(over: Partial<HazardReport> = {}): HazardReport {
  const chainageM = over.chainageM ?? 2500;
  return {
    v: 1,
    type: 'rep',
    eventId: randomUUID(),
    sid: 'lead-vehicle-01',
    src: 'phone',
    kind: 'STOPPED',
    corridor: CORRIDOR,
    cw: CW,
    band: bandOf(chainageM),
    chainageM,
    lat: 25.55,
    lon: 85.12,
    speedBeforeMps: 18,
    peakDecelMps2: 5,
    matchConf: 0.95,
    eventConf: 0.9,
    fogMode: false,
    demo: true,
    tDetectMs: Date.now() - 200,
    seq: 1,
    ...over,
  };
}

export function telemetry(over: Partial<Telemetry> = {}): Telemetry {
  const chainageM = over.chainageM ?? 2400;
  return {
    v: 1,
    type: 'tel',
    sid: 'follower-veh-01',
    src: 'phone',
    corridor: CORRIDOR,
    cw: CW,
    band: bandOf(chainageM),
    chainageM,
    lat: 25.55,
    lon: 85.12,
    speedMps: 15,
    accelMps2: 0,
    headingDeg: 180,
    matchConf: 0.95,
    fogMode: false,
    demo: true,
    tMs: Date.now(),
    ...over,
  };
}

/** What the IoT rule hands to the fusion Lambda. */
export function ruleEvent(msg: object, topic: string, clientId = 'ap-south-1:11111111-2222-3333-4444-555555555555'): Record<string, unknown> {
  return { ...msg, kkTopic: topic, kkRxMs: Date.now(), kkClientId: clientId };
}

type Item = Record<string, unknown>;

/**
 * In-memory DynamoDB behind the document client mock, with the conditional semantics the fusion
 * store relies on (attribute_not_exists / version equality), so concurrency can be tested for real.
 */
export function fakeDynamo(opts: { getDelayMs?: number } = {}) {
  const ddb = mockClient(DynamoDBDocumentClient);
  const tables = new Map<string, Map<string, Item>>();
  const table = (name: string) => {
    let t = tables.get(name);
    if (!t) tables.set(name, (t = new Map()));
    return t;
  };
  const keyOf = (k: Item) => `${String(k.pk)}|${String(k.sk ?? '')}`;
  let conflicts = 0;
  ddb.on(GetCommand).callsFake(async (input: { TableName: string; Key: Item }) => {
    const before = table(input.TableName).get(keyOf(input.Key));
    if (opts.getDelayMs) await new Promise((r) => setTimeout(r, opts.getDelayMs));
    return { Item: before ? structuredClone(before) : undefined };
  });
  ddb.on(PutCommand).callsFake(async (input: { TableName: string; Item: Item; ConditionExpression?: string; ExpressionAttributeValues?: Item }) => {
    const t = table(input.TableName);
    const k = keyOf(input.Item);
    const existing = t.get(k);
    const fail = () => {
      conflicts++;
      const err = new Error('The conditional request failed');
      err.name = 'ConditionalCheckFailedException';
      throw err;
    };
    if (input.ConditionExpression === 'attribute_not_exists(pk)' && existing) fail();
    if (input.ConditionExpression === '#v = :v' && (!existing || existing.version !== input.ExpressionAttributeValues?.[':v'])) fail();
    t.set(k, structuredClone(input.Item));
    return {};
  });
  ddb.on(UpdateCommand).callsFake(async (input: { TableName: string; Key: Item }) => {
    const t = table(input.TableName);
    const k = keyOf(input.Key);
    const cur = (t.get(k) ?? { ...input.Key, count: 0 }) as Item & { count: number };
    cur.count += 1;
    t.set(k, cur);
    return { Attributes: { count: cur.count } };
  });
  ddb.on(BatchWriteCommand).callsFake(async (input: { RequestItems: Record<string, Array<{ PutRequest: { Item: Item } }>> }) => {
    for (const [name, reqs] of Object.entries(input.RequestItems)) for (const r of reqs) table(name).set(keyOf(r.PutRequest.Item), structuredClone(r.PutRequest.Item));
    return {};
  });
  ddb.on(QueryCommand).callsFake(async (input: { TableName: string; ExpressionAttributeValues: Item }) => {
    const pk = input.ExpressionAttributeValues[':pk'];
    return { Items: [...table(input.TableName).values()].filter((i) => i.pk === pk).map((i) => structuredClone(i)) };
  });
  return { ddb, table, conflicts: () => conflicts };
}
