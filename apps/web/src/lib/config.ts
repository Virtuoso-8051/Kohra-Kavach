/**
 * Runtime configuration loader. Endpoints, keys and ids are never in code: the app reads
 * /config.json (generated from CloudFormation outputs after each deploy) and validates it with the
 * shared RuntimeConfig contract. Before the backend is deployed the file doesn't exist; the app
 * then runs in a graceful "not configured yet" state (demo features keep working offline).
 */
import { RuntimeConfig } from '@kk/core/protocol';
import { create } from 'zustand';

export type ConfigResult =
  | { status: 'ready'; config: RuntimeConfig }
  | { status: 'missing'; reason: string }
  | { status: 'invalid'; issues: string[] }
  | { status: 'error'; message: string };

export type ConfigState = { status: 'idle' | 'loading' } | ConfigResult;

export const CONFIG_URL = '/config.json';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export async function loadRuntimeConfig(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  url: string = CONFIG_URL,
): Promise<ConfigResult> {
  let res: Response;
  try {
    res = await fetchImpl(url, { cache: 'no-cache', headers: { accept: 'application/json' } });
  } catch (err) {
    return { status: 'error', message: `Could not fetch ${url}: ${messageOf(err)}` };
  }
  if (res.status === 404) {
    return {
      status: 'missing',
      reason: 'The backend has not been deployed yet (no /config.json).',
    };
  }
  if (!res.ok) return { status: 'error', message: `${url} returned HTTP ${res.status}` };
  // Single-page-app hosting may answer unknown paths with index.html: that also means "missing".
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('text/html')) {
    return {
      status: 'missing',
      reason: 'The backend has not been deployed yet (no /config.json).',
    };
  }
  let json: unknown;
  try {
    json = JSON.parse(await res.text());
  } catch {
    return { status: 'invalid', issues: [`${url} is not valid JSON`] };
  }
  const parsed = RuntimeConfig.safeParse(json);
  if (!parsed.success) {
    return {
      status: 'invalid',
      issues: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
    };
  }
  return { status: 'ready', config: parsed.data };
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface ConfigStore {
  state: ConfigState;
  load: () => Promise<ConfigResult>;
}

let inflight: Promise<ConfigResult> | null = null;

/**
 * App-wide config store: loads once, shared by every page. A failed fetch (no network at that
 * moment, a 5xx) is not remembered: the next load() tries again, so one bad moment at start-up does
 * not leave the whole session without a connection.
 */
export const useConfigStore = create<ConfigStore>((set) => ({
  state: { status: 'idle' },
  load: () => {
    if (!inflight) {
      set({ state: { status: 'loading' } });
      const attempt = loadRuntimeConfig().then((result) => {
        set({ state: result });
        if (result.status === 'error' && inflight === attempt) inflight = null;
        return result;
      });
      inflight = attempt;
    }
    return inflight;
  },
}));
