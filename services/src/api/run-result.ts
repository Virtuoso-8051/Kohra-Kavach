/**
 * GET /v1/runs/{runId}/result: the JSON result of a finished run, read from the private assets
 * bucket (results/{runId}.json). This route is the only public way to read results: the bucket
 * itself blocks all public access. Results never change, so they may be cached for 5 minutes.
 */
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from '../lib/aws.js';
import { requireEnv } from '../lib/env.js';
import { apiError, withRequest } from '../lib/http.js';
import { logger } from '../lib/log.js';
import { RunId, RunRow } from '../lib/runs.js';
import { s3 } from '../lib/s3.js';

/** API Gateway + Lambda responses are capped at 6 MB; keep a margin for headers. */
export const MAX_RESULT_BYTES = 5_500_000;

export const handler = withRequest('run-result', async (event, context) => {
  const table = requireEnv('RUNS_TABLE');
  const bucket = requireEnv('ASSETS_BUCKET');
  const id = RunId.safeParse(event.pathParameters?.runId);
  if (!id.success) return apiError(400, 'invalid_run_id', 'runId must be 6-80 characters: letters, digits, _ or -.', context.awsRequestId);

  const res = await ddb.send(new GetCommand({ TableName: table, Key: { pk: id.data } }));
  const row = RunRow.safeParse(res.Item);
  if (!res.Item || !row.success) return apiError(404, 'run_not_found', `No run ${id.data}.`, context.awsRequestId);
  if (row.data.status !== 'SUCCEEDED' || !row.data.resultKey) {
    return apiError(409, 'result_not_ready', `Run ${id.data} is ${row.data.status}; the result exists only after it succeeded.`, context.awsRequestId);
  }

  const obj = await s3().send(new GetObjectCommand({ Bucket: bucket, Key: row.data.resultKey }));
  if ((obj.ContentLength ?? 0) > MAX_RESULT_BYTES) {
    logger.error('result too large for an API response', { runId: id.data, bytes: obj.ContentLength });
    return apiError(502, 'result_too_large', 'The result is too large to serve through the API.', context.awsRequestId);
  }
  const body = (await obj.Body?.transformToString('utf8')) ?? '';
  return {
    statusCode: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff' },
    body,
  };
});
