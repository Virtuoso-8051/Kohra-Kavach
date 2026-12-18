/**
 * POST /v1/montecarlo (plan §8.3, §9): validate a MonteCarloRequest (an empty body or
 * {"preset":"demo"} runs the 16,800-run demo grid), refuse sweeps above MAX_TOTAL_RUNS, then start
 * the Monte Carlo state machine. 202 with the RunStatus; poll GET /v1/runs/{runId}.
 * Costs compute, so the route is throttled at the stage and only one Monte Carlo runs at a time.
 */
import { MonteCarloRequest } from '@kk/core/protocol';
import { requireEnv } from '../lib/env.js';
import { apiError, issuesText, readJsonBody, withRequest } from '../lib/http.js';
import { startRun } from '../lib/start-run.js';
import { DEMO_MONTE_CARLO, MAX_TOTAL_RUNS, MONTE_CARLO_LOCK_MS, demoKeyAccepted, plannedRuns } from '../lib/workflows.js';

const MAX_BODY_BYTES = 4096;

export const handler = withRequest('montecarlo-start', async (event, context) => {
  const table = requireEnv('RUNS_TABLE');
  const stateMachineArn = requireEnv('MONTE_CARLO_STATE_MACHINE_ARN');
  if (!demoKeyAccepted(event, process.env.DEMO_KEY_SHA256)) {
    return apiError(401, 'demo_key_required', 'A valid x-kk-demo-key header is required.', context.awsRequestId);
  }
  const body = readJsonBody(event, MAX_BODY_BYTES, true);
  if (!body.ok) return apiError(body.status, body.error, body.message, context.awsRequestId);

  const isPreset = body.value === undefined || (typeof body.value === 'object' && body.value !== null && (body.value as { preset?: unknown }).preset === 'demo');
  let request: MonteCarloRequest = DEMO_MONTE_CARLO;
  if (!isPreset) {
    const parsed = MonteCarloRequest.safeParse(body.value);
    if (!parsed.success) return apiError(400, 'invalid_request', `Invalid Monte Carlo request. ${issuesText(parsed.error.issues)}`, context.awsRequestId);
    request = parsed.data;
  }
  const totalRuns = plannedRuns(request);
  if (totalRuns > MAX_TOTAL_RUNS) {
    return apiError(422, 'too_many_runs', `The request expands to ${totalRuns} runs; at most ${MAX_TOTAL_RUNS} are allowed.`, context.awsRequestId);
  }
  return startRun({ kind: 'MONTE_CARLO', table, stateMachineArn, request, lockMs: MONTE_CARLO_LOCK_MS, requestId: context.awsRequestId, extra: { totalRuns } });
});
