/**
 * Glue for one live Drive session: sensors -> bus (recorded) + pipeline, a 4 Hz tick that emits
 * frames, the clock sync, the MQTT connection (or the loopback broker), and the flight recorder.
 * The UI reads useLiveStore; nothing here blocks rendering.
 */
import type { Corridor, RecordingRole, RuntimeConfig } from '@kk/core/protocol';
import { create } from 'zustand';
import { bus } from '../lib/events/bus';
import {
  fetchCorridor,
  loadCorridorIndex,
  resolveCorridorId,
  type CorridorIndexEntry,
} from '../lib/corridors';
import { realtime } from '../lib/realtime';
import {
  initRecorder,
  makeRecordingId,
  probeRecorder,
  setRecorderApiBase,
  startRecording,
  stopRecording,
  type SessionMeta,
} from '../lib/recorder';
import { ClockSync, timeFetcher } from './clockSync';
import { LivePipeline, type LiveMode, type LiveStats } from './pipeline';
import { MotionBatcher } from './samples';
import { sensorHub, useSensorStore } from './sensorHub';
import { TrafficWatcher, useTrafficStore } from './traffic';
import type { LiveSettings } from './settings';
import { LoopbackBroker, LoopbackTransport, mqttTransport, type LiveTransport } from './transport';

export const TICK_MS = 250;

/**
 * Recording role. The pipeline is symmetric (every phone reports its own stops and is warned about
 * stops ahead), so the role only fills the recording header and file name.
 */
export const SESSION_ROLE: RecordingRole = 'SOLO';

export interface LiveUiState {
  phase: 'off' | 'preflight' | 'starting' | 'running';
  transport: 'mqtt' | 'loopback';
  index: CorridorIndexEntry[] | null;
  indexError: string | null;
  corridor: Corridor | null;
  corridorError: string | null;
  sid: string | null;
  recordingId: string | null;
  /** Thresholds of the running session (null when stopped). */
  mode: LiveMode | null;
  /** One-tap start: false = no Kohra Kavach road within 25 km of the first fix (safe speed only). */
  roadNearby: boolean | null;
  stats: LiveStats | null;
  /** Last detection on this phone (toast). */
  detect: { kind: string; published: boolean; atMs: number } | null;
  syncs: number;
  error: string | null;
}

export const useLiveStore = create<LiveUiState>(() => ({
  phase: 'off',
  transport: 'mqtt',
  index: null,
  indexError: null,
  corridor: null,
  corridorError: null,
  sid: null,
  recordingId: null,
  mode: null,
  roadNearby: null,
  stats: null,
  detect: null,
  syncs: 0,
  error: null,
}));

let clock: ClockSync | null = null;
let clockApi: string | null = null;
let pipeline: LivePipeline | null = null;
let traffic: TrafficWatcher | null = null;
let batcher: MotionBatcher | null = null;
let offs: Array<() => void> = [];
let tickTimer: ReturnType<typeof setInterval> | null = null;
let loopback: LoopbackBroker | null = null;

/** ?transport=loopback: one phone, no network (e2e tests, offline demos). */
export function wantsLoopback(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('transport') === 'loopback';
  } catch {
    return false;
  }
}

export function getClock(): ClockSync | null {
  return clock;
}

function ensureClock(config: RuntimeConfig | null): void {
  if (!config) return;
  if (clock && clockApi === config.apiBaseUrl) return;
  clock?.stop();
  clockApi = config.apiBaseUrl;
  clock = new ClockSync({ fetchServerMs: timeFetcher(config.apiBaseUrl), bus });
  clock.start();
}

function randomId(prefix: string, n = 12): string {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return prefix + Array.from(bytes, (b) => abc[b % abc.length]).join('');
}

function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Open the pre-flight sheet: start sensors (call from the tap), connect, sync the clock, probe the
 * recorder and load the corridor index. Idempotent.
 */
export async function openPreflight(config: RuntimeConfig | null): Promise<void> {
  const lb = wantsLoopback();
  useLiveStore.setState((s) => ({
    phase: s.phase === 'off' ? 'preflight' : s.phase,
    transport: lb ? 'loopback' : 'mqtt',
    error: null,
  }));
  const sensors = sensorHub.start();
  if (config && !lb) realtime.connect(config);
  ensureClock(config);
  setRecorderApiBase(config?.apiBaseUrl ?? null);
  void initRecorder().then(() => probeRecorder());
  try {
    const index = await loadCorridorIndex();
    useLiveStore.setState({ index, indexError: null });
  } catch (err) {
    useLiveStore.setState({ indexError: err instanceof Error ? err.message : String(err) });
  }
  await sensors;
}

/** Load the corridor the settings point to (auto: nearest to the latest fix). */
export async function selectCorridor(
  settings: Pick<LiveSettings, 'corridor'>,
): Promise<Corridor | null> {
  const index = useLiveStore.getState().index ?? (await loadCorridorIndex().catch(() => null));
  if (!index) return null;
  const fix = useSensorStore.getState().gps.last;
  const id = resolveCorridorId(settings.corridor, index, fix);
  const current = useLiveStore.getState().corridor;
  if (current?.id === id) return current;
  try {
    const corridor = await fetchCorridor(id);
    useLiveStore.setState({ corridor, corridorError: null });
    return corridor;
  } catch (err) {
    useLiveStore.setState({ corridorError: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

export async function startLive(
  settings: LiveSettings,
  config: RuntimeConfig | null,
): Promise<boolean> {
  if (useLiveStore.getState().phase === 'running' || useLiveStore.getState().phase === 'starting')
    return true;
  useLiveStore.setState({ phase: 'starting', error: null });
  await openPreflight(config);
  const corridor = await selectCorridor(settings);
  if (!corridor) {
    useLiveStore.setState({
      phase: 'preflight',
      error: 'Could not load the road geometry (corridor).',
    });
    return false;
  }
  const lb = wantsLoopback();
  let transport: LiveTransport = mqttTransport;
  if (lb) {
    const broker = (loopback ??= new LoopbackBroker());
    transport = new LoopbackTransport(broker, bus);
    // Test hook (loopback only): other "phones" publish into the in-page broker. Messages are still
    // validated against the core schemas on delivery.
    (window as unknown as { __kkLoopback?: unknown }).__kkLoopback = {
      publish: (topic: string, payload: unknown, retain = false) =>
        broker.publish(topic, payload, retain, bus),
    };
  }
  const sid = randomId('s-');
  const recordingId = makeRecordingId(SESSION_ROLE, Date.now());
  const demo = settings.mode !== 'NORMAL';
  const cwOverride =
    settings.cw !== 'auto' && corridor.carriageways.some((c) => c.id === settings.cw)
      ? settings.cw
      : null;
  const label = `${settings.mode.toLowerCase()} ${corridor.id}${cwOverride ? ` ${cwOverride}` : ''}`;
  const clockForPipeline = {
    serverNow: () => clock?.serverNow() ?? Date.now(),
    get estimate() {
      return clock?.estimate ?? null;
    },
  };

  try {
    await startRecording({
      recordingId,
      sid,
      role: SESSION_ROLE,
      label,
      corridor: corridor.id,
      mode: settings.mode,
      demo,
      header: {
        type: 'header',
        v: 1,
        recordingId,
        sid,
        role: SESSION_ROLE,
        label,
        appVersion: (config?.buildId ?? `web-${import.meta.env.MODE}`).slice(0, 64),
        userAgent: navigator.userAgent.slice(0, 512),
        startedMs: Date.now(),
        corridor: corridor.id,
        demo,
      },
    });
  } catch (err) {
    // The drive must never depend on storage: continue without a recording, but say so.
    useLiveStore.setState({
      error: `Recorder failed: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  const p = new LivePipeline({
    corridor,
    mode: settings.mode,
    role: SESSION_ROLE,
    sid,
    transport,
    clock: clockForPipeline,
    bus,
    newId: uuid,
    cwOverride,
    onDetect: (ev, published) =>
      useLiveStore.setState({ detect: { kind: ev.kind, published, atMs: Date.now() } }),
  });
  pipeline = p;
  const tw = new TrafficWatcher({ corridor, sid, transport });
  traffic = tw;
  batcher = new MotionBatcher();
  bus.emit({
    type: 'session',
    tMs: Date.now(),
    state: 'start',
    demo,
    detail: `live mode=${settings.mode} corridor=${corridor.id} cw=${cwOverride ?? 'auto'} transport=${transport.kind}`,
  });
  const est = clock?.estimate;
  if (est)
    bus.emit({
      type: 'clock',
      tMs: Date.now(),
      offsetMs: Math.round(est.offsetMs),
      rttMs: Math.round(est.rttMs),
    });

  offs = [
    sensorHub.onGps((fix) => {
      bus.emit(fix);
      p.onGps(fix);
    }),
    sensorHub.onMotion((tMs, v) => {
      const batch = batcher?.add(tMs, v);
      if (batch) bus.emit(batch);
      p.onMotion(tMs, v);
    }),
  ];
  let n = 0;
  tickTimer = setInterval(() => {
    try {
      const frame = p.tick();
      bus.emit({ type: 'frame', tMs: Date.now(), frame });
      const pos = p.stats().position;
      tw.follow(pos);
      useTrafficStore.setState({ vehicles: tw.list(frame.chainageM), bands: tw.bands });
      if (n++ % 2 === 0) useLiveStore.setState({ stats: p.stats() });
    } catch (err) {
      console.error('[live] tick failed', err);
    }
  }, TICK_MS);
  useLiveStore.setState({
    phase: 'running',
    transport: transport.kind,
    sid,
    recordingId,
    mode: settings.mode,
    stats: p.stats(),
    detect: null,
    syncs: 0,
  });
  return true;
}

/** End the session: flush the recorder (its sealed chunks then upload in the background). */
export async function stopLive(): Promise<SessionMeta | null> {
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = null;
  for (const off of offs) off();
  offs = [];
  const batch = batcher?.flush();
  if (batch) bus.emit(batch);
  batcher = null;
  if (pipeline) {
    bus.emit({ type: 'session', tMs: Date.now(), state: 'stop', demo: pipeline.demo });
    useLiveStore.setState({ stats: pipeline.stats() });
    pipeline.dispose();
    pipeline = null;
  }
  traffic?.dispose();
  traffic = null;
  useTrafficStore.setState({ vehicles: [], bands: [] });
  useLiveStore.setState({ phase: 'preflight', mode: null });
  return stopRecording().catch((err: unknown) => {
    console.error('[live] stop recording failed', err);
    return null;
  });
}

/** Leaving Drive mode: stop the session and the sensors (the MQTT connection stays app-wide). */
export async function shutdownLive(): Promise<void> {
  await stopLive();
  sensorHub.stop();
  useLiveStore.setState({ phase: 'off' });
}

/** Clapperboard: a RecSync line at the instant of the flash and beep. */
export function emitSync(): void {
  const n = useLiveStore.getState().syncs + 1;
  const tMs = Date.now();
  bus.emit({
    type: 'sync',
    tMs,
    serverMs: Math.round(clock?.serverNow() ?? tMs),
    label: `sync-${n}`,
  });
  useLiveStore.setState({ syncs: n });
}
