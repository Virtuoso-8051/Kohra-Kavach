/**
 * Scenario step "Collect metrics + Report" (plan §8.2): checks end to end that the Ghost Fleet's
 * reports went through the real backend (fusion audit rows in the Reports table for a sample of
 * the published event ids, with their fusion outcomes), writes s3://assets/results/{runId}.json,
 * marks the run SUCCEEDED with a short summary and releases the scenario lock.
 */
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { BatchGetCommand } from '@aws-sdk/lib-dynamodb';
import type { BatchGetCommandOutput } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import { ScenarioRequest } from '@kk/core/protocol';
import type { Context } from 'aws-lambda';
import { ddb } from '../lib/aws.js';
import { requireEnv } from '../lib/env.js';
import { logger } from '../lib/log.js';
import { RunId, markRunSucceeded, releaseRunLock, resultKeyOf } from '../lib/runs.js';
import { s3 } from '../lib/s3.js';

export const ReportInput = z.object({
  runId: RunId,
  request: ScenarioRequest,
  fleet: z.looseObject({
    vehicles: z.number().int(),
    simulatedS: z.number().int(),
    telemetryMessages: z.number().int(),
    reportsPublished: z.number().int(),
    publishFailures: z.number().int(),
    metrics: z.record(z.string(), z.unknown()),
    eventIds: z.array(z.uuid()).max(100),
  }),
});

/** Fusion outcome per sampled event id; "missing" = no audit row (not yet fused, rejected or lost). */
export async function fusedOutcomes(table: string, eventIds: readonly string[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const found = new Set<string>();
  for (let k = 0; k < eventIds.length; k += 100) {
    let keys: Array<Record<string, unknown>> | undefined = eventIds.slice(k, k + 100).map((pk) => ({ pk }));
    for (let attempt = 0; keys && keys.length > 0 && attempt < 3; attempt++) {
      const res: BatchGetCommandOutput = await ddb.send(new BatchGetCommand({ RequestItems: { [table]: { Keys: keys, ProjectionExpression: 'pk, outcome' } } }));
      for (const item of res.Responses?.[table] ?? []) {
        found.add(String(item.pk));
        const outcome = typeof item.outcome === 'string' ? item.outcome : 'UNKNOWN';
        counts[outcome] = (counts[outcome] ?? 0) + 1;
      }
      keys = res.UnprocessedKeys?.[table]?.Keys;
    }
  }
  const missing = eventIds.length - found.size;
  if (missing > 0) counts.missing = missing;
  return counts;
}

export async function handler(event: unknown, context?: Context): Promise<{ resultKey: string }> {
  if (context) logger.addContext(context);
  const bucket = requireEnv('ASSETS_BUCKET');
  const runsTable = requireEnv('RUNS_TABLE');
  const reportsTable = requireEnv('REPORTS_TABLE');
  const input = ReportInput.parse(event);

  let outcomes: Record<string, number> = {};
  try {
    outcomes = await fusedOutcomes(reportsTable, input.fleet.eventIds);
  } catch (err) {
    logger.warn('could not read fusion audit rows', { runId: input.runId, error: err instanceof Error ? err.message : String(err) });
  }
  const { eventIds, ...fleet } = input.fleet;
  const doc = {
    runId: input.runId,
    kind: 'SCENARIO' as const,
    generatedMs: Date.now(),
    request: input.request,
    fleet,
    fusion: { sampledReports: eventIds.length, outcomes },
  };
  const resultKey = resultKeyOf(input.runId);
  await s3().send(new PutObjectCommand({ Bucket: bucket, Key: resultKey, Body: JSON.stringify(doc), ContentType: 'application/json' }));
  const summary = {
    vehicles: fleet.vehicles,
    simulatedS: fleet.simulatedS,
    telemetryMessages: fleet.telemetryMessages,
    reportsPublished: fleet.reportsPublished,
    publishFailures: fleet.publishFailures,
    reportsFused: eventIds.length - (outcomes.missing ?? 0),
    reportsSampled: eventIds.length,
    stoppedByUser: (fleet as Record<string, unknown>).stoppedByUser === true,
  };
  await markRunSucceeded(runsTable, input.runId, resultKey, summary);
  await releaseRunLock(runsTable, 'SCENARIO', input.runId);
  logger.info('scenario report written', { runId: input.runId, ...summary, outcomes });
  return { resultKey };
}
