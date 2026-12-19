/**
 * Active-street register for nodal zones. A zone has hundreds of street corridors; sweeping all of
 * them every minute (fusion tick) or querying all of them per GET /v1/state would cost hundreds of
 * DynamoDB calls for streets that are almost always empty. Instead the fusion Lambda marks a street
 * carriageway as active when a report lands on it, and the tick and the state API add the active
 * ones to the catalogued roads they already handle.
 *
 * Layout (Hazards table, which has pk + sk): pk = '#active-zone', sk = `${corridor}#${cw}`,
 * lastMs, expiresAt (TTL). '#' never starts a carriageway key (corridor ids are slugs), so these
 * items can never collide with fusion state. An entry stays for ACTIVE_FOR_S after the last report,
 * far longer than any hazard lives; expired entries are ignored even before DynamoDB's TTL removes them.
 */
import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from './aws.js';
import { carriagewayKey } from './keys.js';

export const ACTIVE_ZONE_PK = '#active-zone';
/** How long a street stays in the register after its last report. */
export const ACTIVE_FOR_S = 2 * 3600;

/** Mark a zone street carriageway as active (idempotent; refreshes the expiry). */
export async function markZoneStreetActive(table: string, corridor: string, cw: string, nowMs = Date.now()): Promise<void> {
  await ddb.send(
    new PutCommand({
      TableName: table,
      Item: { pk: ACTIVE_ZONE_PK, sk: carriagewayKey(corridor, cw), corridor, cw, lastMs: nowMs, expiresAt: Math.floor(nowMs / 1000) + ACTIVE_FOR_S },
    }),
  );
}

/** Zone street carriageways with a report in the last ACTIVE_FOR_S (one Query). */
export async function activeZoneStreets(table: string, nowMs = Date.now()): Promise<Array<{ corridor: string; cw: string }>> {
  const out: Array<{ corridor: string; cw: string }> = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < 10; page++) {
    const res = await ddb.send(
      new QueryCommand({
        TableName: table,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': ACTIVE_ZONE_PK },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of res.Items ?? []) {
      const { corridor, cw, expiresAt } = item as { corridor?: unknown; cw?: unknown; expiresAt?: unknown };
      if (typeof corridor !== 'string' || typeof cw !== 'string') continue;
      if (typeof expiresAt === 'number' && expiresAt * 1000 < nowMs) continue;
      out.push({ corridor, cw });
    }
    startKey = res.LastEvaluatedKey;
    if (!startKey) break;
  }
  return out;
}
