/**
 * The Kohra Kavach explainer film: a 45 second real-time 3D film, with narration and sound, that
 * tells the whole idea. This component is the player: a 16:9 stage, one-line subtitles, the
 * operator and result overlays, a scrubber with chapters, a sound switch, and a cinema mode (clean
 * 16:9 frame, no page chrome) for screen recording. The scene itself is lazy-loaded; phones and weak GPUs get a lighter version,
 * reduced motion never autoplays, and without WebGL the same story is told in words.
 */
import { Canvas, type RootState } from '@react-three/fiber';
import {
  Check,
  Mail,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  UserRound,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { LogoMark } from '../../components/Logo';
import { cn } from '../../lib/cn';
import { usePrefersReducedMotion } from '../../lib/hooks';
import { useLangStore, type Lang } from '../../lib/i18n';
import { SceneBoundary } from '../landing/SceneBoundary';
import { webglAvailable } from '../landing/scene/LazyCanvas';
import { useLite } from '../landing/scene/useLite';
import './film.css';
import { HERO, runFilm } from './filmSim';
import { newClock, newFrame } from './frame';
import { useFilmSound } from './useFilmSound';
import { CAPTIONS, CHAPTER_NAMES, LABELS, TRANSCRIPT, fill, filmResult } from './strings';
import {
  BEATS,
  CUES,
  FILM_END_S,
  FX,
  beatAt,
  cueAt,
  drawOn,
  presence,
  type BeatId,
  type CaptionId,
} from './timeline';

const FilmScene = lazy(() => import('./FilmScene'));
type FilmTier = 0 | 1 | 2;

type Status = 'idle' | 'playing' | 'paused' | 'ended';

const fmt = (s: number): string =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function readParams(): {
  cinema: boolean;
  t: number | null;
  autoplay: boolean;
  tier: FilmTier | null;
} {
  if (typeof window === 'undefined') return { cinema: false, t: null, autoplay: true, tier: null };
  const q = new URLSearchParams(window.location.search);
  const t = q.get('t');
  return {
    cinema: q.get('cinema') === '1',
    t: t !== null && Number.isFinite(Number(t)) ? Number(t) : null,
    autoplay: q.get('autoplay') !== '0',
    // ?q=high|medium|low pins the quality (recording); otherwise it adapts to the GPU.
    tier: ({ high: 2, medium: 1, low: 0 } as Record<string, FilmTier>)[q.get('q') ?? ''] ?? null,
  };
}

/** Tells the player the scene's assets are in and a first frame can be drawn. */
function Ready({ onReady }: { onReady: () => void }) {
  useEffect(() => onReady(), [onReady]);
  return null;
}

export function ExplainerFilm() {
  const lang = useLangStore((s) => s.lang);
  const lite = useLite();
  const reduce = usePrefersReducedMotion();
  const params = useMemo(readParams, []);
  const clock = useMemo(newClock, []);
  const frame = useMemo(newFrame, []);
  const result = useMemo(filmResult, []);
  const heroDist = useMemo(() => Math.round(runFilm('with').alertDistM[HERO]! / 50) * 50, []);
  const [gl] = useState(() => typeof document === 'undefined' || webglAvailable());
  const [status, setStatus] = useState<Status>('idle');
  const [ready, setReady] = useState(false);
  const [near, setNear] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const [cinema, setCinema] = useState(params.cinema);
  const [quiet, setQuiet] = useState(false);
  const [cue, setCue] = useState<CaptionId | null>(null);
  const [beat, setBeat] = useState<BeatId>('fog');
  const [uiT, setUiT] = useState(0);
  const [dprScale, setDprScale] = useState(1);
  const [autoTier, setAutoTier] = useState<FilmTier>(2);
  const tier: FilmTier = params.tier ?? (lite ? 0 : autoTier);
  // A pinned time (?t=) is a still for screenshots and frame-by-frame renders: never any sound.
  const sound = useFilmSound(clock, lang, near && params.t === null);

  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const invalidate = useRef<(() => void) | null>(null);
  const autoStarted = useRef(false);
  const autoPaused = useRef(false);
  const el = useRef<Record<string, HTMLElement | null>>({});
  const bind = (key: string) => (node: HTMLElement | null) => {
    el.current[key] = node;
  };

  /** Everything that must move smoothly is written straight to the DOM from the render loop. */
  const paint = useCallback((t: number) => {
    const E = el.current;
    const op = (key: string, v: number): void => {
      const node = E[key];
      if (!node) return;
      node.style.opacity = v.toFixed(3);
      node.style.visibility = v > 0.004 ? 'visible' : 'hidden';
    };
    if (E.fill) E.fill.style.transform = `scaleX(${(t / FILM_END_S).toFixed(4)})`;
    // Subtitles fade with the film clock (not with wall-clock CSS), so a frame-by-frame render is exact.
    const c = cueAt(t);
    if (E.sub && c) {
      const k = Math.min(1, (t - c.t0) / 0.32, (c.t1 - t) / 0.22);
      const e = Math.max(0, k) ** 0.7;
      E.sub.style.opacity = e.toFixed(3);
      E.sub.style.setProperty(
        '--rise',
        `${((1 - Math.min(1, (t - c.t0) / 0.32)) * 0.35).toFixed(3)}em`,
      );
    }
    const white = presence(FX.whiteout, t);
    op('white', white);
    op('slow', presence(FX.slowMo, t));
    const inc = presence(FX.incident, t);
    op('op', inc);
    if (E.opCard)
      E.opCard.style.transform = `translateY(${((1 - Math.min(1, drawOn(FX.incident, t))) * -14).toFixed(1)}px)`;
    const fly = drawOn(FX.email, t);
    const eased = fly * fly * (3 - 2 * fly);
    if (E.mail) {
      E.mail.style.left = `${(eased * 100).toFixed(2)}%`;
      E.mail.style.opacity = (t >= FX.email[0] ? 1 : 0).toFixed(0);
      E.mail.style.transform = `translate(-50%, -50%) translateY(${(-Math.sin(eased * Math.PI) * 26).toFixed(1)}%) scale(${(0.9 + Math.sin(eased * Math.PI) * 0.25).toFixed(3)})`;
    }
    if (E.track) E.track.style.transform = `scaleX(${eased.toFixed(4)})`;
    op('mailLabel', Math.min(1, Math.max(0, (t - FX.email[0]) / 0.5)));
    const ack = Math.min(1, Math.max(0, (t - FX.ack[0]) / (FX.ack[1] - FX.ack[0])));
    if (E.tick)
      E.tick.style.transform = `scale(${ack > 0 ? (0.4 + 0.6 * ack + Math.sin(ack * Math.PI) * 0.25).toFixed(3) : '0'})`;
    if (E.operator) E.operator.dataset.acked = ack > 0.5 ? 'true' : 'false';
    op('result', presence(FX.result, t));
    const lift = Math.max(presence(FX.result, t), presence(FX.outro, t));
    op('scrim', lift);
    // The shade under the subtitles steps back when the picture itself goes white.
    if (E.shade) E.shade.style.opacity = (1 - Math.max(white, lift * 0.75)).toFixed(3);
    const outro = presence(FX.outro, t);
    op('outro', outro);
    if (E.outro) E.outro.style.pointerEvents = outro > 0.6 ? 'auto' : 'none';
  }, []);

  // Clock callbacks.
  const perf = useRef({ ema: 60, since: 0, step: 0 });
  useEffect(() => {
    clock.onFrame = (t, delta) => {
      paint(t);
      // Weak GPU: if the film cannot hold about 40 fps, first drop the depth of field, then render
      // fewer pixels. Never while seeking, and never when the quality is pinned.
      if (!clock.playing || params.t !== null || params.tier !== null) return;
      const p = perf.current;
      p.ema += (1 / Math.max(delta, 1e-3) - p.ema) * 0.05;
      p.since += delta;
      if (p.since > 3 && p.ema < 40) {
        p.since = 0;
        p.ema = 60;
        if (p.step === 0) setAutoTier(1);
        else setDprScale((s) => (s > 0.62 ? s - 0.2 : s));
        p.step++;
      }
    };
    clock.onTick = (t) => {
      setUiT(t);
      setCue(cueAt(t)?.id ?? null);
      setBeat(beatAt(t).id);
    };
    clock.onEnd = () => {
      sound.pause();
      setStatus('ended');
    };
    return () => {
      clock.onFrame = clock.onTick = clock.onEnd = null;
    };
  }, [clock, paint, params.t, params.tier, sound.pause]);

  // After React has put a new subtitle or overlay in the DOM, style it for the current film time.
  useEffect(() => {
    paint(clock.t);
  });

  const seek = useCallback(
    (t: number) => {
      clock.t = Math.min(FILM_END_S, Math.max(0, t));
      setUiT(clock.t);
      setCue(cueAt(clock.t)?.id ?? null);
      setBeat(beatAt(clock.t).id);
      paint(clock.t);
      sound.seek(clock.t);
      invalidate.current?.();
    },
    [clock, paint, sound.seek],
  );

  const play = useCallback(() => {
    if (clock.t >= FILM_END_S - 0.05) seek(0);
    clock.playing = true;
    autoPaused.current = false;
    setStatus('playing');
    // From a click this starts with sound; on scroll-in the browser may refuse, and the film
    // then runs silently with a "Tap for sound" button.
    sound.play();
  }, [clock, seek, sound.play]);

  const pause = useCallback(() => {
    clock.playing = false;
    sound.pause();
    setStatus((s) => (s === 'playing' ? 'paused' : s));
  }, [clock, sound.pause]);

  const replay = useCallback(() => {
    seek(0);
    clock.playing = true;
    setStatus('playing');
    sound.play();
  }, [clock, seek, sound.play]);

  // Mount the canvas when near the viewport. Start once nearly the whole frame (subtitles included)
  // is visible and stop when most of it has left; the gap keeps a slow scroll from toggling playback.
  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    const nearby = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true);
      },
      { rootMargin: '300px 0px' },
    );
    const visible = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const r = e.intersectionRatio;
          setOnScreen((was) => (r >= 0.8 ? true : r < 0.4 ? false : was));
        }
      },
      { threshold: [0, 0.4, 0.8, 1] },
    );
    nearby.observe(node);
    visible.observe(node);
    return () => {
      nearby.disconnect();
      visible.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    if (params.t !== null) {
      if (!autoStarted.current) {
        autoStarted.current = true;
        seek(params.t);
        setStatus('paused');
      }
      return;
    }
    if (onScreen || cinema) {
      if (!autoStarted.current && !reduce && params.autoplay) {
        autoStarted.current = true;
        play();
      } else if (autoPaused.current) play();
    } else if (clock.playing) {
      autoPaused.current = true;
      pause();
    }
  }, [ready, onScreen, cinema, reduce, params, play, pause, seek, clock]);

  // Cinema mode: lock the page behind, leave on Escape, hide the controls when the pointer rests.
  useEffect(() => {
    if (!cinema) return;
    const prev = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCinema(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.documentElement.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, [cinema]);

  useEffect(() => {
    if (!cinema) {
      setQuiet(false);
      return;
    }
    let timer = window.setTimeout(() => setQuiet(true), 2200);
    const wake = () => {
      setQuiet(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setQuiet(true), 2200);
    };
    window.addEventListener('pointermove', wake);
    window.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('keydown', wake);
    };
  }, [cinema]);

  const toggleCinema = () => {
    setCinema((c) => {
      const next = !c;
      if (next) void host.current?.requestFullscreen?.().catch(() => undefined);
      return next;
    });
  };

  // Keyboard: space toggles, arrows step, when the player has focus.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    if (e.key === ' ' || e.key === 'k') {
      e.preventDefault();
      if (clock.playing) pause();
      else play();
    } else if (e.key === 'ArrowRight') seek(clock.t + 2);
    else if (e.key === 'ArrowLeft') seek(clock.t - 2);
  };

  // A test and recording hook: deterministic seeks from outside.
  useEffect(() => {
    const api = { seek, play, pause, replay, end: FILM_END_S };
    (window as unknown as { __kkFilm?: typeof api }).__kkFilm = api;
    return () => {
      delete (window as unknown as { __kkFilm?: typeof api }).__kkFilm;
    };
  }, [seek, play, pause, replay]);

  const onCreated = useCallback((state: RootState) => {
    invalidate.current = () => state.invalidate();
  }, []);
  const onReady = useCallback(() => {
    setReady(true);
    host.current?.setAttribute('data-ready', 'true');
  }, []);

  const cueDef = cue ? (CUES.find((c) => c.id === cue) ?? null) : null;
  const captionText = cue
    ? fill(CAPTIONS[cue][lang], {
        d: heroDist,
        runs: result.runs.toLocaleString('en-IN'),
        pct: result.fewerPct,
      })
    : '';
  const withSide = beat === 'how' || beat === 'operator';
  const acked = uiT >= FX.ack[0] + 0.15;
  const active = status === 'playing' && (onScreen || cinema);
  const L = (id: keyof typeof LABELS): string => LABELS[id][lang];
  const dpr = lite
    ? 1
    : Math.min(1.5, typeof window === 'undefined' ? 1 : window.devicePixelRatio) * dprScale;

  return (
    <div
      ref={host}
      className={cn('film', cinema && 'film-cinema', quiet && 'film-quiet')}
      data-testid="film"
      data-status={status}
      data-beat={beat}
      data-cue={cue ?? ''}
      data-lite={lite}
      data-tier={tier}
      data-time={uiT.toFixed(1)}
      data-sound={!sound.on ? 'off' : sound.blocked ? 'blocked' : 'on'}
      onKeyDown={onKeyDown}
    >
      <div ref={stage} className="film-stage" data-testid="film-stage">
        {gl ? (
          <SceneBoundary fallback={<TextFallback lang={lang} />}>
            <div className="film-canvas" role="img" aria-label={L('sceneLabel')}>
              {near && (
                <Canvas
                  dpr={dpr}
                  camera={{ fov: 45, near: 0.3, far: 2600, position: [6, 1.5, -400] }}
                  frameloop={active ? 'always' : 'demand'}
                  gl={{ antialias: true, powerPreference: 'high-performance', stencil: false }}
                  onCreated={onCreated}
                >
                  <Suspense fallback={null}>
                    <FilmScene clock={clock} frame={frame} lite={lite} tier={tier} lang={lang} />
                    <Ready onReady={onReady} />
                  </Suspense>
                </Canvas>
              )}
            </div>
          </SceneBoundary>
        ) : (
          <TextFallback lang={lang} />
        )}

        {gl && !ready && (
          <div className="film-loading" aria-live="polite">
            <span className="film-loading-dot" aria-hidden />
            {L('loading')}
          </div>
        )}

        <div ref={bind('white')} className="film-white" aria-hidden />
        <div ref={bind('scrim')} className="film-scrim" aria-hidden />
        <div ref={bind('shade')} className="film-shade" aria-hidden />

        {/* Corner tags: what kind of picture this is, and which half of the story. */}
        <div className="film-tags">
          <span className="film-tag film-tag-sim">{L('simulated')}</span>
          {beat === 'without' && <span className="film-tag film-tag-without">{L('without')}</span>}
          {withSide && <span className="film-tag film-tag-with">{L('with')}</span>}
        </div>
        <span ref={bind('slow')} className="film-tag film-tag-slow" style={{ opacity: 0 }}>
          {L('slowMo')}
        </span>

        {/* Operator side: incident card, the email flying out, the acknowledgement. */}
        <div
          ref={bind('op')}
          className="film-op"
          style={{ opacity: 0, visibility: 'hidden' }}
          data-testid="film-operator"
        >
          <div ref={bind('opCard')} className="film-op-card">
            <p className="film-op-kicker">
              <span className="film-op-live" aria-hidden />
              {L('controlRoom')}
            </p>
            <p className="film-op-title">{L('incident')}</p>
            <p className="film-op-sub">{L('incidentSub')}</p>
          </div>
          <div className="film-op-track">
            <span ref={bind('track')} className="film-op-line" aria-hidden />
            <span ref={bind('mail')} className="film-op-mail" aria-hidden>
              <Mail />
            </span>
            <p ref={bind('mailLabel')} className="film-op-label">
              <b>{L('email')}</b>
              <small>{L('emailSub')}</small>
            </p>
          </div>
          <div ref={bind('operator')} className="film-op-person">
            <span className="film-op-avatar">
              <UserRound aria-hidden />
              <span ref={bind('tick')} className="film-op-tick" style={{ transform: 'scale(0)' }}>
                <Check aria-hidden />
              </span>
            </span>
            <p className="film-op-label">
              <b>{acked ? L('ack') : L('operator')}</b>
              <small>{acked ? L('ackSub') : L('operatorSub')}</small>
            </p>
          </div>
        </div>

        {/* Result: the number from the real AWS Monte Carlo run. */}
        <div
          ref={bind('result')}
          className="film-result"
          style={{ opacity: 0, visibility: 'hidden' }}
          data-testid="film-result"
        >
          <p className="film-result-n">
            {result.fewerPct}
            <span>%</span>
          </p>
          <p className="film-result-t">{L('fewer')}</p>
          <p className="film-result-d">
            {fill(L('resultRuns'), { runs: result.runs.toLocaleString('en-IN') })}
            <br />
            {fill(L('resultDetail'), {
              a: result.without.toFixed(1),
              b: result.with.toFixed(2),
              v: result.visibilityM,
            })}
          </p>
        </div>

        <div
          ref={bind('outro')}
          className="film-outro"
          style={{ opacity: 0, visibility: 'hidden' }}
          data-testid="film-outro"
        >
          <LogoMark className="film-outro-mark" />
          <p className="film-outro-name">Kohra Kavach</p>
          <p className="film-outro-hi" lang="hi">
            कोहरा कवच
          </p>
          <p className="film-outro-tag">{L('tagline')}</p>
          <Link to="/drive" className="film-outro-cta btn3d btn3d-primary" data-testid="film-cta">
            {L('cta')}
          </Link>
        </div>

        {/* Subtitles: one line at a time. */}
        <div className="film-subs" aria-live="off">
          {cue && cueDef && (
            <p
              key={cue}
              ref={bind('sub')}
              style={{ opacity: 0 }}
              className={cn('film-sub', `film-sub-${cueDef.style}`)}
              data-testid="film-caption"
              data-caption={cue}
              lang={lang}
            >
              {cueDef.style === 'voice' && <Volume2 aria-hidden className="film-sub-ico" />}
              {captionText}
            </p>
          )}
        </div>

        {sound.on && sound.blocked && status === 'playing' && (
          <button
            type="button"
            className="film-tapsound"
            onClick={sound.unblock}
            data-testid="film-tap-sound"
          >
            <VolumeX aria-hidden />
            {L('tapSound')}
          </button>
        )}

        {gl && ready && status === 'idle' && (
          <button type="button" className="film-bigplay" onClick={play} data-testid="film-play">
            <span className="film-bigplay-ico">
              <Play aria-hidden />
            </span>
            {L('play')}
          </button>
        )}
      </div>

      <div className="film-bar" data-testid="film-bar">
        <button
          type="button"
          className="film-btn"
          onClick={status === 'playing' ? pause : play}
          aria-label={status === 'playing' ? L('pause') : L('resume')}
          data-testid="film-toggle"
          disabled={!gl}
        >
          {status === 'playing' ? <Pause aria-hidden /> : <Play aria-hidden />}
        </button>
        <button
          type="button"
          className="film-btn"
          onClick={replay}
          aria-label={L('replay')}
          data-testid="film-replay"
          disabled={!gl}
        >
          <RotateCcw aria-hidden />
        </button>
        <div className="film-seek">
          <div className="film-seek-rail" aria-hidden>
            <span ref={bind('fill')} className="film-seek-fill" />
            {BEATS.slice(1).map((b) => (
              <span
                key={b.id}
                className="film-seek-mark"
                style={{ left: `${(b.t0 / FILM_END_S) * 100}%` }}
              />
            ))}
          </div>
          <input
            type="range"
            min={0}
            max={FILM_END_S}
            step={0.1}
            value={uiT}
            onChange={(e) => seek(Number(e.target.value))}
            aria-label={L('seek')}
            aria-valuetext={`${fmt(uiT)} / ${fmt(FILM_END_S)}, ${CHAPTER_NAMES[beat][lang]}`}
            data-testid="film-seek"
            disabled={!gl}
          />
        </div>
        <span className="film-time tabular" aria-hidden>
          {fmt(uiT)} / {fmt(FILM_END_S)}
        </span>
        <button
          type="button"
          className="film-btn"
          onClick={sound.toggle}
          aria-label={sound.on ? L('soundOn') : L('soundOff')}
          aria-pressed={sound.on}
          title={sound.on ? L('soundOn') : L('soundOff')}
          data-testid="film-sound"
          disabled={!gl}
        >
          {sound.on ? <Volume2 aria-hidden /> : <VolumeX aria-hidden />}
        </button>
        <button
          type="button"
          className="film-btn"
          onClick={toggleCinema}
          aria-label={cinema ? L('exitCinema') : L('cinema')}
          aria-pressed={cinema}
          title={cinema ? L('exitCinema') : L('cinema')}
          data-testid="film-cinema"
          disabled={!gl}
        >
          {cinema ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
        </button>
      </div>

      <nav className="film-chapters" aria-label={L('transcript')}>
        {BEATS.map((b) => (
          <button
            key={b.id}
            type="button"
            className="film-chapter"
            aria-current={beat === b.id ? 'step' : undefined}
            onClick={() => {
              seek(b.t0 + 0.05);
              if (!reduce) play();
            }}
            data-testid={`film-chapter-${b.id}`}
            disabled={!gl}
          >
            <span className="tabular">{fmt(b.t0)}</span>
            {CHAPTER_NAMES[b.id][lang]}
          </button>
        ))}
      </nav>

      <details className="film-words" data-testid="film-words" open={!gl}>
        <summary>{L('transcript')}</summary>
        <ol>
          {TRANSCRIPT.map((p, i) => (
            <li key={i} lang={lang}>
              {fill(p[lang], { d: heroDist })}
            </li>
          ))}
          <li lang={lang}>
            {result.fewerPct}% {L('fewer')}:{' '}
            {fill(L('resultRuns'), { runs: result.runs.toLocaleString('en-IN') })};{' '}
            {fill(L('resultDetail'), {
              a: result.without.toFixed(1),
              b: result.with.toFixed(2),
              v: result.visibilityM,
            })}
            .
          </li>
        </ol>
      </details>
    </div>
  );
}

function TextFallback({ lang }: { lang: Lang }) {
  return (
    <div className="film-fallback" data-testid="scene-fallback">
      <p>{LABELS.noWebgl[lang]}</p>
    </div>
  );
}

export default ExplainerFilm;
