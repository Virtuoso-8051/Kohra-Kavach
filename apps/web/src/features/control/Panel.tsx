/** Right-hand panel: Ghost Fleet, followed vehicle, KPIs, incident feed, fog readout, connection state. */
import type { Corridor } from '@kk/core/protocol';
import { AlertTriangle, CloudFog, Navigation, Radio, Truck, X } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Badge } from '../../components/Badge';
import { Button, tiltHandlers } from '../../components/Button';
import { cn } from '../../lib/cn';
import { FOG_LABEL_EN, fogRangeText } from '../../lib/fog';
import { formatInt } from '../../lib/format';
import { useRealtimeStore, type RealtimeStatus } from '../../lib/realtime';
import { readDemoKey, saveDemoKey, useGhostFleet } from './ghostFleet';
import { formatAgo, formatChainageKm, hazardColor } from './geometry';
import {
  activeHazards,
  buildFeed,
  latencyStats,
  recentAlertCount,
  useControlStore,
  type FeedItem,
} from './store';
import { FOG_STRIP_COLOR, SOURCE_LABEL, STATUS_TEXT, summarizeFog } from './summary';
import { vehicleBook } from './vehicles';

/** Re-render once per second (KPIs, relative times). */
export function useNow(periodMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), periodMs);
    return () => clearInterval(id);
  }, [periodMs]);
  return now;
}

const CONNECTION_TEXT: Record<
  RealtimeStatus,
  { label: string; tone: 'ok' | 'warn' | 'bad' | 'idle' }
> = {
  idle: { label: 'Not connected', tone: 'idle' },
  connecting: { label: 'Connecting', tone: 'warn' },
  connected: { label: 'Live feed connected', tone: 'ok' },
  reconnecting: { label: 'Reconnecting', tone: 'warn' },
  offline: { label: 'Offline', tone: 'bad' },
  error: { label: 'Connection error', tone: 'bad' },
};

const TONE_DOT = {
  ok: 'bg-safe',
  warn: 'bg-warning',
  bad: 'bg-critical',
  idle: 'bg-ink-400',
  info: 'bg-brand-500',
} as const;

export function ConnectionChip({ mock }: { mock: boolean }) {
  const status = useRealtimeStore((s) => s.status);
  const attempt = useRealtimeStore((s) => s.attempt);
  const info = mock ? { label: 'Test feed', tone: 'info' as const } : CONNECTION_TEXT[status];
  return (
    <span
      data-testid="conn-chip"
      data-state={mock ? 'mock' : status}
      role="status"
      className="glass inline-flex min-h-8 items-center gap-2 rounded-full px-3 text-[13px] font-medium text-ink-900"
    >
      <span
        aria-hidden
        className={cn(
          'size-2 rounded-full',
          TONE_DOT[info.tone],
          info.tone === 'ok' && 'animate-ping-soft',
        )}
      />
      {info.label}
      {!mock && status === 'reconnecting' && attempt > 1 && (
        <span className="text-ink-600">(try {attempt})</span>
      )}
    </span>
  );
}

function Kpi({
  icon,
  label,
  value,
  hint,
  testId,
  tone,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  hint?: string;
  testId: string;
  tone?: 'critical';
}) {
  return (
    <div className="glass rounded-[12px] p-4" data-testid={testId}>
      <p className="label-caps flex items-center gap-2 text-ink-600">
        <span aria-hidden className="text-brand-600">
          {icon}
        </span>
        {label}
      </p>
      <p
        className={cn(
          'tabular mt-2 text-[34px] font-medium leading-none tracking-tight text-ink-900',
          tone === 'critical' && 'text-critical-strong',
        )}
        data-testid={`${testId}-value`}
      >
        {value}
      </p>
      {hint && <p className="mt-1.5 text-[12px] leading-snug text-ink-600">{hint}</p>}
    </div>
  );
}

export function Kpis() {
  const now = useNow();
  const bands = useControlStore((s) => s.bands);
  const history = useControlStore((s) => s.hazardHistory);
  const incidents = useControlStore((s) => s.incidents);
  const samples = useControlStore((s) => s.latencySamples);
  const active = useMemo(() => activeHazards(bands, now), [bands, now]);
  const online = vehicleBook.onlineCount(now);
  const alerts = recentAlertCount(history, incidents, now);
  const lat = latencyStats(samples);
  return (
    <div className="grid grid-cols-2 gap-3" data-testid="kpis">
      <Kpi
        testId="kpi-vehicles"
        icon={<Truck className="size-4" />}
        label="Vehicles online"
        value={formatInt(online)}
        hint="Heard in the last 10 s"
      />
      <Kpi
        testId="kpi-hazards"
        icon={<AlertTriangle className="size-4" />}
        label="Active hazards"
        value={formatInt(active.length)}
        hint={active.length === 0 ? 'Roads are clear' : 'Stopped traffic on the corridor'}
        {...(active.length > 0 ? { tone: 'critical' as const } : {})}
      />
      <Kpi
        testId="kpi-alerts"
        icon={<Radio className="size-4" />}
        label="Alerts, last 10 min"
        value={formatInt(alerts)}
        hint="Hazards first seen"
      />
      {lat && (
        <Kpi
          testId="kpi-latency"
          icon={<Radio className="size-4" />}
          label="Detect to map"
          value={`${Math.round(lat.p50)} ms`}
          hint={`p50 · p95 ${Math.round(lat.p95)} ms · ${lat.n} alerts`}
        />
      )}
    </div>
  );
}

export function Provenance() {
  const now = useNow();
  const { simulated, real } = vehicleBook.provenance(now);
  const history = useControlStore((s) => s.hazardHistory);
  const hazards = Object.values(history);
  const anySim = simulated > 0 || hazards.some((h) => h.demo);
  const anyReal = real > 0 || hazards.some((h) => !h.demo);
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="provenance">
      {anyReal && <Badge kind="LIVE" />}
      {anySim && <Badge kind="SIMULATED" />}
      {!anySim && !anyReal && <span className="text-[13px] text-ink-600">Waiting for data</span>}
    </div>
  );
}

function ProgressBar({ value, label }: { value: number; label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      className="h-2 overflow-hidden rounded-full bg-white/70 shadow-[inset_0_1px_2px_rgb(40_70_130/0.25)]"
    >
      <div
        className="h-full rounded-full bg-gradient-to-r from-brand-500 to-teal-500 transition-[width] duration-700"
        style={{ width: `${Math.round(Math.min(1, Math.max(0.03, value)) * 100)}%` }}
      />
    </div>
  );
}

/** Starts the preset Ghost Fleet on the real backend and follows the run. */
export function GhostFleetCard({ apiBaseUrl }: { apiBaseUrl: string | null }) {
  const { run, start } = useGhostFleet(apiBaseUrl);
  const now = useNow();
  const [key, setKey] = useState(readDemoKey);
  const busy = run.state === 'starting' || run.state === 'running';
  const elapsed = run.startedMs ? Math.max(0, Math.round((now - run.startedMs) / 1000)) : 0;
  const mmss = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
  const begin = () => {
    const k = key.trim();
    if (k) saveDemoKey(k);
    void start(k === '' ? null : k);
  };
  return (
    <section
      aria-labelledby="gf-h"
      className="glass glass-glow rounded-[14px] p-4"
      data-testid="ghost-card"
    >
      <h2 id="gf-h" className="label-caps text-ink-600">
        Ghost Fleet
      </h2>
      <p className="mt-1.5 text-[14px] leading-snug text-ink-800">
        300 simulated vehicles drive the Yamuna Expressway through the real AWS pipeline. A queue
        forms and the warning wave spreads. Everything is marked SIMULATED.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button
          size="md"
          data-testid="ghost-run"
          disabled={!apiBaseUrl || busy}
          onClick={begin}
          className={cn((!apiBaseUrl || busy) && 'pointer-events-none opacity-60')}
        >
          {run.state === 'starting'
            ? 'Starting'
            : run.state === 'running'
              ? 'Running'
              : 'Run Ghost Fleet'}
        </Button>
        {run.state === 'running' && (
          <span className="tabular text-[13px] text-ink-600" data-testid="ghost-elapsed">
            {mmss} elapsed
          </span>
        )}
      </div>
      {(run.state === 'running' || run.state === 'starting') && (
        <div className="mt-3" data-testid="ghost-progress">
          <ProgressBar
            value={
              run.progress ?? (run.state === 'starting' ? 0.03 : Math.min(0.95, elapsed / 300))
            }
            label="Ghost Fleet progress"
          />
          {run.message && <p className="mt-2 text-[12px] text-ink-600">{run.message}</p>}
        </div>
      )}
      {run.state === 'done' && (
        <p className="mt-3 text-[13px] font-medium text-safe-strong" data-testid="ghost-done">
          Run finished. The history stays on the timeline.
        </p>
      )}
      {run.state === 'failed' && (
        <div className="mt-3" role="alert" data-testid="ghost-error">
          <p className="text-[13px] text-critical-strong">{run.message}</p>
          {run.needsKey && (
            <label className="mt-2 block text-[13px] text-ink-800">
              Demo key
              <input
                type="password"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                className="mt-1 block min-h-10 w-full rounded-[8px] border border-mist-300 bg-white/80 px-3"
                autoComplete="off"
              />
            </label>
          )}
        </div>
      )}
    </section>
  );
}

export function SelectedVehicleCard() {
  const sid = useControlStore((s) => s.selectedSid);
  const mode = useControlStore((s) => s.followMode);
  const stop = useControlStore((s) => s.setFollowMode);
  const now = useNow(500);
  if (!sid || mode !== 'vehicle') return null;
  const t = vehicleBook.get(sid);
  const kmh = t ? Math.round(t.speedMps * 3.6) : null;
  return (
    <section
      aria-label="Followed vehicle"
      data-testid="vehicle-card"
      className="glass rounded-[14px] p-4"
      style={{
        boxShadow: '0 0 0 2px rgb(14 118 255 / 0.55), 0 20px 40px -22px rgb(14 118 255 / 0.6)',
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="label-caps flex items-center gap-2 text-brand-700">
          <Navigation className="size-4" aria-hidden /> Following
        </p>
        <button
          type="button"
          onClick={() => stop('off')}
          data-testid="vehicle-stop"
          className="btn3d btn3d-glass inline-flex min-h-9 items-center gap-1.5 rounded-[8px] px-3 text-[13px] font-semibold"
          {...tiltHandlers}
        >
          <X className="size-4" aria-hidden /> Stop
        </button>
      </div>
      <p className="mt-1 text-[20px] font-medium text-ink-900">
        {t
          ? t.src === 'phone'
            ? 'Phone'
            : t.src === 'ghost'
              ? 'Ghost Fleet vehicle'
              : 'Vehicle'
          : 'Vehicle'}{' '}
        <span className="tabular text-[14px] text-ink-600">{sid.slice(0, 8)}</span>
      </p>
      <p className="tabular mt-1 text-[14px] text-ink-800" data-testid="vehicle-speed">
        {kmh === null
          ? 'Out of range (replay)'
          : `${kmh} km/h · ${formatChainageKm(t!.chainageM)} · ${formatAgo(now, t!.recvMs)}`}
      </p>
      <p className="mt-1 text-[12px] text-ink-600">
        The camera chases this vehicle, heading-up. Drag the map to stop.
      </p>
    </section>
  );
}

function cwLabel(corridor: Corridor | null, corridorId: string, cw: string): string {
  if (corridor && corridor.id === corridorId) {
    const w = corridor.carriageways.find((c) => c.id === cw);
    if (w) return w.towards;
  }
  return cw.toUpperCase();
}

function itemColor(status: string): [number, number, number] {
  const s =
    status === 'OPEN' || status === 'ESCALATED'
      ? 'GROWING'
      : status === 'ACKED'
        ? 'CONFIRMED'
        : status === 'CLOSED'
          ? 'CLEARED'
          : (status as 'CANDIDATE');
  const [r, g, b] = hazardColor(s);
  return [r, g, b];
}

export function IncidentFeed({ corridor }: { corridor: Corridor | null }) {
  const now = useNow();
  const history = useControlStore((s) => s.hazardHistory);
  const incidents = useControlStore((s) => s.incidents);
  const selectedHazard = useControlStore((s) => s.selectedHazardId);
  const feed = useMemo(() => buildFeed(history, incidents), [history, incidents]);

  const focus = (item: FeedItem) => {
    const st = useControlStore.getState();
    if (item.corridor !== st.corridorId) st.setCorridor(item.corridor);
    st.selectHazard(item.hazardId);
    st.requestCamera({
      kind: 'queue',
      corridor: item.corridor,
      cw: item.cw,
      tailM: item.chainageM,
      headM: item.headM,
    });
  };

  return (
    <section aria-labelledby="feed-h" className="min-h-0">
      <h2 id="feed-h" className="label-caps mb-2 flex items-center justify-between text-ink-600">
        <span>Incidents and hazards</span>
        <span className="tabular text-ink-400">{feed.length}</span>
      </h2>
      {feed.length === 0 ? (
        <div className="glass rounded-[12px] p-4 text-[14px] text-ink-600" data-testid="feed-empty">
          No hazards yet. When a vehicle stops in the fog, it appears here within a second.
        </div>
      ) : (
        <ul
          className="flex flex-col gap-2"
          data-testid="incident-feed"
          role="log"
          aria-live="polite"
        >
          {feed.map((item) => {
            const [r, g, b] = itemColor(item.status);
            const picked = item.hazardId === selectedHazard;
            return (
              <li key={item.key}>
                <button
                  type="button"
                  data-testid="incident-item"
                  data-status={item.status}
                  data-selected={picked}
                  onClick={() => focus(item)}
                  className={cn(
                    'btn3d btn3d-glass flex w-full items-stretch gap-3 rounded-[12px] p-3 text-left',
                    picked && 'ring-2 ring-brand-500',
                  )}
                  aria-label={`${item.kind === 'incident' ? 'Incident' : 'Hazard'} ${STATUS_TEXT[item.status] ?? item.status} at ${formatChainageKm(item.chainageM)}. Fly the camera to the queue.`}
                  {...tiltHandlers}
                >
                  <span
                    aria-hidden
                    className="w-1.5 shrink-0 rounded-full"
                    style={{
                      background: `rgb(${r} ${g} ${b})`,
                      boxShadow: `0 0 12px rgb(${r} ${g} ${b} / 0.6)`,
                    }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-[15px] font-semibold text-ink-900">
                        {STATUS_TEXT[item.status] ?? item.status}
                        <span className="font-normal text-ink-600">
                          {item.kind === 'incident' ? ' · incident' : ' · hazard'}
                        </span>
                      </span>
                      {item.demo ? <Badge kind="SIMULATED" /> : <Badge kind="LIVE" />}
                    </span>
                    <span className="tabular mt-1 block text-[13px] text-ink-700">
                      {formatChainageKm(item.chainageM)} ·{' '}
                      {cwLabel(corridor, item.corridor, item.cw)} · {item.vehicles}{' '}
                      {item.vehicles === 1 ? 'vehicle' : 'vehicles'}
                    </span>
                    <span className="mt-0.5 block text-[12px] text-ink-600">
                      {formatAgo(now, item.tMs)} · tap to fly to the queue
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function FogReadout({ corridorId }: { corridorId: string }) {
  const fog = useControlStore((s) => s.fog[corridorId]);
  const sum = useMemo(() => summarizeFog(fog), [fog]);
  const now = useNow(5000);
  return (
    <section aria-labelledby="fog-h">
      <h2 id="fog-h" className="label-caps mb-2 text-ink-600">
        Fog on this corridor
      </h2>
      <div className="glass rounded-[12px] p-4" data-testid="fog-readout">
        {!sum ? (
          <p className="text-[14px] text-ink-600">No fog estimate for this corridor yet.</p>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <CloudFog className="size-7 text-brand-700" aria-hidden />
              <div>
                <p
                  className="text-[20px] font-medium leading-tight text-ink-900"
                  data-testid="fog-category"
                >
                  {FOG_LABEL_EN[sum.worst]}
                </p>
                <p className="tabular text-[13px] text-ink-600">
                  Lowest visibility {formatInt(sum.minVisibilityM)} m (±{' '}
                  {formatInt(sum.uncertaintyM)} m) · {fogRangeText(sum.worst)}
                </p>
              </div>
            </div>
            <div
              className="mt-3 flex h-3 overflow-hidden rounded-full border border-white/70"
              role="img"
              aria-label={`Fog along the corridor, ${sum.bandCount} segments of 2 km; worst ${FOG_LABEL_EN[sum.worst]}`}
            >
              {sum.strip.map((b) => (
                <span
                  key={b.band}
                  className="h-full flex-1"
                  style={{ background: FOG_STRIP_COLOR[b.category] }}
                />
              ))}
            </div>
            <p className="mt-3 text-[13px] text-ink-700">
              <span className="label-caps mr-2 text-ink-600">Sources</span>
              {sum.sources.length === 0
                ? 'none'
                : sum.sources.map((s) => SOURCE_LABEL[s]).join(', ')}
            </p>
            {sum.stations.length > 0 && (
              <ul className="mt-2 text-[13px] text-ink-700">
                {sum.stations.map((st) => (
                  <li key={st.icao} className="tabular">
                    {st.icao}: {formatInt(st.visibilityM)} m, {formatAgo(now, st.obsMs)}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
}

export function Legend() {
  const items: Array<[string, string]> = [
    ['#0e76ff', 'Direction of travel'],
    ['#16a34a', 'Free flow'],
    ['#f08c00', 'Slow'],
    ['#e5484d', 'Jam'],
    ['#8fb0d9', 'Fog'],
  ];
  return (
    <ul
      className="border border-white/80 bg-white/90 shadow-[0_1px_0_rgb(255_255_255/0.95)_inset,0_14px_30px_-14px_rgb(40_70_130/0.45)] flex flex-wrap gap-x-4 gap-y-1 rounded-[10px] px-3 py-2 text-[12px] text-ink-900"
      aria-label="Map legend"
    >
      {items.map(([c, l]) => (
        <li key={l} className="flex items-center gap-1.5">
          <span aria-hidden className="h-1.5 w-4 rounded-full" style={{ background: c }} />
          {l}
        </li>
      ))}
    </ul>
  );
}
