import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioQueue, type VoiceStatus } from '../../lib/audio/AudioQueue';
import { cuesForTransition, levelRank, type CueInput } from '../../lib/audio/voiceCues';
import { VOICE_CLIP } from '../../lib/audio/voiceLibrary';
import { bus } from '../../lib/events/bus';
import { useLangStore } from '../../lib/i18n';

/** CRITICAL repeats "Brake!" this often while the vehicle is still moving. */
const BRAKE_REPEAT_MS = 2800;
const MOVING_MPS = 1;

/**
 * Voice alerts for Drive mode: plays the pre-generated clips for the cues of each state change
 * (never the browser's speech synthesis), repeats BRAKE while critical, and records every cue on
 * the event bus. `unlock` must be called from the Start tap.
 */
export function useVoice(active: boolean) {
  const queueRef = useRef<AudioQueue | null>(null);
  const [status, setStatus] = useState<VoiceStatus>('locked');
  const lang = useLangStore((s) => s.lang);
  const langRef = useRef(lang);
  langRef.current = lang;

  const queue = (): AudioQueue => {
    queueRef.current ??= new AudioQueue();
    return queueRef.current;
  };

  useEffect(() => {
    const q = queue();
    setStatus(q.status);
    const off = q.onStatus(setStatus);
    return () => {
      off();
      q.dispose();
      queueRef.current = null;
    };
  }, []);

  const play = useCallback((ids: string[], priority: number) => {
    const l = langRef.current;
    queue().play({
      ids,
      lang: l,
      priority,
      onResult: (id, played) =>
        bus.emit({ type: 'cue', tMs: Date.now(), cueId: id, lang: l, played }),
    });
  }, []);

  useEffect(() => {
    if (!active) return;
    let prev: CueInput | null = null;
    let lastBrakeAt = 0;
    const off = bus.on('frame', (e) => {
      const a = e.frame.alert;
      const next: CueInput = { level: a.level, gapM: a.gapM };
      const cue = cuesForTransition(prev, next, a.params.countdownMarksM);
      if (cue) {
        play(cue.ids, cue.priority);
        if (cue.ids.includes(VOICE_CLIP.brake)) lastBrakeAt = performance.now();
      } else if (
        levelRank(a.level) === 3 &&
        a.speedMps >= MOVING_MPS &&
        performance.now() - lastBrakeAt >= BRAKE_REPEAT_MS
      ) {
        play([VOICE_CLIP.brake], 3);
        lastBrakeAt = performance.now();
      }
      prev = next;
    });
    return () => {
      off();
      queue().stop();
    };
  }, [active, play]);

  const unlock = useCallback(() => {
    void queue().unlock(langRef.current);
  }, []);

  return { status, unlock, play };
}
