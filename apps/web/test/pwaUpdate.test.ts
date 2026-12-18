import { afterEach, describe, expect, it, vi } from 'vitest';
import { shouldAutoApply, watchForUpdates } from '../src/lib/pwaUpdate';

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
