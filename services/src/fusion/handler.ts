/**
 * Fusion Lambda: the confirm path (plan §3.2 path 2, §3.3, §6.4).
 *
 * Invoked by
 *  - the IoT Rule on kk/v1/rep/# (test corridors excluded in SQL), with kkTopic, kkRxMs and
 *    kkClientId added by the rules engine: validate -> per-client rate limit -> applyReport on the
 *    carriageway's fusion state (optimistic concurrency) -> retained HazardBand publishes ->
 *    IncidentOpened to EventBridge -> audit row in Reports;
 *  - EventBridge Scheduler every minute with {"kind":"tick"}: decay/expiry for every carriageway,
 *    clearing publishes, and a periodic republish of live bands (safety net). The tick also keeps
 *    one execution environment warm, which protects the confirm-path latency from cold starts.
 *
 * Never throws for bad input (async invocations would retry it pointlessly); throws only when state
 * could not be persisted, so Lambda's async retry can try again (dedupe makes that safe).
 */
import { createHash, randomUUID } from 'node:crypto';
import { PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { applyReport, fusionParams, isIgnoredCorridor, rateLimitKey, rateLimitTtlEpochS } from '@kk/core/fusion';
import type { ReportOutcome } from '@kk/core/fusion';
import { HazardReport, parseTopic } from '@kk/core/protocol';
import type { HazardState } from '@kk/core/protocol';
import type { Context } from 'aws-lambda';
import { ddb } from '../lib/aws.js';
import { carriagewayPairs, corridorById } from '../lib/corridors.js';
import { RuleEnvelope, stripEnvelope } from '../lib/envelope.js';
import { requireEnv } from '../lib/env.js';
import { mutateFusion, publishBands } from '../lib/fusion-store.js';
import { emitIncidents } from '../lib/incidents.js';
import { TTL_S, expiresAt } from '../lib/keys.js';
import { logger } from '../lib/log.js';

/** Tick republishes live bands whose last publish is older than this (scheduler runs every 60 s). */
export const TICK_REFRESH_AFTER_MS = 50_000;

/** Report sources and kinds a guest may never claim over MQTT (operators use the JWT API). */
const PRIVILEGED_SOURCES = new Set(['ops', 'telematics']);

const params = fusionParams();

export type FusionEvent = Record<string, unknown>;

export interface FusionHandlerResult {
  kind: 'report' | 'tick' | 'ignored';
  outcome?: ReportOutcome | 'INVALID' | 'RATE_LIMITED' | 'MISMATCH' | 'UNKNOWN_CORRIDOR' | 'PRIVILEGED';
  hazardId?: string | null;
  published?: number;
  opened?: number;
}

export async function handler(event: FusionEvent, context?: Context): Promise<FusionHandlerResult> {
  if (context) logger.addContext(context);
  try {
    if (event.kind === 'tick') return await onTick();
    return await onReport(event);
  } finally {
    logger.resetKeys();
  }
}

/** Short, non-reversible client id for logs and audit rows (privacy, plan §10). */
export function clientHash(clientId: string): string {
  return createHash('sha256').update(clientId).digest('hex').slice(0, 16);
}

function newHazardId(): string {
  return `hz_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
}

async function onReport(event: FusionEvent): Promise<FusionHandlerResult> {
  const tables = { hazards: requireEnv('HAZARDS_TABLE'), reports: requireEnv('REPORTS_TABLE'), rateLimit: requireEnv('RATE_LIMIT_TABLE') };
  const env = RuleEnvelope.safeParse(event);
  if (!env.success) {
    logger.warn('event without rule envelope ignored');
    return { kind: 'ignored', outcome: 'INVALID' };
  }
  const { kkTopic, kkRxMs } = env.data;
  const clientId = env.data.kkClientId ?? 'n/a';
  const client = clientHash(clientId);
  const topic = parseTopic(kkTopic);
  if (!topic || topic.kind !== 'rep' || !topic.corridor || !topic.cw) {
    logger.warn('not a report topic', { topic: kkTopic, client });
    return { kind: 'ignored', outcome: 'INVALID' };
  }
  if (isIgnoredCorridor(topic.corridor)) return { kind: 'ignored', outcome: 'IGNORED_CORRIDOR' };

  const parsed = HazardReport.safeParse(stripEnvelope(event));
  if (!parsed.success) {
    logger.warn('invalid report', { topic: kkTopic, client, issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) });
    return { kind: 'ignored', outcome: 'INVALID' };
  }
  const report = parsed.data;
  if (report.corridor !== topic.corridor || report.cw !== topic.cw || report.band !== topic.band) {
    logger.warn('report does not match its topic', { topic: kkTopic, client, eventId: report.eventId });
    return { kind: 'ignored', outcome: 'MISMATCH' };
  }
  const corridor = corridorById(report.corridor);
  if (!corridor || !corridor.carriageways.some((c) => c.id === report.cw)) {
    logger.warn('report for an unknown corridor or carriageway', { topic: kkTopic, client });
    return { kind: 'ignored', outcome: 'UNKNOWN_CORRIDOR' };
  }
  if (PRIVILEGED_SOURCES.has(report.src) || report.kind === 'OPS') {
    logger.warn('privileged report over MQTT rejected', { topic: kkTopic, client, src: report.src, kind: report.kind });
    return { kind: 'ignored', outcome: 'PRIVILEGED' };
  }

  if (!(await allowedByRateLimit(tables.rateLimit, clientId, client))) return { kind: 'report', outcome: 'RATE_LIMITED' };

  const result = await mutateFusion(tables.hazards, report.corridor, report.cw, (state, nowMs) => {
    const r = applyReport(state, report, nowMs, params, newHazardId);
    return { state: r.state, extra: { outcome: r.outcome, hazardId: r.hazardId } };
  });

  const [published] = await Promise.all([
    publishBands(tables.hazards, report.corridor, report.cw, result.scheduled),
    emitIncidents(result.opened),
    auditReport(tables.reports, report, result.extra.outcome, result.extra.hazardId, kkRxMs, client),
  ]);

  const nowMs = Date.now();
  logger.info('report fused', {
    eventId: report.eventId,
    kind: report.kind,
    corridor: report.corridor,
    cw: report.cw,
    band: report.band,
    outcome: result.extra.outcome,
    hazardId: result.extra.hazardId,
    attempts: result.attempts,
    published,
    opened: result.opened.length,
    serverMs: nowMs - kkRxMs,
    detectToDoneMs: nowMs - report.tDetectMs,
    client,
  });
  return { kind: 'report', outcome: result.extra.outcome, hazardId: result.extra.hazardId, published, opened: result.opened.length };
}

async function onTick(): Promise<FusionHandlerResult> {
  const hazardsTable = requireEnv('HAZARDS_TABLE');
  let published = 0;
  let opened = 0;
  const outcomes = await Promise.allSettled(
    carriagewayPairs().map(async ({ corridor, cw }) => {
      const r = await mutateFusion(hazardsTable, corridor, cw, (state) => ({ state, extra: null }), { refreshAfterMs: TICK_REFRESH_AFTER_MS });
      const [n] = await Promise.all([publishBands(hazardsTable, corridor, cw, r.scheduled), emitIncidents(r.opened)]);
      published += n;
      opened += r.opened.length;
      return { corridor, cw, hazards: Object.keys(r.state.hazards).length, written: r.written };
    }),
  );
  const failed = outcomes.filter((o) => o.status === 'rejected');
  for (const f of failed) logger.error('tick failed for a carriageway', { error: String((f as PromiseRejectedResult).reason) });
  logger.info('tick done', {
    carriageways: outcomes.length,
    failed: failed.length,
    published,
    opened,
    live: outcomes.flatMap((o) => (o.status === 'fulfilled' && o.value.hazards > 0 ? [o.value] : [])),
  });
  return { kind: 'tick', published, opened };
}

/** Per-client counter per minute (RateLimit table, TTL). Fails open: availability beats strictness. */
async function allowedByRateLimit(table: string, clientId: string, client: string): Promise<boolean> {
  const nowMs = Date.now();
  try {
    const res = await ddb.send(
      new UpdateCommand({
        TableName: table,
        Key: { pk: rateLimitKey(clientId, nowMs) },
        UpdateExpression: 'ADD #c :one SET expiresAt = if_not_exists(expiresAt, :ttl)',
        ExpressionAttributeNames: { '#c': 'count' },
        ExpressionAttributeValues: { ':one': 1, ':ttl': rateLimitTtlEpochS(nowMs) },
        ReturnValues: 'UPDATED_NEW',
      }),
    );
    const count = Number(res.Attributes?.count ?? 0);
    if (count > params.maxReportsPerMinute) {
      logger.warn('client over report rate limit', { client, count, limit: params.maxReportsPerMinute });
      return false;
    }
    return true;
  } catch (err) {
    logger.error('rate limit check failed; allowing the report', { client, error: err instanceof Error ? err.message : String(err) });
    return true;
  }
}

/** Audit row per report (plan §7 Reports, TTL 24 h). The first write wins; failures are logged only. */
async function auditReport(
  table: string,
  report: HazardReport,
  outcome: ReportOutcome,
  hazardId: string | null,
  rxMs: number,
  client: string,
): Promise<void> {
  try {
    await ddb.send(
      new PutCommand({
        TableName: table,
        Item: { pk: report.eventId, report, outcome, hazardId, rxMs, client, expiresAt: expiresAt(rxMs, TTL_S.reports) },
        ConditionExpression: 'attribute_not_exists(pk)',
      }),
    );
  } catch (err) {
    if ((err as { name?: string }).name === 'ConditionalCheckFailedException') return;
    logger.warn('report audit write failed', { eventId: report.eventId, error: err instanceof Error ? err.message : String(err) });
  }
}
