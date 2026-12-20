import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RELOAD_AFTER_JOURNEY_MS,
  reloadWhenIdle,
  shouldAutoApply,
  useUpdateStore,
  watchForUpdates,
} from '../src/lib/pwaUpdate';

function fakeDoc() {
  const listeners = new Set<() => void>();
  return {
    visibilityState: 'hidden' as DocumentVisibilityState,
    addEventListener: (_t: string, l: () => void) => void listeners.add(l),
    removeEventListener: (_t: string, l: () => void) => void listeners.delete(l),
    fire: () => listeners.forEach((l) => l()),
    count: () => listeners.size,
  };
}

describe('watchForUpdates', () => {
  afterEach(() => vi.useRealTimers());

  it('checks on an interval and when the page becomes visible, and cleans up', () => {
    vi.useFakeTimers();
    const update = vi.fn(() => Promise.resolve());
    const doc = fakeDoc();
    const stop = watchForUpdates({ update }, doc as never, 60_000);
    vi.advanceTimersByTime(120_000);
    expect(update).toHaveBeenCalledTimes(2);
    doc.fire(); // hidden: ignored
    expect(update).toHaveBeenCalledTimes(2);
    doc.visibilityState = 'visible';
    doc.fire();
    expect(update).toHaveBeenCalledTimes(3);
    stop();
    vi.advanceTimersByTime(120_000);
    expect(update).toHaveBeenCalledTimes(3);
    expect(doc.count()).toBe(0);
  });

  it('swallows update failures (offline)', async () => {
    vi.useFakeTimers();
    const update = vi.fn(() => Promise.reject(new Error('offline')));
    const stop = watchForUpdates({ update }, fakeDoc() as never, 1000);
    vi.advanceTimersByTime(1000);
    await Promise.resolve();
    expect(update).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe('shouldAutoApply', () => {
  it('activates a waiting update on navigation, except during a drive', () => {
    expect(shouldAutoApply('/lab', true)).toBe(true);
    expect(shouldAutoApply('/', true)).toBe(true);
    expect(shouldAutoApply('/drive', true)).toBe(false);
    expect(shouldAutoApply('/lab', false)).toBe(false);
  });
});

describe('reloadWhenIdle (another tab activated the update)', () => {
  afterEach(() => {
    vi.useRealTimers();
    useUpdateStore.getState().setHold(false);
  });

  it('reloads at once when no journey is running', () => {
    const reload = vi.fn();
    reloadWhenIdle(reload);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('never reloads during a journey; reloads once, a few seconds after it has ended', () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    useUpdateStore.getState().setHold(true);
    reloadWhenIdle(reload);
    vi.advanceTimersByTime(3_600_000);
    expect(reload).not.toHaveBeenCalled();
    // Stop: the reload waits for the grace period (the recorder is still saving).
    useUpdateStore.getState().setHold(false);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(RELOAD_AFTER_JOURNEY_MS - 1);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reload).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a new journey started within the grace period keeps the page until that one ends too', () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    useUpdateStore.getState().setHold(true);
    reloadWhenIdle(reload);
    useUpdateStore.getState().setHold(false);
    vi.advanceTimersByTime(2_000);
    useUpdateStore.getState().setHold(true);
    vi.advanceTimersByTime(600_000);
    expect(reload).not.toHaveBeenCalled();
    useUpdateStore.getState().setHold(false);
    vi.advanceTimersByTime(RELOAD_AFTER_JOURNEY_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
