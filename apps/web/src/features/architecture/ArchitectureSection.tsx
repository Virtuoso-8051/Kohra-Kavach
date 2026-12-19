/**
 * "Built on AWS": the complete, live architecture of Kohra Kavach.
 *  - a tilted 3D board with every deployed service, pipes that flow in real time (Stage3D, lazy);
 *  - "Play the flow": one sudden stop followed step by step through the system;
 *  - hover or tap any tile: what it does here, what goes in and out, why it was chosen;
 *  - layer toggles; a vertical flow on phones; a recording mode (?arch=cinema) for the demo clip.
 */
import { Pause, Play, RotateCcw, SkipForward } from 'lucide-react';
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { LinkArrow } from '../../components/Button';
import { Reveal } from '../../components/Reveal';
import { Section, SectionTitle } from '../../components/Section';
import { cn } from '../../lib/cn';
import { usePrefersReducedMotion } from '../../lib/hooks';
import './architecture.css';
import { ArchCinema, isCinemaUrl } from './Cinema';
import { Hud } from './Hud';
import { MobileFlow } from './MobileFlow';
import {
  LAYERS,
  NODES,
  SERVICES,
  SERVICE_COUNT_TEXT,
  STEPS,
  type LayerId,
  type ServiceId,
} from './graph';
import { usePlayer } from './usePlayer';

const Stage3D = lazy(() => import('./Stage3D'));

/** Ids the end-to-end tests have always used for the fusion tile. */
const TEST_IDS: Record<string, string> = { 'fn-fusion': 'node-lambda' };

function useWide(): boolean {
  const query = '(min-width: 1000px)';
  const [wide, setWide] = useState(
    () => typeof matchMedia !== 'function' || matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(query);
    const on = () => setWide(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return wide;
}

export function ArchitectureSection({ index = 3 }: { index?: number }) {
  return isCinemaUrl() ? <ArchCinema /> : <ArchPage index={index} />;
}

function ArchPage({ index }: { index: number }) {
  const reduced = usePrefersReducedMotion();
  const wide = useWide();
  const host = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const [layers, setLayers] = useState<ReadonlySet<LayerId>>(
    () => new Set(LAYERS.map((l) => l.id)),
  );
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverService, setHoverService] = useState<ServiceId | null>(null);
  const [pinnedService, setPinnedService] = useState<ServiceId | null>(null);
  const player = usePlayer({ running: onScreen && wide, reduced, cinema: false });

  useEffect(() => {
    const el = host.current;
    if (!el || typeof IntersectionObserver !== 'function') {
      setNear(true);
      setOnScreen(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          setOnScreen(e.isIntersecting);
          if (e.isIntersecting) setNear(true);
        }
      },
      { rootMargin: '300px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const toggleLayer = useCallback((id: LayerId) => {
    setLayers((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      // Never an empty board: switching the last layer off brings all of them back.
      return next.size === 0 ? new Set(LAYERS.map((l) => l.id)) : next;
    });
  }, []);

  // A chip under the pointer always shows; a pinned chip gives way to the walk-through.
  const serviceId = hoverService ?? (player.stepIndex >= 0 ? null : pinnedService);
  const highlight = useMemo(() => {
    const ids = new Set<string>();
    if (serviceId) for (const n of NODES) if (n.service === serviceId) ids.add(n.id);
    return ids;
  }, [serviceId]);

  const step = player.stepIndex >= 0 ? STEPS[player.stepIndex] : undefined;
  const hud = (
    <Hud
      hoverId={hoverId}
      serviceId={serviceId}
      selectedId={selectedId}
      stepIndex={player.stepIndex}
      clock={player.clock}
    />
  );

  const playLabel = reduced
    ? player.stepIndex < 0
      ? 'Play the flow'
      : 'Next step'
    : player.playing
      ? 'Pause'
      : player.stepIndex < 0
        ? 'Play the flow'
        : 'Resume';

  return (
    <Section id="aws" index={index} label="Built on AWS" tint="lav" labelledBy="aws-title">
      <Reveal>
        <SectionTitle id="aws-title">
          {SERVICE_COUNT_TEXT} services.{' '}
          <span className="text-ink-400">Every one has a real job.</span>
        </SectionTitle>
        <p className="mt-6 max-w-3xl text-[17px] leading-relaxed text-ink-600">
          This is the whole system, live: from the phone that stops, through AWS, to the phones
          behind and the nodal officer. Every tile is a deployed resource, every pipe is a real data
          path. Press play to follow one sudden stop, or point at any tile.
        </p>
      </Reveal>

      <Reveal className="mt-9">
        <div
          className="arch flex flex-wrap items-center gap-x-5 gap-y-3"
          data-testid="arch-toolbar"
        >
          <button
            type="button"
            className="btn3d btn3d-primary inline-flex min-h-12 items-center gap-2.5 rounded-[12px] px-5 text-[15px] font-semibold"
            onClick={() => (player.playing ? player.pause() : player.play())}
            data-testid="arch-play"
          >
            {player.playing ? (
              <Pause className="size-4.5" aria-hidden />
            ) : reduced && player.stepIndex >= 0 ? (
              <SkipForward className="size-4.5" aria-hidden />
            ) : (
              <Play className="size-4.5" aria-hidden />
            )}
            {playLabel}
          </button>
          <div className="arch-steps" role="group" aria-label="Steps of the flow">
            {STEPS.map((s, i) => (
              <button
                key={s.id}
                type="button"
                className={cn('arch-step-dot', player.stepIndex > i && 'is-done')}
                aria-current={player.stepIndex === i ? 'step' : undefined}
                aria-label={`Step ${i + 1}: ${s.title}`}
                title={s.title}
                data-testid={`arch-step-${i + 1}`}
                onClick={() => player.goTo(i)}
              >
                {i + 1}
              </button>
            ))}
            {player.stepIndex >= 0 && (
              <button
                type="button"
                className="arch-step-dot"
                aria-label="Back to the overview"
                title="Overview"
                onClick={player.stop}
                data-testid="arch-reset"
              >
                <RotateCcw className="size-3.5" aria-hidden />
              </button>
            )}
          </div>
          <div
            className="flex flex-wrap items-center gap-2 lg:ml-auto"
            role="group"
            aria-label="Layers"
          >
            {LAYERS.map((l) => (
              <button
                key={l.id}
                type="button"
                className="arch-chip"
                style={{ '--c': l.color } as CSSProperties}
                aria-pressed={layers.has(l.id)}
                title={l.hint}
                data-testid={`arch-layer-${l.id}`}
                onClick={() => toggleLayer(l.id)}
              >
                <i aria-hidden />
                {l.label}
              </button>
            ))}
          </div>
        </div>
      </Reveal>

      <div
        ref={host}
        className="arch mt-7"
        aria-label="Architecture diagram: phones publish to AWS IoT Core, which warns the phones behind and feeds fusion, the data lake, the incident workflow and the nodal officer"
      >
        {wide ? (
          <div className="relative left-1/2 w-[min(calc(100vw-96px),1880px)] -translate-x-1/2">
            {near ? (
              <Suspense fallback={<StagePlaceholder />}>
                <Stage3D
                  clock={player.clock}
                  activeLayers={layers}
                  highlight={highlight}
                  selectedId={selectedId}
                  onHover={setHoverId}
                  onSelect={(id) => setSelectedId((cur) => (cur === id ? null : id))}
                  hud={hud}
                  testIds={TEST_IDS}
                />
              </Suspense>
            ) : (
              <StagePlaceholder />
            )}
          </div>
        ) : (
          <MobileFlow
            player={player}
            step={step}
            layers={layers}
            highlight={highlight}
            selectedId={selectedId}
            onSelect={(id) => setSelectedId((cur) => (cur === id ? null : id))}
            testIds={TEST_IDS}
            hud={
              <Hud
                hoverId={null}
                serviceId={serviceId}
                selectedId={null}
                stepIndex={player.stepIndex}
                clock={player.clock}
              />
            }
          />
        )}
      </div>

      <Reveal className="mt-10">
        <p className="label-caps mb-3 text-ink-400">
          All {SERVICE_COUNT_TEXT.toLowerCase()} services
        </p>
        <div className="flex flex-wrap gap-2" role="list" aria-label="AWS services">
          {SERVICES.map((s) => (
            <button
              key={s.id}
              role="listitem"
              type="button"
              aria-pressed={s.id === pinnedService}
              data-testid={`aws-${s.id}`}
              onMouseEnter={() => setHoverService(s.id)}
              onMouseLeave={() => setHoverService(null)}
              onFocus={() => setHoverService(s.id)}
              onBlur={() => setHoverService(null)}
              onClick={() => setPinnedService((cur) => (cur === s.id ? null : s.id))}
              className={cn(
                'btn3d min-h-10 rounded-[10px] px-3 text-[14px] font-medium',
                s.id === serviceId ? 'btn3d-primary' : 'btn3d-glass',
              )}
            >
              {s.name}
            </button>
          ))}
        </div>
      </Reveal>
      <Reveal className="mt-10 flex flex-wrap items-center gap-6">
        <p className="text-[15px] text-ink-600">
          Fast path:{' '}
          <span className="font-medium text-ink-900">phone → IoT Core → phones behind</span>, about
          0.2 s. Serverless, apart from one small Kinesis shard.
        </p>
        <LinkArrow to="/diag">Test the live connection</LinkArrow>
      </Reveal>
    </Section>
  );
}

/** Keeps the page from jumping while the board's code loads. */
function StagePlaceholder() {
  return (
    <div
      className="glass grid aspect-[1952/980] w-full place-items-center rounded-[28px] text-[15px] text-ink-400"
      aria-hidden
    >
      Loading the live architecture…
    </div>
  );
}
