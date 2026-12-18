/**
 * Which voice clips to play when the alert state changes (pure, unit-tested).
 * ADVISORY is silent (banner only); WARNING speaks once and counts down at the registry's
 * countdown marks; CRITICAL interrupts everything with "BRAKE" (repeated by the Drive hook while
 * the vehicle is still moving); returning to NONE after a warning says "road clear".
 */
import type { AlertLevel } from '@kk/core/protocol';
import { VOICE_CLIP, distanceClipId } from './voiceLibrary';

const RANK: Record<AlertLevel, number> = { NONE: 0, ADVISORY: 1, WARNING: 2, CRITICAL: 3 };

export interface CueInput {
  level: AlertLevel;
  /** Distance to the queue tail (m), null without a hazard ahead. */
  gapM: number | null;
}

export interface Cue {
  ids: string[];
  /** Playback priority: CRITICAL 3 > WARNING 2 > info 1. */
  priority: number;
}

export function cuesForTransition(
  prev: CueInput | null,
  next: CueInput,
  countdownMarksM: readonly number[],
): Cue | null {
  const before = prev?.level ?? 'NONE';
  if (next.level === 'CRITICAL') {
    return before === 'CRITICAL' ? null : { ids: [VOICE_CLIP.brake], priority: RANK.CRITICAL };
  }
  if (next.level === 'NONE') {
    return RANK[before] >= RANK.WARNING ? { ids: [VOICE_CLIP.roadClear], priority: 1 } : null;
  }
  if (next.level !== 'WARNING') return null;

  const ids: string[] = [];
  if (RANK[before] < RANK.WARNING) ids.push(VOICE_CLIP.warnStoppedAhead);
  // Countdown: speak the smallest mark crossed since the previous frame (never a backlog).
  if (prev?.gapM != null && next.gapM != null) {
    const crossed = countdownMarksM.filter((m) => prev.gapM! > m && next.gapM! <= m);
    if (crossed.length > 0) ids.push(distanceClipId(Math.min(...crossed)));
  }
  return ids.length > 0 ? { ids, priority: RANK.WARNING } : null;
}

export const levelRank = (level: AlertLevel): number => RANK[level];
