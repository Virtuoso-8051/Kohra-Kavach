/**
 * Run a simulation to the end, optionally recording decimated frames for deterministic replay
 * (Fog Lab split screen, demo video). The recording is plain JSON.
 */
import type { SimConfigInput } from './config.js';
import { createSimulation } from './engine.js';
import type { SimFrame, SimMetrics, SimRecording } from './types.js';

export interface RunOptions {
  /** Record a frame every this many simulated seconds (rounded to whole steps). Omit for no recording. */
  readonly recordEveryS?: number;
}

export interface SimRunResult {
  readonly metrics: SimMetrics;
  readonly recording?: SimRecording;
}

/** Run to durationS and return the final metrics (and a recording if requested). Deterministic. */
export function runSimulation(input: SimConfigInput, options: RunOptions = {}): SimRunResult {
  const sim = createSimulation(input);
  if (options.recordEveryS === undefined) {
    while (!sim.done) sim.step(4096);
    return { metrics: sim.metrics() };
  }
  if (!(options.recordEveryS > 0) || !Number.isFinite(options.recordEveryS)) {
    throw new RangeError(`recordEveryS must be a positive number, got ${options.recordEveryS}`);
  }
  const dtS = sim.params.dtS;
  const everySteps = Math.max(1, Math.round(options.recordEveryS / dtS));
  const frames: SimFrame[] = [sim.frame()];
  while (!sim.done) {
    sim.step(everySteps);
    frames.push(sim.frame());
  }
  const metrics = sim.metrics();
  return {
    metrics,
    recording: {
      config: sim.config,
      dtS,
      recordEveryS: everySteps * dtS,
      vehicles: sim.vehicles,
      frames,
      collisions: metrics.collisionEvents,
    },
  };
}
