/**
 * Contracts between the start routes, the two state machines and their Lambdas (plan §8 workflows 2
 * and 3), plus the demo presets and cost guards. Execution input = { runId, request }; every Lambda
 * re-validates what it receives.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { MonteCarloRequest, ScenarioRequest } from '@kk/core/protocol';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { headerOf } from './http.js';
import { RunId } from './runs.js';

/** Header carrying the optional demo key (CORS allows it in KkApi). */
export const DEMO_KEY_HEADER = 'x-kk-demo-key';

/**
 * Demo Monte Carlo grid: 7 adoption levels × 4 visibilities × 3 densities × 200 seeds = 16,800
 * runs (84 configurations). Visibilities follow the lead's demo grid (dense fog focus) rather than
 * plan §6.7's {30, 50, 100, 200} m.
 */
export const DEMO_MONTE_CARLO: MonteCarloRequest = MonteCarloRequest.parse({
  adoption: [0, 0.1, 0.2, 0.3, 0.5, 0.7, 1],
  visibilityM: [30, 40, 50, 100],
  densityVehPerKmPerLane: [12, 20, 28],
  seedsPerConfig: 200,
});

/** Demo Ghost Fleet: 300 vehicles for 5 minutes on the Yamuna Expressway, a truck stops after 30 s. */
export const DEMO_SCENARIO: ScenarioRequest = ScenarioRequest.parse({
  corridor: 'yamuna-exp',
  cw: 'nb',
  vehicles: 300,
  durationS: 300,
  visibilityM: 50,
  adoption: 0.3,
  triggerChainageM: 20_000,
  triggerAtS: 30,
  seed: 1,
});

/** Cost guard: about $0.10 of Lambda per 16,800 runs (see the report); larger sweeps are refused. */
export const MAX_TOTAL_RUNS = 20_000;

/** Lock hold times: longer than the state machine timeouts, so a lost release frees itself. */
export const MONTE_CARLO_LOCK_MS = 65 * 60_000;
export const SCENARIO_LOCK_EXTRA_MS = 5 * 60_000;

export const McExecutionInput = z.object({ runId: RunId, request: MonteCarloRequest });
export type McExecutionInput = z.infer<typeof McExecutionInput>;

export const ScExecutionInput = z.object({ runId: RunId, request: ScenarioRequest });
export type ScExecutionInput = z.infer<typeof ScExecutionInput>;

/** Number of simulation runs a request expands to (before duplicates are dropped by expandGrid). */
export function plannedRuns(req: MonteCarloRequest): number {
  const uniq = (xs: number[]): number => new Set(xs).size;
  return uniq(req.adoption) * uniq(req.visibilityM) * uniq(req.densityVehPerKmPerLane) * req.seedsPerConfig;
}

/**
 * Optional demo key: when DEMO_KEY_SHA256 (hex SHA-256 of the key, from cdk.json context, never
 * the key itself) is set, the header must match it; otherwise the routes are open and protected by
 * route throttling plus the one-run-per-kind lock.
 */
export function demoKeyAccepted(event: APIGatewayProxyEventV2, expectedSha256Hex: string | undefined): boolean {
  const expected = (expectedSha256Hex ?? '').trim().toLowerCase();
  if (expected === '') return true;
  const given = headerOf(event, DEMO_KEY_HEADER);
  if (given === undefined || given === '') return false;
  const a = createHash('sha256').update(given).digest();
  const b = Buffer.from(expected, 'hex');
  return b.length === a.length && timingSafeEqual(a, b);
}
