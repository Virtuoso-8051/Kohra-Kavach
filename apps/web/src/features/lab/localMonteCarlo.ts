/**
 * The in-browser Monte Carlo used when the AWS run is unavailable: a small grid computed with the
 * same core engine, common random numbers across adoption and bootstrap confidence intervals.
 */
import {
  aggregate,
  expandGrid,
  itemConfig,
  runSimulation,
  summarize,
  type MonteCarloAggregate,
  type MonteCarloRunResult,
} from '@kk/core/sim';

export const LOCAL_GRID = Object.freeze({
  adoption: [0, 0.3, 0.6, 1],
  visibilityM: [30, 50],
  densityVehPerKmPerLane: [20],
  seedsPerConfig: 20,
});

export interface LocalMonteCarloOptions {
  readonly grid?: typeof LOCAL_GRID;
  readonly resamples?: number;
  readonly onProgress?: (done: number, total: number) => void;
  /** Return true to stop early (worker cancel). */
  readonly cancelled?: () => boolean;
}

/** Run the grid; returns null if cancelled. */
export function runLocalMonteCarlo(options: LocalMonteCarloOptions = {}): {
  aggregate: MonteCarloAggregate;
  runs: number;
} | null {
  const grid = options.grid ?? LOCAL_GRID;
  const items = expandGrid({
    adoption: [...grid.adoption],
    visibilityM: [...grid.visibilityM],
    densityVehPerKmPerLane: [...grid.densityVehPerKmPerLane],
    seedsPerConfig: grid.seedsPerConfig,
  });
  const results: MonteCarloRunResult[] = [];
  for (let k = 0; k < items.length; k++) {
    if (options.cancelled?.()) return null;
    const item = items[k]!;
    results.push({ ...item, summary: summarize(runSimulation(itemConfig(item)).metrics) });
    options.onProgress?.(k + 1, items.length);
  }
  return {
    aggregate: aggregate(results, { resamples: options.resamples ?? 500 }),
    runs: results.length,
  };
}
