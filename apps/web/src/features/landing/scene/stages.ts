import { PULSE_START_S, TRUCK_BRAKE_START_S, TRUCK_STOPPED_S, WAVE_START_S } from './kinematics';

/**
 * The six beats of the journey on the scroll progress 0..1: cruising in fog, the truck brakes, a queue
 * forms, the phone pulses to AWS IoT Core, the warning wave runs back, the followers stop with room to spare.
 */
export const BEAT_EDGES = [0, 0.14, 0.3, 0.46, 0.6, 0.82, 1] as const;
export const BEAT_COUNT = BEAT_EDGES.length - 1;

/** Script seconds at every beat edge. Linear inside a beat. */
const BEAT_SECONDS = [
  0,
  TRUCK_BRAKE_START_S,
  TRUCK_STOPPED_S,
  PULSE_START_S,
  WAVE_START_S,
  WAVE_START_S + 2.6,
  WAVE_START_S + 6.9,
] as const;

/** Script time for a scroll progress. */
export function timeAt(p: number): number {
  const c = Math.min(1, Math.max(0, p));
  for (let i = 0; i < BEAT_COUNT; i++) {
    const p1 = BEAT_EDGES[i + 1]!;
    if (c <= p1) {
      const p0 = BEAT_EDGES[i]!;
      const t0 = BEAT_SECONDS[i]!;
      return t0 + ((c - p0) / (p1 - p0)) * (BEAT_SECONDS[i + 1]! - t0);
    }
  }
  return BEAT_SECONDS[BEAT_COUNT]!;
}

/** Which beat (0..5) a scroll progress falls in. */
export function beatAt(p: number): number {
  for (let i = 0; i < BEAT_COUNT; i++) if (p < BEAT_EDGES[i + 1]!) return i;
  return BEAT_COUNT - 1;
}

/** The scroll progress at the middle of a beat (used when a step is selected). */
export function beatMid(i: number): number {
  return (BEAT_EDGES[i]! + BEAT_EDGES[i + 1]!) / 2;
}
