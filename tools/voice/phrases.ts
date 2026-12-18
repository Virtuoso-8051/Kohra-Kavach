/**
 * Voice library catalogue (Hindi + English). Countdown distances come from the core alert
 * parameter registry, so the spoken numbers always match the alert logic.
 */
import { ALERT_PARAMS } from '@kk/core/alert';

export interface Phrase { id: string; hi: string; en: string }

/** Safe-speed announcements: the app rounds v_safe down to the nearest step (km/h). */
export const SAFE_SPEED_KMH = { from: 20, to: 100, step: 10 } as const;

export const COUNTDOWN_M = [ALERT_PARAMS.countdownFirstM.value, ALERT_PARAMS.countdownSecondM.value, ALERT_PARAMS.countdownThirdM.value];

export function buildPhrases(): Phrase[] {
  const p = (id: string, hi: string, en: string): Phrase => ({ id, hi, en });
  const list: Phrase[] = [
    p('level-advisory', 'सावधान। आगे इस सड़क पर ख़तरे की सूचना है।', 'Caution. A hazard is reported ahead on this road.'),
    p('level-warning', 'सावधान! आगे गाड़ियाँ रुकी हैं, गति कम करें।', 'Warning! Vehicles stopped ahead. Slow down now.'),
    p('level-critical', 'ब्रेक लगाइए! ब्रेक लगाइए! आगे गाड़ियाँ रुकी हैं।', 'Brake now! Brake now! Stopped vehicles ahead.'),
    p('all-clear', 'आगे रास्ता साफ़ है।', 'The road ahead is clear.'),
    p('stopped-ahead', 'आगे गाड़ियाँ रुकी हैं।', 'Stopped vehicles ahead.'),
    p('hard-braking-ahead', 'आगे अचानक ब्रेक लगे हैं।', 'Sudden braking ahead.'),
    p('slow-traffic-ahead', 'आगे ट्रैफ़िक धीमा है।', 'Slow traffic ahead.'),
    p('queue-growing', 'आगे की कतार आपकी ओर बढ़ रही है।', 'The queue ahead is growing towards you.'),
    p('brake-now', 'ब्रेक लगाइए!', 'Brake now!'),
    p('slow-down', 'गति कम करें।', 'Slow down.'),
    p('fog-dense', 'घना कोहरा है। धीरे चलें, आगे वाली गाड़ी से दूरी रखें।', 'Dense fog. Drive slowly and keep your distance.'),
    p('kavach-active', 'कोहरा कवच चालू है। सुरक्षित चलें।', 'Kohra Kavach is active. Drive safely.'),
    p('kavach-paused', 'कोहरा कवच रुका हुआ है। ऐप को स्क्रीन पर खुला रखें।', 'Kohra Kavach is paused. Keep the app open on screen.'),
    p('gps-lost', 'जीपीएस सिग्नल नहीं मिल रहा।', 'GPS signal lost.'),
    p('network-lost', 'नेटवर्क नहीं है। चेतावनी में देरी हो सकती है।', 'Network lost. Alerts may be delayed.'),
    p('network-restored', 'नेटवर्क वापस आ गया।', 'Network restored.'),
    p('demo-mode', 'डेमो मोड चालू है। ये चेतावनियाँ अभ्यास के लिए हैं।', 'Demo mode is on. These alerts are simulated.'),
    p('fog-report-sent', 'कोहरे की सूचना भेज दी गई। धन्यवाद।', 'Fog report sent. Thank you.'),
    p('sound-check', 'ध्वनि जाँच। चेतावनी ऐसे सुनाई देगी।', 'Sound check. Alerts will sound like this.'),
  ];
  for (const d of COUNTDOWN_M) {
    list.push(p(`countdown-${d}`, `${d} मीटर।`, `${d} metres.`));
    list.push(p(`warning-${d}`, `सावधान! ${d} मीटर आगे गाड़ियाँ रुकी हैं, गति कम करें।`, `Warning! Stopped vehicles ${d} metres ahead. Slow down.`));
  }
  for (let v = SAFE_SPEED_KMH.from; v <= SAFE_SPEED_KMH.to; v += SAFE_SPEED_KMH.step) {
    list.push(p(`fog-safe-speed-${v}`, `घना कोहरा। सुरक्षित गति ${v} किलोमीटर प्रति घंटा।`, `Dense fog. Safe speed ${v} kilometres per hour.`));
  }
  const ids = new Set(list.map((x) => x.id));
  if (ids.size !== list.length) throw new Error('duplicate phrase id');
  return list;
}
