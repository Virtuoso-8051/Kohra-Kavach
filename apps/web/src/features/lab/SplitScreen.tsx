/** The two sides: 3D view, synchronized strip map and live scoreboard each. */
import { lazy, Suspense } from 'react';
import { Badge } from '../../components/Badge';
import { cn } from '../../lib/cn';
import { AnimatedNumber } from './AnimatedNumber';
import { type Counters } from './counters';
import { Minimap } from './Minimap';
import type { SideId, SideRecording } from './protocol';
import type { Playback } from './playback';
import type { CameraMode } from './scene/LabCanvas';
import { hasWebGL } from './webgl';

const LabCanvas = lazy(() => import('./scene/LabCanvas'));

/** Live numbers of one side at the playback time. */
export interface SideStats {
  readonly counters: Counters;
  /** Vehicles whose phone has warned the driver so far. */
  readonly warned: number;
  /** Mean speed (km/h) at which drivers had the queue come into sight so far, or null. */
  readonly arrivalKmh: number | null;
}

interface PaneProps {
  side: SideId;
  recording: SideRecording | null;
  stats: SideStats;
  playback: Playback;
  visibilityM: number;
  seeThrough: boolean;
  cameraMode: CameraMode;
  busy: boolean;
  adoptionPct: number;
  error: string | null;
  reduceMotion: boolean;
}

const TITLE: Record<SideId, string> = {
  without: 'Without Kohra Kavach',
  with: 'With Kohra Kavach',
};

function Tile({
  label,
  value,
  unit,
  testId,
  tone,
  big,
  reduceMotion,
}: {
  label: string;
  /** null shows a dash (nothing measured yet). */
  value: number | null;
  unit?: string;
  testId: string;
  tone: 'bad' | 'good' | 'neutral';
  big?: boolean;
  reduceMotion: boolean;
}) {
  return (
    <div className="lab-tile min-w-0 px-2.5 py-2 sm:px-3" data-tone={tone}>
      <div className="flex items-baseline gap-1">
        {value === null ? (
          <span
            data-testid={testId}
            data-value=""
            className="tabular text-[24px] font-semibold leading-none text-ink-400"
          >
            –
          </span>
        ) : (
          <AnimatedNumber
            value={value}
            reduceMotion={reduceMotion}
            testId={testId}
            className={cn(
              'tabular font-semibold leading-none tracking-tight',
              big ? 'text-[34px] sm:text-[40px]' : 'text-[24px] sm:text-[28px]',
              tone === 'bad'
                ? 'text-critical-strong'
                : tone === 'good'
                  ? 'text-[#0f766e]'
                  : 'text-ink-900',
            )}
          />
        )}
        {unit && (
          <span className="text-[11px] font-medium text-ink-600 sm:text-[12px]">{unit}</span>
        )}
      </div>
      <div className="mt-1 text-[10.5px] font-semibold uppercase leading-tight tracking-[0.05em] text-ink-600 sm:text-[11.5px]">
        {label}
      </div>
    </div>
  );
}

function Pane({
  side,
  recording,
  stats,
  playback,
  visibilityM,
  seeThrough,
  cameraMode,
  busy,
  adoptionPct,
  error,
  reduceMotion,
}: PaneProps) {
  const webgl = hasWebGL();
  const isWith = side === 'with';
  const c = stats.counters;
  return (
    <section
      aria-label={TITLE[side]}
      data-testid={`pane-${side}`}
      className={cn(
        'glass relative isolate flex min-w-0 flex-col overflow-hidden rounded-[22px]',
        isWith && 'glass-glow',
      )}
    >
      <div className="relative h-[clamp(180px,32dvh,400px)] min-h-0 overflow-hidden rounded-t-[21px] max-md:h-[190px]">
        {recording && webgl ? (
          <Suspense fallback={<PaneNote text="Loading 3D view" />}>
            <LabCanvas
              recording={recording}
              playback={playback}
              visibilityM={visibilityM}
              seeThrough={seeThrough}
              cameraMode={cameraMode}
              showWave={isWith && adoptionPct > 0}
              testId={`canvas-${side}`}
              label={`${TITLE[side]}: 3D traffic simulation in fog`}
            />
          </Suspense>
        ) : !webgl ? (
          <PaneNote text="This browser cannot draw the 3D view (WebGL is unavailable). The strip map and the counters still run." />
        ) : error ? (
          <PaneNote text={`Simulation failed: ${error}`} />
        ) : (
          <PaneNote text="Simulating 200 s of traffic" />
        )}
        {busy && recording && (
          <div
            role="status"
            className="absolute inset-0 grid place-items-center bg-white/55 text-[14px] font-medium text-ink-900 backdrop-blur-[2px]"
          >
            Re-running the simulation
          </div>
        )}
        <div className="pointer-events-none absolute left-3 top-3 flex flex-wrap items-center gap-2 pr-28">
          <h2
            className={cn(
              'rounded-full px-3.5 py-1.5 text-[13px] font-semibold tracking-[0.01em] text-white shadow-[0_6px_14px_-6px_rgb(11_15_20/0.6)]',
              isWith ? 'bg-gradient-to-b from-[#2f8bff] to-[#0a63d8]' : 'bg-ink-900',
            )}
          >
            {TITLE[side]}
          </h2>
          {isWith && (
            <span className="rounded-full border border-brand-500/35 bg-white/85 px-3 py-1.5 text-[12.5px] font-semibold text-brand-700">
              {adoptionPct}% of vehicles run Kavach
            </span>
          )}
        </div>
        <div className="pointer-events-none absolute right-3 top-3">
          <Badge kind="SIMULATED" className="bg-white/90" />
        </div>
        <p
          data-testid={`fog-note-${side}`}
          className="pointer-events-none absolute bottom-2 left-3 rounded-full bg-white/80 px-2.5 py-1 text-[11.5px] font-semibold text-ink-800"
        >
          {seeThrough
            ? `Fog thinned for you. Drivers see ${visibilityM} m (yellow strips).`
            : `True fog: ${visibilityM} m visibility, as a driver sees it.`}
        </p>
      </div>

      <div className="border-t border-white/70 bg-white/45 px-3 pt-2">
        {recording ? (
          <Minimap
            recording={recording}
            playback={playback}
            visibilityM={visibilityM}
            showWave={isWith && adoptionPct > 0}
            testId={`map-${side}`}
            label={`${TITLE[side]}: top-down strip map of the road behind the stopped truck`}
          />
        ) : (
          <div className="h-[84px]" />
        )}
      </div>

      <dl
        aria-label={`${TITLE[side]} scoreboard`}
        className="grid grid-cols-[1.2fr_1fr_1fr_1.15fr] gap-1.5 bg-white/45 px-2.5 pb-2.5 pt-1.5 sm:gap-2 sm:px-3 sm:pb-3"
      >
        <Tile
          big
          label="Collisions"
          value={c.collisions}
          testId={`${side}-collisions`}
          tone={c.collisions > 0 ? 'bad' : 'neutral'}
          reduceMotion={reduceMotion}
        />
        <Tile
          label="Vehicles hit"
          value={c.vehiclesInvolved}
          testId={`${side}-involved`}
          tone={c.vehiclesInvolved > 0 ? 'bad' : 'neutral'}
          reduceMotion={reduceMotion}
        />
        <Tile
          label={isWith ? 'Warned' : 'Warned (none)'}
          value={stats.warned}
          testId={`${side}-warned`}
          tone={stats.warned > 0 ? 'good' : 'neutral'}
          reduceMotion={reduceMotion}
        />
        <Tile
          label="Arrival speed"
          value={stats.arrivalKmh === null ? null : Math.round(stats.arrivalKmh)}
          unit="km/h"
          testId={`${side}-arrival`}
          tone="neutral"
          reduceMotion={reduceMotion}
        />
      </dl>
    </section>
  );
}

function PaneNote({ text }: { text: string }) {
  return (
    <div className="absolute inset-0 grid place-items-center bg-[#d3dae2] p-6 text-center text-[15px] text-ink-800">
      <p className="max-w-sm">{text}</p>
    </div>
  );
}

export function SplitScreen({
  without,
  withKavach,
  sWithout,
  sWith,
  playback,
  visibilityM,
  seeThrough,
  cameraMode,
  busy,
  adoptionPct,
  error,
  reduceMotion,
  className,
}: {
  without: SideRecording | null;
  withKavach: SideRecording | null;
  sWithout: SideStats;
  sWith: SideStats;
  playback: Playback;
  visibilityM: number;
  seeThrough: boolean;
  cameraMode: CameraMode;
  busy: boolean;
  adoptionPct: number;
  error: string | null;
  reduceMotion: boolean;
  className?: string;
}) {
  const common = {
    playback,
    visibilityM,
    seeThrough,
    cameraMode,
    busy,
    adoptionPct,
    error,
    reduceMotion,
  };
  return (
    <div className={cn('grid gap-3 lg:grid-cols-2', className)}>
      <Pane side="without" recording={without} stats={sWithout} {...common} />
      <Pane side="with" recording={withKavach} stats={sWith} {...common} />
    </div>
  );
}
