/**
 * Monte Carlo step 2: one Distributed Map child = one ItemBatcher batch (about 100 runs). Pure
 * compute (no AWS calls): runs each item with core/sim runBatch and returns the per-run summaries,
 * which the Map's ResultWriter stores in S3. Deterministic per item, so a retried batch gives the
 * same numbers.
 */
import { z } from 'zod';
import { MonteCarloItem, runBatch } from '@kk/core/sim';
import type { MonteCarloRunResult } from '@kk/core/sim';
import type { Context } from 'aws-lambda';
import { logger } from '../lib/log.js';

export const SimBatchInput = z.looseObject({ Items: z.array(MonteCarloItem).min(1).max(1000) });

export async function handler(event: unknown, context?: Context): Promise<MonteCarloRunResult[]> {
  if (context) logger.addContext(context);
  const { Items } = SimBatchInput.parse(event);
  const t0 = performance.now();
  const results = runBatch(Items);
  const ms = performance.now() - t0;
  logger.info('sim batch done', {
    runs: Items.length,
    first: Items[0]!.id,
    msTotal: Math.round(ms),
    msPerRun: Math.round(ms / Items.length),
    collisions: results.reduce((s, r) => s + r.summary.collisions, 0),
  });
  return results;
}
