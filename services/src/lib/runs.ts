/**
 * Runs table (plan §7: pk = runId, TTL 7 days): status rows of Monte Carlo and Ghost Fleet runs,
 * plus one "active run" lock row per kind so only one run of each kind costs compute at a time.
 *
 *   pk = runId            RunRow (kind, status, startedMs, finishedMs | finishedAt, resultKey, ...)
 *   pk = active#{KIND}    lock: { runId, untilMs }; free when absent or untilMs has passed
 *
 * Writers: the start routes (row + lock), the final workflow Lambdas (success + lock release) and
 * the state machines' own DynamoDB tasks on failure (they can only write ISO time strings, so a row
 * may carry `finishedAt` instead of `finishedMs`; toRunStatus accepts both).
 */
import { randomBytes } from 'node:crypto';
import { DeleteCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import { RunKind, RunStatus, RunStatusValue } from '@kk/core/protocol';
import { ddb } from './aws.js';
import { TTL_S, expiresAt } from './keys.js';
import { logger } from './log.js';

export type RunKindValue = z.infer<typeof RunKind>;

/** S3 key of a finished run's JSON result in the assets bucket (served by GET /v1/runs/{id}/result). */
export const resultKeyOf = (runId: string): string => `results/${runId}.json`;

/** Public path of a run's result (relative to the API base URL). */
export const resultPathOf = (runId: string): string => `/v1/runs/${runId}/result`;

export const lockKeyOf = (kind: RunKindValue): string => `active#${kind}`;

/** Run id: kind prefix, UTC minute, random suffix. Also the Step Functions execution name. */
export function newRunId(kind: RunKindValue, nowMs: number = Date.now()): string {
  const stamp = new Date(nowMs).toISOString().slice(0, 16).replace(/[-:T]/g, '');
  return `${kind === 'MONTE_CARLO' ? 'mc' : 'sc'}-${stamp}-${randomBytes(4).toString('hex')}`;
}

export const RunId = RunStatus.shape.runId;

export const RunRow = z.looseObject({
  pk: RunId,
  kind: RunKind,
  status: RunStatusValue,
  startedMs: z.number().int(),
  finishedMs: z.number().int().optional(),
  /** ISO time written by a state machine's failure branch. */
  finishedAt: z.string().optional(),
  progress: z.number().min(0).max(1).optional(),
  resultKey: z.string().optional(),
  error: z.string().optional(),
  executionArn: z.string().optional(),
  /** Planned length of a scenario (progress estimate). */
  expectedDurationMs: z.number().int().positive().optional(),
  totalRuns: z.number().int().optional(),
});
export type RunRow = z.infer<typeof RunRow>;

/** Public RunStatus of a row; `progress` overrides the stored value (live Map Run counters). */
export function toRunStatus(row: RunRow, progress?: number): RunStatus {
  const finishedMs = row.finishedMs ?? (row.finishedAt ? Date.parse(row.finishedAt) : undefined);
  const p = row.status === 'SUCCEEDED' ? 1 : (progress ?? row.progress);
  return RunStatus.parse({
    runId: row.pk,
    kind: row.kind,
    status: row.status,
    startedMs: row.startedMs,
    ...(finishedMs !== undefined && Number.isFinite(finishedMs) ? { finishedMs } : {}),
    ...(p !== undefined ? { progress: Math.min(1, Math.max(0, p)) } : {}),
    ...(row.status === 'SUCCEEDED' && row.resultKey ? { resultUrl: resultPathOf(row.pk) } : {}),
    ...(row.error ? { error: row.error.slice(0, 1024) } : {}),
  });
}

/**
 * Take the per-kind lock for `holdMs`. Returns null on success, or the run id holding it.
 * A lock whose time has passed (crashed run, missed release) is taken over.
 */
export async function acquireRunLock(table: string, kind: RunKindValue, runId: string, nowMs: number, holdMs: number): Promise<string | null> {
  try {
    await ddb.send(
      new PutCommand({
        TableName: table,
        Item: { pk: lockKeyOf(kind), runId, untilMs: nowMs + holdMs, expiresAt: expiresAt(nowMs + holdMs, 3600) },
        ConditionExpression: 'attribute_not_exists(pk) OR untilMs < :now',
        ExpressionAttributeValues: { ':now': nowMs },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return null;
  } catch (err) {
    if ((err as { name?: string }).name === 'ConditionalCheckFailedException') {
      const holder = (err as { Item?: Record<string, unknown> }).Item?.runId;
      return typeof holder === 'string' ? holder : 'unknown';
    }
    throw err;
  }
}

/** Release the lock if this run still holds it. Never throws (the lock also times out). */
export async function releaseRunLock(table: string, kind: RunKindValue, runId: string): Promise<void> {
  try {
    await ddb.send(
      new DeleteCommand({
        TableName: table,
        Key: { pk: lockKeyOf(kind) },
        ConditionExpression: 'runId = :id',
        ExpressionAttributeValues: { ':id': runId },
      }),
    );
  } catch (err) {
    if ((err as { name?: string }).name === 'ConditionalCheckFailedException') return;
    logger.warn('run lock release failed', { runId, kind, error: err instanceof Error ? err.message : String(err) });
  }
}

export interface NewRunRow extends Record<string, unknown> {
  pk: string;
  kind: RunKindValue;
  startedMs: number;
}

export async function putRunStarted(table: string, row: NewRunRow): Promise<void> {
  await ddb.send(
    new PutCommand({
      TableName: table,
      Item: { ...row, status: 'RUNNING', progress: 0, expiresAt: expiresAt(row.startedMs, TTL_S.runs) },
      ConditionExpression: 'attribute_not_exists(pk)',
    }),
  );
}

export async function markRunSucceeded(table: string, runId: string, resultKey: string, summary: Record<string, unknown>, nowMs: number = Date.now()): Promise<void> {
  await ddb.send(
    new UpdateCommand({
      TableName: table,
      Key: { pk: runId },
      UpdateExpression: 'SET #s = :s, finishedMs = :f, progress = :one, resultKey = :k, summary = :sum',
      ConditionExpression: 'attribute_exists(pk)',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':s': 'SUCCEEDED', ':f': nowMs, ':one': 1, ':k': resultKey, ':sum': summary },
    }),
  );
}

export async function markRunFailed(table: string, runId: string, error: string, nowMs: number = Date.now()): Promise<void> {
  await ddb.send(
    new UpdateCommand({
      TableName: table,
      Key: { pk: runId },
      UpdateExpression: 'SET #s = :s, finishedMs = :f, #e = :e',
      ExpressionAttributeNames: { '#s': 'status', '#e': 'error' },
      ExpressionAttributeValues: { ':s': 'FAILED', ':f': nowMs, ':e': error.slice(0, 1024) },
    }),
  );
}
