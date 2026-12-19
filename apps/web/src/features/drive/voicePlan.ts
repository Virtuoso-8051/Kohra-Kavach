/**
 * What the voice says when the beacon changes (pure, unit-tested). Every state change speaks once,
 * short, from the pre-generated clip library (no speech synthesis, no new Polly clips):
 *   AMBER (stopped vehicle reported ahead)   "Stopped vehicles ahead."            stopped_ahead
 *   RED   (WARNING: inside the braking budget) "Caution! Stopped vehicles ahead.
 *                                               Slow down."                         warn_stopped_ahead
 *         then the distance countdown at the registry marks (500 / 300 / 150 m)    dist_*
 *   RED   (CRITICAL)                           "Brake! Brake now!"                  brake
 *   RED   (following gap under 1 s)            "Slow down."                         slow_down
 *   back to GREEN after a hazard               "Road clear."                        road_clear
 *   connection lost / back                     network_lost / network_restored
 *   GPS lost                                   gps_lost
 * Nothing is spoken for my own stop or a phone in my own vehicle: those never reach the beacon
 * (pipeline isOwn + co-location). A phrase already spoken for a hazard is not repeated when the
 * level flickers (same hazard id), except "Brake" after BRAKE_AGAIN_MS.
 */
import { VOICE_CLIP, distanceClipId } from '../../lib/audio/voiceLibrary';
import type { Beacon } from './beaconState';

export interface VoiceCue {
  ids: string[];
  /** CRITICAL 3 > WARNING 2 > info 1 (higher interrupts lower). */
  priority: number;
}

/** "Brake" may be said again for the same hazard after this long (a new emergency, not a flicker). */
export const BRAKE_AGAIN_MS = 8_000;

interface Memory {
  /** hazardId -> phrases already spoken for it. */
  spoken: Map<string, Set<string>>;
  lastBrakeMs: number;
}

/** The planner keeps the previous beacon and what was said; one instance per journey. */
export class VoicePlanner {
  private prev: Beacon | null = null;
  private readonly mem: Memory = { spoken: new Map(), lastBrakeMs: -Infinity };

  constructor(private readonly countdownMarksM: readonly number[] = [500, 300, 150]) {}

  reset(): void {
    this.prev = null;
    this.mem.spoken.clear();
    this.mem.lastBrakeMs = -Infinity;
  }

  /** Cues for the transition to `next` (at most one request, possibly several clips). */
  next(
    next: Beacon,
    nowMs: number,
    marksM: readonly number[] = this.countdownMarksM,
  ): VoiceCue | null {
    const prev = this.prev;
    this.prev = next;
    const ids: string[] = [];
    let priority = 1;
    const once = (hazardId: string | null, phrase: string): boolean => {
      if (!hazardId) return true;
      let set = this.mem.spoken.get(hazardId);
      if (!set) this.mem.spoken.set(hazardId, (set = new Set()));
      if (set.has(phrase)) return false;
      set.add(phrase);
      return true;
    };

    // Link and GPS health: independent of the colour (a hazard can stay on screen while offline).
    const wasDown = prev?.cause === 'NO_LINK' || prev?.badge === 'NO_LINK';
    const isDown = next.cause === 'NO_LINK' || next.badge === 'NO_LINK';
    if (prev && isDown && !wasDown) ids.push(VOICE_CLIP.networkLost);
    else if (prev && wasDown && !isDown) ids.push(VOICE_CLIP.networkRestored);
    const wasLost = prev?.cause === 'GPS_LOST' || prev?.badge === 'GPS_LOST';
    const isLost = next.cause === 'GPS_LOST' || next.badge === 'GPS_LOST';
    if (isLost && !wasLost) ids.push(VOICE_CLIP.gpsLost);

    const prevHazard = prev?.cause === 'HAZARD' ? prev : null;
    if (next.cause === 'HAZARD') {
      if (next.level === 'CRITICAL') {
        const fresh = prevHazard?.level !== 'CRITICAL';
        if (
          fresh &&
          (once(next.hazardId, 'brake') || nowMs - this.mem.lastBrakeMs >= BRAKE_AGAIN_MS)
        ) {
          this.mem.lastBrakeMs = nowMs;
          ids.unshift(VOICE_CLIP.brake);
          priority = 3;
        }
      } else if (next.level === 'WARNING') {
        const entering =
          !prevHazard || (prevHazard.level !== 'WARNING' && prevHazard.level !== 'CRITICAL');
        if (entering && once(next.hazardId, 'warn')) {
          ids.push(VOICE_CLIP.warnStoppedAhead);
          priority = 2;
        }
        // Countdown: the smallest registry mark crossed since the previous frame (never a backlog).
        const before = prevHazard?.distanceM ?? null;
        const now = next.distanceM;
        if (before !== null && now !== null) {
          const crossed = marksM.filter((m) => before > m && now <= m);
          if (crossed.length > 0) {
            const mark = Math.min(...crossed);
            if (once(next.hazardId, `dist_${mark}`)) {
              ids.push(distanceClipId(mark));
              priority = 2;
            }
          }
        }
      } else if (next.tone === 'AMBER' && !prevHazard && once(next.hazardId, 'ahead')) {
        ids.push(VOICE_CLIP.stoppedAhead);
      }
    } else if (next.cause === 'FOLLOW' && next.tone === 'RED') {
      if (!(prev?.cause === 'FOLLOW' && prev.tone === 'RED')) {
        ids.push(VOICE_CLIP.slowDown);
        priority = 2;
      }
    } else if (prevHazard && next.tone === 'GREEN') {
      ids.push(VOICE_CLIP.roadClear);
    }
    return ids.length > 0 ? { ids, priority } : null;
  }
}
