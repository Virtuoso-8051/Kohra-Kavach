/** Live counters of one side at a playback time, derived from the collision events. */
import type { CollisionEvent } from '@kk/core/sim';

export interface Counters {
  readonly collisions: number;
  /** Distinct vehicles in any collision. */
  readonly vehiclesInvolved: number;
  /** Size of the largest group of vehicles connected by collisions (the pile-up size). */
  readonly longestChain: number;
  /** Collisions with an impact speed difference above the high-energy threshold (30 km/h). */
  readonly highEnergy: number;
}

export const ZERO_COUNTERS: Counters = Object.freeze({
  collisions: 0,
  vehiclesInvolved: 0,
  longestChain: 0,
  highEnergy: 0,
});

/**
 * Counters over the events with tS <= timeS. Chains use union-find over (follower, leader), the
 * same definition as SimMetrics.maxChainLength, so the final value equals the engine's metric.
 */
export function countersAt(
  events: readonly CollisionEvent[],
  timeS: number,
  highEnergyDeltaVMps: number,
): Counters {
  const parent = new Map<number, number>();
  const size = new Map<number, number>();
  const find = (a: number): number => {
    let r = a;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = a;
    while (parent.get(c) !== r) {
      const next = parent.get(c)!;
      parent.set(c, r);
      c = next;
    }
    return r;
  };
  const add = (a: number): void => {
    if (!parent.has(a)) {
      parent.set(a, a);
      size.set(a, 1);
    }
  };
  let collisions = 0;
  let highEnergy = 0;
  let longest = 0;
  for (const e of events) {
    if (e.tS > timeS) continue;
    collisions++;
    if (e.deltaVMps > highEnergyDeltaVMps) highEnergy++;
    add(e.followerId);
    add(e.leaderId);
    const a = find(e.followerId);
    const b = find(e.leaderId);
    if (a !== b) {
      const sa = size.get(a)!;
      const sb = size.get(b)!;
      if (sa < sb) {
        parent.set(a, b);
        size.set(b, sa + sb);
      } else {
        parent.set(b, a);
        size.set(a, sa + sb);
      }
    }
  }
  for (const [id, p] of parent) if (p === id) longest = Math.max(longest, size.get(id)!);
  return { collisions, vehiclesInvolved: parent.size, longestChain: longest, highEnergy };
}

/** First time at which `events` has reached `fraction` of its final collision count (for static frames). */
export function timeAtFraction(events: readonly CollisionEvent[], fraction: number): number | null {
  if (events.length === 0) return null;
  const sorted = [...events].sort((a, b) => a.tS - b.tS);
  const k = Math.max(1, Math.ceil(sorted.length * fraction));
  return sorted[Math.min(k, sorted.length) - 1]!.tS;
}
