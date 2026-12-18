/** Right-hand panel: KPIs, incident feed, fog readout, connection state. Light design system. */
import type { Corridor } from '@kk/core/protocol';
import { AlertTriangle, CloudFog, Radio, Truck } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Badge } from '../../components/Badge';
import { Card } from '../../components/Card';
import { cn } from '../../lib/cn';
import { FOG_LABEL_EN, fogRangeText } from '../../lib/fog';
import { formatInt } from '../../lib/format';
import { useRealtimeStore, type RealtimeStatus } from '../../lib/realtime';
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
function useNow(periodMs = 1000): number {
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
  const info = mock
    ? { label: 'Scripted demo feed', tone: 'info' as const }
    : CONNECTION_TEXT[status];
  return (
    <span
      data-testid="conn-chip"
      data-state={mock ? 'mock' : status}
      role="status"
      className="inline-flex min-h-8 items-center gap-2 rounded-full border border-mist-200 bg-white px-3 text-[13px] font-medium text-ink-900"
    >
      <span aria-hidden className={cn('size-2 rounded-full', TONE_DOT[info.tone])} />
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
    <Card className="p-4" data-testid={testId}>
      <p className="label-caps flex items-center gap-2 text-ink-600">
        <span aria-hidden className="text-ink-400">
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
    </Card>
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

function SourceBadge({ demo }: { demo: boolean }) {
  return demo ? <Badge kind="SIMULATED" /> : <Badge kind="LIVE" />;
}

export function Provenance() {
  const now = useNow();
  const { simulated, real } = vehicleBook.provenance(now);
  const history = useControlStore((s) => s.hazardHistory);
  const hazards = Object.values(history);
  const simHaz = hazards.some((h) => h.demo);
  const realHaz = hazards.some((h) => !h.demo);
  const anySim = simulated > 0 || simHaz;
  const anyReal = real > 0 || realHaz;
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="provenance">
      {anyReal && <Badge kind="LIVE" />}
      {anySim && <Badge kind="SIMULATED" />}
      {!anySim && !anyReal && <span className="text-[13px] text-ink-600">Waiting for data</span>}
    </div>
  );
}

function cwLabel(corridor: Corridor | null, corridorId: string, cw: string): string {
  if (corridor && corridor.id === corridorId) {
    const w = corridor.carriageways.find((c) => c.id === cw);
    if (w) return w.towards;
  }
  return cw.toUpperCase();
}

export function IncidentFeed({
  corridor,
  onFocus,
}: {
  corridor: Corridor | null;
  onFocus(item: FeedItem): void;
}) {
  const now = useNow();
  const history = useControlStore((s) => s.hazardHistory);
  const incidents = useControlStore((s) => s.incidents);
  const feed = useMemo(() => buildFeed(history, incidents), [history, incidents]);
  return (
    <section aria-labelledby="feed-h" className="min-h-0">
      <h2 id="feed-h" className="label-caps mb-2 flex items-center justify-between text-ink-600">
        <span>Incidents and hazards</span>
        <span className="tabular text-ink-400">{feed.length}</span>
      </h2>
      {feed.length === 0 ? (
        <Card className="p-4 text-[14px] text-ink-600" data-testid="feed-empty">
          No hazards yet. When a vehicle stops in the fog, it appears here within a second.
        </Card>
      ) : (
        <ul
          className="flex flex-col gap-2"
          data-testid="incident-feed"
          role="log"
          aria-live="polite"
        >
          {feed.map((item) => {
            const [r, g, b] = hazardColor(
              item.status === 'OPEN' || item.status === 'ESCALATED'
                ? 'GROWING'
                : item.status === 'ACKED'
                  ? 'CONFIRMED'
                  : item.status === 'CLOSED'
                    ? 'CLEARED'
                    : (item.status as 'CANDIDATE'),
            );
            return (
              <li key={item.key}>
                <button
                  type="button"
                  data-testid="incident-item"
                  data-status={item.status}
                  onClick={() => onFocus(item)}
                  className="group flex w-full items-stretch gap-3 rounded-[6px] border border-mist-200 bg-white p-3 text-left transition-shadow hover:shadow-card focus-visible:outline-offset-2"
                  aria-label={`${item.kind === 'incident' ? 'Incident' : 'Hazard'} ${STATUS_TEXT[item.status] ?? item.status} at ${formatChainageKm(item.chainageM)}. Show on map.`}
                >
                  <span
                    aria-hidden
                    className="w-1 shrink-0 rounded-full"
                    style={{ background: `rgb(${r} ${g} ${b})` }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-[15px] font-medium text-ink-900">
                        {STATUS_TEXT[item.status] ?? item.status}
                        <span className="text-ink-600">
                          {item.kind === 'incident' ? ' · incident' : ' · hazard'}
                        </span>
                      </span>
                      <SourceBadge demo={item.demo} />
                    </span>
                    <span className="tabular mt-1 block text-[13px] text-ink-600">
                      {formatChainageKm(item.chainageM)} ·{' '}
                      {cwLabel(corridor, item.corridor, item.cw)} · {item.vehicles}{' '}
                      {item.vehicles === 1 ? 'vehicle' : 'vehicles'}
                    </span>
                    <span className="mt-0.5 block text-[12px] text-ink-400">
                      {formatAgo(now, item.tMs)}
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
      <Card className="p-4" data-testid="fog-readout">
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
              className="mt-3 flex h-3 overflow-hidden rounded-[2px] border border-mist-200"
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
            <p className="mt-3 text-[13px] text-ink-600">
              <span className="label-caps mr-2 text-ink-400">Sources</span>
              {sum.sources.length === 0
                ? 'none'
                : sum.sources.map((s) => SOURCE_LABEL[s]).join(', ')}
            </p>
            {sum.stations.length > 0 && (
              <ul className="mt-2 text-[13px] text-ink-600">
                {sum.stations.map((st) => (
                  <li key={st.icao} className="tabular">
                    {st.icao}: {formatInt(st.visibilityM)} m, {formatAgo(now, st.obsMs)}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Card>
    </section>
  );
}

export function Legend() {
  const items: Array<[string, string]> = [
    ['#16a34a', 'Free flow'],
    ['#f08c00', 'Slow'],
    ['#e5484d', 'Jam'],
    ['#4f7db8', 'Fog'],
  ];
  return (
    <ul
      className="flex flex-wrap gap-x-4 gap-y-1 rounded-[6px] border border-mist-200 bg-white/95 px-3 py-2 text-[12px] text-ink-900 shadow-card"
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
