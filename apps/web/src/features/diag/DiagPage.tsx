import { TimeResponse } from '@kk/core/protocol';
import { Check, Clipboard, Play, Radio, Smartphone, Square, Vibrate } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '../../components/Badge';
import { Button, LinkArrow } from '../../components/Button';
import { Card } from '../../components/Card';
import { cn } from '../../lib/cn';
import { useDocumentTitle, useOnline, useRuntimeConfig, useWakeLock } from '../../lib/hooks';
import { formatFixed } from '../../lib/format';
import { realtime, useRealtimeStore, type MessageSchema } from '../../lib/realtime';
import { openPreflight, shutdownLive } from '../../live/session';
import { PreflightList, usePreflightRows } from '../live/PreflightPanel';
import { RecordingsPanel } from '../live/RecordingsPanel';
import { useVoice } from '../drive/useVoice';
import {
  clockOffset,
  formatReport,
  rateHz,
  summarizeRtt,
  type CheckRow,
  type CheckState,
  type RttSummary,
} from './sensors';

const DIAG_TOPIC = 'kk/v1/rep/diag-test/fwd/0';
const DIAG_MESSAGES = 10;
const ECHO_TIMEOUT_MS = 3000;
const CONNECT_TIMEOUT_MS = 15_000;

interface DiagMsg {
  diag: true;
  run: string;
  seq: number;
  sentAtMs: number;
}
const diagSchema: MessageSchema<DiagMsg> = {
  parse: (x) => x as DiagMsg,
  safeParse: (x) => {
    const m = x as Partial<DiagMsg> | null;
    return m && m.diag === true && typeof m.run === 'string' && typeof m.seq === 'number'
      ? { success: true, data: m as DiagMsg }
      : { success: false };
  },
};

interface GpsStats {
  fixes: number;
  rateHz: number | null;
  accuracyM: number | null;
  speedAvailable: boolean | null;
  headingAvailable: boolean | null;
  speedKmh: number | null;
  error: string | null;
}
interface MotionStats {
  events: number;
  rateHz: number | null;
  accelAvailable: boolean | null;
  gravityAvailable: boolean | null;
  gyroAvailable: boolean | null;
  error: string | null;
}
type NetResult =
  | { state: 'idle' }
  | { state: 'running'; step: string }
  | {
      state: 'done';
      identityId: string;
      rtt: RttSummary;
      clock: { offsetMs: number; rttMs: number } | null;
      clockError: string | null;
    }
  | { state: 'error'; message: string };

const GPS_EMPTY: GpsStats = {
  fixes: 0,
  rateHz: null,
  accuracyM: null,
  speedAvailable: null,
  headingAvailable: null,
  speedKmh: null,
  error: null,
};
const MOTION_EMPTY: MotionStats = {
  events: 0,
  rateHz: null,
  accelAvailable: null,
  gravityAvailable: null,
  gyroAvailable: null,
  error: null,
};

const yn = (v: boolean | null, yes: string, no: string, unknown = 'not measured yet') =>
  v === null ? unknown : v ? yes : no;

/** Pre-flight check: sensors, secure context, wake lock, vibration and a live AWS IoT round trip. */
export function DiagPage() {
  useDocumentTitle('Diagnostics · Kohra Kavach');
  const online = useOnline();
  const config = useRuntimeConfig();
  const [gps, setGps] = useState<GpsStats>(GPS_EMPTY);
  const [motion, setMotion] = useState<MotionStats>(MOTION_EMPTY);
  const [sensing, setSensing] = useState(false);
  const [wakeTest, setWakeTest] = useState(false);
  const wake = useWakeLock(wakeTest);
  const [vibration, setVibration] = useState<'untested' | 'sent'>('untested');
  const [net, setNet] = useState<NetResult>({ state: 'idle' });
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle');
  const gpsTimes = useRef<number[]>([]);
  const motionTimes = useRef<number[]>([]);
  const cleanup = useRef<(() => void) | null>(null);
  const realtimeStatus = useRealtimeStore((s) => s.status);
  const [preflightOn, setPreflightOn] = useState(false);
  const voice = useVoice(false);
  const preflightRows = usePreflightRows(voice.status, wake);
  useEffect(() => () => void shutdownLive(), []);

  const secure = typeof window !== 'undefined' && window.isSecureContext;
  const hasGeo = typeof navigator !== 'undefined' && 'geolocation' in navigator;
  const hasMotion = typeof window !== 'undefined' && 'DeviceMotionEvent' in window;
  const hasWake = typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  const hasVibrate = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';

  const stopSensors = useCallback(() => {
    cleanup.current?.();
    cleanup.current = null;
    setSensing(false);
  }, []);
  useEffect(() => () => cleanup.current?.(), []);

  const startSensors = useCallback(async () => {
    stopSensors();
    gpsTimes.current = [];
    motionTimes.current = [];
    setGps(GPS_EMPTY);
    setMotion(MOTION_EMPTY);
    const offs: Array<() => void> = [];

    // DeviceMotion: iOS asks for permission from a user gesture.
    if (hasMotion) {
      const DME = window.DeviceMotionEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      let allowed = true;
      if (typeof DME.requestPermission === 'function') {
        try {
          allowed = (await DME.requestPermission()) === 'granted';
        } catch {
          allowed = false;
        }
      }
      if (!allowed) {
        setMotion((m) => ({ ...m, error: 'Motion permission was denied' }));
      } else {
        const onMotion = (e: DeviceMotionEvent) => {
          motionTimes.current.push(performance.now());
          if (motionTimes.current.length > 400) motionTimes.current.splice(0, 200);
          setMotion((m) => ({
            events: m.events + 1,
            rateHz: rateHz(motionTimes.current, 30),
            accelAvailable:
              e.acceleration?.x != null || e.acceleration?.y != null || e.acceleration?.z != null,
            gravityAvailable: e.accelerationIncludingGravity?.x != null,
            gyroAvailable: e.rotationRate?.alpha != null || e.rotationRate?.beta != null,
            error: null,
          }));
        };
        window.addEventListener('devicemotion', onMotion);
        offs.push(() => window.removeEventListener('devicemotion', onMotion));
      }
    }

    if (hasGeo) {
      const id = navigator.geolocation.watchPosition(
        (pos) => {
          gpsTimes.current.push(performance.now());
          if (gpsTimes.current.length > 200) gpsTimes.current.splice(0, 100);
          const c = pos.coords;
          setGps((g) => ({
            fixes: g.fixes + 1,
            rateHz: rateHz(gpsTimes.current, 8),
            accuracyM: c.accuracy,
            speedAvailable: c.speed !== null && Number.isFinite(c.speed),
            headingAvailable: c.heading !== null && Number.isFinite(c.heading),
            speedKmh: c.speed !== null && Number.isFinite(c.speed) ? c.speed * 3.6 : g.speedKmh,
            error: null,
          }));
        },
        (err) =>
          setGps((g) => ({
            ...g,
            error:
              err.code === err.PERMISSION_DENIED
                ? 'Location permission was denied'
                : `GPS error: ${err.message}`,
          })),
        { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
      );
      offs.push(() => navigator.geolocation.clearWatch(id));
    }
    cleanup.current = () => offs.forEach((f) => f());
    setSensing(true);
  }, [hasGeo, hasMotion, stopSensors]);

  const runNetworkTest = useCallback(async () => {
    if (config.status !== 'ready') return;
    const cfg = config.config;
    setNet({ state: 'running', step: 'Connecting to AWS IoT Core as a guest…' });
    try {
      realtime.connect(cfg);
      const identityId = await waitFor(
        () =>
          useRealtimeStore.getState().status === 'connected'
            ? useRealtimeStore.getState().identityId
            : null,
        CONNECT_TIMEOUT_MS,
        () => useRealtimeStore.getState().lastError ?? 'Timed out connecting to AWS IoT Core',
      );

      const run = Math.random().toString(36).slice(2, 10);
      const pending = new Map<number, (rttMs: number) => void>();
      const off = realtime.subscribe(DIAG_TOPIC, diagSchema, (msg) => {
        if (msg.run !== run) return;
        pending.get(msg.seq)?.(performance.now() - msg.sentAtMs);
        pending.delete(msg.seq);
      });
      const rtts: number[] = [];
      try {
        for (let seq = 0; seq < DIAG_MESSAGES; seq++) {
          setNet({ state: 'running', step: `Round trip ${seq + 1} of ${DIAG_MESSAGES}…` });
          const echo = new Promise<number | null>((resolve) => {
            const timer = setTimeout(() => {
              pending.delete(seq);
              resolve(null);
            }, ECHO_TIMEOUT_MS);
            pending.set(seq, (ms) => {
              clearTimeout(timer);
              resolve(ms);
            });
          });
          await realtime.publish(
            DIAG_TOPIC,
            diagSchema,
            { diag: true, run, seq, sentAtMs: performance.now() },
            { qos: 0 },
          );
          const rtt = await echo;
          if (rtt !== null) rtts.push(rtt);
        }
      } finally {
        off();
      }

      setNet({ state: 'running', step: 'Checking the clock against the server…' });
      let clock: { offsetMs: number; rttMs: number } | null = null;
      let clockError: string | null = null;
      try {
        const sent = Date.now();
        const res = await fetch(`${cfg.apiBaseUrl}/v1/time`, { cache: 'no-store' });
        const received = Date.now();
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = TimeResponse.parse(await res.json());
        clock = clockOffset(sent, received, body.serverMs);
      } catch (err) {
        clockError = err instanceof Error ? err.message : String(err);
      }
      setNet({
        state: 'done',
        identityId,
        rtt: summarizeRtt(DIAG_MESSAGES, rtts),
        clock,
        clockError,
      });
    } catch (err) {
      setNet({ state: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }, [config]);

  const rows = useMemo<CheckRow[]>(() => {
    const r: CheckRow[] = [];
    r.push({
      id: 'secure',
      label: 'Secure context (HTTPS)',
      value: secure ? 'Yes' : 'No',
      state: secure ? 'ok' : 'bad',
      hint: secure ? undefined : 'GPS and motion sensors need HTTPS or localhost',
    });
    r.push({
      id: 'online',
      label: 'Online',
      value: online ? 'Yes' : 'No',
      state: online ? 'ok' : 'warn',
    });
    r.push({
      id: 'gps-rate',
      label: 'GPS fix rate',
      value: !hasGeo
        ? 'Not supported'
        : (gps.error ??
          (gps.rateHz !== null
            ? `${formatFixed(gps.rateHz, 1)} Hz (${gps.fixes} fixes)`
            : gps.fixes > 0
              ? `${gps.fixes} fix so far, rate needs more`
              : sensing
                ? 'Waiting for a fix…'
                : 'Not tested')),
      state:
        !hasGeo || gps.error
          ? 'bad'
          : gps.rateHz === null
            ? gps.fixes > 0
              ? 'warn'
              : 'idle'
            : gps.rateHz >= 0.8
              ? 'ok'
              : 'warn',
      hint: gps.accuracyM !== null ? `accuracy ±${Math.round(gps.accuracyM)} m` : undefined,
    });
    r.push({
      id: 'gps-speed',
      label: 'GPS speed available',
      value: yn(
        gps.speedAvailable,
        gps.speedKmh !== null ? `Yes (${formatFixed(gps.speedKmh, 0)} km/h)` : 'Yes',
        'No: only position',
      ),
      state: gps.speedAvailable === null ? 'idle' : gps.speedAvailable ? 'ok' : 'warn',
    });
    r.push({
      id: 'gps-heading',
      label: 'GPS heading available',
      value: yn(gps.headingAvailable, 'Yes', 'No (only reported while moving)'),
      state: gps.headingAvailable === null ? 'idle' : gps.headingAvailable ? 'ok' : 'warn',
    });
    r.push({
      id: 'motion-rate',
      label: 'Motion sensor rate',
      value: !hasMotion
        ? 'Not supported'
        : (motion.error ??
          (motion.rateHz !== null
            ? `${formatFixed(motion.rateHz, 0)} Hz (${motion.events} events)`
            : sensing
              ? 'Waiting for samples…'
              : 'Not tested')),
      state:
        !hasMotion || motion.error
          ? 'bad'
          : motion.rateHz === null
            ? 'idle'
            : motion.rateHz >= 20
              ? 'ok'
              : 'warn',
    });
    r.push({
      id: 'motion-accel',
      label: 'Acceleration (without gravity)',
      value: yn(motion.accelAvailable, 'Yes', 'No: only with gravity'),
      state: motion.accelAvailable === null ? 'idle' : motion.accelAvailable ? 'ok' : 'warn',
      hint: motion.gravityAvailable ? 'with gravity: yes' : undefined,
    });
    r.push({
      id: 'wake',
      label: 'Screen wake lock',
      value: !hasWake
        ? 'Not supported'
        : wake === 'held'
          ? 'Held'
          : wake === 'error'
            ? 'Refused by the browser'
            : wakeTest
              ? 'Requesting…'
              : 'Not tested',
      state: !hasWake || wake === 'error' ? 'warn' : wake === 'held' ? 'ok' : 'idle',
    });
    r.push({
      id: 'vibrate',
      label: 'Vibration',
      value: !hasVibrate
        ? 'Not supported'
        : vibration === 'sent'
          ? 'Pulse sent (did you feel it?)'
          : 'Not tested',
      state: !hasVibrate ? 'warn' : vibration === 'sent' ? 'ok' : 'idle',
    });
    r.push({
      id: 'config',
      label: 'Backend configuration',
      value:
        config.status === 'ready'
          ? `Loaded (${config.config.stage}, ${config.config.region})`
          : config.status === 'missing'
            ? 'Not deployed yet'
            : config.status === 'invalid'
              ? 'Invalid config.json'
              : config.status === 'error'
                ? 'Could not load'
                : 'Loading…',
      state:
        config.status === 'ready'
          ? 'ok'
          : config.status === 'loading' || config.status === 'idle'
            ? 'idle'
            : 'warn',
    });
    if (net.state === 'done') {
      const { rtt, clock } = net;
      r.push({ id: 'mqtt-id', label: 'MQTT guest identity', value: net.identityId, state: 'ok' });
      r.push({
        id: 'mqtt-rtt',
        label: `MQTT round trip (${rtt.sent} messages)`,
        value:
          rtt.medianMs === null
            ? 'No echo received'
            : `median ${formatFixed(rtt.medianMs, 0)} ms, min ${formatFixed(rtt.minMs ?? 0, 0)}, max ${formatFixed(rtt.maxMs ?? 0, 0)}`,
        state:
          rtt.received === 0
            ? 'bad'
            : rtt.lost > 0
              ? 'warn'
              : (rtt.medianMs ?? 0) <= 500
                ? 'ok'
                : 'warn',
        hint: rtt.lost > 0 ? `${rtt.lost} lost` : undefined,
      });
      r.push({
        id: 'clock',
        label: 'Clock offset vs server',
        value: clock
          ? `${formatFixed(clock.offsetMs, 0)} ms (round trip ${formatFixed(clock.rttMs, 0)} ms)`
          : (net.clockError ?? 'Not measured'),
        state: clock ? (Math.abs(clock.offsetMs) <= 1000 ? 'ok' : 'warn') : 'warn',
      });
    } else if (net.state === 'error') {
      r.push({ id: 'mqtt', label: 'MQTT connection test', value: net.message, state: 'bad' });
    } else {
      r.push({
        id: 'mqtt',
        label: 'MQTT connection test',
        value:
          net.state === 'running'
            ? net.step
            : config.status === 'ready'
              ? 'Not run'
              : 'Needs a deployed backend',
        state: 'idle',
      });
    }
    return r;
  }, [
    secure,
    online,
    hasGeo,
    hasMotion,
    hasWake,
    hasVibrate,
    gps,
    motion,
    sensing,
    wake,
    wakeTest,
    vibration,
    config,
    net,
  ]);

  const copy = useCallback(async () => {
    const text = formatReport(rows, {
      when: new Date().toISOString(),
      userAgent: navigator.userAgent,
      build: config.status === 'ready' ? (config.config.buildId ?? 'unknown') : 'no config',
    });
    try {
      await navigator.clipboard.writeText(text);
      setCopied('ok');
    } catch {
      // Fallback for insecure contexts or denied clipboard access.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      setCopied(ok ? 'ok' : 'fail');
    }
    window.setTimeout(() => setCopied('idle'), 2500);
  }, [rows, config]);

  const netBusy = net.state === 'running';
  return (
    <main id="main" className="haze min-h-svh pb-20">
      <div className="mx-auto max-w-3xl px-5 pt-14 sm:px-8 sm:pt-20">
        <p className="label-caps mb-5 flex items-center gap-3 text-ink-600">
          <span aria-hidden className="size-1.5 bg-brand-500" />
          Diagnostics
        </p>
        <h1 className="display-tight text-[clamp(2.4rem,6vw,4.2rem)] text-ink-900">
          Check this phone before you roll.
        </h1>
        <p className="mt-5 max-w-xl text-[18px] leading-relaxed text-ink-600">
          Sensor rates, permissions and a live round trip to AWS IoT Core. Run it on the phone you
          will mount on the dashboard.
        </p>

        <div className="mt-8 flex flex-wrap gap-3">
          {sensing ? (
            <ActionButton
              icon={<Square className="size-5" aria-hidden />}
              onClick={stopSensors}
              testId="diag-sensors-stop"
            >
              Stop sensor test
            </ActionButton>
          ) : (
            <ActionButton
              primary
              icon={<Play className="size-5" aria-hidden />}
              onClick={() => void startSensors()}
              testId="diag-sensors-start"
            >
              Start sensor test
            </ActionButton>
          )}
          <ActionButton
            icon={<Smartphone className="size-5" aria-hidden />}
            onClick={() => setWakeTest((w) => !w)}
            testId="diag-wake"
            pressed={wakeTest}
          >
            {wakeTest ? 'Release wake lock' : 'Test wake lock'}
          </ActionButton>
          <ActionButton
            icon={<Vibrate className="size-5" aria-hidden />}
            onClick={() => {
              if (hasVibrate) navigator.vibrate([200, 80, 200]);
              setVibration('sent');
            }}
            testId="diag-vibrate"
          >
            Test vibration
          </ActionButton>
          <ActionButton
            icon={<Radio className="size-5" aria-hidden />}
            onClick={() => void runNetworkTest()}
            disabled={config.status !== 'ready' || netBusy}
            testId="diag-mqtt"
          >
            {netBusy ? 'Testing…' : 'Run MQTT test'}
          </ActionButton>
        </div>

        <Card className="mt-8 divide-y divide-mist-200 overflow-hidden" data-testid="diag-results">
          {rows.map((row) => (
            <div
              key={row.id}
              data-check={row.id}
              data-state={row.state}
              className="flex items-start justify-between gap-4 px-5 py-4"
            >
              <div className="min-w-0">
                <p className="text-[15px] font-medium text-ink-900">{row.label}</p>
                {row.hint && <p className="mt-0.5 text-[13px] text-ink-400">{row.hint}</p>}
              </div>
              <p className="flex max-w-[55%] items-start gap-2 text-right text-[15px] text-ink-800">
                <span className="break-words">{row.value}</span>
                <StateDot state={row.state} />
              </p>
            </div>
          ))}
        </Card>

        <div className="mt-6 flex flex-wrap items-center gap-4">
          <Button
            onClick={() => void copy()}
            arrow={false}
            variant="secondary"
            data-testid="diag-copy"
          >
            <span className="inline-flex items-center gap-2">
              {copied === 'ok' ? (
                <Check className="size-5" aria-hidden />
              ) : (
                <Clipboard className="size-5" aria-hidden />
              )}
              {copied === 'ok' ? 'Copied' : copied === 'fail' ? 'Copy failed' : 'Copy results'}
            </span>
          </Button>
          {realtimeStatus !== 'idle' && <Badge kind="LIVE">MQTT {realtimeStatus}</Badge>}
        </div>
        <section className="mt-12" data-palette="day" data-testid="diag-preflight">
          <h2 className="text-[24px] font-semibold text-ink-900">
            Pre-flight check for a live drive
          </h2>
          <p className="mt-2 text-[16px] text-ink-600">
            The same checks Drive mode shows before a live session: GPS ≤ 15 m, motion rate, AWS IoT
            round trip, clock offset, voice, recorder, storage, battery and wake lock.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <ActionButton
              primary
              icon={<Play className="size-5" aria-hidden />}
              onClick={() => {
                voice.unlock();
                setWakeTest(true);
                setPreflightOn(true);
                void openPreflight(config.status === 'ready' ? config.config : null);
              }}
              testId="diag-preflight-start"
            >
              {preflightOn ? 'Re-run pre-flight' : 'Start pre-flight'}
            </ActionButton>
          </div>
          {preflightOn && (
            <Card className="mt-4 px-5">
              <PreflightList rows={preflightRows} />
            </Card>
          )}
          <h2 className="mt-10 text-[24px] font-semibold text-ink-900">Flight recordings</h2>
          <Card className="mt-4 px-5 py-4">
            <RecordingsPanel />
          </Card>
        </section>

        <p className="mt-10">
          <LinkArrow to="/drive">Next: Drive mode</LinkArrow>
        </p>
      </div>
    </main>
  );
}

function ActionButton({
  children,
  icon,
  onClick,
  primary = false,
  disabled = false,
  pressed,
  testId,
}: {
  children: React.ReactNode;
  icon: React.ReactNode;
  onClick: () => void;
  primary?: boolean;
  disabled?: boolean;
  pressed?: boolean;
  testId: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      data-testid={testId}
      className={cn(
        'inline-flex min-h-12 items-center gap-2 rounded-[2px] border px-4 text-[15px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45',
        primary
          ? 'border-ink-900 bg-ink-900 text-white hover:bg-ink-800'
          : 'border-ink-900 bg-white text-ink-900 hover:bg-mist-100',
        pressed && 'bg-ink-900 text-white hover:bg-ink-800',
      )}
    >
      {icon}
      {children}
    </button>
  );
}

const DOT: Record<CheckState, string> = {
  ok: 'bg-safe',
  warn: 'bg-warning',
  bad: 'bg-critical',
  idle: 'bg-mist-300',
};
const DOT_LABEL: Record<CheckState, string> = {
  ok: 'OK',
  warn: 'Warning',
  bad: 'Failed',
  idle: 'Not tested',
};

function StateDot({ state }: { state: CheckState }) {
  return (
    <>
      <span aria-hidden className={cn('mt-1.5 size-2.5 shrink-0 rounded-full', DOT[state])} />
      <span className="sr-only">{DOT_LABEL[state]}</span>
    </>
  );
}

/** Polls `read` until it returns a non-null value, or rejects with `onTimeout()`'s message. */
function waitFor<T>(read: () => T | null, timeoutMs: number, onTimeout: () => string): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const tick = () => {
      const v = read();
      if (v !== null) return resolve(v);
      if (performance.now() - started > timeoutMs) return reject(new Error(onTimeout()));
      setTimeout(tick, 100);
    };
    tick();
  });
}
