/**
 * Recording mode (/?arch=cinema): the walk-through alone in a 1920x1080 frame, with no page around
 * it. It does not play by itself: a renderer calls window.__kkArch.seek(t) for every frame, so the
 * clip is exact at any frame rate (see the demo tools).
 */
import { Suspense, lazy, useEffect, useRef, useState, type CSSProperties } from 'react';
import './architecture.css';
import { LAYERS, SERVICE_COUNT_TEXT, STEPS, TOTALS, type LayerId } from './graph';
import { TIMELINE, VOICE_LEAD_S, stepIndexAt, stepLevel } from './playback';
import { usePlayer } from './usePlayer';

const Stage3D = lazy(() => import('./Stage3D'));

export function isCinemaUrl(): boolean {
  return (
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('arch') === 'cinema'
  );
}

const ALL_LAYERS: ReadonlySet<LayerId> = new Set(LAYERS.map((l) => l.id));
const NONE: ReadonlySet<string> = new Set();
const noop = () => {};

interface CinemaApi {
  seek: (t: number) => void;
  duration: number;
  /** `voiceAt` is where the narration clip of the step starts. */
  steps: Array<{ id: string; start: number; end: number; voiceAt: number; say: string }>;
}

export function ArchCinema() {
  // clock and seek keep their identity for the whole page life, so the effect below runs once.
  const { clock, seek } = usePlayer({ running: false, reduced: false, cinema: true });
  const root = useRef<HTMLDivElement>(null);
  const caption = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLElement>(null);
  /** -1 intro, 0..n-1 steps, n outro. */
  const [phase, setPhase] = useState(-1);

  useEffect(() => {
    let last = -1;
    const update = () => {
      const t = clock.play ?? 0;
      const idx = stepIndexAt(t);
      if (idx !== last) {
        last = idx;
        setPhase(idx);
      }
      const n = STEPS.length;
      // The caption fades out and back in around every change of step.
      const level =
        idx < 0 ? 1 - stepLevel(0, t) : idx >= n ? 1 - stepLevel(n - 1, t) : stepLevel(idx, t);
      if (caption.current) {
        const a = Math.max(0, Math.min(1, (level - 0.5) * 2));
        caption.current.style.opacity = a.toFixed(3);
        caption.current.style.transform = `translateX(-50%) translateY(${((1 - a) * 14).toFixed(2)}px)`;
      }
      if (bar.current)
        bar.current.style.width = `${(Math.min(1, t / TIMELINE.total) * 100).toFixed(3)}%`;
    };
    clock.listeners.add(update);
    update();
    const api: CinemaApi = {
      seek,
      duration: TIMELINE.total,
      steps: STEPS.map((s, i) => ({
        id: s.id,
        start: TIMELINE.starts[i]!,
        end: TIMELINE.ends[i]!,
        voiceAt: TIMELINE.starts[i]! + VOICE_LEAD_S,
        say: s.say,
      })),
    };
    (window as unknown as { __kkArch?: CinemaApi }).__kkArch = api;
    seek(0);
    return () => {
      clock.listeners.delete(update);
      delete (window as unknown as { __kkArch?: CinemaApi }).__kkArch;
    };
  }, [clock, seek]);

  const step = phase >= 0 && phase < STEPS.length ? STEPS[phase] : undefined;

  return (
    <section id="aws" aria-label="Architecture walk-through">
      {/* Nothing else of the page is drawn or animated while recording. */}
      <style>{`#main > :not(#aws), header, footer, [data-testid="preloader"] { display: none !important; } html, body { overflow: hidden !important; }`}</style>
      <div ref={root} className="arch arch-cinema" data-testid="arch-cinema">
        <div className="arch-cinema__top">
          <div className="arch-cinema__brand">
            <i />
            Kohra Kavach <span>· live architecture on AWS</span>
          </div>
          <div className="arch-cinema__legend">
            {LAYERS.map((l) => (
              <span key={l.id} style={{ '--c': l.color } as CSSProperties}>
                <i />
                {l.label}
              </span>
            ))}
          </div>
        </div>
        <div style={{ position: 'absolute', left: 90, top: 58, width: 1740 }}>
          <Suspense fallback={null}>
            <Stage3D
              clock={clock}
              activeLayers={ALL_LAYERS}
              highlight={NONE}
              selectedId={null}
              onHover={noop}
              onSelect={noop}
              cinema
              onReady={() => {
                void document.fonts.ready.then(() => {
                  seek(0);
                  root.current?.setAttribute('data-ready', 'true');
                });
              }}
            />
          </Suspense>
        </div>
        <div ref={caption} className="arch-cinema__caption">
          {step ? (
            <>
              <div className="arch-cinema__num">
                {String(phase + 1).padStart(2, '0')}
                <small>OF {String(STEPS.length).padStart(2, '0')}</small>
              </div>
              <div>
                <p className="arch-cinema__title">{step.title}</p>
                <p className="arch-cinema__text">{step.caption}</p>
              </div>
              {step.metric ? (
                <div className="arch-cinema__metric">
                  <strong>{step.metric.value}</strong>
                  <span>{step.metric.label}</span>
                </div>
              ) : (
                <span />
              )}
            </>
          ) : (
            <>
              <div className="arch-cinema__num">
                AWS
                <small>{SERVICE_COUNT_TEXT.toUpperCase()}</small>
              </div>
              <div>
                <p className="arch-cinema__title">
                  {phase < 0
                    ? 'One sudden stop, followed through AWS'
                    : `${SERVICE_COUNT_TEXT} AWS services. Every one has a real job.`}
                </p>
                <p className="arch-cinema__text">
                  {phase < 0
                    ? 'Every tile is a deployed resource. Every pipe is a real data path.'
                    : `Fully serverless: ${TOTALS.stacks} CDK stacks, ${TOTALS.functions} Lambda functions, ${TOTALS.workflows} workflows. Serverless, apart from one Kinesis shard.`}
                </p>
              </div>
              <div className="arch-cinema__metric">
                <strong>≈ 0.2 s</strong>
                <span>phone to phones behind</span>
              </div>
            </>
          )}
          <span className="arch-cinema__bar" aria-hidden>
            <i ref={bar} />
          </span>
        </div>
      </div>
    </section>
  );
}
