import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FADE_S, TIMELINE, stepIndexAt } from './playback';
import { STEPS } from './graph';

/** Time source shared by the board and the controls. The board redraws on every notification. */
export interface ArchClock {
  /** Seconds, always advancing while the board is on screen: drives the particles. */
  ambient: number;
  /** Walk-through time in seconds, or null when the overview is shown. */
  play: number | null;
  listeners: Set<() => void>;
}

/** On the page the walk-through runs slower than the narrated clip, so the captions can be read. */
const PAGE_RATE = 0.55;

export interface Player {
  clock: ArchClock;
  /** -1 = overview; 0..STEPS.length-1 = that step. */
  stepIndex: number;
  playing: boolean;
  play: () => void;
  pause: () => void;
  stop: () => void;
  goTo: (index: number) => void;
  /** Jump to an exact time and redraw (frame-by-frame rendering). */
  seek: (t: number) => void;
}

export function usePlayer({
  running,
  reduced,
  cinema,
}: {
  running: boolean;
  reduced: boolean;
  cinema: boolean;
}): Player {
  const clock = useMemo<ArchClock>(() => ({ ambient: 0, play: null, listeners: new Set() }), []);
  const [stepIndex, setStepIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);
  const stepRef = useRef(-1);

  const notify = useCallback(() => {
    const raw = clock.play === null ? -1 : stepIndexAt(clock.play);
    const idx = raw >= STEPS.length ? -1 : raw;
    if (idx !== stepRef.current) {
      stepRef.current = idx;
      setStepIndex(idx);
    }
    for (const fn of clock.listeners) fn();
  }, [clock]);

  const setPlay = useCallback((on: boolean) => {
    playingRef.current = on;
    setPlaying(on);
  }, []);

  const goTo = useCallback(
    (index: number) => {
      const i = Math.max(0, Math.min(STEPS.length - 1, index));
      clock.play = TIMELINE.starts[i]! + FADE_S;
      setPlay(false);
      notify();
    },
    [clock, notify, setPlay],
  );

  const stop = useCallback(() => {
    clock.play = null;
    setPlay(false);
    notify();
  }, [clock, notify, setPlay]);

  const play = useCallback(() => {
    if (reduced) {
      // No motion: step by hand instead of running the film.
      goTo(stepRef.current < 0 ? 0 : (stepRef.current + 1) % STEPS.length);
      return;
    }
    if (clock.play === null || clock.play >= TIMELINE.ends[STEPS.length - 1]!)
      clock.play = TIMELINE.starts[0]! - 0.5;
    setPlay(true);
    notify();
  }, [clock, goTo, notify, reduced, setPlay]);

  const pause = useCallback(() => setPlay(false), [setPlay]);

  const seek = useCallback(
    (t: number) => {
      clock.ambient = t;
      clock.play = t;
      notify();
    },
    [clock, notify],
  );

  useEffect(() => {
    if (cinema || reduced || !running) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      clock.ambient += dt;
      if (playingRef.current && clock.play !== null) {
        clock.play += dt * PAGE_RATE;
        if (clock.play >= TIMELINE.total - 0.4) {
          clock.play = null;
          setPlay(false);
        }
      }
      notify();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [cinema, reduced, running, clock, notify, setPlay]);

  return { clock, stepIndex, playing, play, pause, stop, goTo, seek };
}
