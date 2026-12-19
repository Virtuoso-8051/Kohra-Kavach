/**
 * /lab: the Fog Lab, the adjustable simulator. Two identical simulations (same seed, traffic and
 * drivers), one without Kohra Kavach and one with it, side by side: a 3D view, a synchronized
 * top-down strip map and a live scoreboard each, a control deck, and the plain-physics reason for
 * the outcome. Plus the Monte Carlo tab (AWS run with an in-browser fallback) and the parameter
 * registry.
 *
 * Wire-up: lazy route 'lab' -> (await import('./features/lab/LabPage')).LabPage
 */
import { mpsToKmh } from '@kk/core/alert';
import type { MonteCarloAggregate } from '@kk/core/sim';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, SlidersHorizontal } from 'lucide-react';
import { Badge } from '../../components/Badge';
import { cn } from '../../lib/cn';
import { useDocumentTitle, usePrefersReducedMotion } from '../../lib/hooks';
import { ZERO_COUNTERS, countersAt, timeAtFraction } from './counters';
import { AnimatedNumber } from './AnimatedNumber';
import { ControlsPanel } from './ControlsPanel';
import { MinimapLegend } from './Minimap';
import { Playback, type PlaybackRate } from './playback';
import { PlaybackBar, formatClock, type PlaybackUi } from './PlaybackBar';
import { parseResult } from './mcApi';
import {
  DEFAULT_SETTINGS,
  FRAME_DT_S,
  LEAD_IN_S,
  type LabSettings,
  type SideRecording,
} from './protocol';
import type { CameraMode } from './scene/LabCanvas';
import { SplitScreen, type SideStats } from './SplitScreen';
import { useLabSim } from './useLabSim';
import { explain, mcAverageFor, mcGridOf } from './why';
import { WhyPanel } from './WhyPanel';
import './lab.css';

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

/** Live numbers of one side at a playback time (rounded to the recording's frame). */
function statsAt(rec: SideRecording | null, timeS: number): SideStats {
  if (!rec) return { counters: ZERO_COUNTERS, warned: 0, arrivalKmh: null };
  const f = Math.min(rec.frameCount - 1, Math.max(0, Math.round(timeS / FRAME_DT_S)));
  const arrival = rec.arrivalSpeedMps[f]!;
  return {
    counters: countersAt(rec.collisions, timeS, rec.highEnergyDeltaVMps),
    warned: rec.warnedCum[f] ?? 0,
    arrivalKmh: Number.isNaN(arrival) ? null : mpsToKmh(arrival),
  };
}

export function LabPage() {
  useDocumentTitle('Fog Lab · Kohra Kavach');
  const reduceMotion = usePrefersReducedMotion();
  const [tab, setTab] = useState<TabId>('sim');
  const [settings, setSettings] = useState<LabSettings>(DEFAULT_SETTINGS);
  const [cameraMode, setCameraMode] = useState<CameraMode>('drone');
  const [seeThrough, setSeeThrough] = useState(true);
  const [sheetOpen, setSheetOpen] = useState(false);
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

  // Playback starts shortly before the truck stops: the warm-up before it shows nothing new.
  const stopS = sim.without && sim.without.triggerTimeS >= 0 ? sim.without.triggerTimeS : null;
  const startS = Math.max(0, (stopS ?? 0) - LEAD_IN_S);

  // A finished run starts playback (or shows a static mid-pile-up frame for reduced motion).
  const startedRun = useRef(0);
  useEffect(() => {
    if (sim.status !== 'ready' || !sim.without || sim.runCount === startedRun.current) return;
    startedRun.current = sim.runCount;
    playback.setDuration((sim.without.frameCount - 1) * FRAME_DT_S);
    if (reduceMotion) {
      playback.pause();
      playback.seek(timeAtFraction(sim.without.collisions, 0.7) ?? startS);
    } else {
      playback.seek(startS);
      playback.play();
    }
  }, [sim.status, sim.without, sim.runCount, playback, reduceMotion, startS]);

  // The 3D views are unmounted off the Simulation tab: stop the clock too.
  useEffect(() => {
    if (tab !== 'sim') playback.pause();
  }, [tab, playback]);

  const ready = sim.status === 'ready' && sim.without !== null && sim.with !== null;
  const busy = sim.status === 'running';
  const tenth = Math.round(ui.timeS * 10) / 10;
  const sWithout = useMemo(() => statsAt(sim.without, tenth), [sim.without, tenth]);
  const sWith = useMemo(() => statsAt(sim.with, tenth), [sim.with, tenth]);
  const headline = headlineOf(sWithout.counters.collisions, sWith.counters.collisions);
  const avoided = Math.max(0, sWithout.counters.collisions - sWith.counters.collisions);

  const restart = useCallback(() => {
    playback.seek(startS);
    playback.play();
  }, [playback, startS]);

  const firstImpact = useCallback(() => {
    const events = sim.without?.collisions ?? [];
    const first = events.length ? Math.min(...events.map((e) => e.tS)) : startS + 4;
    playback.seek(Math.max(0, first - 4));
    playback.play();
  }, [sim.without, playback, startS]);

  const openParams = useCallback(() => {
    setSheetOpen(false);
    setTab('params');
  }, []);
  const openMonteCarlo = useCallback(() => setTab('montecarlo'), []);

  // True fog from a drone 50 m away is a white screen: drop to the road when the aid is switched off.
  const onSeeThrough = useCallback((on: boolean) => {
    setSeeThrough(on);
    if (!on) setCameraMode((m) => (m === 'drone' || m === 'overhead' ? 'chase' : m));
  }, []);

  // The real AWS Monte Carlo result shipped with the app: the average behind a single run.
  const [mcAgg, setMcAgg] = useState<MonteCarloAggregate | null>(null);
  useEffect(() => {
    let live = true;
    void import('./data/aws-monte-carlo.json').then((m) => {
      const doc = parseResult(m.default);
      if (live && doc) setMcAgg(doc.aggregate);
    });
    return () => {
      live = false;
    };
  }, []);
  const mcGrid = useMemo(() => (mcAgg ? mcGridOf(mcAgg) : null), [mcAgg]);
  const mc = useMemo(() => (mcAgg ? mcAverageFor(mcAgg, settings) : null), [mcAgg, settings]);
  const facts = useMemo(() => explain(settings), [settings]);
  const outcome = useMemo(
    () =>
      ready && !busy && sim.without && sim.with
        ? { without: sim.without.collisions.length, withKavach: sim.with.collisions.length }
        : null,
    [ready, busy, sim.without, sim.with],
  );

  // Phone bottom sheet: Escape closes it.
  useEffect(() => {
    if (!sheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSheetOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheetOpen]);

  return (
    <main
      id="main"
      data-testid="lab-page"
      data-status={sim.status}
      data-runtime={sim.runtime}
      data-time={ui.timeS.toFixed(1)}
      data-seed={settings.seed}
      data-start={startS.toFixed(1)}
      className="lab-root mx-auto w-full max-w-[1880px] px-3 pb-28 pt-2 sm:px-5 md:pb-12 lg:px-6"
    >
      <header className="grid items-center gap-x-8 gap-y-3 lg:grid-cols-[minmax(0,1fr)_auto]">
        <div className="max-w-4xl">
          <p className="label-caps flex items-center gap-2 text-ink-600">
            <span aria-hidden className="size-1.5 rounded-full bg-teal-500" />
            Fog Lab · adjustable simulator
          </p>
          <h1 className="display-tight mt-1 text-[24px] text-ink-900 sm:text-[28px] xl:text-[32px]">
            The same fog, twice. Once with Kohra Kavach.
          </h1>
          <p className="mt-1.5 max-w-none text-[14px] leading-snug text-ink-600 max-sm:hidden">
            A truck stops dead in the fog. On the left, drivers find out when they see it. On the
            right, phones warn the drivers behind. Change the fog, the speed and the traffic.
          </p>
        </div>
        <div
          data-testid="headline"
          data-tone={headline.tone}
          aria-live="polite"
          className="glass glass-glow flex min-w-[260px] items-center gap-4 rounded-[20px] px-5 py-2"
        >
          <AnimatedNumber
            value={avoided}
            reduceMotion={reduceMotion}
            testId="avoided"
            className={cn(
              'tabular text-[48px] font-semibold leading-none tracking-tight',
              headline.tone === 'good' ? 'text-[#0f766e]' : 'text-ink-900',
            )}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="label-caps text-ink-600">Crashes avoided</span>
              <Badge kind="SIMULATED" />
            </div>
            <p
              data-testid="headline-text"
              className="tabular mt-1 text-[16px] font-semibold text-ink-900"
            >
              {headline.text}
            </p>
          </div>
        </div>
      </header>

      <div
        role="tablist"
        aria-label="Fog Lab sections"
        className="mt-2 flex gap-1 border-b border-ink-900/10"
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
              'label-caps -mb-px min-h-11 border-b-2 px-3 transition-colors sm:px-4',
              tab === t.id
                ? 'border-brand-500 text-ink-900'
                : 'border-transparent text-ink-600 hover:text-ink-900',
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="mt-3">
        {tab === 'sim' && (
          <>
            <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_336px]">
              <div className="flex min-w-0 flex-col gap-3">
                <SplitScreen
                  without={sim.without}
                  withKavach={sim.with}
                  sWithout={sWithout}
                  sWith={sWith}
                  playback={playback}
                  visibilityM={settings.visibilityM}
                  seeThrough={seeThrough}
                  cameraMode={cameraMode}
                  busy={busy}
                  adoptionPct={Math.round(settings.adoption * 100)}
                  error={sim.error}
                  reduceMotion={reduceMotion}
                />
                <MinimapLegend className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[12px] font-medium text-ink-800" />
                <PlaybackBar
                  ui={ui}
                  ready={ready}
                  cameraMode={cameraMode}
                  seeThrough={seeThrough}
                  without={sim.without?.collisions ?? []}
                  withKavach={sim.with?.collisions ?? []}
                  stopS={stopS}
                  onToggle={() => playback.toggle()}
                  onRestart={restart}
                  onRate={(r: PlaybackRate) => playback.setRate(r)}
                  onSeek={(t) => playback.seek(t)}
                  onFirstImpact={firstImpact}
                  onCamera={setCameraMode}
                  onSeeThrough={onSeeThrough}
                />
                <WhyPanel
                  facts={facts}
                  outcome={outcome}
                  mc={mc}
                  mcGrid={mcGrid}
                  onOpenMonteCarlo={openMonteCarlo}
                />
                {sim.status === 'error' && (
                  <p
                    role="alert"
                    className="text-[14px] text-critical-strong"
                    data-testid="sim-error"
                  >
                    The simulation could not run: {sim.error}
                  </p>
                )}
              </div>
              <div
                className="lab-sheet xl:sticky xl:top-[72px] xl:self-start"
                data-open={sheetOpen}
                data-testid="controls-sheet"
              >
                <ControlsPanel
                  settings={settings}
                  onChange={setSettings}
                  onOpenParams={openParams}
                  onClose={() => setSheetOpen(false)}
                  className="max-md:rounded-b-none"
                />
              </div>
            </div>

            {/* Phone: backdrop of the sheet and a thumb-reach bar. */}
            {sheetOpen && (
              <button
                type="button"
                aria-label="Close controls"
                onClick={() => setSheetOpen(false)}
                className="fixed inset-0 z-[55] bg-ink-900/35 backdrop-blur-[2px] md:hidden"
              />
            )}
            <div
              data-testid="phone-bar"
              className={cn(
                'glass fixed inset-x-3 bottom-3 z-50 flex items-center gap-3 rounded-full px-2.5 py-2 md:hidden',
                sheetOpen && 'hidden',
              )}
            >
              <button
                type="button"
                aria-label={ui.playing ? 'Pause' : 'Play'}
                data-testid="m-play"
                disabled={!ready}
                onClick={() => playback.toggle()}
                className="btn3d btn3d-primary lab-round inline-flex size-12 shrink-0 items-center justify-center disabled:opacity-40"
              >
                {ui.playing ? (
                  <Pause className="size-5" aria-hidden />
                ) : (
                  <Play className="size-5 translate-x-[1px]" aria-hidden />
                )}
              </button>
              <div className="min-w-0 flex-1 leading-tight">
                <p className="tabular text-[13px] font-semibold text-ink-900">
                  {formatClock(ui.timeS)}{' '}
                  <span className="font-medium text-ink-600">· {settings.visibilityM} m fog</span>
                </p>
                <p className="tabular truncate text-[12.5px] text-ink-600">
                  <span className="font-semibold text-critical-strong">
                    {sWithout.counters.collisions}
                  </span>{' '}
                  without ·{' '}
                  <span className="font-semibold text-[#0f766e]">{sWith.counters.collisions}</span>{' '}
                  with Kavach
                </p>
              </div>
              <button
                type="button"
                data-testid="open-controls"
                aria-expanded={sheetOpen}
                onClick={() => setSheetOpen(true)}
                className="btn3d btn3d-glass inline-flex min-h-12 shrink-0 items-center gap-2 rounded-full px-4 text-[14px] font-semibold text-ink-900"
              >
                <SlidersHorizontal className="size-4" aria-hidden />
                Controls
              </button>
            </div>
          </>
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
