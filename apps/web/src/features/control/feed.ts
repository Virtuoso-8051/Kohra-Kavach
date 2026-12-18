/**
 * Live data for the Control Room: the shared MQTT connection (guest identity, wildcard
 * subscriptions) plus GET /v1/state. Wildcards get no retained copies, so the snapshot is loaded
 * first and refreshed periodically as a safety net. Every subscription is released on unmount.
 */
import { KkMessage, StateSnapshot, topicFilters } from '@kk/core/protocol';
import { useEffect } from 'react';
import { useRuntimeConfig } from '../../lib/hooks';
import { realtime } from '../../lib/realtime';
import { startMockFeed } from './mockFeed';
import { ingestMessage, useControlStore } from './store';

export const SNAPSHOT_REFRESH_MS = 20_000;

const FILTERS = [
  topicFilters.allTel,
  topicFilters.allHaz,
  topicFilters.allFlow,
  topicFilters.allFog,
  topicFilters.ops,
] as const;

export async function fetchSnapshot(apiBaseUrl: string, signal?: AbortSignal) {
  const res = await fetch(`${apiBaseUrl.replace(/\/$/, '')}/v1/state`, {
    headers: { accept: 'application/json' },
    cache: 'no-store',
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw new Error(`GET /v1/state: HTTP ${res.status}`);
  const parsed = StateSnapshot.safeParse(await res.json());
  if (!parsed.success) throw new Error('GET /v1/state: unexpected response shape');
  return parsed.data;
}

/** ?mock=1 runs the scripted scenario instead of the backend (tests, offline demos). */
export function isMockRequested(): boolean {
  return (
    typeof location !== 'undefined' && new URLSearchParams(location.search).get('mock') === '1'
  );
}

export function useControlFeed(mock: boolean): void {
  const cfg = useRuntimeConfig();
  const config = cfg.status === 'ready' ? cfg.config : null;

  // Mock mode: a scripted scenario, no network.
  useEffect(() => {
    if (!mock) return;
    useControlStore.getState().reset();
    return startMockFeed();
  }, [mock]);

  // Live MQTT.
  useEffect(() => {
    if (mock || !config) return;
    realtime.connect(config);
    const unsubs = FILTERS.map((filter) =>
      realtime.subscribe(filter, KkMessage, (msg) => ingestMessage(msg)),
    );
    return () => unsubs.forEach((u) => u());
  }, [mock, config]);

  // Snapshot, then refresh.
  useEffect(() => {
    if (mock || !config) return;
    const ctrl = new AbortController();
    const store = useControlStore.getState();
    const load = async () => {
      if (useControlStore.getState().snapshot.state === 'idle') {
        store.setSnapshotStatus({ state: 'loading' });
      }
      try {
        const snap = await fetchSnapshot(config.apiBaseUrl, ctrl.signal);
        useControlStore.getState().applySnapshot(snap, Date.now());
      } catch (err) {
        if (ctrl.signal.aborted) return;
        useControlStore.getState().setSnapshotStatus({
          state: 'error',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };
    void load();
    const timer = setInterval(() => void load(), SNAPSHOT_REFRESH_MS);
    return () => {
      ctrl.abort();
      clearInterval(timer);
    };
  }, [mock, config]);
}
