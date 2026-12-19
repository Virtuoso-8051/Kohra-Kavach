/** Transport, timeline with collision marks, camera views and the "See through fog" switch. */
import { Move3d, Pause, Play, Plane, RotateCcw, ScanLine, SkipForward, Video } from 'lucide-react';
import type { CollisionEvent } from '@kk/core/sim';
import { cn } from '../../lib/cn';
import { PLAYBACK_RATES, type PlaybackRate } from './playback';
import type { CameraMode } from './scene/LabCanvas';
import { Segmented, Switch } from './ui';

export interface PlaybackUi {
  timeS: number;
  durationS: number;
  playing: boolean;
  rate: number;
}

export function formatClock(s: number): string {
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${r.toString().padStart(2, '0')}`;
}

function RoundButton({
  label,
  onClick,
  children,
  testId,
  disabled,
  primary,
}: {
  label: string;
  onClick(): void;
  children: React.ReactNode;
  testId?: string;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'btn3d lab-round inline-flex shrink-0 items-center justify-center disabled:cursor-not-allowed disabled:opacity-40',
        primary ? 'btn3d-primary size-12' : 'btn3d-glass size-10',
      )}
    >
      {children}
    </button>
  );
}

const CAMERAS: ReadonlyArray<{ id: CameraMode; label: string; Icon: typeof Plane }> = [
  { id: 'drone', label: 'Drone', Icon: Plane },
  { id: 'chase', label: 'Road', Icon: Video },
  { id: 'overhead', label: 'Top', Icon: ScanLine },
  { id: 'orbit', label: 'Free', Icon: Move3d },
];

/** Collision times of both sides and the stop, drawn over the timeline. */
function TimelineMarks({
  durationS,
  without,
  withKavach,
  stopS,
}: {
  durationS: number;
  without: readonly CollisionEvent[];
  withKavach: readonly CollisionEvent[];
  stopS: number | null;
}) {
  if (!(durationS > 0)) return null;
  const pct = (t: number): string => `${Math.min(100, Math.max(0, (t / durationS) * 100))}%`;
  return (
    <div
      aria-hidden
      data-testid="timeline-marks"
      data-without={without.length}
      data-with={withKavach.length}
      className="pointer-events-none absolute inset-x-[12px] top-0 h-[12px]"
    >
      {stopS !== null && (
        <span
          className="absolute top-0 h-[12px] w-[3px] -translate-x-1/2 rounded-full bg-[#f0a400]"
          style={{ left: pct(stopS) }}
        />
      )}
      {without.map((e, i) => (
        <span
          key={`a${i}`}
          className="absolute top-0 h-[6px] w-[2px] -translate-x-1/2 rounded-full bg-critical"
          style={{ left: pct(e.tS) }}
        />
      ))}
      {withKavach.map((e, i) => (
        <span
          key={`b${i}`}
          className="absolute top-[6px] h-[6px] w-[2px] -translate-x-1/2 rounded-full bg-brand-500"
          style={{ left: pct(e.tS) }}
        />
      ))}
    </div>
  );
}

export function PlaybackBar({
  ui,
  ready,
  cameraMode,
  seeThrough,
  without,
  withKavach,
  stopS,
  onToggle,
  onRestart,
  onRate,
  onSeek,
  onFirstImpact,
  onCamera,
  onSeeThrough,
}: {
  ui: PlaybackUi;
  ready: boolean;
  cameraMode: CameraMode;
  seeThrough: boolean;
  without: readonly CollisionEvent[];
  withKavach: readonly CollisionEvent[];
  /** Simulated time of the emergency stop, or null. */
  stopS: number | null;
  onToggle(): void;
  onRestart(): void;
  onRate(r: PlaybackRate): void;
  onSeek(t: number): void;
  onFirstImpact(): void;
  onCamera(m: CameraMode): void;
  onSeeThrough(v: boolean): void;
}) {
  const fill = ui.durationS > 0 ? (ui.timeS / ui.durationS) * 100 : 0;
  return (
    <div
      role="group"
      aria-label="Playback"
      data-testid="playback-bar"
      className="glass flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-[20px] px-3.5 py-2.5 sm:px-4"
    >
      <div className="flex items-center gap-2">
        <RoundButton
          primary
          label={ui.playing ? 'Pause' : 'Play'}
          onClick={onToggle}
          testId="play-toggle"
          disabled={!ready}
        >
          {ui.playing ? (
            <Pause className="size-5" aria-hidden />
          ) : (
            <Play className="size-5 translate-x-[1px]" aria-hidden />
          )}
        </RoundButton>
        <RoundButton label="Restart" onClick={onRestart} testId="restart" disabled={!ready}>
          <RotateCcw className="size-[18px]" aria-hidden />
        </RoundButton>
        <RoundButton
          label="Jump to the first impact"
          onClick={onFirstImpact}
          testId="first-impact"
          disabled={!ready}
        >
          <SkipForward className="size-[18px]" aria-hidden />
        </RoundButton>
      </div>

      <Segmented
        label="Playback speed"
        value={ui.rate}
        onChange={(r) => onRate(r as PlaybackRate)}
        options={PLAYBACK_RATES.map((r) => ({
          id: r,
          testId: `rate-${r}`,
          label: <span className="tabular">{r}×</span>,
          title: `${r} times speed`,
        }))}
        className="[&>button]:px-2.5"
      />

      <div className="flex min-w-[220px] flex-1 basis-[280px] items-center gap-2.5">
        <span
          className="tabular w-10 text-right text-[13.5px] font-semibold text-ink-900"
          data-testid="clock"
        >
          {formatClock(ui.timeS)}
        </span>
        <div className="relative min-w-0 flex-1 pt-[10px]">
          <TimelineMarks
            durationS={ui.durationS}
            without={without}
            withKavach={withKavach}
            stopS={stopS}
          />
          <input
            type="range"
            aria-label="Scrub simulated time"
            data-testid="scrub"
            className="lab-range"
            min={0}
            max={Math.max(ui.durationS, 0.1)}
            step={0.1}
            value={ui.timeS}
            disabled={!ready}
            style={{ '--fill': `${fill}%` } as React.CSSProperties}
            aria-valuetext={`${ui.timeS.toFixed(1)} of ${ui.durationS.toFixed(0)} seconds`}
            onChange={(e) => onSeek(Number(e.currentTarget.value))}
          />
        </div>
        <span className="tabular w-10 text-[13.5px] text-ink-600">{formatClock(ui.durationS)}</span>
      </div>

      <Segmented
        label="Camera"
        value={cameraMode}
        onChange={onCamera}
        options={CAMERAS.map(({ id, label, Icon }) => ({
          id,
          testId: `camera-${id}`,
          label: (
            <>
              <Icon className="size-4" aria-hidden />
              <span className="max-sm:sr-only">{label}</span>
            </>
          ),
          title: `${label} view`,
        }))}
        className="[&>button]:px-2.5"
      />

      <Switch
        checked={seeThrough}
        onChange={onSeeThrough}
        testId="see-through"
        title="On: the fog is drawn thinner so you can follow the action. Off: the true fog density, what a driver sees. The simulation is the same either way."
      >
        See through fog
      </Switch>
    </div>
  );
}
