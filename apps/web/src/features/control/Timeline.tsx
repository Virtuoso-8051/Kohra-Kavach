/** Ten-minute scrubber: replays recent vehicles and hazards from the in-memory buffer on the map. */
import { Pause, Play, Radio } from 'lucide-react';
import { useMemo } from 'react';
import { tiltHandlers } from '../../components/Button';
import { cn } from '../../lib/cn';
import { hazardColor } from './geometry';
import { history } from './history';
import { REPLAY_SPEEDS, useControlStore } from './store';
import { useNow } from './Panel';

const MIN_SPAN_S = 5;

function clock(offsetS: number): string {
  const s = Math.round(offsetS);
  return `-${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function Timeline() {
  const now = useNow(1000);
  const offset = useControlStore((s) => s.replayOffsetS);
  const playing = useControlStore((s) => s.replayPlaying);
  const speed = useControlStore((s) => s.replaySpeed);
  const corridorId = useControlStore((s) => s.corridorId);
  const setReplay = useControlStore((s) => s.setReplay);
  const setPlaying = useControlStore((s) => s.setReplayPlaying);
  const setSpeed = useControlStore((s) => s.setReplaySpeed);

  const spanS = Math.floor(history.spanS());
  const latest = history.latestMs() ?? now;
  const marks = useMemo(() => history.marks(corridorId), [corridorId, now]);
  const ready = spanS >= MIN_SPAN_S;
  const live = offset === null;
  const value = live ? spanS : Math.min(spanS, Math.max(0, spanS - offset));
  const oldest = latest - spanS * 1000;

  return (
    <div
      className="border border-white/80 bg-white/90 shadow-[0_1px_0_rgb(255_255_255/0.95)_inset,0_14px_30px_-14px_rgb(40_70_130/0.45)] pointer-events-auto flex w-full max-w-[720px] items-center gap-3 rounded-[14px] px-3 py-2"
      data-testid="timeline"
      data-mode={live ? 'live' : 'replay'}
      role="group"
      aria-label="Replay the last ten minutes"
    >
      <button
        type="button"
        data-testid="timeline-play"
        disabled={!ready}
        aria-label={playing ? 'Pause replay' : 'Play replay'}
        onClick={() => {
          if (live) setReplay(Math.min(spanS, 60));
          setPlaying(!playing || live);
        }}
        className="btn3d btn3d-glass inline-flex size-10 shrink-0 items-center justify-center rounded-[10px] disabled:opacity-40"
        {...tiltHandlers}
      >
        {playing && !live ? (
          <Pause className="size-5" aria-hidden />
        ) : (
          <Play className="size-5" aria-hidden />
        )}
      </button>
      <div className="relative min-w-0 flex-1">
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-1/2 h-0">
          {ready &&
            marks.map((m) => (
              <span
                key={`${m.hazardId}-${m.tMs}`}
                className="absolute -top-[13px] h-2.5 w-1 -translate-x-1/2 rounded-full"
                style={{
                  left: `${Math.min(100, Math.max(0, ((m.tMs - oldest) / Math.max(1, spanS * 1000)) * 100))}%`,
                  background: `rgb(${hazardColor(m.status).slice(0, 3).join(' ')})`,
                }}
              />
            ))}
        </div>
        <input
          type="range"
          data-testid="timeline-range"
          aria-label="Time, from ten minutes ago to now"
          aria-valuetext={live ? 'Live' : `${clock(offset)} before now`}
          min={0}
          max={Math.max(MIN_SPAN_S, spanS)}
          step={0.5}
          value={ready ? value : 0}
          disabled={!ready}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (v >= spanS - 0.5) {
              setReplay(null);
              setPlaying(false);
            } else setReplay(spanS - v);
          }}
          className="h-6 w-full cursor-pointer accent-brand-500"
        />
      </div>
      <span
        data-testid="timeline-label"
        className={cn(
          'tabular w-[4.5rem] shrink-0 text-center text-[13px] font-semibold',
          live ? 'text-safe-strong' : 'text-brand-700',
        )}
      >
        {!ready ? 'Recording' : live ? 'LIVE' : clock(offset)}
      </span>
      {!live && (
        <div className="flex shrink-0 gap-1" role="group" aria-label="Replay speed">
          {REPLAY_SPEEDS.map((x) => (
            <button
              key={x}
              type="button"
              aria-pressed={speed === x}
              onClick={() => setSpeed(x)}
              className={cn(
                'tabular min-h-8 rounded-[8px] px-2 text-[12px] font-semibold',
                speed === x ? 'bg-ink-900 text-white' : 'bg-white/70 text-ink-900',
              )}
            >
              {x}x
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        data-testid="timeline-live"
        disabled={live}
        onClick={() => {
          setReplay(null);
          setPlaying(false);
        }}
        className="btn3d btn3d-primary inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-[10px] px-3 text-[13px] font-semibold disabled:opacity-50"
        {...tiltHandlers}
      >
        <Radio className="size-4" aria-hidden /> Live
      </button>
    </div>
  );
}
