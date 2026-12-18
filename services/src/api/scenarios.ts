/**
 * POST /v1/scenarios (plan §6.8, §8.2, §9): validate a ScenarioRequest (an empty body or
 * {"preset":"demo"} runs the demo fleet) against the real corridor geometry, then start the Ghost
 * Fleet state machine. 202 with the RunStatus; poll GET /v1/runs/{runId}.
 * One Ghost Fleet at a time (lock), route throttled at the stage.
 */
import { isIgnoredCorridor } from '@kk/core/fusion';
import { ScenarioRequest } from '@kk/core/protocol';
import { corridorById } from '../lib/corridors.js';
import { requireEnv } from '../lib/env.js';
import { apiError, issuesText, readJsonBody, withRequest } from '../lib/http.js';
import { startRun } from '../lib/start-run.js';
import { DEMO_SCENARIO, SCENARIO_LOCK_EXTRA_MS, demoKeyAccepted } from '../lib/workflows.js';

const MAX_BODY_BYTES = 2048;

/** Why a schema-valid request can't run on the corridor geometry, or null. */
export function scenarioProblem(req: ScenarioRequest): string | null {
  if (isIgnoredCorridor(req.corridor)) return `Corridor ${req.corridor} is a test corridor.`;
  const corridor = corridorById(req.corridor);
  if (!corridor) return `Unknown corridor ${req.corridor}.`;
  const cw = corridor.carriageways.find((c) => c.id === req.cw);
  if (!cw) return `Corridor ${req.corridor} has no carriageway ${req.cw} (${corridor.carriageways.map((c) => c.id).join(', ')}).`;
  if (req.triggerChainageM >= cw.lengthM) return `triggerChainageM must be below the carriageway length (${Math.floor(cw.lengthM)} m).`;
  if (req.triggerAtS >= req.durationS) return 'triggerAtS must be before the end of the run (durationS).';
  return null;
}

export const handler = withRequest('scenario-start', async (event, context) => {
  const table = requireEnv('RUNS_TABLE');
  const stateMachineArn = requireEnv('SCENARIO_STATE_MACHINE_ARN');
  if (!demoKeyAccepted(event, process.env.DEMO_KEY_SHA256)) {
    return apiError(401, 'demo_key_required', 'A valid x-kk-demo-key header is required.', context.awsRequestId);
  }
  const body = readJsonBody(event, MAX_BODY_BYTES, true);
  if (!body.ok) return apiError(body.status, body.error, body.message, context.awsRequestId);

  const isPreset = body.value === undefined || (typeof body.value === 'object' && body.value !== null && (body.value as { preset?: unknown }).preset === 'demo');
  let request: ScenarioRequest = DEMO_SCENARIO;
  if (!isPreset) {
    const parsed = ScenarioRequest.safeParse(body.value);
    if (!parsed.success) return apiError(400, 'invalid_request', `Invalid scenario request. ${issuesText(parsed.error.issues)}`, context.awsRequestId);
    request = parsed.data;
  }
  const problem = scenarioProblem(request);
  if (problem) return apiError(422, 'invalid_scenario', problem, context.awsRequestId);

  return startRun({
    kind: 'SCENARIO',
    table,
    stateMachineArn,
    request,
    lockMs: request.durationS * 1000 + SCENARIO_LOCK_EXTRA_MS,
    requestId: context.awsRequestId,
    extra: { expectedDurationMs: request.durationS * 1000 },
  });
});
