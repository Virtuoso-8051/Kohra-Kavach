/**
 * Monte Carlo step 3 (plan §6.7, §8.3): read the Distributed Map ResultWriter output (manifest +
 * result files), aggregate per configuration with core/sim `aggregate` (means, bootstrap 95% CIs,
 * paired differences against adoption 0 with common random numbers), write
 * s3://assets/results/{runId}.json, mark the run SUCCEEDED and release the Monte Carlo lock.
 *
 * The result-file parser accepts every ResultWriter format (JSON or JSONL; NONE, COMPACT or
 * FLATTEN transformation), so a writer configuration change can't silently drop results.
 */
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { MonteCarloRequest } from '@kk/core/protocol';
import { MonteCarloAggregate, MonteCarloRunResult, aggregate } from '@kk/core/sim';
import type { Context } from 'aws-lambda';
import { requireEnv } from '../lib/env.js';
import { logger } from '../lib/log.js';
import { RunId, markRunSucceeded, releaseRunLock, resultKeyOf } from '../lib/runs.js';
import { s3 } from '../lib/s3.js';

export const AggregateInput = z.object({
  runId: RunId,
  request: MonteCarloRequest,
  totalRuns: z.number().int().min(1),
  resultWriterDetails: z.object({ Bucket: z.string().min(3), Key: z.string().min(1) }),
});

const ResultFileRef = z.object({ Key: z.string().min(1), Size: z.number().optional() });
export const MapRunManifest = z.looseObject({
  DestinationBucket: z.string().optional(),
  MapRunArn: z.string().optional(),
  ResultFiles: z.looseObject({
    SUCCEEDED: z.array(ResultFileRef).default([]),
    FAILED: z.array(ResultFileRef).default([]),
    PENDING: z.array(ResultFileRef).default([]),
  }),
});

/** The public result document (GET /v1/runs/{id}/result). Proposed for packages/core/protocol. */
export const MonteCarloResultDocument = z.object({
  runId: RunId,
  kind: z.literal('MONTE_CARLO'),
  generatedMs: z.number().int(),
  request: MonteCarloRequest,
  totalRuns: z.number().int(),
  completedRuns: z.number().int(),
  aggregate: MonteCarloAggregate,
});
export type MonteCarloResultDocument = z.infer<typeof MonteCarloResultDocument>;

/** Every MonteCarloRunResult inside one ResultWriter file, whatever its format. */
export function parseResultFile(text: string): { results: MonteCarloRunResult[]; rejected: number } {
  const trimmed = text.trim();
  if (trimmed === '') return { results: [], rejected: 0 };
  const roots: unknown[] = trimmed.startsWith('[') ? [JSON.parse(trimmed) as unknown] : trimmed.split(/\r?\n/).filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as unknown);
  const results: MonteCarloRunResult[] = [];
  let rejected = 0;
  const visit = (x: unknown): void => {
    if (Array.isArray(x)) {
      for (const y of x) visit(y);
      return;
    }
    if (x !== null && typeof x === 'object' && typeof (x as { Output?: unknown }).Output === 'string') {
      visit(JSON.parse((x as { Output: string }).Output) as unknown);
      return;
    }
    const r = MonteCarloRunResult.safeParse(x);
    if (r.success) results.push(r.data);
    else rejected++;
  };
  for (const root of roots) visit(root);
  return { results, rejected };
}

async function readText(bucket: string, key: string): Promise<string> {
  const obj = await s3().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return (await obj.Body?.transformToString('utf8')) ?? '';
}

export interface AggregateOutput {
  resultKey: string;
  totalRuns: number;
  completedRuns: number;
  configs: number;
}

export async function handler(event: unknown, context?: Context): Promise<AggregateOutput> {
  if (context) logger.addContext(context);
  const bucket = requireEnv('ASSETS_BUCKET');
  const table = requireEnv('RUNS_TABLE');
  const input = AggregateInput.parse(event);
  const { Bucket: mapBucket, Key: manifestKey } = input.resultWriterDetails;
  if (mapBucket !== bucket) throw new Error('map results are not in the assets bucket');

  const manifest = MapRunManifest.parse(JSON.parse(await readText(bucket, manifestKey)));
  const byId = new Map<string, MonteCarloRunResult>();
  let rejected = 0;
  for (const file of manifest.ResultFiles.SUCCEEDED) {
    const parsed = parseResultFile(await readText(bucket, file.Key));
    rejected += parsed.rejected;
    for (const r of parsed.results) byId.set(r.id, r);
  }
  const results = [...byId.values()];
  if (results.length === 0) throw new Error('no simulation results to aggregate');

  const agg = aggregate(results);
  const doc: MonteCarloResultDocument = {
    runId: input.runId,
    kind: 'MONTE_CARLO',
    generatedMs: Date.now(),
    request: input.request,
    totalRuns: input.totalRuns,
    completedRuns: results.length,
    aggregate: agg,
  };
  const resultKey = resultKeyOf(input.runId);
  await s3().send(
    new PutObjectCommand({ Bucket: bucket, Key: resultKey, Body: JSON.stringify(MonteCarloResultDocument.parse(doc)), ContentType: 'application/json' }),
  );
  const summary = { totalRuns: input.totalRuns, completedRuns: results.length, configs: agg.configs.length, failedBatchFiles: manifest.ResultFiles.FAILED.length };
  await markRunSucceeded(table, input.runId, resultKey, summary);
  await releaseRunLock(table, 'MONTE_CARLO', input.runId);
  logger.info('monte carlo aggregated', { runId: input.runId, ...summary, rejected, resultKey });
  return { resultKey, totalRuns: input.totalRuns, completedRuns: results.length, configs: agg.configs.length };
}
