/** Drive-map text (v3, map-first Drive) in English and Hindi; kept beside the feature. */
import type { Lang } from '../../lib/i18n';

const S = {
  ahead: { en: 'Vehicle ahead', hi: 'आगे वाहन' },
  behind: { en: 'Vehicle behind', hi: 'पीछे वाहन' },
  stopped: { en: 'Stopped', hi: 'रुका हुआ' },
  queueTail: { en: 'Stopped traffic', hi: 'रुका ट्रैफ़िक' },
  recentre: { en: 'Re-centre', hi: 'फिर से केंद्र' },
  satellite: { en: 'Satellite view', hi: 'सैटेलाइट दृश्य' },
  mapView: { en: 'Map view', hi: 'नक्शा दृश्य' },
  speed: { en: 'Speed', hi: 'गति' },
  safe: { en: 'Safe', hi: 'सुरक्षित' },
  nearby: { en: '{n} nearby', hi: '{n} पास में' },
  nearbyLong: { en: '{n} Kohra Kavach vehicles nearby', hi: '{n} कोहरा कवच वाहन पास में' },
  language: { en: 'हिंदी में बदलें', hi: 'Switch to English' },
  spoken: { en: 'Spoken alert', hi: 'बोली गई चेतावनी' },
  mapLabel: {
    en: 'Live map: your vehicle, other Kohra Kavach vehicles and stopped traffic ahead',
    hi: 'लाइव नक्शा: आपका वाहन, दूसरे कोहरा कवच वाहन और आगे रुका ट्रैफ़िक',
  },
  noWebgl: {
    en: 'Map unavailable on this device (WebGL). Alerts work without it.',
    hi: 'इस डिवाइस पर नक्शा उपलब्ध नहीं (WebGL)। चेतावनी फिर भी काम करती है।',
  },
} as const;

export type DriveMsg = keyof typeof S;

export function ds(lang: Lang, id: DriveMsg, vars: Record<string, string | number> = {}): string {
  return S[id][lang].replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}
