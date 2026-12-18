/**
 * Client of the Monte Carlo API: POST /v1/montecarlo starts the Step Functions run, GET
 * /v1/runs/{id} reports progress, GET /v1/runs/{id}/result returns the aggregate. Every failure
 * becomes a plain-language message so the page can fall back to the in-browser run.
 */
import { MonteCarloAggregate } from '@kk/core/sim';
import { RunStatus } from '@kk/core/protocol';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type McApiResult<T> =
  { ok: true; value: T } | { ok: false; message: string; status?: number };

const defaultFetch: FetchLike = (input, init) => fetch(input, init);

function join(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}${path}`;
}

/** What went wrong, in words a visitor can act on. */
export function describeFailure(status: number | null, body: unknown): string {
  const apiMessage =
    typeof body === 'object' &&
    body !== null &&
    'message' in body &&
    typeof body.message === 'string'
      ? body.message
      : null;
  if (status === null) return 'The backend could not be reached.';
  if (status === 401 || status === 403) return 'The AWS run needs a valid demo key.';
  if (status === 404) return 'The Monte Carlo service is not deployed yet.';
  if (status === 409) return apiMessage ?? 'Another Monte Carlo run is already active.';
  if (status === 429) return 'Too many requests. Try again in a minute.';
  if (status >= 500) return apiMessage ?? 'The Monte Carlo service is unavailable right now.';
  return apiMessage ?? `The service answered HTTP ${status}.`;
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return JSON.parse(await res.text());
  } catch {
    return null;
  }
}

async function call(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
): Promise<McApiResult<unknown>> {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch {
    return { ok: false, message: describeFailure(null, null) };
  }
  const body = await readJson(res);
  const type = res.headers.get('content-type') ?? '';
  // Single-page-app hosting answers unknown paths with index.html: the service is not there.
  if (res.ok && type.includes('text/html')) {
    return { ok: false, message: describeFailure(404, null), status: 404 };
  }
  if (!res.ok) return { ok: false, message: describeFailure(res.status, body), status: res.status };
  return { ok: true, value: body };
}

export async function startMonteCarlo(
  apiBaseUrl: string,
  demoKey: string | null,
  fetchImpl: FetchLike = defaultFetch,
): Promise<McApiResult<RunStatus>> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (demoKey) headers['x-kk-demo-key'] = demoKey;
  const r = await call(fetchImpl, join(apiBaseUrl, '/v1/montecarlo'), {
    method: 'POST',
    headers,
    body: JSON.stringify({ preset: 'demo' }),
  });
  if (!r.ok) return r;
  const parsed = RunStatus.safeParse(r.value);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, message: 'The service answered with an unexpected response.' };
}

export async function getRunStatus(
  apiBaseUrl: string,
  runId: string,
  fetchImpl: FetchLike = defaultFetch,
): Promise<McApiResult<RunStatus>> {
  const r = await call(fetchImpl, join(apiBaseUrl, `/v1/runs/${encodeURIComponent(runId)}`), {
    headers: { accept: 'application/json' },
  });
  if (!r.ok) return r;
  const parsed = RunStatus.safeParse(r.value);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, message: 'The run status had an unexpected shape.' };
}

export interface McResultDoc {
  readonly aggregate: MonteCarloAggregate;
  readonly totalRuns: number | null;
}

/** Accepts the result document ({ aggregate, totalRuns }) or a bare aggregate. */
export function parseResult(body: unknown): McResultDoc | null {
  const nested =
    typeof body === 'object' && body !== null && 'aggregate' in body ? body.aggregate : body;
  const agg = MonteCarloAggregate.safeParse(nested);
  if (!agg.success) return null;
  const total =
    typeof body === 'object' &&
    body !== null &&
    'completedRuns' in body &&
    typeof body.completedRuns === 'number'
      ? body.completedRuns
      : null;
  return { aggregate: agg.data, totalRuns: total };
}

export async function getResult(
  apiBaseUrl: string,
  runId: string,
  fetchImpl: FetchLike = defaultFetch,
): Promise<McApiResult<McResultDoc>> {
  const r = await call(
    fetchImpl,
    join(apiBaseUrl, `/v1/runs/${encodeURIComponent(runId)}/result`),
    {
      headers: { accept: 'application/json' },
    },
  );
  if (!r.ok) return r;
  const doc = parseResult(r.value);
  return doc
    ? { ok: true, value: doc }
    : { ok: false, message: 'The result had an unexpected shape.' };
}
