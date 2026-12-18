/**
 * Shared playback clock of the split screen: both 3D views and the controls read the same time.
 * Not React state: the scene updates once per animation frame, the UI re-renders at ~10 Hz.
 */
export const PLAYBACK_RATES = [1, 2, 4] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

type Listener = () => void;

/** Frame position for a time: indices of the two recorded frames and the blend between them. */
export function frameAt(
  frameCount: number,
  frameDtS: number,
  timeS: number,
): { f0: number; f1: number; a: number } {
  if (frameCount <= 1) return { f0: 0, f1: 0, a: 0 };
  const pos = Math.min(Math.max(timeS / frameDtS, 0), frameCount - 1);
  const f0 = Math.min(Math.floor(pos), frameCount - 2);
  return { f0, f1: f0 + 1, a: pos - f0 };
}

export class Playback {
  timeS = 0;
  durationS = 0;
  rate: PlaybackRate = 2;
  playing = false;
  private listeners = new Set<Listener>();
  private raf = 0;
  private last = 0;
  private readonly onVisibility = (): void => {
    if (document.hidden) this.stopLoop();
    else if (this.playing) this.startLoop();
  };

  /** Pause drawing while the tab is hidden; call the returned function on unmount. */
  attach(): () => void {
    if (typeof document === 'undefined') return () => undefined;
    document.addEventListener('visibilitychange', this.onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', this.onVisibility);
      this.pause();
    };
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  setDuration(durationS: number): void {
    this.durationS = durationS;
    this.timeS = Math.min(this.timeS, durationS);
    this.emit();
  }

  play(): void {
    if (this.playing) return;
    if (this.timeS >= this.durationS) this.timeS = 0;
    this.playing = true;
    this.startLoop();
    this.emit();
  }

  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    this.stopLoop();
    this.emit();
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(timeS: number): void {
    this.timeS = Math.min(Math.max(timeS, 0), this.durationS);
    this.emit();
  }

  restart(): void {
    this.timeS = 0;
    this.playing = true;
    this.startLoop();
    this.emit();
  }

  setRate(rate: PlaybackRate): void {
    this.rate = rate;
    this.emit();
  }

  /** Advance by wall-clock seconds (exposed for tests). Stops at the end. */
  advance(wallDtS: number): void {
    if (!this.playing) return;
    this.timeS = Math.min(this.durationS, this.timeS + wallDtS * this.rate);
    if (this.timeS >= this.durationS) {
      this.playing = false;
      this.stopLoop();
    }
    this.emit();
  }

  private startLoop(): void {
    if (this.raf !== 0 || typeof requestAnimationFrame !== 'function') return;
    this.last = 0;
    const tick = (now: number): void => {
      this.raf = 0;
      if (!this.playing) return;
      // A long gap (tab was hidden, GC pause) must not make the simulation jump.
      const dt = this.last === 0 ? 0 : Math.min((now - this.last) / 1000, 0.1);
      this.last = now;
      this.advance(dt);
      if (this.playing) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.raf !== 0 && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
}
