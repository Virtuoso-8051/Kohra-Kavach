/**
 * Every word of the explainer film in English and Hindi (kept beside the feature, read through the
 * app-wide language store). Subtitles are one short line each; labels are a few words.
 */
import type { Lang } from '../../lib/i18n';
import mc from '../lab/data/aws-monte-carlo.json';
import type { BeatId, CaptionId } from './timeline';

interface McConfig {
  adoption: number;
  visibilityM: number;
  densityVehPerKmPerLane: number;
  metrics: { collisions: { mean: number } };
}

/**
 * The headline of the real AWS Monte Carlo run: collisions per simulated pile-up at 30 m visibility
 * and 20 vehicles per km per lane, without Kohra Kavach and with every vehicle running it.
 */
export function filmResult(): {
  runs: number;
  without: number;
  with: number;
  fewerPct: number;
  visibilityM: number;
} {
  const configs = (mc as { aggregate: { configs: McConfig[] } }).aggregate.configs;
  const pick = (adoption: number): number => {
    const c = configs.find(
      (x) => x.adoption === adoption && x.visibilityM === 30 && x.densityVehPerKmPerLane === 20,
    );
    if (!c) throw new Error('Monte Carlo data has no 30 m, 20 veh/km/lane configuration');
    return c.metrics.collisions.mean;
  };
  const without = pick(0);
  const withKk = pick(1);
  return {
    runs: (mc as { totalRuns: number }).totalRuns,
    without,
    with: withKk,
    fewerPct: Math.round((1 - withKk / without) * 100),
    visibilityM: 30,
  };
}

type Pair = Readonly<Record<Lang, string>>;

export const CAPTIONS: Readonly<Record<CaptionId, Pair>> = {
  fog: {
    en: 'Dense fog. You can see 30 metres. Stopping needs more.',
    hi: 'घना कोहरा। बस 30 मीटर दिखता है, रुकने को ज़्यादा चाहिए।',
  },
  tooLate: {
    en: 'Without Kohra Kavach, drivers see a stopped truck too late.',
    hi: 'कोहरा कवच के बिना, रुका हुआ ट्रक बहुत देर से दिखता है।',
  },
  pileups: {
    en: "Every winter, fog pile-ups kill on India's highways.",
    hi: 'हर सर्दी, कोहरे की टक्करें भारत के हाईवे पर जानें लेती हैं।',
  },
  reset: {
    en: 'Same fog. Same road. With Kohra Kavach.',
    hi: 'वही कोहरा। वही सड़क। कोहरा कवच के साथ।',
  },
  detect: {
    en: "The stopped vehicle's phone notices the stop.",
    hi: 'रुके हुए वाहन का फ़ोन रुकना पहचान लेता है।',
  },
  publish: {
    en: 'It tells AWS IoT Core over MQTT, as an anonymous Cognito guest.',
    hi: 'वह MQTT से AWS IoT Core को बताता है, गुमनाम Cognito मेहमान बनकर।',
  },
  fanout: {
    en: 'IoT Core warns only the phones behind, on the same carriageway.',
    hi: 'IoT Core सिर्फ़ उसी सड़क पर पीछे के फ़ोनों को चेतावनी देता है।',
  },
  // What the phone says: the app's own voice clips ("stopped_ahead" and "dist_300").
  spoken: {
    en: 'आगे गाड़ियाँ रुकी हैं · Stopped vehicles ahead. {d} metres.',
    hi: 'आगे गाड़ियाँ रुकी हैं। {d} मीटर।',
  },
  operator: {
    en: 'The highway operator gets an email, and acknowledges it.',
    hi: 'हाईवे ऑपरेटर को ईमेल मिलती है, और वह उसे स्वीकार करता है।',
  },
  result: {
    en: '{runs} simulated fog pile-ups on AWS: {pct}% fewer collisions.',
    hi: 'AWS पर {runs} सिम्युलेटेड कोहरा टक्करें: {pct}% कम टक्करें।',
  },
};

/** Narrator cues: every subtitle except the phone's own voice, plus the wordmark at the end. */
export type NarrationId = Exclude<CaptionId, 'spoken'> | 'outro';

/**
 * What the narrator says (Amazon Polly, voice Kajal). The same sentences as the subtitles, with
 * numbers written out so they are spoken the way they read. Built into the sound track by
 * scripts/build-film-audio.ts; the result line is checked against the Monte Carlo data in the tests.
 */
export const NARRATION: Readonly<Record<NarrationId, Pair>> = {
  fog: {
    en: 'Dense fog. You can see thirty metres. Stopping needs more.',
    hi: 'घना कोहरा। बस तीस मीटर दिखता है, रुकने को ज़्यादा चाहिए।',
  },
  tooLate: CAPTIONS.tooLate,
  pileups: CAPTIONS.pileups,
  reset: {
    en: 'Same fog, same road. With Kohra Kavach.',
    hi: 'वही कोहरा, वही सड़क। कोहरा कवच के साथ।',
  },
  detect: CAPTIONS.detect,
  publish: CAPTIONS.publish,
  fanout: CAPTIONS.fanout,
  operator: CAPTIONS.operator,
  result: {
    en: 'Sixteen thousand eight hundred simulated fog pile-ups on AWS: ninety-two percent fewer collisions.',
    hi: 'AWS पर सोलह हज़ार आठ सौ सिम्युलेटेड कोहरा टक्करें: बानवे प्रतिशत कम टक्करें।',
  },
  outro: { en: 'Kohra Kavach.', hi: 'कोहरा कवच।' },
};

export const LABELS = {
  simulated: { en: 'Simulated', hi: 'सिम्युलेटेड' },
  without: { en: 'Without Kohra Kavach', hi: 'कोहरा कवच के बिना' },
  with: { en: 'With Kohra Kavach', hi: 'कोहरा कवच के साथ' },
  slowMo: { en: 'Slow motion', hi: 'धीमी गति' },
  detect: { en: 'Phone detects the stop', hi: 'फ़ोन रुकना पहचानता है' },
  detectSub: { en: 'GPS + motion sensors', hi: 'GPS + मोशन सेंसर' },
  gps: { en: 'GPS', hi: 'GPS' },
  iot: { en: 'AWS IoT Core', hi: 'AWS IoT Core' },
  iotSub: { en: 'MQTT', hi: 'MQTT' },
  latency: { en: '≈ 0.2 s', hi: '≈ 0.2 सेकंड' },
  latencySub: { en: 'measured 190–290 ms', hi: 'मापा गया 190–290 ms' },
  lambda: { en: 'AWS Lambda', hi: 'AWS Lambda' },
  lambdaSub: {
    en: 'confirms the hazard (several reports fused)',
    hi: 'ख़तरे की पुष्टि (कई रिपोर्ट मिलाकर)',
  },
  same: { en: 'Same carriageway: warned', hi: 'उसी सड़क पर: चेतावनी' },
  other: { en: 'Other side: no alert', hi: 'दूसरी ओर: कोई चेतावनी नहीं' },
  gap: { en: 'Stopped with room to spare', hi: 'सुरक्षित दूरी पर रुके' },
  controlRoom: { en: 'Control Room', hi: 'कंट्रोल रूम' },
  incident: { en: 'Incident opened · km 112', hi: 'घटना दर्ज · किमी 112' },
  incidentSub: {
    en: 'Amazon EventBridge starts the workflow',
    hi: 'Amazon EventBridge वर्कफ़्लो शुरू करता है',
  },
  email: { en: 'Amazon SNS email', hi: 'Amazon SNS ईमेल' },
  emailSub: { en: 'to the highway operator', hi: 'हाईवे ऑपरेटर को' },
  operator: { en: 'Highway operator', hi: 'हाईवे ऑपरेटर' },
  operatorSub: { en: 'Control Room', hi: 'कंट्रोल रूम' },
  ack: { en: 'Operator acknowledges', hi: 'ऑपरेटर ने स्वीकार किया' },
  ackSub: { en: 'AWS Step Functions workflow', hi: 'AWS Step Functions वर्कफ़्लो' },
  fewer: { en: 'fewer collisions', hi: 'कम टक्करें' },
  resultRuns: {
    en: '{runs} simulated fog pile-ups on AWS',
    hi: 'AWS पर {runs} सिम्युलेटेड कोहरा टक्करें',
  },
  resultDetail: {
    en: '{a} → {b} collisions per pile-up at {v} m visibility',
    hi: '{v} मीटर दृश्यता पर प्रति घटना {a} → {b} टक्करें',
  },
  tagline: {
    en: "Invisible brake lights for India's fog highways",
    hi: 'भारत के कोहरे वाले हाईवे के लिए अदृश्य ब्रेक लाइट',
  },
  cta: { en: 'Try it on your phone', hi: 'अपने फ़ोन पर आज़माएँ' },
  play: { en: 'Play the film', hi: 'फ़िल्म चलाएँ' },
  pause: { en: 'Pause', hi: 'रोकें' },
  resume: { en: 'Play', hi: 'चलाएँ' },
  replay: { en: 'Replay', hi: 'फिर से चलाएँ' },
  soundOn: { en: 'Sound on', hi: 'आवाज़ चालू' },
  soundOff: { en: 'Sound off', hi: 'आवाज़ बंद' },
  tapSound: { en: 'Tap for sound', hi: 'आवाज़ के लिए टैप करें' },
  cinema: { en: 'Cinema mode', hi: 'सिनेमा मोड' },
  exitCinema: { en: 'Exit cinema mode', hi: 'सिनेमा मोड बंद करें' },
  seek: { en: 'Film position', hi: 'फ़िल्म की स्थिति' },
  loading: { en: 'Loading the film…', hi: 'फ़िल्म लोड हो रही है…' },
  sceneLabel: {
    en: 'Simulated 3D film: a truck stops in dense fog. Without Kohra Kavach the vehicles behind pile up; with it, their phones are warned through AWS and they stop in time.',
    hi: 'सिम्युलेटेड 3D फ़िल्म: घने कोहरे में एक ट्रक रुकता है। कोहरा कवच के बिना पीछे के वाहन टकराते हैं; उसके साथ उनके फ़ोनों को AWS से चेतावनी मिलती है और वे समय पर रुक जाते हैं।',
  },
  noWebgl: {
    en: 'The 3D film needs WebGL. The six steps below tell the same story.',
    hi: '3D फ़िल्म के लिए WebGL चाहिए। नीचे के छह चरण वही कहानी बताते हैं।',
  },
  transcript: { en: 'The film in words', hi: 'फ़िल्म शब्दों में' },
} as const satisfies Record<string, Pair>;

export type LabelId = keyof typeof LABELS;

export const CHAPTER_NAMES: Readonly<Record<BeatId, Pair>> = {
  fog: { en: 'Fog', hi: 'कोहरा' },
  without: { en: 'Without', hi: 'बिना' },
  reset: { en: 'Same road', hi: 'वही सड़क' },
  how: { en: 'How it works', hi: 'कैसे काम करता है' },
  operator: { en: 'Operator', hi: 'ऑपरेटर' },
  result: { en: 'Result', hi: 'नतीजा' },
};

/** The story as plain sentences: the text alternative to the film. */
export const TRANSCRIPT: ReadonlyArray<Pair> = [
  CAPTIONS.fog,
  CAPTIONS.tooLate,
  {
    en: 'With Kohra Kavach, the phone in the stopped vehicle notices the stop from GPS speed and its motion sensors.',
    hi: 'कोहरा कवच के साथ, रुके हुए वाहन का फ़ोन GPS गति और मोशन सेंसर से रुकना पहचान लेता है।',
  },
  {
    en: 'It publishes a hazard report to AWS IoT Core over MQTT as an anonymous Amazon Cognito guest; an AWS Lambda fuses several reports into a confirmed hazard.',
    hi: 'वह गुमनाम Amazon Cognito मेहमान के रूप में MQTT से AWS IoT Core को ख़तरे की रिपोर्ट भेजता है; एक AWS Lambda कई रिपोर्ट मिलाकर ख़तरे की पुष्टि करता है।',
  },
  {
    en: 'In about 0.2 to 0.3 seconds IoT Core delivers a spoken Hindi or English warning to the phones behind on the same carriageway only, and they stop with room to spare.',
    hi: 'लगभग 0.2 से 0.3 सेकंड में IoT Core उसी सड़क पर पीछे के फ़ोनों को हिंदी या अंग्रेज़ी में बोली गई चेतावनी पहुँचाता है, और वे सुरक्षित दूरी पर रुक जाते हैं।',
  },
  {
    en: 'Amazon EventBridge starts an AWS Step Functions incident workflow that emails the highway operator through Amazon SNS and waits for the acknowledgement.',
    hi: 'Amazon EventBridge एक AWS Step Functions वर्कफ़्लो शुरू करता है, जो Amazon SNS से हाईवे ऑपरेटर को ईमेल भेजता है और स्वीकृति का इंतज़ार करता है।',
  },
];

export function fill(template: string, vars: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => {
    const v = vars[k];
    return v === undefined ? m : String(v);
  });
}
