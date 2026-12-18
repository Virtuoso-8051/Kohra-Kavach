/**
 * Shared start sequence of POST /v1/montecarlo and POST /v1/scenarios:
 *   per-kind lock (one active run of each kind) -> Runs row RUNNING -> StartExecution (name = runId).
 * If the execution cannot be started, the row is marked FAILED and the lock released, so a failed
 * start never blocks the next attempt.
 */
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { RunStatus } from '@kk/core/protocol';
import type { HttpResult } from './http.js';
import { apiError, json } from './http.js';
import { logger } from './log.js';
import { acquireRunLock, markRunFailed, newRunId, putRunStarted, releaseRunLock, toRunStatus } from './runs.js';
import type { RunKindValue } from './runs.js';
import { tracer } from './trace.js';

let sfnClient: SFNClient | undefined;
export function sfn(): SFNClient {
  sfnClient ??= tracer.captureAWSv3Client(new SFNClient({}));
  return sfnClient;
}

export interface StartRunInput {
  kind: RunKindValue;
  table: string;
  stateMachineArn: string;
  request: unknown;
  /** Lock hold time (longer than the state machine timeout). */
  lockMs: number;
  requestId: string;
  /** Extra attributes stored on the Runs row. */
  extra?: Record<string, unknown>;
}

export async function startRun(input: StartRunInput): Promise<HttpResult> {
  const nowMs = Date.now();
  const runId = newRunId(input.kind, nowMs);
  const holder = await acquireRunLock(input.table, input.kind, runId, nowMs, input.lockMs);
  if (holder !== null) {
    return apiError(409, 'run_in_progress', `Another ${input.kind} run is active (${holder}). Poll GET /v1/runs/${holder} and retry when it has finished.`, input.requestId);
  }

  await putRunStarted(input.table, { pk: runId, kind: input.kind, startedMs: nowMs, request: input.request, ...input.extra });
  try {
    const res = await sfn().send(
      new StartExecutionCommand({ stateMachineArn: input.stateMachineArn, name: runId, input: JSON.stringify({ runId, request: input.request }) }),
    );
    logger.info('run started', { runId, kind: input.kind, executionArn: res.executionArn });
  } catch (err) {
    const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    logger.error('could not start the workflow', { runId, kind: input.kind, error: message });
    await markRunFailed(input.table, runId, 'The workflow could not be started.').catch(() => undefined);
    await releaseRunLock(input.table, input.kind, runId);
    return apiError(503, 'workflow_unavailable', 'The workflow could not be started. Please retry in a minute.', input.requestId);
  }

  const status: RunStatus = toRunStatus({ pk: runId, kind: input.kind, status: 'RUNNING', startedMs: nowMs, progress: 0 });
  return json(202, RunStatus.parse(status));
}
