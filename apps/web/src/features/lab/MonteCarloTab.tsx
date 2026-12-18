/**
 * Monte Carlo tab: impact curves (mean collisions vs adoption, 95% CI) per visibility. The AWS run
 * (Step Functions Distributed Map, 16,800 simulations) is started with POST /v1/montecarlo and
 * polled; when it is not available the same engine runs a small grid in a Web Worker so the chart is
 * always there, clearly labelled as computed in the browser.
 */
import type { MonteCarloAggregate } from '@kk/core/sim';
import { CloudCog, Cpu } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CartesianGrid,
  ErrorBar,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Badge } from '../../components/Badge';
import { cn } from '../../lib/cn';
import { usePrefersReducedMotion, useRuntimeConfig } from '../../lib/hooks';
import {
  buildChart,
  buildReductionTable,
  headlineStat,
  errKey,
  formatPercentChange,
  meanKey,
  totalRuns,
} from './chartData';
import { LOCAL_GRID } from './localMonteCarlo';
import { getResult, getRunStatus, parseResult, startMonteCarlo } from './mcApi';
import type { McWorkerResponse } from './mc.worker';

const SERIES_COLORS = ['#0e76ff', '#0b0f14', '#f08c00', '#16a34a', '#e5484d', '#8a94a3'];
const CACHE_KEY = 'kk-lab-mc-v1';
const KEY_STORAGE = 'kk-lab-demo-key';
const POLL_MS = 2500;

type Source = 'browser' | 'aws';

interface Shown {
  readonly source: Source;
  readonly aggregate: MonteCarloAggregate;
  readonly runs: number;
  readonly runId?: string;
}

type LocalState =
  | { status: 'idle' }
  | { status: 'running'; done: number; total: number }
  | { status: 'ready' }
  | { status: 'error'; message: string };

type RemoteState =
  | { status: 'idle' }
  | { status: 'running'; runId: string | null; progress: number | null; note: string }
  | { status: 'done' }
  | { status: 'unavailable'; message: string };

function readCache(): Shown | null {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw) as { aggregate?: MonteCarloAggregate; runs?: number };
    if (!j.aggregate || !Array.isArray(j.aggregate.configs) || j.aggregate.configs.length === 0)
      return null;
    return {
      source: 'browser',
      aggregate: j.aggregate,
      runs: j.runs ?? totalRuns(j.aggregate.configs),
    };
  } catch {
    return null;
  }
}

function useLocalMonteCarlo(enabled: boolean): { state: LocalState; result: Shown | null } {
  const [state, setState] = useState<LocalState>({ status: 'idle' });
  const [result, setResult] = useState<Shown | null>(null);
  useEffect(() => {
    if (!enabled) return;
    setState({ status: 'running', done: 0, total: 0 });
    const cached = readCache();
    if (cached) {
      setResult(cached);
      setState({ status: 'ready' });
      return;
    }
    let worker: Worker;
    try {
      worker = new Worker(new URL('./mc.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      setState({ status: 'error', message: 'Web Workers are not available in this browser.' });
      return;
    }
    worker.addEventListener('message', (e: MessageEvent<McWorkerResponse>) => {
      const m = e.data;
      if (m.type === 'progress') setState({ status: 'running', done: m.done, total: m.total });
      else if (m.type === 'result') {
        setResult({ source: 'browser', aggregate: m.aggregate, runs: m.runs });
        setState({ status: 'ready' });
        try {
          sessionStorage.setItem(
            CACHE_KEY,
            JSON.stringify({ aggregate: m.aggregate, runs: m.runs }),
          );
        } catch {
          // storage full or blocked: the chart still works
        }
      } else setState({ status: 'error', message: m.message });
    });
    worker.addEventListener('error', (e) =>
      setState({ status: 'error', message: e.message || 'The simulation worker failed.' }),
    );
    worker.postMessage({ type: 'run' });
    return () => {
      worker.postMessage({ type: 'cancel' });
      worker.terminate();
    };
  }, [enabled]);
  return { state, result };
}

export function MonteCarloTab() {
  const cfg = useRuntimeConfig();
  const reduce = usePrefersReducedMotion();
  const [useBrowser, setUseBrowser] = useState(false);
  const local = useLocalMonteCarlo(useBrowser);
  const [bundled, setBundled] = useState<Shown | null>(null);
  useEffect(() => {
    let live = true;
    // The real 16,800-run AWS result (run mc-202612181039-3effa0ce), shipped with the app.
    void import('./data/aws-monte-carlo.json').then((m) => {
      const doc = parseResult(m.default);
      if (live && doc) {
        setBundled({
          source: 'aws',
          aggregate: doc.aggregate,
          runs: doc.totalRuns ?? totalRuns(doc.aggregate.configs),
          runId: (m.default as { runId?: string }).runId ?? 'mc-202612181039-3effa0ce',
        });
      }
    });
    return () => {
      live = false;
    };
  }, []);
  const [remote, setRemote] = useState<RemoteState>({ status: 'idle' });
  const [remoteResult, setRemoteResult] = useState<Shown | null>(null);
  const [demoKey, setDemoKey] = useState(() => {
    try {
      return sessionStorage.getItem(KEY_STORAGE) ?? '';
    } catch {
      return '';
    }
  });
  const cancelled = useRef(false);
  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
    };
  }, []);

  const apiBase = cfg.status === 'ready' ? cfg.config.apiBaseUrl : null;

  const runOnAws = useCallback(async () => {
    if (!apiBase) return;
    try {
      sessionStorage.setItem(KEY_STORAGE, demoKey);
    } catch {
      // ignore
    }
    setRemote({
      status: 'running',
      runId: null,
      progress: null,
      note: 'Starting the Step Functions run',
    });
    const started = await startMonteCarlo(apiBase, demoKey.trim() === '' ? null : demoKey.trim());
    if (!started.ok) {
      setRemote({ status: 'unavailable', message: started.message });
      return;
    }
    const runId = started.value.runId;
    let status = started.value;
    for (;;) {
      if (cancelled.current) return;
      if (status.status === 'FAILED') {
        setRemote({ status: 'unavailable', message: status.error ?? 'The AWS run failed.' });
        return;
      }
      if (status.status === 'SUCCEEDED') break;
      setRemote({
        status: 'running',
        runId,
        progress: status.progress ?? null,
        note: 'Simulating on AWS',
      });
      await new Promise((r) => setTimeout(r, POLL_MS));
      const next = await getRunStatus(apiBase, runId);
      if (!next.ok) {
        setRemote({ status: 'unavailable', message: next.message });
        return;
      }
      status = next.value;
    }
    const res = await getResult(apiBase, runId);
    if (!res.ok) {
      setRemote({ status: 'unavailable', message: res.message });
      return;
    }
    setRemoteResult({
      source: 'aws',
      aggregate: res.value.aggregate,
      runs: res.value.totalRuns ?? totalRuns(res.value.aggregate.configs),
    });
    setRemote({ status: 'done' });
  }, [apiBase, demoKey]);

  const shown: Shown | null = remoteResult ?? (useBrowser ? local.result : bundled);
  const [density, setDensity] = useState<number | undefined>(undefined);
  const chart = useMemo(
    () => (shown ? buildChart(shown.aggregate, density) : null),
    [shown, density],
  );
  const table = useMemo(
    () => (shown && chart ? buildReductionTable(shown.aggregate, chart.density) : []),
    [shown, chart],
  );

  const stat = useMemo(
    () => (shown ? headlineStat(shown.aggregate, chart?.density ?? 20) : null),
    [shown, chart],
  );

  const awsDisabledReason =
    cfg.status === 'loading' || cfg.status === 'idle'
      ? 'Loading configuration'
      : apiBase === null
        ? 'The backend is not configured in this environment'
        : null;

  return (
    <div data-testid="mc-tab" className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <section aria-label="Impact curves" className="glass rounded-[16px] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="label-caps text-ink-600">Impact curve</p>
            <h2 className="mt-1 text-[22px] font-medium tracking-tight text-ink-900">
              Collisions fall as more vehicles run Kavach
            </h2>
          </div>
          <Badge kind="SIMULATED" />
        </div>

        <p
          data-testid="mc-source"
          data-source={shown?.source ?? 'none'}
          className="mt-3 flex items-center gap-2 text-[14px] text-ink-800"
        >
          {shown?.source === 'aws' ? (
            <CloudCog className="size-4 text-brand-600" aria-hidden />
          ) : (
            <Cpu className="size-4 text-ink-600" aria-hidden />
          )}
          {shown
            ? shown.source === 'aws'
              ? `${shown.runs.toLocaleString('en-IN')} simulated pile-ups on AWS Step Functions${shown.runId ? ` (run ${shown.runId})` : ''}`
              : `Computed in your browser: ${shown.runs} simulations (${LOCAL_GRID.adoption.length} adoption levels × ${LOCAL_GRID.visibilityM.length} visibilities × ${LOCAL_GRID.seedsPerConfig} seeds)`
            : local.state.status === 'error'
              ? 'Could not compute the chart.'
              : useBrowser
                ? 'Computing in your browser'
                : 'Loading the AWS result'}
        </p>

        {local.state.status === 'running' && !shown && (
          <div className="mt-4" role="status" data-testid="mc-local-progress">
            <div className="h-2 overflow-hidden rounded-full bg-mist-200">
              <div
                className="h-full bg-brand-500 transition-[width]"
                style={{
                  width: `${local.state.total > 0 ? (local.state.done / local.state.total) * 100 : 3}%`,
                }}
              />
            </div>
            <p className="mt-2 text-[13px] text-ink-600">
              {local.state.total > 0
                ? `${local.state.done} of ${local.state.total} simulations`
                : 'Preparing the grid'}
            </p>
          </div>
        )}
        {local.state.status === 'error' && !shown && (
          <p role="alert" className="mt-3 text-[14px] text-critical-strong">
            {local.state.message}
          </p>
        )}

        {chart && shown && stat && (
          <p
            data-testid="mc-headline"
            className="mt-4 rounded-[12px] bg-white/60 px-4 py-3 text-[15px] text-ink-900"
          >
            At <strong>{stat.visibilityM} m</strong> visibility and {stat.density} vehicles per km
            per lane, collisions per run fall from{' '}
            <strong className="tabular text-critical-strong">{stat.from.toFixed(1)}</strong> (
            {stat.fromCi[0].toFixed(1)} to {stat.fromCi[1].toFixed(1)}) with no Kavach to{' '}
            <strong className="tabular text-safe-strong">{stat.to.toFixed(2)}</strong> (
            {stat.toCi[0].toFixed(2)} to {stat.toCi[1].toFixed(2)}) when every vehicle runs it,{' '}
            <strong>{formatPercentChange(stat.relativeChange)}</strong>. 95% confidence intervals.
          </p>
        )}
        {chart && shown && (
          <>
            <div
              data-testid="mc-chart"
              data-points={chart.rows.length}
              data-series={chart.visibilities.length}
              role="img"
              aria-label={`Mean collisions per run against adoption, at ${chart.density} vehicles per km per lane, for visibilities ${chart.visibilities.join(', ')} metres, with 95 percent confidence intervals.`}
              className="mt-4 h-[340px] w-full min-w-0 sm:h-[400px]"
            >
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <LineChart data={chart.rows} margin={{ top: 12, right: 24, bottom: 28, left: 8 }}>
                  <CartesianGrid stroke="#e1e5e9" strokeDasharray="2 4" />
                  <XAxis
                    dataKey="adoptionPct"
                    type="number"
                    domain={[0, 100]}
                    ticks={chart.rows.map((r) => r.adoptionPct)}
                    unit="%"
                    tick={{ fill: '#4b5563', fontSize: 12 }}
                    label={{
                      value: 'Vehicles running Kohra Kavach',
                      position: 'insideBottom',
                      offset: -16,
                      fill: '#4b5563',
                      fontSize: 12,
                    }}
                  />
                  <YAxis
                    tick={{ fill: '#4b5563', fontSize: 12 }}
                    label={{
                      value: 'Collisions per run (mean, 95% CI)',
                      angle: -90,
                      position: 'insideLeft',
                      offset: 10,
                      style: { textAnchor: 'middle' },
                      fill: '#4b5563',
                      fontSize: 12,
                    }}
                  />
                  <Tooltip
                    formatter={(v) => (typeof v === 'number' ? v.toFixed(1) : String(v))}
                    labelFormatter={(l) => `${l}% adoption`}
                  />
                  <Legend verticalAlign="top" height={28} />
                  {chart.visibilities.map((v, i) => (
                    <Line
                      key={v}
                      dataKey={meanKey(v)}
                      name={`Visibility ${v} m`}
                      stroke={SERIES_COLORS[i % SERIES_COLORS.length]}
                      strokeWidth={2.5}
                      dot={{ r: 3.5 }}
                      isAnimationActive={!reduce}
                      connectNulls
                    >
                      <ErrorBar
                        dataKey={errKey(v)}
                        width={5}
                        strokeWidth={1.5}
                        stroke={SERIES_COLORS[i % SERIES_COLORS.length]}
                      />
                    </Line>
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] text-ink-600">
              <span>
                {chart.runsPerConfig} seeds per point, same seeds at every adoption level (paired).
              </span>
              {chart.densities.length > 1 && (
                <label className="flex items-center gap-2">
                  <span className="label-caps">Density</span>
                  <select
                    data-testid="mc-density"
                    value={chart.density}
                    onChange={(e) => setDensity(Number(e.currentTarget.value))}
                    className="min-h-9 rounded-[10px] border border-ink-900/20 bg-white/70 px-2 text-ink-900"
                  >
                    {chart.densities.map((d) => (
                      <option key={d} value={d}>
                        {d} veh/km/lane
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            {table.length > 0 && (
              <div className="mt-5 overflow-x-auto">
                <table
                  data-testid="mc-table"
                  className="w-full min-w-[420px] text-left text-[14px]"
                >
                  <caption className="label-caps pb-2 text-left text-ink-600">
                    Change in collisions against 0% adoption, same seeds (95% CI)
                  </caption>
                  <thead>
                    <tr className="border-b border-mist-200 text-ink-600">
                      <th scope="col" className="py-2 pr-4 font-medium">
                        Adoption
                      </th>
                      {chart.visibilities.map((v) => (
                        <th key={v} scope="col" className="py-2 pr-4 font-medium">
                          V = {v} m
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {table.map((row) => (
                      <tr key={row.adoptionPct} className="border-b border-mist-200 last:border-0">
                        <th scope="row" className="tabular py-2 pr-4 font-medium text-ink-900">
                          {row.adoptionPct}%
                        </th>
                        {chart.visibilities.map((v) => {
                          const c = row.cells[v];
                          return (
                            <td key={v} className="tabular py-2 pr-4 text-ink-900">
                              {c ? (
                                <>
                                  <strong className="font-semibold">
                                    {formatPercentChange(c.relativeChange)}
                                  </strong>{' '}
                                  <span className="text-ink-600">
                                    ({formatPercentChange(c.relLow)} to{' '}
                                    {formatPercentChange(c.relHigh)})
                                  </span>
                                </>
                              ) : (
                                'n/a'
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      <aside aria-label="Run on AWS" className="h-fit glass rounded-[16px] p-4 sm:p-5">
        <p className="label-caps text-ink-600">Data source</p>
        <div
          role="radiogroup"
          aria-label="Data source"
          className="mt-2 flex overflow-hidden rounded-[10px] border border-ink-900/70 bg-white/60"
        >
          {(
            [
              [false, 'AWS, 16,800 runs'],
              [true, 'Your browser, 160 runs'],
            ] as const
          ).map(([browser, label]) => (
            <button
              key={label}
              type="button"
              role="radio"
              aria-checked={useBrowser === browser}
              data-testid={browser ? 'mc-source-browser' : 'mc-source-aws'}
              onClick={() => {
                setRemoteResult(null);
                setUseBrowser(browser);
              }}
              className={cn(
                'min-h-11 flex-1 px-2 text-[13.5px] font-medium transition-colors',
                useBrowser === browser ? 'bg-ink-900 text-white' : 'text-ink-900 hover:bg-white/80',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="label-caps mt-5 text-ink-600">Scale it up</p>
        <h2 className="mt-1 text-[20px] font-medium tracking-tight text-ink-900">
          Run it again on AWS
        </h2>
        <p className="mt-2 text-[14px] leading-relaxed text-ink-600">
          7 adoption levels × 4 visibilities × 3 densities × 200 seeds, fanned out by a Step
          Functions Distributed Map and aggregated with bootstrap confidence intervals. The chart
          here uses the same engine in your browser until the AWS result arrives.
        </p>
        <label className="mt-4 block text-[13px] text-ink-600">
          <span className="label-caps">Demo key (if the run asks for one)</span>
          <input
            type="password"
            autoComplete="off"
            data-testid="mc-demo-key"
            value={demoKey}
            onChange={(e) => setDemoKey(e.currentTarget.value)}
            className="mt-1 min-h-11 w-full rounded-[10px] border border-ink-900/20 bg-white/70 px-3 text-[15px] text-ink-900"
          />
        </label>
        <button
          type="button"
          data-testid="mc-run-aws"
          disabled={awsDisabledReason !== null || remote.status === 'running'}
          onClick={() => void runOnAws()}
          className={cn(
            'mt-4 inline-flex min-h-12 w-full items-center justify-between rounded-[2px] bg-ink-900 pl-5 text-[15px] font-medium text-white',
            'disabled:cursor-not-allowed disabled:opacity-45',
          )}
        >
          <span>
            {remote.status === 'running' ? 'Running on AWS' : 'Run 16,800 crashes on AWS'}
          </span>
          <span
            className="flex aspect-square min-h-12 items-center justify-center bg-brand-500"
            aria-hidden
          >
            <CloudCog className="size-5" />
          </span>
        </button>
        {awsDisabledReason && (
          <p className="mt-2 text-[13px] text-ink-600" data-testid="mc-aws-disabled">
            {awsDisabledReason}.
          </p>
        )}
        {remote.status === 'running' && (
          <div className="mt-4" role="status" data-testid="mc-aws-progress">
            <div className="h-2 overflow-hidden rounded-full bg-mist-200">
              <div
                className="h-full bg-brand-500 transition-[width]"
                style={{ width: `${Math.round((remote.progress ?? 0.03) * 100)}%` }}
              />
            </div>
            <p className="mt-2 text-[13px] text-ink-600">
              {remote.note}
              {remote.progress !== null ? `, ${Math.round(remote.progress * 100)}%` : ''}
              {remote.runId ? ` (run ${remote.runId})` : ''}
            </p>
          </div>
        )}
        {remote.status === 'unavailable' && (
          <p
            role="status"
            data-testid="mc-aws-unavailable"
            className="mt-3 rounded-[2px] border border-warning/40 bg-warning/10 p-3 text-[13px] text-ink-900"
          >
            {remote.message} Showing the {useBrowser ? 'in-browser' : 'saved AWS'} result instead.
          </p>
        )}
        {remote.status === 'done' && (
          <p role="status" className="mt-3 text-[13px] text-safe-strong">
            AWS result loaded.
          </p>
        )}
      </aside>
    </div>
  );
}
