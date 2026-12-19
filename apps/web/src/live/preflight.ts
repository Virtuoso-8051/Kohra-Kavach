/**
 * Pre-flight checklist (plan §6.11 step 5), pure: inputs in, rows out. Shown in /diag and as a
 * sheet before a live session. All green -> Start; otherwise Start stays possible with a warning.
 */
import type { CheckRow, CheckState } from '../features/diag/sensors';

export const PREFLIGHT_LIMITS = {
  gpsAccuracyM: 15,
  gpsMinRateHz: 0.8,
  motionMinRateHz: 20,
  mqttRttWarnMs: 500,
  clockOffsetWarnMs: 2_000,
  storageMinFreeB: 100 * 1024 * 1024,
  batteryMinLevel: 0.3,
  roadMaxDistM: 50,
} as const;

export interface PreflightInputs {
  secure: boolean;
  gps: {
    supported: boolean;
    running: boolean;
    fixes: number;
    rateHz: number | null;
    accuracyM: number | null;
    speedSeen: boolean;
    error: string | null;
  };
  motion: {
    supported: boolean;
    running: boolean;
    events: number;
    rateHz: number | null;
    linearSeen: boolean;
    error: string | null;
  };
  network: {
    transport: 'mqtt' | 'loopback';
    status: string;
    rttMs: number | null;
    lost: number;
    lastError: string | null;
    /** Network Information API `type` (Chrome on Android: 'wifi', 'cellular', ...); absent = unknown. */
    connectionType?: string | null;
  };
  clock: { offsetMs: number; rttMs: number } | null;
  clockError: string | null;
  voice: 'locked' | 'loading' | 'ready' | 'unavailable';
  recorder: { probe: 'idle' | 'ok' | 'fail'; writeFailures: number; backend: string | null };
  storage: { usageB: number; quotaB: number } | null;
  battery: { level: number; charging: boolean } | null | 'unsupported';
  wake: 'unsupported' | 'idle' | 'held' | 'error';
  road: { name: string; distanceM: number | null } | null;
}

const mb = (b: number) => `${Math.round(b / (1024 * 1024))} MB`;

export function evaluatePreflight(i: PreflightInputs): CheckRow[] {
  const L = PREFLIGHT_LIMITS;
  const rows: CheckRow[] = [];
  const row = (id: string, label: string, value: string, state: CheckState, hint?: string) =>
    rows.push({ id, label, value, state, ...(hint ? { hint } : {}) });

  row(
    'secure',
    'Secure context (HTTPS)',
    i.secure ? 'Yes' : 'No',
    i.secure ? 'ok' : 'bad',
    i.secure ? undefined : 'GPS and motion need HTTPS',
  );

  // GPS accuracy and rate
  const g = i.gps;
  if (!g.supported) row('gps', 'GPS fix', 'Not supported', 'bad');
  else if (g.error && g.fixes === 0) row('gps', 'GPS fix', g.error, 'bad');
  else if (g.accuracyM === null)
    row('gps', 'GPS fix', g.running ? 'Waiting for a fix…' : 'Not started', 'idle');
  else
    row(
      'gps',
      'GPS fix',
      `±${Math.round(g.accuracyM)} m`,
      g.accuracyM <= L.gpsAccuracyM ? 'ok' : 'warn',
      g.accuracyM <= L.gpsAccuracyM
        ? undefined
        : `needs ≤ ${L.gpsAccuracyM} m: open sky, phone near the windscreen`,
    );
  row(
    'gps-rate',
    'GPS rate',
    g.rateHz === null ? (g.fixes > 0 ? 'Measuring…' : '—') : `${g.rateHz.toFixed(1)} Hz`,
    g.rateHz === null ? 'idle' : g.rateHz >= L.gpsMinRateHz ? 'ok' : 'warn',
  );
  row(
    'gps-speed',
    'GPS speed (Doppler)',
    g.speedSeen ? 'Present' : g.fixes > 0 ? 'Not yet (often appears once moving)' : '—',
    g.speedSeen ? 'ok' : g.fixes > 0 ? 'warn' : 'idle',
  );

  const m = i.motion;
  if (!m.supported) row('motion', 'Motion sensor', 'Not supported: GPS-only detection', 'warn');
  else if (m.error) row('motion', 'Motion sensor', m.error, 'warn');
  else
    row(
      'motion',
      'Motion sensor',
      m.rateHz === null
        ? m.running
          ? 'Waiting for samples…'
          : 'Not started'
        : `${Math.round(m.rateHz)} Hz${m.linearSeen ? '' : ' (no gravity-free acceleration)'}`,
      m.rateHz === null
        ? m.running && m.events === 0
          ? 'warn'
          : 'idle'
        : m.rateHz >= L.motionMinRateHz
          ? 'ok'
          : 'warn',
    );

  const n = i.network;
  if (n.transport === 'loopback') row('iot', 'AWS IoT', 'Loopback (no network, test mode)', 'warn');
  else
    row(
      'iot',
      'AWS IoT',
      n.status === 'connected'
        ? n.rttMs !== null
          ? `Connected · ${Math.round(n.rttMs)} ms round trip${n.lost ? ` · ${n.lost} lost` : ''}`
          : 'Connected · measuring…'
        : `${n.status}${n.lastError ? `: ${n.lastError}` : ''}`,
      n.status !== 'connected'
        ? n.status === 'error' || n.status === 'offline'
          ? 'bad'
          : 'idle'
        : n.rttMs === null
          ? 'idle'
          : n.rttMs <= L.mqttRttWarnMs && n.lost === 0
            ? 'ok'
            : 'warn',
    );

  // 19 Dec road test: the car's tablet used a Wi-Fi hotspot from a phone on the bike ahead, so it
  // went offline on every approach and heard no warning. Say so before the drive starts.
  const ct = n.transport === 'mqtt' ? (n.connectionType ?? null) : null;
  if (ct === 'wifi')
    row(
      'net-type',
      'Internet',
      'Wi-Fi',
      'warn',
      'a hotspot in another vehicle drops when it drives away: use this device’s own mobile data',
    );
  else if (ct === 'cellular') row('net-type', 'Internet', 'Mobile data', 'ok');
  else if (ct === 'none') row('net-type', 'Internet', 'None', 'bad', 'turn on mobile data');

  row(
    'clock',
    'Clock offset',
    i.clock
      ? `${Math.round(i.clock.offsetMs)} ms (±${Math.round(i.clock.rttMs / 2)} ms)`
      : (i.clockError ?? 'Measuring…'),
    i.clock
      ? Math.abs(i.clock.offsetMs) <= L.clockOffsetWarnMs
        ? 'ok'
        : 'warn'
      : i.clockError
        ? 'bad'
        : 'idle',
    i.clock && Math.abs(i.clock.offsetMs) > L.clockOffsetWarnMs
      ? 'large offset: corrected in latency numbers'
      : undefined,
  );

  row(
    'voice',
    'Voice pack',
    i.voice === 'ready'
      ? 'Loaded'
      : i.voice === 'loading'
        ? 'Loading…'
        : i.voice === 'locked'
          ? 'Tap to unlock'
          : 'Not available',
    i.voice === 'ready' ? 'ok' : i.voice === 'unavailable' ? 'bad' : 'idle',
  );

  const r = i.recorder;
  row(
    'recorder',
    'Flight recorder',
    r.probe === 'ok'
      ? `Writing (${r.backend ?? '?'})${r.writeFailures ? ` · ${r.writeFailures} failed writes` : ''}`
      : r.probe === 'fail'
        ? 'Storage write failed'
        : 'Checking…',
    r.probe === 'ok'
      ? r.writeFailures || r.backend !== 'indexeddb'
        ? 'warn'
        : 'ok'
      : r.probe === 'fail'
        ? 'bad'
        : 'idle',
  );

  if (i.storage) {
    const free = Math.max(0, i.storage.quotaB - i.storage.usageB);
    row('storage', 'Storage free', mb(free), free >= L.storageMinFreeB ? 'ok' : 'warn');
  } else row('storage', 'Storage free', 'Unknown', 'warn');

  if (i.battery === 'unsupported') row('battery', 'Battery', 'Not reported by this browser', 'ok');
  else if (i.battery === null) row('battery', 'Battery', 'Checking…', 'idle');
  else
    row(
      'battery',
      'Battery',
      `${Math.round(i.battery.level * 100)}%${i.battery.charging ? ' · charging' : ''}`,
      i.battery.charging || i.battery.level >= L.batteryMinLevel ? 'ok' : 'warn',
    );

  row(
    'wake',
    'Screen wake lock',
    i.wake === 'held'
      ? 'Held'
      : i.wake === 'unsupported'
        ? 'Not supported: keep the screen on manually'
        : i.wake === 'error'
          ? 'Refused'
          : 'Requesting…',
    i.wake === 'held' ? 'ok' : i.wake === 'idle' ? 'idle' : 'warn',
  );

  if (i.road)
    row(
      'road',
      'On the road',
      i.road.distanceM === null
        ? `${i.road.name}: waiting for GPS`
        : `${Math.round(i.road.distanceM)} m from ${i.road.name}`,
      i.road.distanceM === null ? 'idle' : i.road.distanceM <= L.roadMaxDistM ? 'ok' : 'warn',
      i.road.distanceM !== null && i.road.distanceM > L.roadMaxDistM
        ? 'alerts and reports work only on the road'
        : undefined,
    );
  return rows;
}

export function allGreen(rows: readonly CheckRow[]): boolean {
  return rows.every((r) => r.state === 'ok');
}
