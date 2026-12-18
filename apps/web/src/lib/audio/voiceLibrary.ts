/**
 * Voice clip library contract and the single source of truth for clip ids and texts. The backend
 * voice tool (tools/voice/build.ts, Amazon Polly hi-IN + en-IN) imports this module and generates
 * /voice/{lang}/{id}.mp3 for every id in VOICE_TEXT, listing them in /voice/{lang}/manifest.json:
 *   { "v": 1, "lang": "hi", "voice": "Kajal", "clips": [{ "id": "brake", "text": "…", "durationMs": 1200 }, …] }
 * Drive mode plays only ids listed in the manifest; anything missing is skipped silently.
 * Alerts never use the browser's speechSynthesis.
 */
import type { Lang } from '../i18n';

export const VOICE_CLIP = {
  warnStoppedAhead: 'warn_stopped_ahead',
  brake: 'brake',
  roadClear: 'road_clear',
  fogReported: 'fog_reported',
  levelAdvisory: 'level_advisory',
  stoppedAhead: 'stopped_ahead',
  hardBrakingAhead: 'hard_braking_ahead',
  slowTrafficAhead: 'slow_traffic_ahead',
  queueGrowing: 'queue_growing',
  slowDown: 'slow_down',
  fogDense: 'fog_dense',
  kavachActive: 'kavach_active',
  kavachPaused: 'kavach_paused',
  gpsLost: 'gps_lost',
  networkLost: 'network_lost',
  networkRestored: 'network_restored',
  demoMode: 'demo_mode',
  soundCheck: 'sound_check',
} as const;

/** Distance countdown clip id for a mark in metres, e.g. 500 -> "dist_500". */
export function distanceClipId(markM: number): string {
  return `dist_${Math.round(markM)}`;
}

/** Safe-speed announcements: the app rounds v_safe down to the nearest step (km/h). */
export const SAFE_SPEED_KMH = { from: 20, to: 100, step: 10 } as const;

/** Clip id for a safe speed in km/h, e.g. 60 -> "fog_safe_speed_60". */
export function safeSpeedClipId(kmh: number): string {
  return `fog_safe_speed_${Math.round(kmh)}`;
}

/** Text of every clip, per language (input for the Polly generation tool). */
export const VOICE_TEXT: Readonly<Record<string, Readonly<Record<Lang, string>>>> = buildVoiceText();

function buildVoiceText(): Record<string, Record<Lang, string>> {
  const t: Record<string, Record<Lang, string>> = {
    [VOICE_CLIP.warnStoppedAhead]: {
      en: 'Caution! Stopped vehicles ahead. Slow down.',
      hi: 'सावधान! आगे गाड़ियाँ रुकी हैं, गति कम करें।',
    },
    [VOICE_CLIP.brake]: { en: 'Brake! Brake now!', hi: 'ब्रेक लगाएँ! तुरंत ब्रेक!' },
    [VOICE_CLIP.roadClear]: { en: 'Road clear.', hi: 'रास्ता साफ़ है।' },
    [VOICE_CLIP.fogReported]: {
      en: 'Thank you. Dense fog noted.',
      hi: 'धन्यवाद। घना कोहरा दर्ज किया गया।',
    },
    [distanceClipId(1000)]: { en: 'One kilometre ahead.', hi: 'एक किलोमीटर आगे।' },
    [distanceClipId(500)]: { en: '500 metres.', hi: 'पाँच सौ मीटर।' },
    [distanceClipId(300)]: { en: '300 metres.', hi: 'तीन सौ मीटर।' },
    [distanceClipId(150)]: { en: '150 metres.', hi: 'डेढ़ सौ मीटर।' },
    [VOICE_CLIP.levelAdvisory]: {
      en: 'Caution. A hazard is reported ahead on this road.',
      hi: 'सावधान। आगे इस सड़क पर ख़तरे की सूचना है।',
    },
    [VOICE_CLIP.stoppedAhead]: { en: 'Stopped vehicles ahead.', hi: 'आगे गाड़ियाँ रुकी हैं।' },
    [VOICE_CLIP.hardBrakingAhead]: { en: 'Sudden braking ahead.', hi: 'आगे अचानक ब्रेक लगे हैं।' },
    [VOICE_CLIP.slowTrafficAhead]: { en: 'Slow traffic ahead.', hi: 'आगे ट्रैफ़िक धीमा है।' },
    [VOICE_CLIP.queueGrowing]: {
      en: 'The queue ahead is growing towards you.',
      hi: 'आगे की कतार आपकी ओर बढ़ रही है।',
    },
    [VOICE_CLIP.slowDown]: { en: 'Slow down.', hi: 'गति कम करें।' },
    [VOICE_CLIP.fogDense]: {
      en: 'Dense fog. Drive slowly and keep your distance.',
      hi: 'घना कोहरा है। धीरे चलें, आगे वाली गाड़ी से दूरी रखें।',
    },
    [VOICE_CLIP.kavachActive]: {
      en: 'Kohra Kavach is active. Drive safely.',
      hi: 'कोहरा कवच चालू है। सुरक्षित चलें।',
    },
    [VOICE_CLIP.kavachPaused]: {
      en: 'Kohra Kavach is paused. Keep the app open on screen.',
      hi: 'कोहरा कवच रुका हुआ है। ऐप को स्क्रीन पर खुला रखें।',
    },
    [VOICE_CLIP.gpsLost]: { en: 'GPS signal lost.', hi: 'जीपीएस सिग्नल नहीं मिल रहा।' },
    [VOICE_CLIP.networkLost]: {
      en: 'Network lost. Alerts may be delayed.',
      hi: 'नेटवर्क नहीं है। चेतावनी में देरी हो सकती है।',
    },
    [VOICE_CLIP.networkRestored]: { en: 'Network restored.', hi: 'नेटवर्क वापस आ गया।' },
    [VOICE_CLIP.demoMode]: {
      en: 'Demo mode is on. These alerts are simulated.',
      hi: 'डेमो मोड चालू है। ये चेतावनियाँ अभ्यास के लिए हैं।',
    },
    [VOICE_CLIP.soundCheck]: {
      en: 'Sound check. Alerts will sound like this.',
      hi: 'ध्वनि जाँच। चेतावनी ऐसे सुनाई देगी।',
    },
  };
  for (let v = SAFE_SPEED_KMH.from; v <= SAFE_SPEED_KMH.to; v += SAFE_SPEED_KMH.step) {
    t[safeSpeedClipId(v)] = {
      en: `Dense fog. Safe speed ${v} kilometres per hour.`,
      hi: `घना कोहरा। सुरक्षित गति ${v} किलोमीटर प्रति घंटा।`,
    };
  }
  return t;
}
