/**
 * "Check before you drive": a five-second self-test in plain language (pure: inputs in, rows out).
 * Every row is green (ok), amber (warn: works, with a risk), red (bad: no warnings possible),
 * grey (pending, still measuring) or blue (info: cannot be measured by a web page, a reminder).
 */
import type { Lang } from '../lib/i18n';

export const DRIVE_CHECK = {
  /** The whole check takes this long; anything still pending then is reported as failed. */
  durationMs: 5_000,
  /** GPS accuracy that maps a vehicle to its lane-level road position reliably. */
  gpsGoodM: 15,
  /** Above this the road (or its direction) can be wrong. */
  gpsUsableM: 30,
  /** Warning round trip through AWS IoT: above this, warnings arrive late. */
  rttMaxMs: 800,
  /** Battery level below which the phone may switch to battery saver by itself. */
  batteryLowLevel: 0.2,
} as const;

export type CheckTone = 'ok' | 'warn' | 'bad' | 'pending' | 'info';

export interface DriveCheckRow {
  id: 'gps' | 'motion' | 'internet' | 'server' | 'voice' | 'road' | 'battery';
  state: CheckTone;
  title: string;
  detail: string;
}

export interface DriveCheckInput {
  /** The five seconds are over: pending becomes a verdict. */
  done: boolean;
  secure: boolean;
  gps: { supported: boolean; hasFix: boolean; accuracyM: number | null; errorCode: number | null };
  motion: { supported: boolean; events: number; error: string | null };
  /** Network Information API type ('wifi', 'cellular', 'none', ...), null when the browser hides it. */
  connectionType: string | null;
  online: boolean;
  link: {
    transport: 'mqtt' | 'loopback';
    connected: boolean;
    /** Measured round trip (ms), null while not measured. */
    rttMs: number | null;
    /** The round-trip test ran and got no answer. */
    lost: boolean;
  };
  /** null: not played yet; true: the test phrase played; false: it could not be played. */
  voicePlayed: boolean | null;
  road: { checked: boolean; name: string | null };
  battery: { level: number; charging: boolean } | null | 'unsupported';
}

const T = {
  gps: { en: 'Location (GPS)', hi: 'लोकेशन (GPS)' },
  gpsOk: { en: 'Found · accurate to {m} m', hi: 'मिल गई · {m} मी तक सटीक' },
  gpsRough: {
    en: 'Found, but rough (±{m} m). Put the phone near the windscreen with a view of the sky.',
    hi: 'मिली, पर अनुमानित (±{m} मी)। फ़ोन को विंडस्क्रीन के पास, आसमान की ओर रखें।',
  },
  gpsBad: {
    en: 'Too rough (±{m} m) to know your road. Go outside, away from buildings.',
    hi: 'बहुत अनुमानित (±{m} मी), सड़क पता नहीं चलेगी। इमारतों से दूर, खुले में जाएँ।',
  },
  gpsDenied: {
    en: 'Location is blocked for this site. Allow location in the browser settings.',
    hi: 'इस साइट के लिए लोकेशन बंद है। ब्राउज़र सेटिंग में अनुमति दें।',
  },
  gpsOff: {
    en: 'No location. Turn on Location on the phone.',
    hi: 'लोकेशन नहीं मिली। फ़ोन में Location चालू करें।',
  },
  gpsInsecure: {
    en: 'Open Kohra Kavach on its https:// address: location works only there.',
    hi: 'कोहरा कवच को https:// पते पर खोलें: लोकेशन वहीं चलती है।',
  },
  gpsWait: { en: 'Looking for your location…', hi: 'आपकी लोकेशन खोज रहे हैं…' },
  motion: { en: 'Motion sensor', hi: 'मोशन सेंसर' },
  motionOk: { en: 'Working: sudden stops are felt at once', hi: 'चालू: अचानक रुकना तुरंत पता चलता है' },
  motionNo: {
    en: 'Not available. Stops are still detected from GPS, a little later.',
    hi: 'उपलब्ध नहीं। रुकना फिर भी GPS से पता चलता है, थोड़ा देर से।',
  },
  motionWait: { en: 'Checking…', hi: 'जाँच रहे हैं…' },
  internet: { en: 'Internet', hi: 'इंटरनेट' },
  netCell: { en: 'Mobile data', hi: 'मोबाइल डेटा' },
  netWifi: {
    en: 'Wi-Fi. A hotspot in another vehicle drops when that vehicle drives away. Use this phone’s own mobile data.',
    hi: 'वाई-फ़ाई। दूसरे वाहन का हॉटस्पॉट उसके दूर जाते ही कट जाता है। इसी फ़ोन का मोबाइल डेटा इस्तेमाल करें।',
  },
  netNone: { en: 'No internet. Turn on mobile data.', hi: 'इंटरनेट नहीं। मोबाइल डेटा चालू करें।' },
  netUnknown: {
    en: 'Connected. Make sure it is this phone’s own mobile data, not a hotspot.',
    hi: 'जुड़ा है। ध्यान दें कि यह इसी फ़ोन का मोबाइल डेटा हो, हॉटस्पॉट नहीं।',
  },
  server: { en: 'Warning service', hi: 'चेतावनी सेवा' },
  srvOk: { en: 'Connected · answer in {ms} ms', hi: 'जुड़ा · {ms} मि.से. में जवाब' },
  srvSlow: {
    en: 'Slow ({ms} ms). Warnings may arrive late.',
    hi: 'धीमा ({ms} मि.से.)। चेतावनी देर से आ सकती है।',
  },
  srvBad: {
    en: 'Not connected. Warnings cannot reach you.',
    hi: 'जुड़ा नहीं। चेतावनी आप तक नहीं पहुँचेगी।',
  },
  srvNoEcho: {
    en: 'Connected, but no answer to the test. Warnings may not arrive.',
    hi: 'जुड़ा, पर जाँच का जवाब नहीं। चेतावनी शायद न पहुँचे।',
  },
  srvWait: { en: 'Connecting…', hi: 'जुड़ रहे हैं…' },
  srvTest: { en: 'Test link (no network)', hi: 'टेस्ट लिंक (नेटवर्क नहीं)' },
  voice: { en: 'Voice', hi: 'आवाज़' },
  voiceOk: {
    en: 'You should have heard “Sound check”. Turn the volume up.',
    hi: 'आपको “ध्वनि जाँच” सुनाई देनी चाहिए थी। आवाज़ तेज़ करें।',
  },
  voiceBad: {
    en: 'Voice could not play. Warnings will beep. Check the volume and silent mode.',
    hi: 'आवाज़ नहीं चली। चेतावनी बीप से होगी। आवाज़ और साइलेंट मोड जाँचें।',
  },
  voiceWait: { en: 'Playing a test phrase…', hi: 'जाँच वाक्य चला रहे हैं…' },
  road: { en: 'Road', hi: 'सड़क' },
  roadOk: { en: 'On {name}', hi: '{name} पर' },
  roadNo: {
    en: 'Not on a Kohra Kavach road yet. Warnings start when you reach one.',
    hi: 'अभी कोहरा कवच सड़क पर नहीं। सड़क पर पहुँचते ही चेतावनियाँ शुरू होंगी।',
  },
  roadWait: { en: 'Checking…', hi: 'जाँच रहे हैं…' },
  battery: { en: 'Battery saver', hi: 'बैटरी सेवर' },
  battInfo: {
    en: 'Turn battery saver OFF and keep the screen on: it can stop GPS.{lvl}',
    hi: 'बैटरी सेवर बंद रखें और स्क्रीन चालू रखें: यह GPS रोक सकता है।{lvl}',
  },
  battLow: {
    en: 'Battery {p}%. Plug in the charger: the phone may turn battery saver on by itself.',
    hi: 'बैटरी {p}%। चार्जर लगाएँ: फ़ोन ख़ुद बैटरी सेवर चालू कर सकता है।',
  },
  battLevel: { en: ' Battery {p}%{c}.', hi: ' बैटरी {p}%{c}।' },
  charging: { en: ', charging', hi: ', चार्ज हो रही' },
} as const;

type Key = keyof typeof T;
export function checkText(lang: Lang, k: Key, vars: Record<string, string | number> = {}): string {
  return T[k][lang].replace(/\{(\w+)\}/g, (_, v: string) => String(vars[v] ?? ''));
}

export function evaluateDriveCheck(i: DriveCheckInput, lang: Lang): DriveCheckRow[] {
  const L = DRIVE_CHECK;
  const tx = (k: Key, v: Record<string, string | number> = {}) => checkText(lang, k, v);
  const rows: DriveCheckRow[] = [];

  // 1. GPS
  {
    const g = i.gps;
    let state: CheckTone;
    let detail: string;
    if (!i.secure) [state, detail] = ['bad', tx('gpsInsecure')];
    else if (!g.supported) [state, detail] = ['bad', tx('gpsOff')];
    else if (g.errorCode === 1) [state, detail] = ['bad', tx('gpsDenied')];
    else if (g.hasFix && g.accuracyM !== null) {
      const m = Math.round(g.accuracyM);
      if (g.accuracyM <= L.gpsGoodM) [state, detail] = ['ok', tx('gpsOk', { m })];
      else if (g.accuracyM <= L.gpsUsableM) [state, detail] = ['warn', tx('gpsRough', { m })];
      else [state, detail] = ['bad', tx('gpsBad', { m })];
    } else if (!i.done) [state, detail] = ['pending', tx('gpsWait')];
    else [state, detail] = ['bad', tx('gpsOff')];
    rows.push({ id: 'gps', state, title: tx('gps'), detail });
  }

  // 2. Motion sensor
  {
    const m = i.motion;
    const state: CheckTone =
      m.supported && !m.error && m.events > 0
        ? 'ok'
        : !i.done && m.supported && !m.error
          ? 'pending'
          : 'warn';
    rows.push({
      id: 'motion',
      state,
      title: tx('motion'),
      detail:
        state === 'ok' ? tx('motionOk') : state === 'pending' ? tx('motionWait') : tx('motionNo'),
    });
  }

  // 3. Internet: mobile data, never a hotspot in another vehicle (19 Dec road test).
  {
    const ct = i.connectionType;
    const [state, detail]: [CheckTone, string] =
      !i.online || ct === 'none'
        ? ['bad', tx('netNone')]
        : ct === 'wifi'
          ? ['warn', tx('netWifi')]
          : ct === 'cellular'
            ? ['ok', tx('netCell')]
            : ['info', tx('netUnknown')];
    rows.push({ id: 'internet', state, title: tx('internet'), detail });
  }

  // 4. Warning service: MQTT round trip through AWS IoT Core.
  {
    const l = i.link;
    let state: CheckTone;
    let detail: string;
    if (l.transport === 'loopback') [state, detail] = ['info', tx('srvTest')];
    else if (l.rttMs !== null) {
      const ms = Math.round(l.rttMs);
      [state, detail] =
        ms <= L.rttMaxMs ? ['ok', tx('srvOk', { ms })] : ['warn', tx('srvSlow', { ms })];
    } else if (l.connected && l.lost) [state, detail] = ['bad', tx('srvNoEcho')];
    else if (!i.done) [state, detail] = ['pending', l.connected ? tx('srvWait') : tx('srvWait')];
    else [state, detail] = ['bad', l.connected ? tx('srvNoEcho') : tx('srvBad')];
    rows.push({ id: 'server', state, title: tx('server'), detail });
  }

  // 5. Voice test phrase
  {
    const [state, detail]: [CheckTone, string] =
      i.voicePlayed === true
        ? ['ok', tx('voiceOk')]
        : i.voicePlayed === false || i.done
          ? ['bad', tx('voiceBad')]
          : ['pending', tx('voiceWait')];
    rows.push({ id: 'voice', state, title: tx('voice'), detail });
  }

  // 6. Road detected
  {
    const [state, detail]: [CheckTone, string] = i.road.name
      ? ['ok', tx('roadOk', { name: i.road.name })]
      : i.road.checked || i.done
        ? ['warn', tx('roadNo')]
        : ['pending', tx('roadWait')];
    rows.push({ id: 'road', state, title: tx('road'), detail });
  }

  // 7. Battery saver: no web API can see it, so this is a reminder (amber when the battery is low).
  {
    const b = i.battery !== null && i.battery !== 'unsupported' ? i.battery : null;
    const low = b !== null && !b.charging && b.level < L.batteryLowLevel;
    const lvl = b
      ? tx('battLevel', { p: Math.round(b.level * 100), c: b.charging ? tx('charging') : '' })
      : '';
    rows.push({
      id: 'battery',
      state: low ? 'warn' : 'info',
      title: tx('battery'),
      detail: low && b ? tx('battLow', { p: Math.round(b.level * 100) }) : tx('battInfo', { lvl }),
    });
  }
  return rows;
}

/** Summary: red rows first (nothing can warn), then amber. */
export function checkSummary(
  rows: readonly DriveCheckRow[],
): 'ready' | 'risky' | 'blocked' | 'running' {
  if (rows.some((r) => r.state === 'bad')) return 'blocked';
  if (rows.some((r) => r.state === 'pending')) return 'running';
  if (rows.some((r) => r.state === 'warn')) return 'risky';
  return 'ready';
}
