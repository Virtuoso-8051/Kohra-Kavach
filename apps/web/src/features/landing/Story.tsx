import { motion, useMotionValueEvent, useScroll } from 'motion/react';
import { lazy, useRef, useState } from 'react';
import { motionValue } from 'motion/react';
import { Radio, Smartphone, Volume2, Waves } from 'lucide-react';
import { Badge } from '../../components/Badge';
import { LinkArrow } from '../../components/Button';
import { SectionLabel } from '../../components/Section';
import { cn } from '../../lib/cn';
import { usePrefersReducedMotion } from '../../lib/hooks';
import { SceneFallback } from './SceneFallback';
import { SceneSlot } from './SceneBoundary';
import { STORY_STAGE_EDGES } from './scene/stages';
import { useLite } from './scene/useLite';

const StoryStage = lazy(() => import('./scene/StoryScene'));

const STEPS = [
  {
    icon: Smartphone,
    title: 'The lead vehicle stops',
    body: 'Its phone notices hard braking and a stop in fog, from GPS speed and the motion sensor.',
  },
  {
    icon: Radio,
    title: 'The phone pulses to AWS IoT Core',
    body: 'A hazard report goes straight to the broker. The fast path has no server in the middle.',
  },
  {
    icon: Waves,
    title: 'A warning wave runs back',
    body: 'IoT Core fans it out to every phone on the same carriageway, faster than the queue grows.',
  },
  {
    icon: Volume2,
    title: 'Followers slow in time',
    body: 'A Hindi or English voice and a distance countdown give each driver the seconds they need.',
  },
] as const;

/** Merged "how it works" and "proof": one sticky 3D scene whose camera and action follow the scroll. */
export function Story() {
  const outer = useRef<HTMLDivElement>(null);
  const reduce = usePrefersReducedMotion();
  const lite = useLite();
  const [stage, setStage] = useState(0);
  const { scrollYProgress } = useScroll({ target: outer, offset: ['start start', 'end end'] });
  const staticProgress = useRef(motionValue(0.62)).current;

  useMotionValueEvent(scrollYProgress, 'change', (p) => {
    const i = STORY_STAGE_EDGES.findIndex((edge, k) => k < 4 && p < STORY_STAGE_EDGES[k + 1]!);
    setStage(i === -1 ? 3 : i);
  });

  const jumpTo = (i: number) => {
    const el = outer.current;
    if (!el) return;
    if (reduce) {
      setStage(i);
      staticProgress.set(Math.min(0.98, STORY_STAGE_EDGES[i]! + 0.12));
      return;
    }
    const range = el.offsetHeight - window.innerHeight;
    const top = el.getBoundingClientRect().top + window.scrollY;
    window.scrollTo({ top: top + range * (STORY_STAGE_EDGES[i]! + 0.125), behavior: 'instant' });
  };

  const active = stage;
  return (
    <section
      id="story"
      aria-labelledby="story-title"
      className="relative bg-[linear-gradient(180deg,transparent,rgb(160_196_245/0.22)_30%,rgb(170_156_245/0.18)_70%,transparent)]"
    >
      <div className="mx-auto max-w-[1320px] px-5 pt-20 sm:px-8 sm:pt-28">
        <SectionLabel index={2}>How it works</SectionLabel>
        <h2
          id="story-title"
          className="display-tight max-w-4xl text-[clamp(2.4rem,5.4vw,4.6rem)] text-ink-900"
        >
          A wave of warning that{' '}
          <span className="text-ink-400">travels faster than the queue.</span>
        </h2>
        <p className="mt-5 max-w-2xl text-[17px] leading-relaxed text-ink-600">
          Scroll to move the camera through the story. This is a simulation of the real pipeline,
          drawn to the same physics as the app.
        </p>
      </div>

      <div
        ref={outer}
        className={cn('relative mt-10', reduce ? '' : lite ? 'h-[300svh]' : 'h-[420svh]')}
        data-testid="story"
      >
        <div className={cn(reduce ? '' : 'sticky top-0 h-svh', 'flex items-center')}>
          <div className="mx-auto grid h-full w-full max-w-[1320px] gap-4 px-3 py-20 sm:px-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)] lg:py-24">
            <ol
              className="order-2 flex flex-col justify-center gap-3 lg:order-1"
              aria-label="Four steps"
            >
              {STEPS.map((s, i) => {
                const on = i === active;
                const Icon = s.icon;
                return (
                  <li key={s.title}>
                    <button
                      type="button"
                      aria-pressed={on}
                      data-testid={`how-step-${i + 1}`}
                      onClick={() => jumpTo(i)}
                      className={cn(
                        'glass w-full rounded-[16px] p-4 text-left transition-[transform,box-shadow,opacity] duration-300 sm:p-5',
                        on ? 'glass-glow scale-[1.02] opacity-100' : 'opacity-60 hover:opacity-90',
                      )}
                    >
                      <span className="flex items-center gap-3">
                        <span
                          className={cn(
                            'inline-flex size-10 shrink-0 items-center justify-center rounded-[10px] transition-colors',
                            on
                              ? 'bg-brand-500 text-white shadow-[0_0_18px_rgb(14_118_255/0.55)]'
                              : 'bg-white/70 text-ink-600',
                          )}
                        >
                          <Icon className="size-5" aria-hidden />
                        </span>
                        <span className="label-caps tabular text-ink-400">
                          {String(i + 1).padStart(2, '0')}
                        </span>
                        <span className="text-[17px] font-semibold leading-tight tracking-tight text-ink-900 sm:text-[19px]">
                          {s.title}
                        </span>
                      </span>
                      <motion.span
                        initial={false}
                        animate={{ height: on ? 'auto' : 0, opacity: on ? 1 : 0 }}
                        className="block overflow-hidden text-[15px] leading-relaxed text-ink-600"
                      >
                        <span className="block pt-2 sm:pl-[52px]">{s.body}</span>
                      </motion.span>
                    </button>
                  </li>
                );
              })}
              <div className="mt-1 flex flex-wrap items-center gap-4 px-1">
                <Badge kind="SIMULATED">Simulation</Badge>
                <LinkArrow to="/lab">Compare with and without in the Fog Lab</LinkArrow>
              </div>
            </ol>
            <div className="glass glass-glow relative order-1 min-h-[300px] overflow-hidden rounded-[22px] p-2 lg:order-2 lg:min-h-0">
              <div className="relative h-full min-h-[280px] overflow-hidden rounded-[16px] bg-[#c9d8ee]">
                <SceneSlot text="3D story unavailable. Read the four steps on the left.">
                  <StoryStage
                    key={reduce ? stage : 'live'}
                    className="absolute inset-0"
                    progress={reduce ? staticProgress : scrollYProgress}
                    lite={lite}
                    frozen={reduce}
                    fallback={
                      <SceneFallback text="3D story needs WebGL. Read the four steps on the left." />
                    }
                  />
                </SceneSlot>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
