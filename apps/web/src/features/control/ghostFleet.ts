/**
 * "Run Ghost Fleet" / "Stop Ghost Fleet" (one toggle): starts the demo fleet through the real
 * backend (POST /v1/scenarios), follows it (GET /v1/runs/{id}) and stops it on request
 * (POST /v1/runs/{id}/stop: the fleet Lambda sees the flag within a couple of seconds, stops
 * publishing and the run finishes normally). The fleet arrives on the map over MQTT like any other
 * vehicles, flagged as virtual (src 'ghost', demo). 409 on start means a fleet is already running:
 * we follow that one instead.
 */
import { RunStatus } from '@kk/core/protocol';
import { useEffect, useRef } from 'react';
import { useControlStore } from './store';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const DEMO_KEY_STORAGE = 'kk-lab-demo-key';
export const POLL_MS = 2000;
/** The preset fleet runs on this corridor and carriageway (see the scenario service). */
export const GHOST_CORRIDOR = 'yamuna-exp';
export const GHOST_CW = 'nb';
/** Where the preset fleet drives (chainage, m): the camera's first target before vehicles arrive. */
export const GHOST_WINDOW_M = [15_000, 21_000] as const;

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

export type StopResult =
  | { ok: true; run: RunStatus | null; finished: boolean }
  | { ok: false; kind: 'key' | 'unreachable' | 'not-found' | 'error'; message: string };

/**
 * POST /v1/runs/{runId}/stop. 200/202: stop requested (the run may still say RUNNING for a few
 * seconds); 409: the run had already finished (treated as done); 404: unknown run.
 */
export async function stopGhostFleet(
  apiBaseUrl: string,
  runId: string,
  demoKey: string | null,
  fetchImpl: FetchLike = (i, init) => fetch(i, init),
): Promise<StopResult> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (demoKey) headers['x-kk-demo-key'] = demoKey;
  let res: Response;
  try {
    res = await fetchImpl(join(apiBaseUrl, `/v1/runs/${encodeURIComponent(runId)}/stop`), {
      method: 'POST',
      headers,
      body: '{}',
    });
  } catch {
    return { ok: false, kind: 'unreachable', message: 'The backend could not be reached.' };
  }
  const body = await bodyOf(res);
  if (res.status === 409) return { ok: true, run: null, finished: true };
  if (res.status === 404)
    return { ok: false, kind: 'not-found', message: 'That fleet run no longer exists.' };
  if (res.status === 401 || res.status === 403) {
    return { ok: false, kind: 'key', message: 'Stopping the Ghost Fleet needs a valid demo key.' };
  }
  if (!res.ok) {
    return {
      ok: false,
      kind: 'error',
      message: messageOf(body, `The service answered HTTP ${res.status}.`),
    };
  }
  const parsed = RunStatus.safeParse(body);
  const run = parsed.success ? parsed.data : null;
  return { ok: true, run, finished: run !== null && run.status !== 'RUNNING' };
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

/** Point the map at the Yamuna Expressway and the fleet's stretch; refit once vehicles arrive. */
export function focusFleet(): void {
  // One update, so the map flies straight to the fleet's stretch instead of the view's default.
  useControlStore.setState((s) => ({
    view: 'yamuna',
    selectedSid: null,
    selectedHazardId: null,
    followMode: s.followMode === 'vehicle' ? 'auto' : s.followMode,
    fleetFocusPending: true,
    cameraRequest: {
      kind: 'stretch',
      corridor: GHOST_CORRIDOR,
      cw: GHOST_CW,
      fromM: GHOST_WINDOW_M[0],
      toM: GHOST_WINDOW_M[1],
      nonce: (s.cameraRequest?.nonce ?? 0) + 1,
    },
  }));
}

/** Starts and stops a run and keeps the store's run state in step with the backend. */
export function useGhostFleet(apiBaseUrl: string | null) {
  const run = useControlStore((s) => s.run);
  const setRun = useControlStore((s) => s.setRun);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Follow the active run until it finishes (resumes after the page is reopened).
  const runId = run.state === 'running' || run.state === 'stopping' ? run.runId : undefined;
  useEffect(() => {
    if (!apiBaseUrl || !runId) return;
    let stopped = false;
    const tick = async () => {
      const status = await fetchRun(apiBaseUrl, runId);
      if (stopped || !status) return;
      const cur = useControlStore.getState().run;
      if (status.status === 'RUNNING') {
        setRun({
          state: cur.state === 'stopping' ? 'stopping' : 'running',
          runId,
          ...(cur.message ? { message: cur.message } : {}),
          ...(status.progress !== undefined ? { progress: status.progress } : {}),
          startedMs: status.startedMs,
        });
      } else if (status.status === 'SUCCEEDED') {
        setRun({
          state: cur.state === 'stopping' ? 'stopped' : 'done',
          runId,
          progress: 1,
          startedMs: status.startedMs,
        });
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
    focusFleet();
    const r = await startGhostFleet(apiBaseUrl, demoKey);
    if (!alive.current) return;
    if (r.ok) {
      setRun({
        state: 'running',
        runId: r.run.runId,
        startedMs: r.run.startedMs,
        ...(r.run.progress !== undefined ? { progress: r.run.progress } : {}),
      });
    } else if (r.kind === 'conflict' && r.holder) {
      setRun({
        state: 'running',
        runId: r.holder,
        message: 'A fleet is already running. Following it.',
      });
    } else {
      useControlStore.getState().setFleetFocusPending(false);
      setRun({ state: 'failed', message: r.message, needsKey: r.kind === 'key' });
    }
  };

  const stop = async (demoKey: string | null) => {
    const cur = useControlStore.getState().run;
    if (!apiBaseUrl || !cur.runId) return;
    setRun({ ...cur, state: 'stopping' });
    const r = await stopGhostFleet(apiBaseUrl, cur.runId, demoKey);
    if (!alive.current) return;
    if (r.ok) {
      if (r.finished) setRun({ ...cur, state: 'stopped', progress: 1 });
      // Otherwise stay "stopping": the poll above flips to "stopped" when the run finishes.
    } else if (r.kind === 'not-found') {
      setRun({ state: 'stopped', message: r.message });
    } else {
      setRun({
        ...cur,
        state: 'running',
        message: r.message,
        ...(r.kind === 'key' ? { needsKey: true } : {}),
      });
    }
  };

  return { run, start, stop };
}
