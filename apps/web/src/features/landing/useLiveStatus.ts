/**
 * Real live status for the landing hero: vehicles currently seen on telemetry (shared MQTT
 * connection, kk/v1/tel/#) and active hazards from GET /v1/state. Nothing is invented: when the
 * backend is unreachable or silent the counts are simply zero.
 */
import { KkMessage, StateSnapshot, topicFilters } from '@kk/core/protocol';
import { useEffect, useState } from 'react';
import { useRuntimeConfig } from '../../lib/hooks';
import { realtime } from '../../lib/realtime';

/** A vehicle counts as live while its last telemetry is younger than this. */
export const VEHICLE_FRESH_MS = 15_000;
const PRUNE_MS = 2_000;
const STATE_REFRESH_MS = 20_000;

export interface LiveStatus {
  vehicles: number;
  /** How many of those vehicles are flagged demo (Ghost Fleet / scripted). */
  simulated: number;
  hazards: number;
}

export function useLiveStatus(): LiveStatus {
  const cfg = useRuntimeConfig();
  const config = cfg.status === 'ready' ? cfg.config : null;
  const [vehicles, setVehicles] = useState({ total: 0, simulated: 0 });
  const [hazards, setHazards] = useState(0);

  useEffect(() => {
    if (!config) return;
    const seen = new Map<string, { atMs: number; demo: boolean }>();
    const publish = () => {
      const cutoff = Date.now() - VEHICLE_FRESH_MS;
      let total = 0;
      let simulated = 0;
      for (const [sid, v] of seen) {
        if (v.atMs < cutoff) {
          seen.delete(sid);
          continue;
        }
        total++;
        if (v.demo) simulated++;
      }
      setVehicles((prev) =>
        prev.total === total && prev.simulated === simulated ? prev : { total, simulated },
      );
    };
    realtime.connect(config);
    const unsubscribe = realtime.subscribe(topicFilters.allTel, KkMessage, (msg) => {
      const now = Date.now();
      if (msg.type === 'tel') seen.set(msg.sid, { atMs: now, demo: msg.demo });
      else if (msg.type === 'telb') {
        for (const v of msg.vehicles) seen.set(v.sid, { atMs: now, demo: msg.demo });
      }
    });
    const prune = setInterval(publish, PRUNE_MS);
    return () => {
      unsubscribe();
      clearInterval(prune);
    };
  }, [config]);

  useEffect(() => {
    if (!config) return;
    const ctrl = new AbortController();
    const load = async () => {
      try {
        const res = await fetch(`${config.apiBaseUrl.replace(/\/$/, '')}/v1/state`, {
          headers: { accept: 'application/json' },
          cache: 'no-store',
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const parsed = StateSnapshot.safeParse(await res.json());
        if (!parsed.success) throw new Error('unexpected shape');
        const now = Date.now();
        let n = 0;
        for (const band of parsed.data.hazardBands) {
          for (const h of band.hazards) if (h.expiresMs > now) n++;
        }
        setHazards(n);
      } catch {
        if (!ctrl.signal.aborted) setHazards(0);
      }
    };
    void load();
    const timer = setInterval(() => void load(), STATE_REFRESH_MS);
    return () => {
      ctrl.abort();
      clearInterval(timer);
    };
  }, [config]);

  return { vehicles: vehicles.total, simulated: vehicles.simulated, hazards };
}
