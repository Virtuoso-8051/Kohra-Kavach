/**
 * IoT Rules SQL for the real-time pipeline, built from the protocol's topic filters so rules and
 * topics can't drift. Envelope field names must match services/src/lib/envelope.ts (a unit test in
 * infra/test pins both). Identity and receive time come from the broker, never from the payload.
 */
import { IGNORED_CORRIDORS } from '@kk/core/fusion';
import { topicFilters } from '@kk/core/protocol';
import type { LatencyPath } from '@kk/core/protocol';

export const IOT_SQL_VERSION = '2016-03-23';
export const ENVELOPE_FIELDS = { topic: 'kkTopic', rxMs: 'kkRxMs', clientId: 'kkClientId', principal: 'kkPrincipal' } as const;

/** Message plus topic and receive time (lake archive and the flow stream). */
export function archiveSql(filter: string): string {
  return `SELECT *, topic() AS ${ENVELOPE_FIELDS.topic}, timestamp() AS ${ENVELOPE_FIELDS.rxMs} FROM '${filter}'`;
}

/**
 * Reports for fusion: plus the MQTT client id and the authenticated principal (lets fusion trust
 * Ghost Fleet publishes made with the fleet Lambda's role); test corridors never reach fusion.
 */
export function fusionSql(): string {
  const where = IGNORED_CORRIDORS.map((c) => `topic(4) <> '${c}'`).join(' AND ');
  return (
    `SELECT *, topic() AS ${ENVELOPE_FIELDS.topic}, timestamp() AS ${ENVELOPE_FIELDS.rxMs}, clientid() AS ${ENVELOPE_FIELDS.clientId}, principal() AS ${ENVELOPE_FIELDS.principal} ` +
    `FROM '${topicFilters.allRep}'${where ? ` WHERE ${where}` : ''}`
  );
}

/** Latency samples of one path, within the LatencySample schema range, for the CloudWatch metric. */
export function latencySql(path: LatencyPath): string {
  return `SELECT latencyMs FROM '${topicFilters.allLat}' WHERE path = '${path}' AND latencyMs >= -5000 AND latencyMs <= 120000`;
}

export const LATENCY_NAMESPACE = 'KohraKavach';
export const latencyMetricName = (path: LatencyPath) => `AlertLatencyMs${path === 'FAST' ? 'Fast' : 'Confirm'}`;
