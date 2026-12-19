/**
 * GET /v1/state
 * Current hazards, traffic flow and fog for every catalogued corridor (and every nodal-zone street
 * with a recent report), as one StateSnapshot. The
 * Control Room loads this on open because MQTT wildcard subscribers receive no retained messages
 * (plan §5.1), then follows live updates over MQTT.
 *
 * Hazards come from the fusion Lambda's state item (sk '#fusion', gzip FusionState, decoded in
 * lib/state.ts), i.e. exactly what the retained kk/v1/haz topics are built from.
 *
 * Reads with Query only (no Scan): one partition per corridor/carriageway. If any read fails the
 * request fails (503): a partial snapshot could hide a hazard, which is worse than no snapshot.
 */
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { StateSnapshot } from '@kk/core/protocol';
import { ddb } from '../lib/aws.js';
import { CORRIDORS } from '../lib/corridors.js';
import { requireEnv } from '../lib/env.js';
import { NO_STORE, apiError, ok, withRequest } from '../lib/http.js';
import { carriagewayKey } from '../lib/keys.js';
import { logger } from '../lib/log.js';
import { activeZoneStreets } from '../lib/zone-active.js';
import { buildSnapshot } from '../lib/state.js';

/** Safety stop for pagination (1 MB per page): far above any real table size. */
const MAX_PAGES_PER_PARTITION = 20;

export const handler = withRequest('state', async (_event, context) => {
  const tables = {
    hazards: requireEnv('HAZARDS_TABLE'),
    flow: requireEnv('FLOW_TABLE'),
    fog: requireEnv('FOG_TABLE'),
  };
  const cwKeys = CORRIDORS.flatMap((c) => c.carriageways.map((cw) => carriagewayKey(c.id, cw.id)));
  const corridorKeys = CORRIDORS.map((c) => c.id);

  let items: { hazards: unknown[]; flow: unknown[]; fog: unknown[] };
  try {
    // Nodal-zone streets: only those with a recent report (lib/zone-active.ts), not all of them.
    for (const z of await activeZoneStreets(tables.hazards)) cwKeys.push(carriagewayKey(z.corridor, z.cw));
    const [hazards, flow, fog] = await Promise.all([
      queryPartitions(tables.hazards, cwKeys),
      queryPartitions(tables.flow, cwKeys),
      queryPartitions(tables.fog, corridorKeys),
    ]);
    items = { hazards, flow, fog };
  } catch (err) {
    logger.error('state tables could not be read', err instanceof Error ? err : new Error(String(err)));
    return apiError(503, 'state_unavailable', 'Current state is temporarily unavailable. Please retry.', context.awsRequestId);
  }

  const { snapshot, skipped } = buildSnapshot(items, Date.now());
  if (skipped.length > 0) {
    logger.warn('state items skipped', { count: skipped.length, sample: skipped.slice(0, 5) });
  }
  logger.info('state served', {
    hazardBands: snapshot.hazardBands.length,
    flows: snapshot.flows.length,
    fog: snapshot.fog.length,
  });
  return ok(StateSnapshot, snapshot, NO_STORE);
});

async function queryPartitions(table: string, pks: readonly string[]): Promise<unknown[]> {
  const pages = await Promise.all(pks.map((pk) => queryPartition(table, pk)));
  return pages.flat();
}

async function queryPartition(table: string, pk: string): Promise<unknown[]> {
  const items: unknown[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_PAGES_PER_PARTITION; page++) {
    const res = await ddb.send(
      new QueryCommand({
        TableName: table,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': pk },
        ExclusiveStartKey: startKey,
      }),
    );
    items.push(...(res.Items ?? []));
    startKey = res.LastEvaluatedKey;
    if (!startKey) return items;
  }
  logger.warn('pagination limit reached', { table, pk, pages: MAX_PAGES_PER_PARTITION });
  return items;
}
