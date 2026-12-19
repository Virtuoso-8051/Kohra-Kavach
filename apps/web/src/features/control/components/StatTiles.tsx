/** Stat tiles: vehicles protected now (hero), active hazards, alerts, detect-to-screen latency. */
import { AlertTriangle, Radio, ShieldCheck, Timer } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../../lib/cn';
import { latencyStats, recentAlertCount, useControlStore } from '../store';
import { AnimatedNumber } from './AnimatedNumber';
import { useActiveHazards, useNow, useProtected } from './hooks';

function Tile({
  icon,
  label,
  children,
  hint,
  testId,
  tone,
}: {
  icon: ReactNode;
  label: string;
  children: ReactNode;
  hint?: ReactNode;
  testId: string;
  tone?: 'critical' | 'brand';
}) {
  return (
    <div className={cn('kk-tile', tone === 'critical' && 'kk-tile-critical')} data-testid={testId}>
      <p className="label-caps flex items-center gap-2 text-ink-600">
        <span aria-hidden className={tone === 'critical' ? 'text-critical' : 'text-brand-600'}>
          {icon}
        </span>
        {label}
      </p>
      <div className="mt-2 text-[30px] font-medium leading-none tracking-tight text-ink-900 tabular">
        {children}
      </div>
      {hint && <p className="mt-1.5 text-[12px] leading-snug text-ink-600">{hint}</p>}
    </div>
  );
}

/** The hero tile: how many vehicles Kohra Kavach is protecting right now. */
export function ProtectedTile() {
  const p = useProtected();
  return (
    <section aria-labelledby="prot-h" className="kk-hero-tile" data-testid="kpi-vehicles">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="prot-h" className="label-caps flex items-center gap-2 text-brand-700">
            <ShieldCheck className="size-4" aria-hidden /> Vehicles protected now
          </h2>
          <p className="mt-2 text-[52px] font-medium leading-none tracking-tight text-ink-900 tabular">
            <AnimatedNumber value={p.total} testId="kpi-vehicles-value" />
          </p>
        </div>
        <span className="kk-live-pill" aria-hidden>
          <span className="kk-live-dot" /> LIVE
        </span>
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-ink-800">
        <li className="flex items-center gap-2" data-testid="kpi-real">
          <span aria-hidden className="kk-swatch-real" />
          <span className="tabular font-semibold">{p.real}</span> real phones
        </li>
        <li className="flex items-center gap-2" data-testid="kpi-virtual">
          <span aria-hidden className="kk-swatch-virtual" />
          <span className="tabular font-semibold">{p.virtual}</span> Ghost Fleet virtual
        </li>
      </ul>
      <p className="mt-1.5 text-[12px] text-ink-600">
        Online devices heard in the last 10 s, on any road.
      </p>
    </section>
  );
}

export function Kpis() {
  const now = useNow();
  const active = useActiveHazards();
  const history = useControlStore((s) => s.hazardHistory);
  const incidents = useControlStore((s) => s.incidents);
  const samples = useControlStore((s) => s.latencySamples);
  const alerts = recentAlertCount(history, incidents, now);
  const lat = latencyStats(samples);
  return (
    <div className="grid grid-cols-3 gap-2.5" data-testid="kpis">
      <Tile
        testId="kpi-hazards"
        icon={<AlertTriangle className="size-4" />}
        label="Hazards"
        hint={active.length === 0 ? 'Roads are clear' : 'Stopped traffic now'}
        {...(active.length > 0 ? { tone: 'critical' as const } : {})}
      >
        <AnimatedNumber value={active.length} testId="kpi-hazards-value" />
      </Tile>
      <Tile
        testId="kpi-alerts"
        icon={<Radio className="size-4" />}
        label="Alerts 10 min"
        hint="Hazards first seen"
      >
        <AnimatedNumber value={alerts} testId="kpi-alerts-value" />
      </Tile>
      <Tile
        testId="kpi-latency"
        icon={<Timer className="size-4" />}
        label="Detect→screen"
        hint={
          lat
            ? `phone report → this map · p50 · p95 ${Math.round(lat.p95)} · n ${lat.n}`
            : 'phone report → this map · p50 · p95 · n'
        }
      >
        {lat ? (
          <>
            <AnimatedNumber value={Math.round(lat.p50)} testId="kpi-latency-value" />
            <span className="ml-1 text-[15px] text-ink-600">ms</span>
          </>
        ) : (
          <span className="text-ink-400">—</span>
        )}
      </Tile>
    </div>
  );
}
