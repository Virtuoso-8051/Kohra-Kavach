/**
 * Plays the scripted demo scenario onto the event bus, exactly as the live pipeline will:
 * `session` start/finish, a `frame` for every new state, and an `alert` line on each level change
 * or countdown mark (the flight-recorder format). TEMPORARY, like demoFeed.ts.
 */
import type { EventBus } from '../lib/events/bus';
import { frameIndexAtRealMs, getDemoScenario, type DemoScenario } from './demoFeed';

export interface DemoPlayerOptions {
  bus: EventBus;
  /** Playback multiplier on top of the scripted time-lapse (tests and video use > 1). */
  speed: number;
  scenario?: DemoScenario;
  onFinish?: () => void;
}

export interface DemoPlayer {
  stop(): void;
}

export function startDemoPlayer({
  bus,
  speed,
  scenario = getDemoScenario(),
  onFinish,
}: DemoPlayerOptions): DemoPlayer {
  const startedAt = performance.now();
  let lastIndex = -1;
  let raf = 0;
  let running = true;
  let lastLevel: string | null = null;
  let lastGap: number | null = null;

  bus.emit({ type: 'session', tMs: Date.now(), state: 'start', demo: true });

  const tick = (now: number) => {
    if (!running) return;
    const realMs = (now - startedAt) * speed;
    const index = frameIndexAtRealMs(scenario, realMs);
    const frame = scenario.frames[index];
    if (frame && index !== lastIndex) {
      lastIndex = index;
      bus.emit({ type: 'frame', tMs: Date.now(), frame });
      const a = frame.alert;
      const marks = a.params.countdownMarksM;
      const crossedMark =
        lastGap !== null && a.gapM !== null && marks.some((m) => lastGap! > m && a.gapM! <= m);
      if (a.level !== lastLevel || (a.level !== 'NONE' && crossedMark)) {
        bus.emit({
          type: 'alert',
          tMs: Date.now(),
          level: a.level,
          ...(a.hazard ? { hazardId: a.hazard.hazardId } : {}),
          ...(a.gapM !== null ? { distanceM: Math.round(a.gapM) } : {}),
          detail: { rule: a.rule, targetLevel: a.targetLevel, speedMps: a.speedMps, demo: true },
        });
      }
      lastLevel = a.level;
      lastGap = a.gapM;
    }
    if (realMs >= scenario.durationRealMs) {
      running = false;
      bus.emit({ type: 'session', tMs: Date.now(), state: 'finish', demo: true });
      onFinish?.();
      return;
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  return {
    stop() {
      if (!running) return;
      running = false;
      cancelAnimationFrame(raf);
      bus.emit({ type: 'session', tMs: Date.now(), state: 'stop', demo: true });
    },
  };
}
