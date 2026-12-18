/**
 * "Run Ghost Fleet": starts the demo fleet through the real backend (POST /v1/scenarios) and
 * follows it (GET /v1/runs/{id}). The fleet then arrives on the map over MQTT like any other
 * vehicles, flagged SIMULATED. 409 means a fleet is already running: we follow that one instead.
 */
import { RunStatus } from '@kk/core/protocol';
import { useEffect, useRef } from 'react';
import { useControlStore } from './store';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const DEMO_KEY_STORAGE = 'kk-lab-demo-key';
export const POLL_MS = 2000;
/** The preset fleet runs on this corridor (see the scenario service). */
export const GHOST_CORRIDOR = 'yamuna-exp';

export type StartResult =
  | { ok: true; run: RunStatus }
  | { ok: false; kind: 'conflict'; holder: string | null; message: string }
  | { ok: false; kind: 'key' | 'unreachable' | 'error'; message: string };

const join = (base: string, path: string) => `${base.replace(/\/+$/, '')}${path}`;

async function bodyOf(res: Response): Promise<unknown> {
  try {
    return JSON.parse(await res.text());
  } catch {
    return null;
  }
}

function messageOf(body: unknown, fallback: string): string {
  return typeof body === 'object' &&
    body !== null &&
    'message' in body &&
    typeof body.message === 'string'
    ? body.message
    : fallback;
}

/** The 409 text names the run holding the lock: "Another SCENARIO run is active (id)." */
export function holderFromConflict(message: string): string | null {
  const m = /\(([A-Za-z0-9_-]{6,80})\)/.exec(message);
  return m?.[1] ?? null;
}

export async function startGhostFleet(
  apiBaseUrl: string,
  demoKey: string | null,
  fetchImpl: FetchLike = (i, init) => fetch(i, init),
): Promise<StartResult> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (demoKey) headers['x-kk-demo-key'] = demoKey;
  let res: Response;
  try {
    res = await fetchImpl(join(apiBaseUrl, '/v1/scenarios'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ preset: 'demo' }),
    });
  } catch {
    return { ok: false, kind: 'unreachable', message: 'The backend could not be reached.' };
  }
  const body = await bodyOf(res);
  if (res.status === 409) {
    const message = messageOf(body, 'A Ghost Fleet is already running.');
    return { ok: false, kind: 'conflict', holder: holderFromConflict(message), message };
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, kind: 'key', message: 'The Ghost Fleet needs a valid demo key.' };
  }
  if (!res.ok) {
    const message =
      res.status === 429
        ? 'Too many requests. Try again in a minute.'
        : messageOf(body, `The service answered HTTP ${res.status}.`);
    return { ok: false, kind: 'error', message };
  }
  const parsed = RunStatus.safeParse(body);
  return parsed.success
    ? { ok: true, run: parsed.data }
    : { ok: false, kind: 'error', message: 'The service answered with an unexpected response.' };
}

export async function fetchRun(
  apiBaseUrl: string,
  runId: string,
  fetchImpl: FetchLike = (i, init) => fetch(i, init),
): Promise<RunStatus | null> {
  try {
    const res = await fetchImpl(join(apiBaseUrl, `/v1/runs/${encodeURIComponent(runId)}`), {
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const parsed = RunStatus.safeParse(await bodyOf(res));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function readDemoKey(): string {
  try {
    return sessionStorage.getItem(DEMO_KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

export function saveDemoKey(key: string): void {
  try {
    sessionStorage.setItem(DEMO_KEY_STORAGE, key);
  } catch {
    /* private mode: the key lives for this page only */
  }
}

/** Starts a run and keeps the store's run state in step with the backend. */
export function useGhostFleet(apiBaseUrl: string | null) {
  const run = useControlStore((s) => s.run);
  const setRun = useControlStore((s) => s.setRun);
  const setCorridor = useControlStore((s) => s.setCorridor);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Follow the active run until it finishes (resumes after the page is reopened).
  const runId = run.state === 'running' ? run.runId : undefined;
  useEffect(() => {
    if (!apiBaseUrl || !runId) return;
    let stopped = false;
    const tick = async () => {
      const status = await fetchRun(apiBaseUrl, runId);
      if (stopped || !status) return;
      if (status.status === 'RUNNING') {
        setRun({
          state: 'running',
          runId,
          ...(useControlStore.getState().run.message
            ? { message: useControlStore.getState().run.message as string }
            : {}),
          ...(status.progress !== undefined ? { progress: status.progress } : {}),
          startedMs: status.startedMs,
        });
      } else if (status.status === 'SUCCEEDED') {
        setRun({ state: 'done', runId, progress: 1, startedMs: status.startedMs });
      } else {
        setRun({ state: 'failed', runId, message: status.error ?? 'The Ghost Fleet run failed.' });
      }
    };
    void tick();
    const id = setInterval(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [apiBaseUrl, runId, setRun]);

  const start = async (demoKey: string | null) => {
    if (!apiBaseUrl) return;
    setRun({ state: 'starting' });
    const r = await startGhostFleet(apiBaseUrl, demoKey);
    if (!alive.current) return;
    if (r.ok) {
      setCorridor(GHOST_CORRIDOR);
      setRun({
        state: 'running',
        runId: r.run.runId,
        startedMs: r.run.startedMs,
        ...(r.run.progress !== undefined ? { progress: r.run.progress } : {}),
      });
    } else if (r.kind === 'conflict' && r.holder) {
      setCorridor(GHOST_CORRIDOR);
      setRun({
        state: 'running',
        runId: r.holder,
        message: 'A fleet is already running. Following it.',
      });
    } else {
      setRun({ state: 'failed', message: r.message, needsKey: r.kind === 'key' });
    }
  };

  return { run, start };
}
