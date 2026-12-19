import { motion, motionValue, useMotionValueEvent, useScroll } from 'motion/react';
import { lazy, useRef, useState } from 'react';
import { Car, CloudFog, Radio, ShieldCheck, Smartphone, Truck, Waves } from 'lucide-react';
import { Badge } from '../../components/Badge';
import { LinkArrow } from '../../components/Button';
import { Slider } from '../../components/Slider';
import { cn } from '../../lib/cn';
import { FOG_LABEL_EN, fogCategoryOf } from '../../lib/fog';
import { formatInt } from '../../lib/format';
import { usePrefersReducedMotion } from '../../lib/hooks';
import { SceneSlot } from './SceneBoundary';
import { SceneFallback } from './SceneFallback';
import { readSafeSpeed } from './SafeSpeed';
import { BEAT_COUNT, beatAt, beatMid } from './scene/stages';
import { useLite } from './scene/useLite';

const JourneyStage = lazy(() => import('./scene/JourneyScene'));

const BEATS = [
  {
    icon: CloudFog,
    title: 'Cruising in fog',
    body: 'Traffic moves at highway speed. In thick fog nobody can see further than the tail lights ahead.',
  },
  {
    icon: Truck,
    title: 'The truck brakes',
    body: 'Hard braking in fog. The red lights come on, but only the car right behind can see them in time.',
  },
  {
    icon: Car,
    title: 'A queue forms',
    body: 'Cars close behind brake late and hard. Everyone further back is still at full speed.',
  },
  {
    icon: Smartphone,
    title: 'The phone pulses to AWS IoT Core',
    body: 'The truck phone notices the hard stop from GPS speed and the motion sensor, and sends a hazard report to the broker.',
  },
  {
    icon: Waves,
    title: 'A warning wave runs back',
    body: 'IoT Core fans it out to every phone on the same carriageway, faster than the queue grows.',
  },
  {
    icon: ShieldCheck,
    title: 'Followers stop with room to spare',
    body: 'A Hindi or English voice and a distance countdown give each driver seconds to brake smoothly.',
  },
] as const;

/** Tall for a long scroll story; the 3D scene is pinned while the scroll plays it. */
const HEIGHT = { full: 'h-[580svh]', lite: 'h-[440svh]' } as const;

/**
 * The one 3D simulation on the page. It opens the page as the hero shot (cruising in fog) and the
 * scroll plays the rest of the story: truck brakes, queue, phone to AWS IoT Core, blue wave, followers.
 */
export function Journey() {
  const outer = useRef<HTMLDivElement>(null);
  const reduce = usePrefersReducedMotion();
  const lite = useLite();
  const [beat, setBeat] = useState(0);
  const [vis, setVis] = useState(120);
  const safe = readSafeSpeed(vis).safeKmh;
  const { scrollYProgress } = useScroll({ target: outer, offset: ['start 72px', 'end end'] });
  const staticProgress = useRef(motionValue(beatMid(0))).current;

  useMotionValueEvent(scrollYProgress, 'change', (p) => {
    const b = beatAt(p);
    setBeat((cur) => (cur === b ? cur : b));
  });

  const jumpTo = (i: number) => {
    const el = outer.current;
    if (!el) return;
    if (reduce) {
      setBeat(i);
      staticProgress.set(beatMid(i));
      return;
    }
    const range = el.offsetHeight - window.innerHeight + 72;
    const top = el.getBoundingClientRect().top + window.scrollY - 72;
    window.scrollTo({ top: top + range * beatMid(i), behavior: 'instant' });
  };

  const step = BEATS[beat]!;
  const warning = beat >= 4;

  return (
    <div
      id="story"
      ref={outer}
      className={cn('relative scroll-mt-16', reduce ? 'pb-4' : lite ? HEIGHT.lite : HEIGHT.full)}
      data-testid="story"
    >
      <div
        className={cn(
          reduce
            ? 'h-[min(88svh,780px)] min-h-[520px]'
            : 'sticky top-[4.5rem] h-[calc(100svh-5.25rem)] min-h-[520px]',
        )}
      >
        <div className="mx-auto h-full max-w-[1320px] px-3 pb-1 sm:px-8">
          <div
            className="glass glass-glow relative h-full overflow-hidden rounded-[22px] p-2 sm:p-3"
            data-testid="hero-scene"
          >
            <div className="relative h-full overflow-hidden rounded-[16px] bg-[#b9c7dc]">
              <SceneSlot text="3D simulation unavailable. The steps below and the safe-speed slider still work.">
                <JourneyStage
                  key={reduce ? beat : 'live'}
                  className="absolute inset-0"
                  progress={reduce ? staticProgress : scrollYProgress}
                  lite={lite}
                  frozen={reduce}
                  visibilityM={vis}
                  fallback={
                    <SceneFallback text="3D simulation needs WebGL. Read the six steps and use the safe-speed slider." />
                  }
                />
              </SceneSlot>

              <div className="pointer-events-none absolute left-3 top-3 sm:left-5 sm:top-5">
                <span className="glass inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[13px] font-medium text-ink-800">
                  <span
                    aria-hidden
                    className={cn(
                      'size-2 rounded-full',
                      warning ? 'animate-ping-soft bg-warning' : 'bg-brand-500',
                    )}
                  />
                  {warning ? 'Slow down: stopped traffic ahead' : 'Simulation: fog on a highway'}
                  <Badge kind="SIMULATED" className="ml-1" />
                </span>
              </div>
              {!reduce && beat === 0 && (
                <p className="glass pointer-events-none absolute right-3 top-3 hidden rounded-full px-3 py-1.5 text-[13px] font-medium text-ink-800 sm:right-5 sm:top-5 sm:block">
                  Scroll to play the story
                </p>
              )}

              <div className="absolute inset-x-2 bottom-2 grid gap-2 sm:inset-x-5 sm:bottom-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end sm:gap-3">
                <div className="glass rounded-[14px] p-3 sm:max-w-[640px] sm:p-4">
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-brand-500 text-white shadow-[0_0_18px_rgb(14_118_255/0.5)] sm:size-10">
                      <step.icon className="size-5" aria-hidden />
                    </span>
                    <div className="min-w-0" aria-live="polite" aria-atomic="true">
                      <p className="label-caps tabular text-ink-600">
                        {String(beat + 1).padStart(2, '0')} / {String(BEAT_COUNT).padStart(2, '0')}
                      </p>
                      <motion.h2
                        key={step.title}
                        initial={reduce ? false : { opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="text-[17px] font-semibold leading-tight tracking-tight text-ink-900 sm:text-[20px]"
                      >
                        {step.title}
                      </motion.h2>
                      <p className="mt-1 text-[13px] leading-snug text-ink-600 sm:text-[15px] sm:leading-relaxed">
                        {step.body}
                      </p>
                    </div>
                  </div>
                  <ol className="mt-3 flex items-center gap-1.5" aria-label="Story steps">
                    {BEATS.map((s, i) => {
                      const Icon = s.icon;
                      const on = i === beat;
                      return (
                        <li key={s.title} className="flex-1">
                          <button
                            type="button"
                            aria-pressed={on}
                            aria-label={s.title}
                            title={s.title}
                            data-testid={`how-step-${i + 1}`}
                            onClick={() => jumpTo(i)}
                            className={cn(
                              'flex h-9 w-full items-center justify-center rounded-[9px] transition-colors',
                              on
                                ? 'bg-brand-500 text-white'
                                : i < beat
                                  ? 'bg-brand-500/20 text-brand-700 hover:bg-brand-500/30'
                                  : 'bg-white/60 text-ink-600 hover:bg-white/90',
                            )}
                          >
                            <Icon className="size-4" aria-hidden />
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                </div>
                <div className="glass rounded-[14px] p-3 sm:w-[340px] sm:p-4">
                  <div className="flex items-end justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <Slider
                        label="Fog visibility"
                        unit="m"
                        value={vis}
                        min={20}
                        max={300}
                        step={10}
                        onChange={setVis}
                        valueText={`${vis} metres, ${FOG_LABEL_EN[fogCategoryOf(vis)]}`}
                        testId="hero-visibility"
                        fillColor="var(--color-brand-500)"
                      />
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="label-caps text-ink-600">Safe speed</p>
                      <p className="tabular text-[30px] font-light leading-none tracking-tight text-ink-900 sm:text-[34px]">
                        <span data-testid="hero-safe-speed">{formatInt(safe)}</span>
                        <span className="ml-1 text-[14px] text-ink-600">km/h</span>
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 hidden sm:block">
                    <LinkArrow to="/lab">Compare with and without in the Fog Lab</LinkArrow>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
