/**
 * /lab: the Fog Lab. Two identical simulations (same seed, traffic and drivers), one without
 * Kohra Kavach and one with it, drawn side by side in 3D under physically based fog, plus a Monte
 * Carlo tab (AWS run with an in-browser fallback) and the parameter registry.
 *
 * Wire-up: lazy route 'lab' -> (await import('./features/lab/LabPage')).LabPage
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2, Pause, Play, Sparkles } from 'lucide-react';
import { motion } from 'motion/react';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { cn } from '../../lib/cn';
import { useDocumentTitle, usePrefersReducedMotion } from '../../lib/hooks';
import { ZERO_COUNTERS, countersAt, timeAtFraction } from './counters';
import { AnimatedNumber } from './AnimatedNumber';
import { ControlsPanel } from './ControlsPanel';
import { Playback, type PlaybackRate } from './playback';
import { PlaybackBar, type PlaybackUi } from './PlaybackBar';
import { headlineStat, totalRuns, type HeadlineStat } from './chartData';
import { parseResult } from './mcApi';
import { hasWebGL } from './webgl';
import { DEFAULT_SETTINGS, FRAME_DT_S, type LabSettings } from './protocol';
import type { CameraMode } from './scene/LabCanvas';
import { SplitScreen } from './SplitScreen';
import { STORY_END_S, STORY_RATE, STORY_START_S, STORY_WALL_S, captionAt } from './story';
import { useLabSim } from './useLabSim';

const MonteCarloTab = lazy(() =>
  import('./MonteCarloTab').then((m) => ({ default: m.MonteCarloTab })),
);
const StoryFilm = lazy(() => import('./film/StoryFilm'));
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
  const [cameraMode, setCameraMode] = useState<CameraMode>('flyin');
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

  // The scripted story (for screen recording): cinema layout, fixed seed, simulated 8 s to 64 s at 1.4x.
  const [story, setStory] = useState(false);
  const [cinema, setCinema] = useState(false);
  const [storyDone, setStoryDone] = useState(false);
  const storyRequested = useRef(false);
  const beginStory = useCallback(() => {
    storyRequested.current = false;
    setStoryDone(false);
    setStory(true);
    setCinema(true);
    setTab('sim');
    playback.setRate(STORY_RATE);
    playback.seek(STORY_START_S);
    playback.play();
  }, [playback]);
  const endStory = useCallback(() => {
    storyRequested.current = false;
    setStory(false);
    setCinema(false);
    setStoryDone(false);
    playback.setRate(2);
  }, [playback]);
  useEffect(() => {
    if (!story) return;
    return playback.subscribe(() => {
      if (playback.timeS >= STORY_END_S && playback.playing) {
        playback.pause();
        setStoryDone(true);
      }
    });
  }, [story, playback]);
  useEffect(() => {
    if (!cinema) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') endStory();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cinema, endStory]);

  // A finished run starts playback (or shows a static mid-pile-up frame for reduced motion).
  const startedRun = useRef(0);
  useEffect(() => {
    if (sim.status !== 'ready' || !sim.without || sim.runCount === startedRun.current) return;
    startedRun.current = sim.runCount;
    playback.setDuration((sim.without.frameCount - 1) * FRAME_DT_S);
    if (storyRequested.current) {
      beginStory();
    } else if (reduceMotion) {
      playback.pause();
      playback.seek(timeAtFraction(sim.without.collisions, 0.7) ?? 0);
    } else {
      playback.seek(0);
      playback.play();
    }
  }, [sim.status, sim.without, sim.runCount, playback, reduceMotion, beginStory]);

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

  const playStory = useCallback(() => {
    setTab('sim');
    const isDefault = JSON.stringify(settings) === JSON.stringify(DEFAULT_SETTINGS);
    if (isDefault && sim.status === 'ready') {
      beginStory();
    } else {
      storyRequested.current = true;
      if (!isDefault) setSettings(DEFAULT_SETTINGS);
    }
  }, [settings, sim.status, beginStory]);

  const avoided = Math.max(0, cWithout.collisions - cWith.collisions);
  // End-of-run totals of the same seed, for the film's comparison shot.
  const finalWithout = useMemo(
    () =>
      sim.without
        ? countersAt(sim.without.collisions, 1e9, sim.without.highEnergyDeltaVMps)
        : ZERO_COUNTERS,
    [sim.without],
  );
  const finalWith = useMemo(
    () =>
      sim.with ? countersAt(sim.with.collisions, 1e9, sim.with.highEnergyDeltaVMps) : ZERO_COUNTERS,
    [sim.with],
  );
  // The real AWS Monte Carlo result shipped with the app, for the closing card.
  const [aws, setAws] = useState<{ stat: HeadlineStat; runs: number } | null>(null);
  useEffect(() => {
    if (!cinema || aws) return;
    let live = true;
    void import('./data/aws-monte-carlo.json').then((m) => {
      const doc = parseResult(m.default);
      const stat = doc ? headlineStat(doc.aggregate) : null;
      if (live && doc && stat)
        setAws({ stat, runs: doc.totalRuns ?? totalRuns(doc.aggregate.configs) });
    });
    return () => {
      live = false;
    };
  }, [cinema, aws]);
  const caption = story ? captionAt(ui.timeS) : null;

  const split = (className?: string) => (
    <SplitScreen
      without={sim.without}
      withKavach={sim.with}
      cWithout={cWithout}
      cWith={cWith}
      playback={playback}
      visibilityM={settings.visibilityM}
      reveal={reveal}
      cameraMode={cameraMode}
      story={story}
      busy={busy}
      adoptionPct={Math.round(settings.adoption * 100)}
      error={sim.error}
      {...(className ? { className } : {})}
    />
  );

  return (
    <main
      id="main"
      data-testid="lab-page"
      data-status={sim.status}
      data-runtime={sim.runtime}
      data-time={ui.timeS.toFixed(1)}
      data-seed={settings.seed}
      data-story={story ? (storyDone ? 'done' : 'playing') : 'off'}
      data-cinema={cinema}
      className="mx-auto w-full max-w-[1520px] px-4 pb-16 pt-4 sm:px-6 lg:px-8"
    >
      <header className="grid items-end gap-x-8 gap-y-4 lg:grid-cols-[minmax(0,1fr)_auto]">
        <div className="max-w-3xl">
          <p className="label-caps flex items-center gap-2 text-ink-600">
            <span aria-hidden className="size-1.5 rounded-[1px] bg-brand-500" />
            Fog Lab · Yamuna Expressway
          </p>
          <h1 className="display-tight mt-2 text-[30px] text-ink-900 sm:text-[38px] lg:text-[44px]">
            The same fog, twice. Once with Kohra Kavach.
          </h1>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button size="lg" onClick={playStory} data-testid="play-story">
              <span className="inline-flex items-center gap-2">
                <Sparkles className="size-5" aria-hidden />
                Play the story
              </span>
            </Button>
            <span className="text-[13.5px] text-ink-600">
              A {Math.round(STORY_WALL_S)} s 3D film for recording. Press Esc to leave.
            </span>
          </div>
        </div>
        <div
          data-testid="headline"
          data-tone={headline.tone}
          aria-live="polite"
          className="glass glass-glow min-w-[280px] rounded-[18px] px-6 py-4"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="label-caps text-ink-600">Crashes avoided</span>
            <Badge kind="SIMULATED" />
          </div>
          <div className="mt-1 flex items-baseline gap-3">
            <AnimatedNumber
              value={avoided}
              reduceMotion={reduceMotion}
              testId="avoided"
              className={cn(
                'tabular text-[72px] font-semibold leading-none tracking-tight',
                headline.tone === 'good' ? 'text-safe-strong' : 'text-ink-900',
              )}
            />
            <span
              data-testid="headline-text"
              className="tabular text-[17px] font-medium text-ink-800"
            >
              {headline.text}
            </span>
          </div>
          <button
            type="button"
            onClick={openParams}
            className="mt-1 text-[13px] text-ink-600 underline decoration-ink-400/50 underline-offset-4 hover:text-brand-600"
          >
            Model parameters and sources
          </button>
        </div>
      </header>

      <div
        role="tablist"
        aria-label="Fog Lab sections"
        className="mt-4 flex gap-1 border-b border-ink-900/10"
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
                ? 'border-brand-500 text-ink-900'
                : 'border-transparent text-ink-600 hover:text-ink-900',
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="mt-4">
        {tab === 'sim' && !cinema && (
          <div className="flex flex-col gap-3">
            {split()}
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
        {tab === 'sim' && cinema && (
          <div
            data-testid="cinema"
            className="fixed inset-0 z-[70] flex flex-col gap-3 bg-gradient-to-br from-sky-mist via-[#f4f8ff] to-teal-mist p-3 sm:p-4"
          >
            <div className="flex items-center justify-between gap-4">
              <p className="label-caps flex items-center gap-2 text-ink-800">
                <span aria-hidden className="size-1.5 rounded-[1px] bg-brand-500" />
                Kohra Kavach · Fog Lab · Yamuna Expressway
              </p>
              <Badge kind="SIMULATED" />
              <button
                type="button"
                data-testid="exit-cinema"
                onClick={endStory}
                className="btn3d btn3d-glass inline-flex min-h-11 items-center gap-2 rounded-[10px] px-4 text-[14px] font-semibold"
              >
                <Minimize2 className="size-4" aria-hidden />
                Exit (Esc)
              </button>
            </div>
            <div className="relative min-h-0 flex-1">
              {hasWebGL() ? (
                <Suspense
                  fallback={
                    <div className="absolute inset-0 grid place-items-center text-ink-600">
                      Loading the 3D film
                    </div>
                  }
                >
                  <StoryFilm
                    playback={playback}
                    timeS={ui.timeS}
                    done={storyDone}
                    compare={{
                      withoutCollisions: finalWithout.collisions,
                      withCollisions: finalWith.collisions,
                      withoutInvolved: finalWithout.vehiclesInvolved,
                      withInvolved: finalWith.vehiclesInvolved,
                    }}
                  />
                </Suspense>
              ) : (
                <div className="absolute inset-0 grid place-items-center px-6 text-center text-ink-600">
                  This browser cannot draw the 3D film (WebGL is unavailable).
                </div>
              )}
              {caption && (
                <motion.div
                  key={caption.id}
                  initial={{ opacity: 0, y: 14 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.45 }}
                  data-testid="story-caption"
                  data-caption={caption.id}
                  className="glass-dark pointer-events-none absolute bottom-28 left-1/2 w-[min(760px,88%)] -translate-x-1/2 rounded-[16px] px-6 py-4 text-white"
                >
                  <p className="text-[22px] font-semibold leading-snug">{caption.title}</p>
                  <p className="mt-1 text-[16px] text-white/85">{caption.body}</p>
                </motion.div>
              )}
              {storyDone && (
                <div
                  data-testid="story-result"
                  className="glass-dark absolute left-1/2 top-1/2 flex w-[min(620px,90%)] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-3 rounded-[22px] px-8 py-7 text-center text-white"
                >
                  <p className="label-caps text-white/75">Same fog. Same seed. Simulated.</p>
                  <div className="grid w-full grid-cols-2 gap-3 text-center">
                    <div>
                      <p className="tabular text-[56px] font-semibold leading-none text-[#ff8a8e]">
                        {finalWithout.collisions}
                      </p>
                      <p className="mt-1 text-[14px] text-white/80">collisions without Kavach</p>
                    </div>
                    <div>
                      <p className="tabular text-[56px] font-semibold leading-none text-[#6ee79a]">
                        {finalWith.collisions}
                      </p>
                      <p className="mt-1 text-[14px] text-white/80">with Kavach</p>
                    </div>
                  </div>
                  {aws && (
                    <p
                      data-testid="story-aws"
                      className="rounded-[12px] bg-white/10 px-4 py-3 text-[15px] leading-snug text-white/90"
                    >
                      AWS Monte Carlo, {aws.runs.toLocaleString('en-IN')} simulated runs:{' '}
                      {aws.stat.visibilityM} m fog, {aws.stat.from.toFixed(1)} collisions per run
                      without Kavach, {aws.stat.to.toFixed(1)} with full adoption
                      {aws.stat.relativeChange !== null &&
                        ` (${Math.round(aws.stat.relativeChange * 100)}%)`}
                      .
                    </p>
                  )}
                  <div className="mt-2 flex gap-3">
                    <Button onClick={beginStory} data-testid="story-replay">
                      Replay the story
                    </Button>
                    <Button variant="secondary" onClick={endStory}>
                      Back to the Lab
                    </Button>
                  </div>
                </div>
              )}
            </div>
            <div className="glass flex items-center gap-4 rounded-[16px] px-4 py-2">
              <button
                type="button"
                aria-label={ui.playing ? 'Pause' : 'Play'}
                data-testid="cinema-toggle"
                onClick={() => playback.toggle()}
                className="btn3d btn3d-glass inline-flex size-10 items-center justify-center rounded-[10px]"
              >
                {ui.playing ? (
                  <Pause className="size-5" aria-hidden />
                ) : (
                  <Play className="size-5" aria-hidden />
                )}
              </button>
              <div
                className="h-2 flex-1 overflow-hidden rounded-full bg-ink-900/10"
                role="progressbar"
                aria-label="Story progress"
                aria-valuemin={STORY_START_S}
                aria-valuemax={STORY_END_S}
                aria-valuenow={Math.round(Math.min(Math.max(ui.timeS, STORY_START_S), STORY_END_S))}
              >
                <div
                  className="h-full bg-brand-500"
                  style={{
                    width: `${Math.min(100, Math.max(0, ((ui.timeS - STORY_START_S) / (STORY_END_S - STORY_START_S)) * 100))}%`,
                  }}
                />
              </div>
              <span className="tabular text-[13px] text-ink-600">
                <Maximize2 className="mr-1 inline size-3.5" aria-hidden />
                1080p ready
              </span>
            </div>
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
