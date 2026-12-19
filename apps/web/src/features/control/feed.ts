/**
 * Live data for the Control Room: the shared MQTT connection (guest identity, five wildcard
 * subscriptions: tel, haz, flow, fog and the ops incident topic, far below IoT Core's 50
 * subscriptions per connection) plus GET /v1/state. Incidents are parsed with the extended web
 * schema (accident block). A clock sync against GET /v1/time puts detect-to-screen latency on the
 * server time base. Wildcards get no retained copies, so the snapshot is loaded
 * first and refreshed periodically as a safety net. Incidents come from GET /v1/incidents on the
 * same schedule (status changes arrive live on kk/v1/ops/incidents). Every subscription is released
 * on unmount.
 */
import { KkMessage, StateSnapshot, topicFilters } from '@kk/core/protocol';
import { useEffect } from 'react';
import { useRuntimeConfig } from '../../lib/hooks';
import { realtime } from '../../lib/realtime';
import { ClockSync, timeFetcher, useClockStore } from '../../live/clockSync';
import { IncidentEventX } from './incidentSchema';
import { startMockFeed } from './mockFeed';
import { fetchIncidents } from './operator';
import { ingestMessage, setClockOffset, useControlStore } from './store';

export const SNAPSHOT_REFRESH_MS = 20_000;
/** Closed incidents older than this stay out of the feed when loading history. */
export const CLOSED_INCIDENT_WINDOW_MS = 2 * 3600_000;

/** Incidents worth showing from GET /v1/incidents: anything still active, and recently closed ones. */
export function relevantIncidents<T extends { status: string; updatedMs: number }>(
  list: readonly T[],
  nowMs: number,
): T[] {
  return list.filter(
    (i) => i.status !== 'CLOSED' || nowMs - i.updatedMs <= CLOSED_INCIDENT_WINDOW_MS,
  );
}

/** Wildcards for data; the ops topic is subscribed separately with the extended incident schema. */
const FILTERS = [
  topicFilters.allTel,
  topicFilters.allHaz,
  topicFilters.allFlow,
  topicFilters.allFog,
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
    unsubs.push(
      realtime.subscribe(topicFilters.ops, IncidentEventX, (inc) =>
        useControlStore.getState().applyIncident(inc),
      ),
    );
    return () => unsubs.forEach((u) => u());
  }, [mock, config]);

  // Server clock offset for the detect-to-screen KPI.
  useEffect(() => {
    if (mock || !config) return;
    const sync = new ClockSync({ fetchServerMs: timeFetcher(config.apiBaseUrl) });
    const unsub = useClockStore.subscribe((s) => {
      if (s.estimate) setClockOffset(s.estimate.offsetMs);
    });
    sync.start();
    return () => {
      sync.stop();
      unsub();
    };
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
    // Incidents: best effort (the live ops topic carries every change; this fills in history).
    const loadIncidents = async () => {
      try {
        const list = await fetchIncidents(config.apiBaseUrl, ctrl.signal);
        const st = useControlStore.getState();
        for (const inc of relevantIncidents(list, Date.now())) st.applyIncident(inc);
      } catch {
        /* older backends have no /v1/incidents; the live feed still works */
      }
    };
    void load();
    void loadIncidents();
    const timer = setInterval(() => {
      void load();
      void loadIncidents();
    }, SNAPSHOT_REFRESH_MS);
    return () => {
      ctrl.abort();
      clearInterval(timer);
    };
  }, [mock, config]);
}
