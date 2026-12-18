export interface BackoffOptions {
  baseMs: number;
  maxMs: number;
  factor: number;
}

/** Reconnect schedule: 1 s, 2 s, 4 s ... capped at 30 s (engineering choice: gentle on the broker). */
export const RECONNECT_BACKOFF: BackoffOptions = { baseMs: 1_000, maxMs: 30_000, factor: 2 };

/**
 * Exponential backoff with "equal jitter": half the capped delay is fixed, half is random, so many
 * phones reconnecting after an outage spread out but never retry in a tight loop.
 */
export function backoffDelayMs(
  attempt: number,
  opts: BackoffOptions = RECONNECT_BACKOFF,
  random: () => number = Math.random,
): number {
  const capped = Math.min(
    opts.maxMs,
    opts.baseMs * opts.factor ** Math.max(0, Math.floor(attempt)),
  );
  const r = Math.min(1, Math.max(0, random()));
  return Math.round(capped / 2 + r * (capped / 2));
}
