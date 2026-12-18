/** Runs the local Monte Carlo grid off the UI thread and reports progress. */
import type { MonteCarloAggregate } from '@kk/core/sim';
import { runLocalMonteCarlo } from './localMonteCarlo';

export type McWorkerRequest = { type: 'run' } | { type: 'cancel' };
export type McWorkerResponse =
  | { type: 'progress'; done: number; total: number }
  | { type: 'result'; aggregate: MonteCarloAggregate; runs: number }
  | { type: 'error'; message: string };

const ctx = self as unknown as {
  postMessage(message: McWorkerResponse): void;
  addEventListener(type: 'message', fn: (e: MessageEvent<McWorkerRequest>) => void): void;
};
let cancelled = false;
ctx.addEventListener('message', (e) => {
  if (e.data.type === 'cancel') {
    cancelled = true;
    return;
  }
  cancelled = false;
  try {
    let lastPost = 0;
    const res = runLocalMonteCarlo({
      cancelled: () => cancelled,
      onProgress: (done, total) => {
        const now = Date.now();
        if (done === total || now - lastPost > 120) {
          lastPost = now;
          ctx.postMessage({ type: 'progress', done, total });
        }
      },
    });
    if (res) ctx.postMessage({ type: 'result', aggregate: res.aggregate, runs: res.runs });
  } catch (err) {
    ctx.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
});
