import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioQueue, type VoiceStatus } from '../../lib/audio/AudioQueue';
import { beep } from '../../lib/audio/beep';
import { VOICE_CLIP, distanceClipId } from '../../lib/audio/voiceLibrary';
import { bus } from '../../lib/events/bus';
import { useLangStore } from '../../lib/i18n';

/** Clips an alarm may need: fetched and decoded at unlock so the first warning never waits. */
export const ALARM_CLIPS: readonly string[] = [
  VOICE_CLIP.brake,
  VOICE_CLIP.warnStoppedAhead,
  VOICE_CLIP.stoppedAhead,
  VOICE_CLIP.slowDown,
  VOICE_CLIP.roadClear,
  VOICE_CLIP.networkLost,
  VOICE_CLIP.networkRestored,
  VOICE_CLIP.gpsLost,
  VOICE_CLIP.kavachPaused,
  VOICE_CLIP.soundCheck,
  distanceClipId(500),
  distanceClipId(300),
  distanceClipId(150),
];

/** Two short beeps: what an urgent cue sounds like when its clip cannot be played. */
export function alarmBeep(): void {
  beep(160, 1400);
  window.setTimeout(() => beep(160, 1400), 260);
}

/**
 * Voice for Drive mode: plays the pre-generated clips (never the browser's speech synthesis) and
 * records every cue on the event bus. WHAT to say is decided by VoicePlanner (voicePlan.ts) from
 * the beacon; this hook only plays. An urgent clip (priority >= 2) that is missing or failed to
 * load is replaced by a beep, so an alarm is never silent. `unlock` must be called from a tap.
 */
export function useVoice() {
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

  // Language switched after unlock: load that language's clips now, not at the first alarm.
  useEffect(() => {
    const q = queueRef.current;
    if (!q || q.status === 'locked') return;
    void q.prepare(lang).then((ok) => (ok ? q.preload(lang, ALARM_CLIPS) : 0));
  }, [lang]);

  const play = useCallback(
    (ids: string[], priority: number, onPlayed?: (played: boolean) => void) => {
      const l = langRef.current;
      let beeped = false;
      queue().play({
        ids,
        lang: l,
        priority,
        onResult: (id, played) => {
          bus.emit({ type: 'cue', tMs: Date.now(), cueId: id, lang: l, played });
          onPlayed?.(played);
        },
        onUnavailable: () => {
          if (priority < 2 || beeped) return;
          beeped = true;
          alarmBeep();
        },
      });
    },
    [],
  );

  const stop = useCallback(() => queueRef.current?.stop(), []);

  const unlock = useCallback(() => {
    const l = langRef.current;
    const q = queue();
    void q.unlock(l).then(() => q.preload(l, ALARM_CLIPS));
  }, []);

  return { status, unlock, play, stop };
}
