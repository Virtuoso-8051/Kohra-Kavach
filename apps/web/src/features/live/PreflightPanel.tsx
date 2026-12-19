import { carriagewayOf } from '@kk/core/geo';
import { projectToPolyline } from '@kk/core/geo';
import { useEffect, useMemo, useState } from 'react';
import { cn } from '../../lib/cn';
import type { WakeLockState } from '../../lib/hooks';
import { useRealtimeStore } from '../../lib/realtime';
import { refreshStorage, useRecorderStore } from '../../lib/recorder';
import { useClockStore } from '../../live/clockSync';
import { mqttPing } from '../../live/mqttPing';
import { evaluatePreflight, type PreflightInputs } from '../../live/preflight';
import { useSensorStore } from '../../live/sensorHub';
import { useLiveStore } from '../../live/session';
import type { CheckRow, CheckState } from '../diag/sensors';

const PING_EVERY_MS = 15_000;

type Battery = PreflightInputs['battery'];

function useBattery(): Battery {
  const [b, setB] = useState<Battery>(null);
  useEffect(() => {
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{
        level: number;
        charging: boolean;
        addEventListener: (t: string, f: () => void) => void;
        removeEventListener: (t: string, f: () => void) => void;
      }>;
    };
    if (typeof nav.getBattery !== 'function') {
      setB('unsupported');
      return;
    }
    let cancelled = false;
    let off = () => {};
    nav
      .getBattery()
      .then((bat) => {
        const read = () => !cancelled && setB({ level: bat.level, charging: bat.charging });
        read();
        bat.addEventListener('levelchange', read);
        bat.addEventListener('chargingchange', read);
        off = () => {
          bat.removeEventListener('levelchange', read);
          bat.removeEventListener('chargingchange', read);
        };
      })
      .catch(() => !cancelled && setB('unsupported'));
    return () => {
      cancelled = true;
      off();
    };
  }, []);
  return b;
}

interface NetworkInformationLike {
  type?: string;
  addEventListener?: (t: string, f: () => void) => void;
  removeEventListener?: (t: string, f: () => void) => void;
}

/** Network Information API `type` ('wifi', 'cellular', ...) where the browser reports it (Chrome on Android). */
function useConnectionType(): string | null {
  const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  const [type, setType] = useState<string | null>(conn?.type ?? null);
  useEffect(() => {
    if (!conn?.addEventListener) return;
    const read = () => setType(conn.type ?? null);
    read();
    conn.addEventListener('change', read);
    return () => conn.removeEventListener?.('change', read);
  }, [conn]);
  return type;
}

/** Live pre-flight rows from the app-wide stores (sensors, MQTT, clock, recorder, corridor). */
export function usePreflightRows(voice: PreflightInputs['voice'], wake: WakeLockState): CheckRow[] {
  const sensors = useSensorStore();
  const rt = useRealtimeStore();
  const clock = useClockStore();
  const rec = useRecorderStore();
  const transport = useLiveStore((s) => s.transport);
  const corridor = useLiveStore((s) => s.corridor);
  const battery = useBattery();
  const connectionType = useConnectionType();
  const [ping, setPing] = useState<{ medianMs: number | null; lost: number } | null>(null);

  useEffect(() => {
    if (rt.status !== 'connected' || transport === 'loopback') return;
    let cancelled = false;
    const run = () =>
      void mqttPing(3).then((r) => {
        if (!cancelled && r) setPing(r);
      });
    run();
    const id = setInterval(run, PING_EVERY_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [rt.status, transport]);

  useEffect(() => {
    void refreshStorage();
  }, []);

  const last = sensors.gps.last;
  const road = useMemo(() => {
    if (!corridor) return null;
    if (!last) return { name: corridor.name, distanceM: null };
    let best = Infinity;
    for (const cw of corridor.carriageways) {
      const c = carriagewayOf(corridor, cw.id);
      if (c) best = Math.min(best, projectToPolyline(c, last.lat, last.lon).distanceM);
    }
    return { name: corridor.name, distanceM: Number.isFinite(best) ? best : null };
  }, [corridor, last]);

  return evaluatePreflight({
    secure: sensors.secure,
    gps: { ...sensors.gps, running: sensors.running },
    motion: { ...sensors.motion, running: sensors.running },
    network: {
      transport,
      status: rt.status,
      rttMs: ping?.medianMs ?? null,
      lost: ping?.lost ?? 0,
      lastError: rt.lastError,
      connectionType,
    },
    clock: clock.estimate,
    clockError: clock.estimate ? null : clock.error,
    voice,
    recorder: { probe: rec.probe, writeFailures: rec.writeFailures, backend: rec.backend },
    storage: rec.storage,
    battery,
    wake,
    road,
  });
}

const DOT: Record<CheckState, string> = {
  ok: 'bg-safe',
  warn: 'bg-warning',
  bad: 'bg-critical',
  idle: 'bg-mist-300',
};
const DOT_LABEL: Record<CheckState, string> = {
  ok: 'OK',
  warn: 'Warning',
  bad: 'Failed',
  idle: 'Pending',
};

export function PreflightList({
  rows,
  className,
}: {
  rows: readonly CheckRow[];
  className?: string;
}) {
  return (
    <ul className={cn('divide-y divide-d-border', className)} data-testid="preflight-list">
      {rows.map((r) => (
        <li
          key={r.id}
          data-check={r.id}
          data-state={r.state}
          className="flex items-start justify-between gap-3 py-2.5"
        >
          <div className="min-w-0">
            <p className="text-[16px] font-medium">{r.label}</p>
            {r.hint && <p className="text-[13px] text-d-muted">{r.hint}</p>}
          </div>
          <p className="flex max-w-[60%] items-start gap-2 text-right text-[15px]">
            <span className="break-words">{r.value}</span>
            <span aria-hidden className={cn('mt-1.5 size-3 shrink-0 rounded-full', DOT[r.state])} />
            <span className="sr-only">{DOT_LABEL[r.state]}</span>
          </p>
        </li>
      ))}
    </ul>
  );
}
