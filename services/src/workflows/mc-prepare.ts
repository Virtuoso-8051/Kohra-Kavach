/**
 * Monte Carlo step 1 (plan §8.3): expand the request into run items (configuration × seed, common
 * random numbers across adoption) and write them as one JSON array to
 * s3://assets/montecarlo/{runId}/items.json, the Distributed Map's ItemReader source.
 */
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { expandGrid } from '@kk/core/sim';
import type { Context } from 'aws-lambda';
import { requireEnv } from '../lib/env.js';
import { logger } from '../lib/log.js';
import { s3 } from '../lib/s3.js';
import { MAX_TOTAL_RUNS, McExecutionInput } from '../lib/workflows.js';

export const itemsKeyOf = (runId: string): string => `montecarlo/${runId}/items.json`;

export interface PrepareOutput {
  bucket: string;
  key: string;
  totalRuns: number;
  configs: number;
}

export async function handler(event: unknown, context?: Context): Promise<PrepareOutput> {
  if (context) logger.addContext(context);
  const bucket = requireEnv('ASSETS_BUCKET');
  const input = McExecutionInput.parse(event);
  const items = expandGrid(input.request);
  if (items.length === 0 || items.length > MAX_TOTAL_RUNS) throw new Error(`run count ${items.length} outside 1..${MAX_TOTAL_RUNS}`);
  const key = itemsKeyOf(input.runId);
  await s3().send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: JSON.stringify(items), ContentType: 'application/json' }));
  const configs = new Set(items.map((i) => i.configKey)).size;
  logger.info('monte carlo items written', { runId: input.runId, runs: items.length, configs, key });
  return { bucket, key, totalRuns: items.length, configs };
}
