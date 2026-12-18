import {
  Eye,
  Orbit,
  Pause,
  Play,
  Plane,
  RotateCcw,
  ScanLine,
  SkipForward,
  Video,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import { PLAYBACK_RATES, type PlaybackRate } from './playback';
import type { CameraMode } from './scene/LabCanvas';

export interface PlaybackUi {
  timeS: number;
  durationS: number;
  playing: boolean;
  rate: number;
}

function formatClock(s: number): string {
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${r.toString().padStart(2, '0')}`;
}

function IconButton({
  label,
  onClick,
  active,
  children,
  testId,
  disabled,
}: {
  label: string;
  onClick(): void;
  active?: boolean;
  children: React.ReactNode;
  testId?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'btn3d btn3d-glass inline-flex size-11 items-center justify-center rounded-[10px] disabled:cursor-not-allowed disabled:opacity-40',
        active && 'ring-2 ring-brand-500',
      )}
    >
      {children}
    </button>
  );
}

export function PlaybackBar({
  ui,
  ready,
  cameraMode,
  reveal,
  onToggle,
  onRestart,
  onRate,
  onSeek,
  onFirstImpact,
  onCamera,
  onReveal,
}: {
  ui: PlaybackUi;
  ready: boolean;
  cameraMode: CameraMode;
  reveal: boolean;
  onToggle(): void;
  onRestart(): void;
  onRate(r: PlaybackRate): void;
  onSeek(t: number): void;
  onFirstImpact(): void;
  onCamera(m: CameraMode): void;
  onReveal(v: boolean): void;
}) {
  const fill = ui.durationS > 0 ? (ui.timeS / ui.durationS) * 100 : 0;
  return (
    <div
      role="group"
      aria-label="Playback"
      className="flex flex-wrap items-center gap-x-4 gap-y-3 glass rounded-[16px] px-4 py-3"
    >
      <div className="flex items-center gap-2">
        <IconButton
          label={ui.playing ? 'Pause' : 'Play'}
          onClick={onToggle}
          testId="play-toggle"
          disabled={!ready}
        >
          {ui.playing ? (
            <Pause className="size-5" aria-hidden />
          ) : (
            <Play className="size-5" aria-hidden />
          )}
        </IconButton>
        <IconButton label="Restart" onClick={onRestart} testId="restart" disabled={!ready}>
          <RotateCcw className="size-5" aria-hidden />
        </IconButton>
        <IconButton
          label="Jump to the first impact"
          onClick={onFirstImpact}
          testId="first-impact"
          disabled={!ready}
        >
          <SkipForward className="size-5" aria-hidden />
        </IconButton>
      </div>

      <div
        role="radiogroup"
        aria-label="Playback speed"
        className="flex overflow-hidden rounded-[10px] border border-ink-900/70 bg-white/60"
      >
        {PLAYBACK_RATES.map((r) => (
          <button
            key={r}
            type="button"
            role="radio"
            aria-checked={ui.rate === r}
            data-testid={`rate-${r}`}
            onClick={() => onRate(r)}
            className={cn(
              'tabular min-h-11 min-w-12 px-3 text-[14px] font-medium transition-colors',
              ui.rate === r ? 'bg-ink-900 text-white' : 'text-ink-900 hover:bg-white/80',
            )}
          >
            {r}×
          </button>
        ))}
      </div>

      <div className="flex min-w-[220px] flex-1 items-center gap-3">
        <span className="tabular w-11 text-right text-[14px] text-ink-600" data-testid="clock">
          {formatClock(ui.timeS)}
        </span>
        <input
          type="range"
          aria-label="Scrub simulated time"
          data-testid="scrub"
          className="kk-range"
          min={0}
          max={Math.max(ui.durationS, 0.1)}
          step={0.1}
          value={ui.timeS}
          disabled={!ready}
          style={{ '--fill': `${fill}%` } as React.CSSProperties}
          aria-valuetext={`${ui.timeS.toFixed(1)} of ${ui.durationS.toFixed(0)} seconds`}
          onChange={(e) => onSeek(Number(e.currentTarget.value))}
        />
        <span className="tabular w-11 text-[14px] text-ink-600">{formatClock(ui.durationS)}</span>
      </div>

      <div
        role="radiogroup"
        aria-label="Camera"
        className="flex overflow-hidden rounded-[10px] border border-ink-900/70 bg-white/60"
      >
        {(
          [
            ['flyin', 'Fly-in', Plane],
            ['chase', 'Chase', Video],
            ['overhead', 'Overhead', ScanLine],
            ['orbit', 'Orbit', Orbit],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={cameraMode === id}
            data-testid={`camera-${id}`}
            onClick={() => onCamera(id)}
            className={cn(
              'inline-flex min-h-11 items-center gap-2 px-3 text-[14px] font-medium transition-colors',
              cameraMode === id
                ? 'bg-ink-900 text-white'
                : 'bg-white text-ink-900 hover:bg-mist-100',
            )}
          >
            <Icon className="size-4" aria-hidden />
            {label}
          </button>
        ))}
      </div>

      <label
        className="flex min-h-11 cursor-pointer items-center gap-2 text-[14px] text-ink-900"
        title="Draws the fog three times thinner so the scene stays readable. Collisions are unchanged."
      >
        <input
          type="checkbox"
          data-testid="reveal-fog"
          checked={reveal}
          onChange={(e) => onReveal(e.currentTarget.checked)}
          className="size-4 accent-[var(--color-brand-500)]"
        />
        <Eye className="size-4" aria-hidden />
        Reveal (thinner fog, display only)
      </label>
    </div>
  );
}
