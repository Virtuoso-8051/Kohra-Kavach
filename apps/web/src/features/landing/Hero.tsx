import { motion, useReducedMotion, useScroll, useTransform } from 'motion/react';
import { useRef } from 'react';
import { Link } from 'react-router';
import { Badge } from '../../components/Badge';
import { useLiveStatus } from './useLiveStatus';
import { Button } from '../../components/Button';
import { FogLayer } from '../../components/FogLayer';
import { WordReveal } from '../../components/Reveal';
import { useBootStore } from '../../lib/boot';

export function Hero() {
  const introReady = useBootStore((s) => s.introReady);
  return (
    <section className="haze relative overflow-hidden" aria-labelledby="hero-title">
      <FogLayer />
      <div className="relative mx-auto max-w-[1320px] px-5 pb-8 pt-16 sm:px-8 sm:pt-24">
        <LiveStatusPill />
        <WordReveal
          text="Invisible brake lights for India's fog highways"
          start={introReady}
          className="display-tight max-w-[15ch] text-[clamp(3rem,7.2vw,6.3rem)] text-ink-900 sm:max-w-[16ch]"
        />
        <p lang="hi" className="mt-5 text-[clamp(1.1rem,2vw,1.5rem)] font-medium text-ink-600">
          कोहरा कवच
        </p>
        <p className="mt-6 max-w-2xl text-[clamp(1.05rem,1.6vw,1.3rem)] leading-relaxed text-ink-600">
          When a vehicle stops in fog, every Kohra Kavach phone behind it on the same carriageway
          hears a warning in about a second, and every driver sees the physics-based safe speed for
          the fog.
        </p>
        <div className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-4">
          <Button to="/drive" size="lg" data-testid="cta-drive">
            Try Drive mode
          </Button>
          <Button to="/lab" size="lg" variant="secondary" data-testid="cta-lab">
            Watch the Fog Lab
          </Button>
        </div>
      </div>
      <HeroScene />
    </section>
  );
}

/** Real status from the backend: vehicles seen on telemetry and active hazards. No fixed numbers. */
function LiveStatusPill() {
  const { vehicles, simulated, hazards } = useLiveStatus();
  const live = vehicles > 0;
  return (
    <div
      className="mb-8 inline-flex flex-wrap items-center gap-x-3 gap-y-1 rounded-full border border-mist-300 bg-white/80 py-1.5 pl-2 pr-4 backdrop-blur"
      data-testid="hero-status"
      data-live={live ? 'true' : 'false'}
    >
      {live && (
        <>
          <Badge kind="LIVE" />
          <span className="text-[14px] text-ink-800" data-testid="hero-status-counts">
            {vehicles} {vehicles === 1 ? 'vehicle' : 'vehicles'} live · {hazards}{' '}
            {hazards === 1 ? 'hazard' : 'hazards'}
            {simulated > 0 && (
              <span className="text-ink-600">
                {' '}
                ({simulated === vehicles ? 'all' : simulated} simulated)
              </span>
            )}
          </span>
        </>
      )}
      <Link
        to="/control"
        data-testid="hero-control-link"
        className="text-[14px] font-medium text-brand-700 underline decoration-brand-500/40 underline-offset-4 hover:decoration-brand-700"
      >
        {live ? 'Open Control Room →' : 'Control Room →'}
      </Link>
    </div>
  );
}

/** Scroll-driven media that shrinks into a framed card (Pilato). Self-made: no stock photo. */
function HeroScene() {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start 0.95', 'start 0.1'] });
  const scale = useTransform(scrollYProgress, [0, 1], [1, 0.9]);
  const radius = useTransform(scrollYProgress, [0, 1], [0, 14]);
  return (
    <div ref={ref} className="relative mx-auto mt-6 max-w-[1320px] px-5 pb-16 sm:px-8 sm:pb-24">
      <motion.div
        style={reduce ? undefined : { scale, borderRadius: radius }}
        className="relative overflow-hidden rounded-[6px] border border-mist-300 bg-brand-900 shadow-[var(--shadow-lift)]"
      >
        <RoadScene />
        <div className="absolute bottom-4 left-4 flex max-w-[calc(100%-2rem)] items-center gap-3 rounded-[6px] bg-warning px-4 py-3 text-ink-900 shadow-[var(--shadow-lift)] sm:bottom-6 sm:left-6">
          <span
            aria-hidden
            className="size-2.5 shrink-0 animate-ping-soft rounded-full bg-ink-900"
          />
          <p className="text-[15px] font-semibold leading-tight">
            Slow down: stopped traffic 480 m ahead
            <span className="label-caps ml-2 hidden text-ink-900/70 sm:inline">simulated</span>
          </p>
        </div>
      </motion.div>
    </div>
  );
}

/** Tail lights in fog and the warning wave rippling back along the road. */
function RoadScene() {
  const lamps: ReadonlyArray<{ x: number; y: number; r: number; blur: number; o: number }> = [
    { x: 560, y: 258, r: 3.2, blur: 1.6, o: 0.55 },
    { x: 640, y: 258, r: 3.2, blur: 1.6, o: 0.55 },
    { x: 530, y: 280, r: 5.5, blur: 1.4, o: 0.75 },
    { x: 668, y: 280, r: 5.5, blur: 1.4, o: 0.75 },
    { x: 470, y: 330, r: 9, blur: 0.8, o: 0.9 },
    { x: 736, y: 330, r: 9, blur: 0.8, o: 0.9 },
  ];
  return (
    <svg
      viewBox="0 0 1200 520"
      className="block h-[min(70svh,520px)] min-h-[320px] w-full"
      preserveAspectRatio="xMidYMid slice"
      role="img"
      aria-label="Illustration: red tail lights of stopped traffic in fog, with a warning wave travelling back along the road"
    >
      <defs>
        <linearGradient id="hs-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#0a1f44" />
          <stop offset="0.5" stopColor="#2b5ca8" />
          <stop offset="0.62" stopColor="#9db8dc" />
          <stop offset="1" stopColor="#0a1f44" />
        </linearGradient>
        <linearGradient id="hs-road" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#c9d8ec" stopOpacity="0.55" />
          <stop offset="1" stopColor="#0a1f44" stopOpacity="0.9" />
        </linearGradient>
        <radialGradient id="hs-lamp">
          <stop offset="0" stopColor="#ff5a5f" stopOpacity="0.95" />
          <stop offset="0.4" stopColor="#e5484d" stopOpacity="0.45" />
          <stop offset="1" stopColor="#e5484d" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="hs-fog" cx="50%" cy="50%" r="50%">
          <stop offset="0" stopColor="#f7f7f5" stopOpacity="0.85" />
          <stop offset="1" stopColor="#f7f7f5" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="1200" height="520" fill="url(#hs-sky)" />
      <ellipse cx="600" cy="238" rx="520" ry="95" fill="url(#hs-fog)" />
      {/* Road in perspective */}
      <polygon points="560,236 640,236 1160,520 40,520" fill="url(#hs-road)" />
      <polygon points="560,236 566,236 150,520 40,520" fill="#f7f7f5" opacity="0.18" />
      <polygon points="634,236 640,236 1160,520 1050,520" fill="#f7f7f5" opacity="0.18" />
      <line
        x1="600"
        y1="240"
        x2="600"
        y2="520"
        stroke="#f7f7f5"
        strokeWidth="5"
        strokeDasharray="22 42"
        opacity="0.7"
        className="kk-road-dash"
      />
      {/* Warning wave rippling back towards the viewer (upstream) */}
      {[0, 1.1, 2.2].map((d) => (
        <ellipse
          key={d}
          cx="600"
          cy="262"
          rx="560"
          ry="160"
          fill="none"
          stroke="#9dc4ff"
          strokeWidth="3"
          className="kk-ring"
          style={{ animationDelay: `${d}s` }}
        />
      ))}
      {/* Stopped vehicles: tail lights glow through the fog */}
      {lamps.map((l, i) => (
        <g key={i} style={{ filter: `blur(${l.blur}px)` }} opacity={l.o}>
          <circle
            cx={l.x}
            cy={l.y}
            r={l.r * 5}
            fill="url(#hs-lamp)"
            className="kk-lamp-pulse"
            style={{ animationDelay: `${(i % 3) * 0.2}s` }}
          />
          <circle cx={l.x} cy={l.y} r={l.r} fill="#ff6a6e" />
        </g>
      ))}
      {/* Fog bank in front */}
      <ellipse cx="600" cy="300" rx="640" ry="70" fill="url(#hs-fog)" opacity="0.55" />
    </svg>
  );
}
