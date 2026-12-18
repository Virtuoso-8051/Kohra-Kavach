/**
 * /lab: the Fog Lab. Two identical simulations (same seed, traffic and drivers), one without
 * Kohra Kavach and one with it, drawn side by side in 3D under physically based fog, plus a Monte
 * Carlo tab (AWS run with an in-browser fallback) and the parameter registry.
 *
 * Wire-up: lazy route 'lab' -> (await import('./features/lab/LabPage')).LabPage
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '../../components/Badge';
import { cn } from '../../lib/cn';
import { useDocumentTitle, usePrefersReducedMotion } from '../../lib/hooks';
import { ZERO_COUNTERS, countersAt, timeAtFraction } from './counters';
import { ControlsPanel } from './ControlsPanel';
import { Playback, type PlaybackRate } from './playback';
import { PlaybackBar, type PlaybackUi } from './PlaybackBar';
import { DEFAULT_SETTINGS, FRAME_DT_S, type LabSettings } from './protocol';
import type { CameraMode } from './scene/LabCanvas';
import { SplitScreen } from './SplitScreen';
import { useLabSim } from './useLabSim';

const MonteCarloTab = lazy(() =>
  import('./MonteCarloTab').then((m) => ({ default: m.MonteCarloTab })),
);
const ParamsTab = lazy(() => import('./ParamsTab').then((m) => ({ default: m.ParamsTab })));

type TabId = 'sim' | 'montecarlo' | 'params';
const TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: 'sim', label: 'Simulation' },
  { id: 'montecarlo', label: 'Monte Carlo' },
  { id: 'params', label: 'Parameters & Sources' },
];

function headlineOf(
  without: number,
  withKavach: number,
): { text: string; tone: 'good' | 'flat' | 'bad' } {
  const d = without - withKavach;
  if (d > 0) return { text: `${d} fewer ${d === 1 ? 'crash' : 'crashes'}`, tone: 'good' };
  if (d < 0) return { text: `${-d} more ${d === -1 ? 'crash' : 'crashes'}`, tone: 'bad' };
  return { text: 'No difference yet', tone: 'flat' };
}

export function LabPage() {
  useDocumentTitle('Fog Lab · Kohra Kavach');
  const reduceMotion = usePrefersReducedMotion();
  const [tab, setTab] = useState<TabId>('sim');
  const [settings, setSettings] = useState<LabSettings>(DEFAULT_SETTINGS);
  const [cameraMode, setCameraMode] = useState<CameraMode>('chase');
  const [reveal, setReveal] = useState(false);
  const sim = useLabSim(settings);

  const [playback] = useState(() => new Playback());
  useEffect(() => playback.attach(), [playback]);

  const [ui, setUi] = useState<PlaybackUi>({ timeS: 0, durationS: 0, playing: false, rate: 2 });
  useEffect(() => {
    let last = 0;
    return playback.subscribe(() => {
      const now = performance.now();
      if (playback.playing && now - last < 100) return;
      last = now;
      setUi({
        timeS: playback.timeS,
        durationS: playback.durationS,
        playing: playback.playing,
        rate: playback.rate,
      });
    });
  }, [playback]);

  // A finished run starts playback (or shows a static mid-pile-up frame for reduced motion).
  const startedRun = useRef(0);
  useEffect(() => {
    if (sim.status !== 'ready' || !sim.without || sim.runCount === startedRun.current) return;
    startedRun.current = sim.runCount;
    playback.setDuration((sim.without.frameCount - 1) * FRAME_DT_S);
    if (reduceMotion) {
      playback.pause();
      playback.seek(timeAtFraction(sim.without.collisions, 0.7) ?? 0);
    } else {
      playback.seek(0);
      playback.play();
    }
  }, [sim.status, sim.without, sim.runCount, playback, reduceMotion]);

  // The 3D views are unmounted off the Simulation tab: stop the clock too.
  useEffect(() => {
    if (tab !== 'sim') playback.pause();
  }, [tab, playback]);

  const ready = sim.status === 'ready' && sim.without !== null && sim.with !== null;
  const busy = sim.status === 'running';
  const tenth = Math.round(ui.timeS * 10) / 10;
  const cWithout = useMemo(
    () =>
      sim.without
        ? countersAt(sim.without.collisions, tenth, sim.without.highEnergyDeltaVMps)
        : ZERO_COUNTERS,
    [sim.without, tenth],
  );
  const cWith = useMemo(
    () =>
      sim.with
        ? countersAt(sim.with.collisions, tenth, sim.with.highEnergyDeltaVMps)
        : ZERO_COUNTERS,
    [sim.with, tenth],
  );
  const headline = headlineOf(cWithout.collisions, cWith.collisions);

  const firstImpact = useCallback(() => {
    const events = sim.without?.collisions ?? [];
    const first = events.length ? Math.min(...events.map((e) => e.tS)) : 0;
    playback.seek(Math.max(0, first - 4));
    playback.play();
  }, [sim.without, playback]);

  const openParams = useCallback(() => setTab('params'), []);

  return (
    <main
      id="main"
      data-testid="lab-page"
      data-status={sim.status}
      data-runtime={sim.runtime}
      data-time={ui.timeS.toFixed(1)}
      data-seed={settings.seed}
      className="mx-auto w-full max-w-[1520px] px-4 pb-16 pt-4 sm:px-6 lg:px-8"
    >
      <header className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
        <div className="max-w-4xl">
          <p className="label-caps flex items-center gap-2 text-ink-600">
            <span aria-hidden className="size-1.5 bg-brand-500" />
            Fog Lab
          </p>
          <h1 className="display-tight mt-2 text-[30px] text-ink-900 sm:text-[38px] lg:text-[44px]">
            The same fog, twice. Once with Kohra Kavach.
          </h1>
        </div>
        <div
          data-testid="headline"
          data-tone={headline.tone}
          aria-live="polite"
          className="min-w-[260px] rounded-[6px] border border-mist-200 bg-white px-5 py-3 shadow-card"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="label-caps text-ink-600">Difference at this moment</span>
            <Badge kind="SIMULATED" />
          </div>
          <div
            data-testid="headline-text"
            className={cn(
              'tabular mt-0.5 text-[32px] font-medium leading-tight tracking-tight',
              headline.tone === 'good'
                ? 'text-safe-strong'
                : headline.tone === 'bad'
                  ? 'text-critical-strong'
                  : 'text-ink-900',
            )}
          >
            {headline.text}
          </div>
          <button
            type="button"
            onClick={openParams}
            className="mt-1 text-[13px] text-ink-600 underline decoration-mist-300 underline-offset-4 hover:text-brand-600"
          >
            Model parameters and sources
          </button>
        </div>
      </header>

      <div
        role="tablist"
        aria-label="Fog Lab sections"
        className="mt-3 flex gap-1 border-b border-mist-200"
      >
        {TABS.map((t) => (
          <button
            key={t.id}
            id={`tab-${t.id}`}
            type="button"
            role="tab"
            data-testid={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => {
              const i = TABS.findIndex((x) => x.id === tab);
              if (e.key === 'ArrowRight') setTab(TABS[(i + 1) % TABS.length]!.id);
              if (e.key === 'ArrowLeft') setTab(TABS[(i + TABS.length - 1) % TABS.length]!.id);
            }}
            className={cn(
              'label-caps -mb-px min-h-11 border-b-2 px-4 transition-colors',
              tab === t.id
                ? 'border-ink-900 text-ink-900'
                : 'border-transparent text-ink-600 hover:text-ink-900',
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="mt-4">
        {tab === 'sim' && (
          <div className="flex flex-col gap-3">
            <SplitScreen
              without={sim.without}
              withKavach={sim.with}
              cWithout={cWithout}
              cWith={cWith}
              playback={playback}
              visibilityM={settings.visibilityM}
              reveal={reveal}
              cameraMode={cameraMode}
              busy={busy}
              adoptionPct={Math.round(settings.adoption * 100)}
              error={sim.error}
            />
            <PlaybackBar
              ui={ui}
              ready={ready}
              cameraMode={cameraMode}
              reveal={reveal}
              onToggle={() => playback.toggle()}
              onRestart={() => playback.restart()}
              onRate={(r: PlaybackRate) => playback.setRate(r)}
              onSeek={(t) => playback.seek(t)}
              onFirstImpact={firstImpact}
              onCamera={setCameraMode}
              onReveal={setReveal}
            />
            <ControlsPanel settings={settings} onChange={setSettings} onOpenParams={openParams} />
            {sim.status === 'error' && (
              <p role="alert" className="text-[14px] text-critical-strong" data-testid="sim-error">
                The simulation could not run: {sim.error}
              </p>
            )}
          </div>
        )}
        {tab === 'montecarlo' && (
          <Suspense fallback={<p className="text-ink-600">Loading</p>}>
            <MonteCarloTab />
          </Suspense>
        )}
        {tab === 'params' && (
          <Suspense fallback={<p className="text-ink-600">Loading</p>}>
            <ParamsTab />
          </Suspense>
        )}
      </div>
    </main>
  );
}

export default LabPage;
