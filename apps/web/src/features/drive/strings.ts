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
  startJourney: { en: 'Start journey', hi: 'यात्रा शुरू करें' },
  locating: { en: 'Finding your location…', hi: 'आपकी लोकेशन खोज रहे हैं…' },
  starting: { en: 'Starting…', hi: 'शुरू हो रहा है…' },
  testMode: { en: 'Test mode', hi: 'टेस्ट मोड' },
  idleMore: { en: 'Show details', hi: 'विवरण दिखाएँ' },
  idleLess: { en: 'Hide details', hi: 'विवरण छुपाएँ' },
  idleBody: {
    en: 'Kohra Kavach warns you about stopped traffic ahead and watches your distance to the vehicle in front.',
    hi: 'कोहरा कवच आगे रुके ट्रैफ़िक की चेतावनी देता है और आगे वाले वाहन से दूरी पर नज़र रखता है।',
  },
  noRoad: {
    en: 'No Kohra Kavach road nearby — safe-speed only',
    hi: 'पास में कोहरा कवच सड़क नहीं — केवल सुरक्षित गति',
  },
  gpsWeak: {
    en: 'No GPS fix yet — started anyway. Keep the phone near the windscreen.',
    hi: 'अभी GPS नहीं मिला — फिर भी शुरू किया। फ़ोन विंडस्क्रीन के पास रखें।',
  },
  safeState: { en: 'SAFE', hi: 'सुरक्षित' },
  offlineTitle: {
    en: 'No connection — warnings paused',
    hi: 'कनेक्शन नहीं — चेतावनियाँ रुकी हैं',
  },
  offlineBody: {
    en: 'Cannot hear the vehicles ahead until the internet is back. Drive with extra care.',
    hi: 'इंटरनेट लौटने तक आगे के वाहनों की सूचना नहीं मिलेगी। अधिक सावधानी से चलें।',
  },
  offlineStale: {
    en: 'No connection: this warning may be out of date',
    hi: 'कनेक्शन नहीं: यह चेतावनी पुरानी हो सकती है',
  },
  offlineChip: { en: 'Offline', hi: 'ऑफ़लाइन' },
  offlineChipSub: { en: 'Warnings paused', hi: 'चेतावनियाँ रुकी हैं' },
  safeSpeedOnly: { en: 'Safe speed only', hi: 'केवल सुरक्षित गति' },
  noRoadShort: { en: 'No road match or GPS', hi: 'सड़क या GPS नहीं मिला' },
  safeDistance: { en: 'Safe distance', hi: 'सुरक्षित दूरी' },
  tooClose: { en: 'Too close', hi: 'बहुत पास' },
  keepBack: { en: 'Drop back', hi: 'दूरी बढ़ाएँ' },
  keepGap: { en: 'Keep {m} m', hi: '{m} मी दूरी रखें' },
  keepRule: { en: 'Keep a 2-second gap', hi: '2 सेकंड की दूरी रखें' },
  gapNow: { en: '{s} s gap', hi: '{s} सेकंड दूरी' },
  saved: { en: 'Saved · uploading {n} chunks', hi: 'सेव हुआ · {n} हिस्से अपलोड हो रहे हैं' },
  savedUploaded: { en: 'Saved · uploaded', hi: 'सेव हुआ · अपलोड हो गया' },
  savedLocal: { en: 'Saved on this phone', hi: 'इस फ़ोन पर सेव हुआ' },
  notSaved: { en: 'Journey ended (no recording)', hi: 'यात्रा खत्म (रिकॉर्डिंग नहीं)' },
  permTitle: { en: 'Allow location', hi: 'लोकेशन की अनुमति दें' },
  permWhy: {
    en: 'Kohra Kavach needs your location to find your road and warn you about stopped traffic ahead. During a journey your position is shared with a random trip ID (no name or phone number) so vehicles behind you can be warned. Location is used only while a journey runs.',
    hi: 'आपकी सड़क खोजने और आगे रुके ट्रैफ़िक की चेतावनी के लिए कोहरा कवच को आपकी लोकेशन चाहिए। यात्रा के दौरान आपकी स्थिति एक रैंडम ट्रिप ID (नाम या फ़ोन नंबर नहीं) के साथ साझा होती है ताकि पीछे वाले वाहनों को चेतावनी मिले। लोकेशन केवल यात्रा चलने तक इस्तेमाल होती है।',
  },
  permDenied: {
    en: 'Location is blocked for this site.',
    hi: 'इस साइट के लिए लोकेशन बंद है।',
  },
  permDenied1: {
    en: 'Tap the icon left of the web address (the lock or the sliders).',
    hi: 'वेब पते के बाईं ओर वाला आइकन (ताला या स्लाइडर) दबाएँ।',
  },
  permDenied2: {
    en: 'Tap Permissions (or Site settings), then Location.',
    hi: 'Permissions (या Site settings) दबाएँ, फिर Location।',
  },
  permDenied3: { en: 'Choose Allow.', hi: 'Allow चुनें।' },
  permDenied4: {
    en: 'iPhone: Settings → Privacy & Security → Location Services → Safari Websites → While Using.',
    hi: 'iPhone: Settings → Privacy & Security → Location Services → Safari Websites → While Using।',
  },
  permOff: {
    en: 'Location is switched off on this phone.',
    hi: 'इस फ़ोन पर लोकेशन बंद है।',
  },
  permOff1: {
    en: 'Swipe down from the top of the screen and turn on Location.',
    hi: 'स्क्रीन के ऊपर से नीचे स्वाइप करें और Location चालू करें।',
  },
  permOff2: {
    en: 'In Chrome: Settings → Site settings → Location must be allowed.',
    hi: 'Chrome में: Settings → Site settings → Location की अनुमति होनी चाहिए।',
  },
  permInsecure: {
    en: 'Location only works on the secure https:// address of Kohra Kavach.',
    hi: 'लोकेशन केवल कोहरा कवच के सुरक्षित https:// पते पर काम करती है।',
  },
  permUnsupported: {
    en: 'This browser has no location support. Use Chrome or Safari.',
    hi: 'इस ब्राउज़र में लोकेशन नहीं है। Chrome या Safari इस्तेमाल करें।',
  },
  permRetry: { en: 'Try again', hi: 'फिर से कोशिश करें' },
  whereTo: { en: 'Where to?', hi: 'कहाँ जाना है?' },
  routing: { en: 'Finding the best route…', hi: 'सबसे अच्छा रास्ता खोज रहे हैं…' },
  routeWaitFix: { en: 'Waiting for your location…', hi: 'आपकी लोकेशन का इंतज़ार…' },
  routeFailed: { en: 'Could not find a route', hi: 'रास्ता नहीं मिला' },
  clearRoute: { en: 'Clear route', hi: 'रास्ता हटाएँ' },
  searchFailed: { en: 'Search is not available right now', hi: 'खोज अभी उपलब्ध नहीं' },
  noResults: { en: 'No places found', hi: 'कोई जगह नहीं मिली' },
  min: { en: '{n} min', hi: '{n} मिनट' },
  hmin: { en: '{h} h {m} min', hi: '{h} घंटे {m} मिनट' },
  arrived: { en: 'You have arrived', hi: 'आप पहुँच गए' },
  rerouting: { en: 'New route…', hi: 'नया रास्ता…' },
  turnLeft: { en: 'Turn left', hi: 'बाएँ मुड़ें' },
  turnRight: { en: 'Turn right', hi: 'दाएँ मुड़ें' },
  turnStraight: { en: 'Continue straight', hi: 'सीधे चलते रहें' },
  turnUturn: { en: 'Make a U-turn', hi: 'यू-टर्न लें' },
  turnRoundabout: { en: 'At the roundabout', hi: 'गोल चक्कर पर' },
  turnRamp: { en: 'Take the ramp', hi: 'रैंप लें' },
  turnArrive: { en: 'Arrive at destination', hi: 'मंज़िल पर पहुँचें' },
  road: { en: 'Road', hi: 'सड़क' },
  roadAuto: { en: 'Automatic', hi: 'अपने आप' },
  roadAutoNamed: { en: 'Automatic · {name}', hi: 'अपने आप · {name}' },
  roadAutoHelp: {
    en: 'Follows the Kohra Kavach road you are on and switches as you drive.',
    hi: 'आप जिस कोहरा कवच सड़क पर हैं उसे अपने आप चुनता है और चलते-चलते बदलता है।',
  },
  roadSheet: { en: 'Choose road', hi: 'सड़क चुनें' },
  roadZoneHelp: {
    en: 'Every street of this nodal zone ({n} streets) and its highways; switches street by street.',
    hi: 'इस नोडल ज़ोन की हर सड़क ({n} सड़कें) और उसके हाईवे; सड़क बदलने पर अपने आप बदलता है।',
  },
  roadDemoHelp: { en: 'Demo highway', hi: 'डेमो हाईवे' },
  privacy: {
    en: 'Your position is shared anonymously only while a journey runs, to warn drivers behind you. Nothing is linked to you.',
    hi: 'आपकी स्थिति केवल यात्रा के दौरान, बिना पहचान के, पीछे वाले चालकों को चेतावनी देने के लिए साझा होती है। कुछ भी आपसे नहीं जुड़ता।',
  },
  endedPrivate: {
    en: 'Journey ended. Nothing was recorded or stored.',
    hi: 'यात्रा खत्म। कुछ भी रिकॉर्ड या सेव नहीं हुआ।',
  },
  offKavach: {
    en: 'Kavach protection not on this road',
    hi: 'इस सड़क पर कवच सुरक्षा नहीं',
  },
  offKavachNav: {
    en: 'Kavach protection not on this road · navigation continues',
    hi: 'इस सड़क पर कवच सुरक्षा नहीं · नेविगेशन जारी',
  },
  kavachOn: { en: 'Kavach on: {name}', hi: 'कवच चालू: {name}' },
  version: { en: 'Version {v}', hi: 'संस्करण {v}' },
  testUnlocked: { en: 'Test mode unlocked', hi: 'टेस्ट मोड खुला' },
  testOff: { en: 'Hide test mode', hi: 'टेस्ट मोड छिपाएँ' },
  restartTest: { en: 'Restart with these settings', hi: 'इन सेटिंग्स से फिर शुरू करें' },
  testRecords: {
    en: 'Test mode records this journey and uploads it to the admin bucket.',
    hi: 'टेस्ट मोड इस यात्रा को रिकॉर्ड करके एडमिन बकेट में अपलोड करता है।',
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
