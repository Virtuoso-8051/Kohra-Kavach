/**
 * POST /v1/runs/{runId}/stop: stop a running Ghost Fleet early (same optional demo key as the start
 * route). Sets `stopRequested` on the Runs row (conditional: a RUNNING scenario run). The fleet
 * Lambda polls the flag every couple of simulated seconds, stops publishing and returns; the
 * Scenario state machine then writes the report and marks the run SUCCEEDED as usual, so a stopped
 * run releases its lock and leaves a result like any other.
 *
 * Why not Step Functions StopExecution: aborting the execution does not stop a Lambda invocation
 * that is already running, so the fleet would keep publishing for up to 15 minutes.
 *
 *   202 RunStatus (still RUNNING; poll GET /v1/runs/{runId} until it is not)
 *   404 unknown run, 409 run already finished, 400 not a scenario run.
 */
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { RunStatus } from '@kk/core/protocol';
import { ddb } from '../lib/aws.js';
import { requireEnv } from '../lib/env.js';
import { apiError, json, withRequest } from '../lib/http.js';
import { logger } from '../lib/log.js';
import { RunId, RunRow, toRunStatus } from '../lib/runs.js';
import { demoKeyAccepted } from '../lib/workflows.js';

export const handler = withRequest('run-stop', async (event, context) => {
  const table = requireEnv('RUNS_TABLE');
  if (!demoKeyAccepted(event, process.env.DEMO_KEY_SHA256)) {
    return apiError(401, 'demo_key_required', 'A valid x-kk-demo-key header is required.', context.awsRequestId);
  }
  const id = RunId.safeParse(event.pathParameters?.runId);
  if (!id.success) return apiError(400, 'invalid_run_id', 'runId must be 6-80 characters: letters, digits, _ or -.', context.awsRequestId);

  const nowMs = Date.now();
  try {
    const res = await ddb.send(
      new UpdateCommand({
        TableName: table,
        Key: { pk: id.data },
        UpdateExpression: 'SET stopRequested = :t, stopRequestedMs = :now',
        ConditionExpression: 'attribute_exists(pk) AND #s = :running AND #k = :scenario',
        ExpressionAttributeNames: { '#s': 'status', '#k': 'kind' },
        ExpressionAttributeValues: { ':t': true, ':now': nowMs, ':running': 'RUNNING', ':scenario': 'SCENARIO' },
        ReturnValues: 'ALL_NEW',
      }),
    );
    const row = RunRow.parse(res.Attributes);
    logger.info('ghost fleet stop requested', { runId: id.data });
    return json(202, RunStatus.parse(toRunStatus(row)));
  } catch (err) {
    if ((err as { name?: string }).name !== 'ConditionalCheckFailedException') throw err;
  }
  const current = await ddb.send(new GetCommand({ TableName: table, Key: { pk: id.data } }));
  const row = RunRow.safeParse(current.Item);
  if (!current.Item || !row.success) return apiError(404, 'run_not_found', `No run ${id.data}.`, context.awsRequestId);
  if (row.data.kind !== 'SCENARIO') return apiError(400, 'not_a_scenario', 'Only Ghost Fleet runs can be stopped.', context.awsRequestId);
  return apiError(409, 'run_finished', `Run ${id.data} is ${row.data.status} and can no longer be stopped.`, context.awsRequestId);
});
