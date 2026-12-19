/**
 * Officer action: one toggle button, "Run Ghost Fleet" <-> "Stop Ghost Fleet". Starting switches the
 * map to the Yamuna Expressway and flies to the fleet. The fleet's vehicles are virtual and are
 * labelled as such everywhere (hollow rings on the map, a "virtual" tag on their incidents).
 */
import { Loader2, Play, Square } from 'lucide-react';
import { useState } from 'react';
import { tiltHandlers } from '../../../components/Button';
import { cn } from '../../../lib/cn';
import { focusFleet, readDemoKey, saveDemoKey, useGhostFleet } from '../ghostFleet';
import { useControlStore } from '../store';
import { useNow } from './hooks';

/** ?mock=1: the toggle drives the scripted test fleet instead of the backend. */
function useMockFleet() {
  const run = useControlStore((s) => s.run);
  const setRun = useControlStore((s) => s.setRun);
  return {
    run,
    start: async () => {
      focusFleet();
      setRun({ state: 'running', runId: 'mock-run', startedMs: Date.now(), progress: 0.03 });
    },
    stop: async () => {
      setRun({ ...run, state: 'stopping' });
      setTimeout(() => setRun({ state: 'stopped', runId: 'mock-run', progress: 1 }), 1200);
    },
  };
}

export function GhostFleetCard({
  apiBaseUrl,
  mock = false,
}: {
  apiBaseUrl: string | null;
  mock?: boolean;
}) {
  const live = useGhostFleet(mock ? null : apiBaseUrl);
  const fake = useMockFleet();
  const { run, start, stop } = mock ? fake : live;
  const enabled = mock || Boolean(apiBaseUrl);
  const now = useNow();
  const [key, setKey] = useState(readDemoKey);
  const running = run.state === 'running';
  const busy = run.state === 'starting' || run.state === 'stopping';
  const elapsed = run.startedMs ? Math.max(0, Math.round((now - run.startedMs) / 1000)) : 0;
  const mmss = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
  const demoKey = () => {
    const k = key.trim();
    if (k) saveDemoKey(k);
    return k === '' ? null : k;
  };
  const onClick = () => {
    if (running) void stop(demoKey());
    else if (!busy) void start(demoKey());
  };
  const progress =
    run.progress ?? (running ? Math.min(0.97, elapsed / 300) : run.state === 'starting' ? 0.03 : 0);
  const label =
    run.state === 'starting'
      ? 'Starting…'
      : run.state === 'stopping'
        ? 'Stopping…'
        : running
          ? 'Stop Ghost Fleet'
          : 'Run Ghost Fleet';

  return (
    <section
      aria-labelledby="gf-h"
      className="kk-card"
      data-testid="ghost-card"
      data-state={run.state}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="gf-h" className="label-caps text-ink-600">
          Ghost Fleet · Yamuna Expressway
        </h2>
        <span className="kk-virtual-tag">virtual vehicles</span>
      </div>
      <p className="mt-1.5 text-[13.5px] leading-snug text-ink-800">
        300 virtual vehicles drive through the real AWS pipeline: a stop in the fog, the queue
        behind it and the warning travelling back to approaching drivers.
      </p>
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          data-testid="ghost-run"
          data-action={running ? 'stop' : 'run'}
          disabled={!enabled || busy}
          aria-pressed={running}
          onClick={onClick}
          className={cn(
            'btn3d inline-flex min-h-12 flex-1 items-center justify-between gap-3 rounded-[12px] pl-4 pr-1.5 text-[15px] font-semibold disabled:cursor-not-allowed',
            running || run.state === 'stopping' ? 'kk-btn-stop' : 'btn3d-primary',
            (!enabled || busy) && 'opacity-75',
          )}
          {...tiltHandlers}
        >
          <span className="flex items-center gap-2">
            {busy ? (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : running ? (
              <Square className="size-4 fill-current" aria-hidden />
            ) : (
              <Play className="size-4 fill-current" aria-hidden />
            )}
            {label}
          </span>
          {(running || run.state === 'stopping') && (
            <span
              className="tabular rounded-[8px] bg-white/20 px-2.5 py-1.5 text-[14px]"
              data-testid="ghost-elapsed"
            >
              {mmss}
            </span>
          )}
        </button>
        {(running || run.state === 'stopping') && (
          <button
            type="button"
            onClick={focusFleet}
            className="btn3d btn3d-glass min-h-12 rounded-[12px] px-3 text-[13px] font-semibold"
            title="Fly the camera to the fleet"
            {...tiltHandlers}
          >
            Show
          </button>
        )}
      </div>
      {(running || busy) && (
        <div className="mt-3" data-testid="ghost-progress">
          <div
            role="progressbar"
            aria-label="Ghost Fleet progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            className="h-2 overflow-hidden rounded-full bg-white/70 shadow-[inset_0_1px_2px_rgb(40_70_130/0.25)]"
          >
            <div
              className="kk-progress h-full rounded-full transition-[width] duration-700"
              style={{ width: `${Math.round(Math.min(1, Math.max(0.03, progress)) * 100)}%` }}
            />
          </div>
          {run.message && <p className="mt-2 text-[12px] text-ink-600">{run.message}</p>}
        </div>
      )}
      {run.state === 'done' && (
        <p className="mt-3 text-[13px] font-medium text-safe-strong" data-testid="ghost-done">
          Run finished. Run it again any time.
        </p>
      )}
      {run.state === 'stopped' && (
        <p className="mt-3 text-[13px] font-medium text-ink-800" data-testid="ghost-stopped">
          Stopped. The fleet no longer publishes; its hazards clear on their own.
        </p>
      )}
      {(run.state === 'failed' || run.needsKey) && (
        <div className="mt-3" role="alert" data-testid="ghost-error">
          {run.message && <p className="text-[13px] text-critical-strong">{run.message}</p>}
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
