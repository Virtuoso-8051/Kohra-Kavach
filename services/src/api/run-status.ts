/**
 * GET /v1/runs/{runId} (plan §9): RunStatus of a Monte Carlo or Ghost Fleet run.
 * While a run is RUNNING the Runs row is cross-checked with Step Functions:
 *   - an execution that failed, timed out or was aborted outside the workflow's own catch is
 *     reported as FAILED;
 *   - Monte Carlo progress comes from the Distributed Map Run counters (items succeeded / total);
 *   - Ghost Fleet progress is the elapsed share of the planned duration.
 * Step Functions errors never fail the request: the row is returned as stored.
 */
import { DescribeExecutionCommand, DescribeMapRunCommand, ListMapRunsCommand } from '@aws-sdk/client-sfn';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { RunStatus } from '@kk/core/protocol';
import { ddb } from '../lib/aws.js';
import { requireEnv } from '../lib/env.js';
import { NO_STORE, apiError, ok, withRequest } from '../lib/http.js';
import { logger } from '../lib/log.js';
import { RunId, RunRow, toRunStatus } from '../lib/runs.js';
import { sfn } from '../lib/start-run.js';

/** Share of a Monte Carlo before the map starts (item list) and after it (aggregation). */
const MC_PREPARE_SHARE = 0.05;
const MC_MAP_SHARE = 0.9;

/** arn:...:stateMachine:Name -> arn:...:execution:Name:runId */
export function executionArnOf(stateMachineArn: string, runId: string): string {
  return `${stateMachineArn.replace(':stateMachine:', ':execution:')}:${runId}`;
}

export const handler = withRequest('run-status', async (event, context) => {
  const table = requireEnv('RUNS_TABLE');
  const id = RunId.safeParse(event.pathParameters?.runId);
  if (!id.success) return apiError(400, 'invalid_run_id', 'runId must be 6-80 characters: letters, digits, _ or -.', context.awsRequestId);

  const res = await ddb.send(new GetCommand({ TableName: table, Key: { pk: id.data } }));
  const row = RunRow.safeParse(res.Item);
  if (!res.Item || !row.success) return apiError(404, 'run_not_found', `No run ${id.data}.`, context.awsRequestId);
  if (row.data.status !== 'RUNNING') return ok(RunStatus, toRunStatus(row.data), NO_STORE);

  const smArn = requireEnv(row.data.kind === 'MONTE_CARLO' ? 'MONTE_CARLO_STATE_MACHINE_ARN' : 'SCENARIO_STATE_MACHINE_ARN');
  const executionArn = executionArnOf(smArn, row.data.pk);
  try {
    const exec = await sfn().send(new DescribeExecutionCommand({ executionArn }));
    if (exec.status === 'FAILED' || exec.status === 'TIMED_OUT' || exec.status === 'ABORTED') {
      return ok(
        RunStatus,
        toRunStatus({ ...row.data, status: 'FAILED', finishedMs: exec.stopDate?.getTime() ?? Date.now(), error: row.data.error ?? `Workflow ${exec.status.toLowerCase()}.` }),
        NO_STORE,
      );
    }
    if (exec.status === 'SUCCEEDED') return ok(RunStatus, toRunStatus(row.data, 0.99), NO_STORE);
  } catch (err) {
    logger.warn('describe execution failed; returning the stored row', { runId: row.data.pk, error: err instanceof Error ? err.name : String(err) });
    return ok(RunStatus, toRunStatus(row.data), NO_STORE);
  }

  return ok(RunStatus, toRunStatus(row.data, await liveProgress(row.data, executionArn)), NO_STORE);
});

async function liveProgress(row: RunRow, executionArn: string): Promise<number | undefined> {
  if (row.kind === 'SCENARIO') {
    if (!row.expectedDurationMs) return row.progress;
    return Math.min(0.99, Math.max(0, (Date.now() - row.startedMs) / row.expectedDurationMs));
  }
  try {
    const list = await sfn().send(new ListMapRunsCommand({ executionArn, maxResults: 1 }));
    const mapRunArn = list.mapRuns?.[0]?.mapRunArn;
    if (!mapRunArn) return row.progress ?? 0;
    const map = await sfn().send(new DescribeMapRunCommand({ mapRunArn }));
    const total = map.itemCounts?.total ?? 0;
    const done = map.itemCounts?.succeeded ?? 0;
    if (total <= 0) return MC_PREPARE_SHARE;
    return Math.min(0.99, MC_PREPARE_SHARE + MC_MAP_SHARE * (done / total));
  } catch (err) {
    logger.warn('map run counters unavailable', { runId: row.pk, error: err instanceof Error ? err.name : String(err) });
    return row.progress;
  }
}
