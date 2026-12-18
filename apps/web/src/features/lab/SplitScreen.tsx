/** The two 3D panes with their labels, live counters and overlays. */
import { lazy, Suspense } from 'react';
import { Badge } from '../../components/Badge';
import { cn } from '../../lib/cn';
import { type Counters } from './counters';
import type { SideId, SideRecording } from './protocol';
import type { Playback } from './playback';
import type { CameraMode } from './scene/LabCanvas';
import { hasWebGL } from './webgl';

const LabCanvas = lazy(() => import('./scene/LabCanvas'));

interface PaneProps {
  side: SideId;
  recording: SideRecording | null;
  counters: Counters;
  playback: Playback;
  visibilityM: number;
  reveal: boolean;
  cameraMode: CameraMode;
  story: boolean;
  busy: boolean;
  adoptionPct: number;
  error: string | null;
}

const TITLE: Record<SideId, string> = {
  without: 'Without Kohra Kavach',
  with: 'With Kohra Kavach',
};

function Counter({
  label,
  value,
  testId,
  tone,
}: {
  label: string;
  value: number;
  testId: string;
  tone: 'bad' | 'neutral';
}) {
  return (
    <div className="min-w-0">
      <div
        data-testid={testId}
        className={cn(
          'tabular text-[26px] font-medium leading-none sm:text-[30px]',
          tone === 'bad' && value > 0 ? 'text-critical-strong' : 'text-ink-900',
        )}
      >
        {value}
      </div>
      <div className="label-caps mt-1 truncate text-ink-600">{label}</div>
    </div>
  );
}

function Pane({
  side,
  recording,
  counters,
  playback,
  visibilityM,
  reveal,
  cameraMode,
  story,
  busy,
  adoptionPct,
  error,
}: PaneProps) {
  const webgl = hasWebGL();
  const isWith = side === 'with';
  return (
    <section
      aria-label={TITLE[side]}
      data-testid={`pane-${side}`}
      className="relative isolate flex min-h-[340px] flex-col overflow-hidden glass rounded-[18px]"
    >
      <div className="relative min-h-0 flex-1">
        {recording && webgl ? (
          <Suspense fallback={<PaneNote text="Loading 3D view" />}>
            <LabCanvas
              recording={recording}
              playback={playback}
              visibilityM={visibilityM}
              reveal={reveal}
              cameraMode={cameraMode}
              story={story}
              showWave={isWith && adoptionPct > 0}
              testId={`canvas-${side}`}
              label={`${TITLE[side]}: 3D traffic simulation in fog`}
            />
          </Suspense>
        ) : !webgl ? (
          <PaneNote text="This browser cannot draw the 3D view (WebGL is unavailable). The counters still run." />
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
        <div className="pointer-events-none absolute left-3 top-3 flex flex-wrap items-center gap-2">
          <h2
            className={cn(
              'label-caps rounded-[2px] px-2.5 py-1.5 text-white',
              isWith ? 'bg-brand-500' : 'bg-ink-900',
            )}
          >
            {TITLE[side]}
          </h2>
          {isWith && (
            <span className="label-caps rounded-[2px] border border-brand-500/40 bg-white/85 px-2 py-1.5 text-brand-700">
              {adoptionPct}% of vehicles run Kavach
            </span>
          )}
        </div>
        <div className="pointer-events-none absolute right-3 top-3">
          <Badge kind="SIMULATED" className="bg-white/90" />
        </div>
      </div>
      <dl
        aria-label={`${TITLE[side]} counters`}
        className="grid grid-cols-4 gap-3 border-t border-white/70 bg-white/60 px-4 py-3"
      >
        <Counter
          label="Collisions"
          value={counters.collisions}
          testId={`${side}-collisions`}
          tone="bad"
        />
        <Counter
          label="Vehicles involved"
          value={counters.vehiclesInvolved}
          testId={`${side}-involved`}
          tone="bad"
        />
        <Counter
          label="Longest chain"
          value={counters.longestChain}
          testId={`${side}-chain`}
          tone="bad"
        />
        <Counter
          label="High-energy"
          value={counters.highEnergy}
          testId={`${side}-high`}
          tone="bad"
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
  cWithout,
  cWith,
  playback,
  visibilityM,
  reveal,
  cameraMode,
  story,
  busy,
  adoptionPct,
  error,
  className,
}: {
  without: SideRecording | null;
  withKavach: SideRecording | null;
  cWithout: Counters;
  cWith: Counters;
  playback: Playback;
  visibilityM: number;
  reveal: boolean;
  cameraMode: CameraMode;
  story: boolean;
  busy: boolean;
  adoptionPct: number;
  error: string | null;
  className?: string;
}) {
  const common = { playback, visibilityM, reveal, cameraMode, story, busy, adoptionPct, error };
  return (
    <div
      className={cn(
        'grid gap-3 lg:grid-cols-2 max-lg:grid-rows-[380px_380px]',
        className ?? 'h-[clamp(400px,56dvh,620px)] max-lg:h-auto',
      )}
    >
      <Pane side="without" recording={without} counters={cWithout} {...common} />
      <Pane side="with" recording={withKavach} counters={cWith} {...common} />
    </div>
  );
}
