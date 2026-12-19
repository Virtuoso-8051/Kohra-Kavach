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
  fogCorridorOf,
  loadCorridorIndex,
  loadZoneIndex,
  roadCandidates,
  startCorridorId,
  zoneOfCorridor,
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
import { CoLocationTracker, type CoLocationMe } from './coLocation';
import { CorridorSwitcher } from './corridorAuto';
import { LivePipeline, type LiveMode, type LiveStats } from './pipeline';
import { MotionBatcher } from './samples';
import { sensorHub, useSensorStore } from './sensorHub';
import { TrafficWatcher, useTrafficStore } from './traffic';
import type { LiveSettings } from './settings';
import { LoopbackBroker, LoopbackTransport, mqttTransport, type LiveTransport } from './transport';

export const TICK_MS = 250;
/** Automatic road choice: how often the road under the vehicle is checked (streets are short). */
export const AUTO_ROAD_CHECK_MS = 1000;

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
  /** Running with the automatic road choice (the corridor follows the vehicle). */
  autoRoad: boolean;
  /** Times the automatic road choice switched corridor in this session. */
  roadSwitches: number;
  /** This session keeps a flight recording (Test mode only; normal journeys record nothing). */
  recording: boolean;
  stats: LiveStats | null;
  /** Last detection on this phone (toast). */
  detect: { kind: string; published: boolean; atMs: number } | null;
  /** Loopback transport only: the simulated link is up (e2e tests switch it off to test offline). */
  loopbackOnline: boolean;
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
  autoRoad: false,
  roadSwitches: 0,
  recording: false,
  stats: null,
  detect: null,
  loopbackOnline: true,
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
/** Everything that depends on the corridor; rebuilt when the automatic road choice switches. */
let attachCorridor: ((corridor: Corridor) => void) | null = null;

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

export interface PreflightOptions {
  /**
   * Open (and probe) the flight recorder and its uploader. Default true for the admin pages
   * (Diagnostics); Drive passes false unless Test mode is on.
   */
  recorder?: boolean;
}

/**
 * Open the pre-flight sheet: start sensors (call from the tap), connect, sync the clock, probe the
 * recorder (Test mode) and load the corridor index. Idempotent.
 */
export async function openPreflight(
  config: RuntimeConfig | null,
  opts: PreflightOptions = {},
): Promise<void> {
  const lb = wantsLoopback();
  useLiveStore.setState((s) => ({
    phase: s.phase === 'off' ? 'preflight' : s.phase,
    transport: lb ? 'loopback' : 'mqtt',
    error: null,
  }));
  const sensors = sensorHub.start();
  if (config && !lb) realtime.connect(config);
  ensureClock(config);
  if (opts.recorder !== false) {
    // The recorder (and its uploader) exist only for the admin's Test mode.
    setRecorderApiBase(config?.apiBaseUrl ?? null);
    void initRecorder().then(() => probeRecorder());
  }
  try {
    const index = await loadCorridorIndex();
    useLiveStore.setState({ index, indexError: null });
  } catch (err) {
    useLiveStore.setState({ indexError: err instanceof Error ? err.message : String(err) });
  }
  await sensors;
}

/** Load the corridor the settings point to (auto or a zone: the road under the latest fix). */
export async function selectCorridor(
  settings: Pick<LiveSettings, 'corridor'>,
): Promise<Corridor | null> {
  const index = useLiveStore.getState().index ?? (await loadCorridorIndex().catch(() => null));
  if (!index) return null;
  const fix = useSensorStore.getState().gps.last;
  // Automatic / a nodal zone: the road under the fix among every candidate (one request per zone).
  const id = await startCorridorId(settings.corridor, fix);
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

export interface StartOptions {
  /**
   * Keep a flight recording (IndexedDB, uploaded to the admin's bucket). Test mode only: a normal
   * journey stores and uploads nothing; only the anonymous live messages needed for warnings leave
   * the phone, under a random trip id.
   */
  record?: boolean;
}

export async function startLive(
  settings: LiveSettings,
  config: RuntimeConfig | null,
  opts: StartOptions = {},
): Promise<boolean> {
  if (useLiveStore.getState().phase === 'running' || useLiveStore.getState().phase === 'starting')
    return true;
  const record = opts.record === true;
  useLiveStore.setState({ phase: 'starting', error: null });
  await openPreflight(config, { recorder: record });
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
    const lbTransport = new LoopbackTransport(broker, bus);
    transport = lbTransport;
    useLiveStore.setState({ loopbackOnline: true });
    // Test hook (loopback only): other "phones" publish into the in-page broker. Messages are still
    // validated against the core schemas on delivery. setOnline(false) simulates a lost link.
    (window as unknown as { __kkLoopback?: unknown }).__kkLoopback = {
      publish: (topic: string, payload: unknown, retain = false) =>
        broker.publish(topic, payload, retain, bus),
      setOnline: (on: boolean) => {
        lbTransport.online = on;
        useLiveStore.setState({ loopbackOnline: on });
      },
    };
  }
  let sid = randomId('s-');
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

  if (record) {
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
  }

  const attach = (c: Corridor, override: string | null) => {
    pipeline?.dispose();
    traffic?.dispose();
    // A nodal-zone street has no fog estimate of its own: it uses its zone's fog corridor.
    const fogFrom = fogCorridorOf(c.id);
    pipeline = new LivePipeline({
      corridor: c,
      ...(fogFrom !== c.id ? { fogCorridor: fogFrom } : {}),
      mode: settings.mode,
      role: SESSION_ROLE,
      sid,
      transport,
      clock: clockForPipeline,
      bus,
      newId: uuid,
      cwOverride: override,
      onDetect: (ev, published) =>
        useLiveStore.setState({ detect: { kind: ev.kind, published, atMs: Date.now() } }),
    });
    traffic = new TrafficWatcher({
      corridor: c,
      sid,
      transport,
      serverNow: clockForPipeline.serverNow,
    });
  };
  attach(corridor, cwOverride);
  attachCorridor = (c) => {
    // A new road also gets a new random trip id: positions on two roads are never linked. Within one
    // nodal zone (street to street) the trip id is kept, so the nodal officer's Control Room follows
    // one vehicle instead of a new dot at every junction.
    const before = useLiveStore.getState().corridor?.id ?? null;
    const zoneBefore = before ? zoneOfCorridor(before) : null;
    const zoneAfter = zoneOfCorridor(c.id);
    if (!zoneBefore || zoneBefore !== zoneAfter) sid = randomId('s-');
    attach(c, null);
    useTrafficStore.setState({ vehicles: [], bands: [] });
    useLiveStore.setState((s) => ({
      corridor: c,
      sid,
      roadSwitches: s.roadSwitches + 1,
      stats: pipeline?.stats() ?? null,
    }));
    bus.emit({
      type: 'session',
      tMs: Date.now(),
      state: 'start',
      demo,
      detail: `auto road switch corridor=${c.id}`,
    });
  };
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

  // Automatic road or a nodal zone: every corridor of the choice is a candidate (a zone is one
  // request); the session follows the vehicle from road to road, street to street.
  const zones = await loadZoneIndex().catch(() => []);
  const autoRoad = settings.corridor === 'auto' || zones.some((z) => z.id === settings.corridor);
  const switcher = new CorridorSwitcher();
  let candidates: Corridor[] = [corridor];
  let lastCheckMs = 0;
  if (autoRoad) {
    void roadCandidates(settings.corridor).then((all) => {
      if (all.length > 0) candidates = all;
    });
  }

  offs = [
    sensorHub.onGps((fix) => {
      bus.emit(fix);
      pipeline?.onGps(fix);
      if (!autoRoad || fix.tMs - lastCheckMs < AUTO_ROAD_CHECK_MS) return;
      lastCheckMs = fix.tMs;
      const next = switcher.update(candidates, useLiveStore.getState().corridor?.id ?? null, fix);
      if (next) {
        attachCorridor?.(next);
        // The new road's pipeline starts from this fix, not from the next one a second later.
        pipeline?.onGps(fix);
      }
    }),
    sensorHub.onMotion((tMs, v) => {
      const batch = batcher?.add(tMs, v);
      if (batch) bus.emit(batch);
      pipeline?.onMotion(tMs, v);
    }),
  ];
  let n = 0;
  let lastChainage: number | null = null;
  // Walking pace (all below the 1.5 m/s speed test) cannot tell two people apart: no merging.
  const coTracker = settings.mode === 'WALKING' ? null : new CoLocationTracker();
  tickTimer = setInterval(() => {
    const p = pipeline;
    const tw = traffic;
    if (!p || !tw) return;
    try {
      // Phones in my own vehicle (two phones in one car): never an alarm source, decided before
      // the alert is evaluated so not even one frame can sound for them.
      const before = p.stats();
      const vehicles0 = tw.list(lastChainage);
      const co =
        coTracker?.update(
          coLocationMe(before.position, lastChainage, before.speedMps),
          vehicles0,
          Date.now(),
        ) ?? new Set<string>();
      p.setCoLocated(co);
      const frame = p.tick();
      bus.emit({ type: 'frame', tMs: Date.now(), frame });
      const pos = p.stats().position;
      lastChainage = pos ? frame.chainageM : null;
      tw.follow(pos);
      useTrafficStore.setState({
        vehicles: tw
          .list(frame.chainageM)
          .map((v) => (co.has(v.sid) ? { ...v, coLocated: true } : v)),
        bands: tw.bands,
      });
      if (n++ % 2 === 0) useLiveStore.setState({ stats: p.stats() });
    } catch (err) {
      console.error('[live] tick failed', err);
    }
  }, TICK_MS);
  useLiveStore.setState({
    phase: 'running',
    transport: transport.kind,
    sid,
    recordingId: record ? recordingId : null,
    mode: settings.mode,
    autoRoad,
    roadSwitches: 0,
    recording: record,
    stats: pipeline?.stats() ?? null,
    detect: null,
    syncs: 0,
  });
  return true;
}

/** My position for the co-location test: the latest fix, matched road and extrapolated chainage. */
function coLocationMe(
  pos: { cw: string } | null,
  chainageM: number | null,
  speedMps: number,
): CoLocationMe | null {
  const fix = useSensorStore.getState().gps.last;
  if (!fix) return null;
  return {
    lat: fix.lat,
    lon: fix.lon,
    cw: pos && chainageM !== null ? pos.cw : null,
    chainageM: pos ? chainageM : null,
    speedMps,
    headingDeg: fix.headingDeg,
    accuracyM: fix.accuracyM,
  };
}

/**
 * End the session. Test mode: flush the recorder (its sealed chunks then upload in the background).
 * A normal journey has no recording and resolves null.
 */
export async function stopLive(): Promise<SessionMeta | null> {
  attachCorridor = null;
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
  const wasRecording = useLiveStore.getState().recording;
  useLiveStore.setState({ phase: 'preflight', mode: null, recording: false, autoRoad: false });
  if (!wasRecording) return null;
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
