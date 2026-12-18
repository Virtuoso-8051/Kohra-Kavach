/**
 * Driver-facing text in Hindi and English (design brief section 7). Landing and Control Room are
 * English with Hindi accents; everything a driver reads or hears in Drive mode is bilingual.
 */
import { create } from 'zustand';

export type Lang = 'en' | 'hi';

const STRINGS = {
  'drive.title': { en: 'Drive', hi: 'ड्राइव' },
  'drive.exit': { en: 'Leave Drive mode', hi: 'ड्राइव मोड से बाहर' },
  'drive.start': { en: 'Start demo drive', hi: 'डेमो ड्राइव शुरू करें' },
  'drive.stop': { en: 'Stop', hi: 'रोकें' },
  'drive.again': { en: 'Run the demo again', hi: 'डेमो फिर से चलाएँ' },
  'drive.denseFog': { en: 'Dense fog here', hi: 'यहाँ घना कोहरा' },
  'drive.fogReported': {
    en: 'Dense fog noted at km {km} (demo: not sent)',
    hi: 'किमी {km} पर घना कोहरा दर्ज (डेमो: भेजा नहीं गया)',
  },
  'drive.idle.title': { en: 'Ready for the fog', hi: 'कोहरे के लिए तैयार' },
  'drive.idle.body': {
    en: 'Scripted demo on the Yamuna Expressway (no real sensors).',
    hi: 'यमुना एक्सप्रेसवे पर तय डेमो (असली सेंसर नहीं)।',
  },
  'drive.idle.live': {
    en: 'Live mode: real GPS and motion. Tap Check phone and start. Recording starts automatically.',
    hi: 'लाइव मोड: असली GPS और मोशन। फ़ोन जाँचें और शुरू करें दबाएँ। रिकॉर्डिंग अपने आप शुरू होगी।',
  },
  'drive.idle.liveMeta': {
    en: 'Role: {role} · Corridor: {corridor}',
    hi: 'भूमिका: {role} · कॉरिडोर: {corridor}',
  },
  'drive.role.LEAD': { en: 'Lead', hi: 'आगे वाला' },
  'drive.role.FOLLOWER': { en: 'Follower', hi: 'पीछे वाला' },
  'drive.corridor.auto': { en: 'nearest to you', hi: 'आपके सबसे पास' },
  'drive.none.title': { en: 'No stopped traffic ahead', hi: 'आगे कोई रुका ट्रैफ़िक नहीं' },
  'drive.none.body': {
    en: 'Listening {km} km ahead on your carriageway',
    hi: 'आपकी सड़क पर आगे {km} किमी तक निगरानी',
  },
  'drive.advisory.title': { en: 'Stopped traffic ahead', hi: 'आगे गाड़ियाँ रुकी हैं' },
  'drive.warning.title': { en: 'Slow down: stopped traffic', hi: 'गति कम करें: आगे गाड़ियाँ रुकी हैं' },
  'drive.critical.title': { en: 'Brake now', hi: 'तुरंत ब्रेक लगाएँ' },
  'drive.ahead': { en: 'ahead', hi: 'आगे' },
  'drive.vehicles': { en: '{n} vehicles stopped', hi: '{n} गाड़ियाँ रुकी हैं' },
  'drive.queueMoving': {
    en: 'Queue moving towards you at {kmh} km/h',
    hi: 'कतार {kmh} किमी/घंटा से आपकी ओर बढ़ रही है',
  },
  'drive.queueStill': { en: 'The queue is not moving', hi: 'कतार रुकी हुई है' },
  'drive.reachIn': { en: 'You reach it in {s} s', hi: '{s} सेकंड में आप वहाँ पहुँचेंगे' },
  'drive.reachShort': { en: 'Reach it in {s} s', hi: '{s} सेकंड में पहुँचेंगे' },
  'drive.clearing': { en: 'Queue is clearing', hi: 'कतार हट रही है' },
  'drive.why': { en: 'Why this alert?', hi: 'यह चेतावनी क्यों?' },
  'drive.safe': { en: 'Safe', hi: 'सुरक्षित' },
  'drive.safeSpeed': { en: 'Safe speed', hi: 'सुरक्षित गति' },
  'drive.kmh': { en: 'km/h', hi: 'किमी/घंटा' },
  'drive.m': { en: 'm', hi: 'मी' },
  'drive.km': { en: 'km', hi: 'किमी' },
  'drive.visibility': { en: 'Visibility {m} m', hi: 'दृश्यता {m} मीटर' },
  'drive.overSafe': { en: '{n} km/h over the safe speed', hi: 'सुरक्षित गति से {n} किमी/घंटा ज़्यादा' },
  'drive.underSafe': { en: 'Within the safe speed', hi: 'सुरक्षित गति में' },
  'drive.finished.title': { en: 'Demo complete', hi: 'डेमो पूरा हुआ' },
  'drive.finished.body': {
    en: 'You stopped {gap} m before the queue. In {vis} m fog you would have seen it only at {vis} m, too late to stop from {kmh} km/h.',
    hi: 'आप कतार से {gap} मीटर पहले रुक गए। {vis} मीटर के कोहरे में वह सिर्फ़ {vis} मीटर पर दिखती, {kmh} किमी/घंटा से रुकने के लिए बहुत देर।',
  },
  'drive.timelapse': { en: 'Time-lapse ×{n}', hi: 'टाइम-लैप्स ×{n}' },
  'drive.wake.held': { en: 'Screen stays on', hi: 'स्क्रीन चालू रहेगी' },
  'drive.voice.ready': { en: 'Voice alerts on', hi: 'आवाज़ चालू' },
  'drive.voice.missing': { en: 'Voice pack not installed yet', hi: 'वॉइस पैक अभी उपलब्ध नहीं' },
  'drive.voice.locked': { en: 'Voice starts with the drive', hi: 'ड्राइव शुरू होने पर आवाज़' },
  'drive.path.fast': { en: 'Direct from the vehicle (fast path)', hi: 'सीधे वाहन से (तेज़ रास्ता)' },
  'drive.path.confirm': { en: 'Confirmed by AWS fusion', hi: 'AWS द्वारा पुष्ट' },
  'drive.safeUnknown': { en: 'No fog data for this road yet', hi: 'इस सड़क का कोहरा डेटा अभी नहीं' },
  'drive.source.demo': { en: 'Demo', hi: 'डेमो' },
  'drive.source.live': { en: 'Live', hi: 'लाइव' },
  'drive.source.label': { en: 'Data source', hi: 'डेटा स्रोत' },
  'drive.startLive': { en: 'Start live drive', hi: 'लाइव ड्राइव शुरू करें' },
  'drive.prepareLive': { en: 'Check phone and start', hi: 'फ़ोन जाँचें और शुरू करें' },
  'drive.sync': { en: 'Sync', hi: 'सिंक' },
  'drive.recordings': { en: 'Recordings', hi: 'रिकॉर्डिंग' },
  'drive.syncHelp': {
    en: 'Clapperboard: flashes the screen and beeps while logging the exact time. Film it at the start of each take so the video can be lined up with the recorded drive.',
    hi: 'क्लैपरबोर्ड: स्क्रीन चमकती है और बीप होती है, सटीक समय दर्ज होता है। हर टेक की शुरुआत में इसे फ़िल्म करें ताकि वीडियो रिकॉर्डिंग से मिलाया जा सके।',
  },
  'drive.demoThresholds': { en: 'Demo thresholds', hi: 'डेमो सीमाएँ' },
  'drive.walkingTest': { en: 'Walking test', hi: 'पैदल परीक्षण' },
  'drive.stopDetected': {
    en: 'Stop detected: vehicles behind are warned',
    hi: 'रुकना पहचाना गया: पीछे के वाहनों को चेतावनी भेजी',
  },
  'drive.stopDetectedOff': {
    en: 'Stop detected, but not on the road map: not sent',
    hi: 'रुकना पहचाना गया, पर सड़क नक्शे से बाहर: नहीं भेजा',
  },
  'drive.searchingRoad': { en: 'Finding your road…', hi: 'आपकी सड़क खोज रहे हैं…' },
  'drive.offRoad': { en: 'Not on {road}', hi: '{road} पर नहीं' },
  'chip.rec': { en: 'REC', hi: 'REC' },
  'chip.live': { en: 'Live', hi: 'लाइव' },
  'chip.gps': { en: 'GPS', hi: 'GPS' },
  'chip.motion': { en: 'Motion', hi: 'मोशन' },
  'chip.network': { en: 'Network', hi: 'नेटवर्क' },
  'chip.fog': { en: 'Fog', hi: 'कोहरा' },
  'chip.demo': { en: 'Demo', hi: 'डेमो' },
  'chip.online': { en: 'Online', hi: 'ऑनलाइन' },
  'chip.offline': { en: 'Offline', hi: 'ऑफ़लाइन' },
  'chip.simulated': { en: 'Simulated', hi: 'सिम्युलेटेड' },
  'fog.CLEAR': { en: 'Clear', hi: 'साफ़' },
  'fog.SHALLOW': { en: 'Light fog', hi: 'हल्का कोहरा' },
  'fog.MODERATE': { en: 'Moderate fog', hi: 'मध्यम कोहरा' },
  'fog.DENSE': { en: 'Dense fog', hi: 'घना कोहरा' },
  'fog.VERY_DENSE': { en: 'Very dense fog', hi: 'बहुत घना कोहरा' },
  'level.NONE': { en: 'Clear', hi: 'साफ़' },
  'level.ADVISORY': { en: 'Advisory', hi: 'सूचना' },
  'level.WARNING': { en: 'Warning', hi: 'चेतावनी' },
  'level.CRITICAL': { en: 'Critical', hi: 'ख़तरा' },
  'palette.auto': { en: 'Auto', hi: 'ऑटो' },
  'palette.day': { en: 'Day', hi: 'दिन' },
  'palette.night': { en: 'Night', hi: 'रात' },
  'palette.label': {
    en: 'Display: {mode}. Tap to change.',
    hi: 'डिस्प्ले: {mode}। बदलने के लिए टैप करें।',
  },
  'announce.ADVISORY': {
    en: 'Advisory: stopped traffic {d} ahead',
    hi: 'सूचना: {d} आगे गाड़ियाँ रुकी हैं',
  },
  'announce.WARNING': {
    en: 'Warning: slow down, stopped traffic {d} ahead',
    hi: 'चेतावनी: गति कम करें, {d} आगे गाड़ियाँ रुकी हैं',
  },
  'announce.CRITICAL': {
    en: 'Brake now: stopped traffic {d} ahead',
    hi: 'तुरंत ब्रेक लगाएँ: {d} आगे गाड़ियाँ रुकी हैं',
  },
  'announce.NONE': { en: 'Road clear', hi: 'रास्ता साफ़ है' },
  'why.title': { en: 'Why this alert?', hi: 'यह चेतावनी क्यों?' },
  'why.inputs': { en: 'What the phone knows', hi: 'फ़ोन क्या जानता है' },
  'why.maths': { en: 'The physics', hi: 'भौतिकी' },
  'why.rules': { en: 'Alert rules', hi: 'चेतावनी के नियम' },
  'why.params': { en: 'Parameters and sources', hi: 'मान और स्रोत' },
  'why.close': { en: 'Close', hi: 'बंद करें' },
} as const satisfies Record<string, Record<Lang, string>>;

export type MsgId = keyof typeof STRINGS;

export function t(lang: Lang, id: MsgId, vars?: Readonly<Record<string, string | number>>): string {
  const template: string = STRINGS[id][lang];
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = vars[key];
    return value === undefined ? match : String(value);
  });
}

const LANG_KEY = 'kk.lang';

function initialLang(): Lang {
  try {
    const stored = localStorage.getItem(LANG_KEY);
    if (stored === 'en' || stored === 'hi') return stored;
  } catch {
    /* storage unavailable */
  }
  return typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('hi')
    ? 'hi'
    : 'en';
}

interface LangStore {
  lang: Lang;
  setLang: (lang: Lang) => void;
}

export const useLangStore = create<LangStore>((set) => ({
  lang: initialLang(),
  setLang: (lang) => {
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      /* storage unavailable: keep in memory */
    }
    set({ lang });
  },
}));
