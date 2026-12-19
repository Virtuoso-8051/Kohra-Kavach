/**
 * Control Room state: view, hazards, flow, fog, incidents, warning waves and latency samples.
 * Updated by the MQTT feed (live) and by GET /v1/state (snapshot, because wildcard subscriptions get
 * no retained messages). Vehicles live in vehicles.ts (not React state).
 */
import type {
  FlowState,
  FogState,
  HazardBand,
  HazardState,
  KkMessage,
  StateSnapshot,
} from '@kk/core/protocol';
import { create } from 'zustand';
import { makeWave, percentile, shouldLaunchWave, type Wave } from './geometry';
import type { IncidentEventX } from './incidentSchema';
import { vehicleBook } from './vehicles';
import { YAMUNA_ID } from './zone';

export type MapStyleKind = 'satellite' | 'light';

/** The two views of the Control Room: the nodal officer's zone, and the Ghost Fleet demo road. */
export type ViewId = 'zone' | 'yamuna';

export function viewOfCorridor(corridorId: string): ViewId {
  return corridorId === YAMUNA_ID ? 'yamuna' : 'zone';
}

/** auto: fly to each new hazard. vehicle: chase one vehicle. off: free camera. */
export type FollowMode = 'auto' | 'vehicle' | 'off';

export interface RunState {
  state: 'idle' | 'starting' | 'running' | 'stopping' | 'stopped' | 'done' | 'failed';
  runId?: string;
  progress?: number;
  startedMs?: number;
  message?: string;
  needsKey?: boolean;
}

/** One-shot camera instruction (consumed by the map). */
export type CameraRequest =
  | { kind: 'queue'; corridor: string; cw: string; tailM: number; headM: number; nonce: number }
  | { kind: 'stretch'; corridor: string; cw: string; fromM: number; toM: number; nonce: number }
  | { kind: 'point'; lat: number; lon: number; nonce: number }
  | { kind: 'view'; nonce: number };

type WithoutNonce<T> = T extends unknown ? Omit<T, 'nonce'> : never;
export type CameraRequestInput = WithoutNonce<CameraRequest>;

const MAX_LATENCY_SAMPLES = 300;
const MAX_WAVES = 12;
/** Ignore latency samples outside this range (a broken clock, a replayed message). */
const LATENCY_RANGE_MS = [0, 30_000] as const;
export const ALERT_WINDOW_MS = 10 * 60_000;
export const MIN_LATENCY_SAMPLES = 3;
/** A hazard first seen live counts for latency only if fusion created it at most this long ago. */
export const FIRST_SIGHT_MAX_AGE_MS = 5_000;

export const bandKey = (corridor: string, cw: string, band: number) => `${corridor}/${cw}/${band}`;
export const flowKey = (corridor: string, cw: string) => `${corridor}/${cw}`;

/**
 * Server clock offset (server - device, ms) from GET /v1/time, so detect-to-screen latency compares
 * the phone's report time (server time base) with this screen's receive time on the same base.
 */
let clockOffsetMs = 0;
export function setClockOffset(ms: number): void {
  clockOffsetMs = Number.isFinite(ms) ? ms : 0;
}
export function serverNow(deviceMs = Date.now()): number {
  return deviceMs + clockOffsetMs;
}

/**
 * Detect-to-screen sample for a hazard update, or null. Only a NEW report (lastEventId changed)
 * arriving live counts: republishes after decay, flow sightings or the periodic refresh carry the
 * old report's time and would otherwise count the time since that report as "latency".
 */
export function latencySample(
  prev: Pick<HazardState, 'lastEventId'> | undefined,
  next: Pick<HazardState, 'lastEventId' | 'lastReportTDetectMs'> & Partial<Pick<HazardState, 'firstSeenMs'>>,
  live: boolean,
  serverNowMs: number,
): number | null {
  if (!live) return null;
  if (prev && prev.lastEventId === next.lastEventId) return null;
  // First sight of a hazard: only a hazard born just now is a fresh report. An older one (page
  // opened mid-incident, snapshot not loaded yet) may be a republish of a report we never saw.
  if (!prev && next.firstSeenMs !== undefined && serverNowMs - next.firstSeenMs > FIRST_SIGHT_MAX_AGE_MS) return null;
  const ms = serverNowMs - next.lastReportTDetectMs;
  return ms >= LATENCY_RANGE_MS[0] && ms <= LATENCY_RANGE_MS[1] ? ms : null;
}

export interface SnapshotStatus {
  state: 'idle' | 'loading' | 'ok' | 'error';
  tMs?: number;
  error?: string;
}

export interface ControlState {
  view: ViewId;
  styleKind: MapStyleKind;
  followMode: FollowMode;
  selectedSid: string | null;
  selectedHazardId: string | null;
  run: RunState;
  cameraRequest: CameraRequest | null;
  /** After a Ghost Fleet start: fit the camera to the fleet once its vehicles arrive. */
  fleetFocusPending: boolean;
  bands: Record<string, HazardBand>;
  flows: Record<string, FlowState>;
  fog: Record<string, FogState>;
  incidents: Record<string, IncidentEventX>;
  /** Last known state of every hazard seen this session (cleared ones included, for the feed). */
  hazardHistory: Record<string, HazardState>;
  lastWaveMs: Record<string, number>;
  /** Tail chainage when each hazard's last wave started (a queue growing upstream re-warns). */
  lastWaveTailM: Record<string, number>;
  waves: Wave[];
  latencySamples: number[];
  lastMessageMs: number | null;
  snapshot: SnapshotStatus;

  setView(view: ViewId): void;
  setStyleKind(kind: MapStyleKind): void;
  setFollowMode(mode: FollowMode): void;
  selectVehicle(sid: string | null): void;
  selectHazard(id: string | null): void;
  setRun(run: RunState): void;
  setFleetFocusPending(on: boolean): void;
  requestCamera(req: CameraRequestInput, keepFollow?: boolean): void;
  applyBand(band: HazardBand, live: boolean, nowMs: number): void;
  applyFlow(flow: FlowState): void;
  applyFog(fog: FogState): void;
  applyIncident(inc: IncidentEventX): void;
  applySnapshot(snap: StateSnapshot, nowMs: number): void;
  setSnapshotStatus(s: SnapshotStatus): void;
  pruneWaves(nowMs: number): void;
  reset(): void;
}

const EMPTY = {
  bands: {},
  flows: {},
  fog: {},
  incidents: {},
  hazardHistory: {},
  lastWaveMs: {},
  lastWaveTailM: {},
  waves: [] as Wave[],
  latencySamples: [] as number[],
  lastMessageMs: null as number | null,
};

export const useControlStore = create<ControlState>((set, get) => ({
  view: 'zone',
  styleKind: 'light',
  followMode: 'auto',
  selectedSid: null,
  selectedHazardId: null,
  run: { state: 'idle' },
  cameraRequest: null,
  fleetFocusPending: false,
  ...EMPTY,
  snapshot: { state: 'idle' },

  setView: (view) =>
    set((s) =>
      s.view === view
        ? s
        : {
            view,
            selectedSid: null,
            selectedHazardId: null,
            followMode: s.followMode === 'vehicle' ? 'auto' : s.followMode,
          },
    ),
  setStyleKind: (styleKind) => set({ styleKind }),
  setFollowMode: (followMode) =>
    set((s) => ({ followMode, selectedSid: followMode === 'vehicle' ? s.selectedSid : null })),
  selectVehicle: (sid) =>
    set(
      sid ? { selectedSid: sid, followMode: 'vehicle' } : { selectedSid: null, followMode: 'off' },
    ),
  selectHazard: (selectedHazardId) => set({ selectedHazardId }),
  setRun: (run) => set({ run }),
  setFleetFocusPending: (fleetFocusPending) => set({ fleetFocusPending }),
  requestCamera: (req, keepFollow = false) =>
    set((s) => ({
      cameraRequest: { ...req, nonce: (s.cameraRequest?.nonce ?? 0) + 1 } as CameraRequest,
      ...(keepFollow ? {} : { followMode: s.followMode === 'vehicle' ? 'off' : s.followMode }),
      ...(keepFollow ? {} : { selectedSid: s.followMode === 'vehicle' ? null : s.selectedSid }),
    })),

  applyBand(band, live, nowMs) {
    const s = get();
    const key = bandKey(band.corridor, band.cw, band.band);
    const prev = s.bands[key];
    if (prev && prev.publishedMs > band.publishedMs) return; // stale retained/duplicate
    const history = { ...s.hazardHistory };
    const lastWaveMs = { ...s.lastWaveMs };
    const lastWaveTailM = { ...s.lastWaveTailM };
    const waves = [...s.waves];
    const latency = [...s.latencySamples];
    const nowIds = new Set(band.hazards.map((h) => h.hazardId));
    const serverMs = serverNow(nowMs);

    for (const h of band.hazards) {
      const before = history[h.hazardId];
      // Compare the tail with where it was at the last wave, so a queue creeping upstream a few
      // metres per update still re-warns once it has grown by the threshold.
      const tailRef = lastWaveTailM[h.hazardId];
      const ref =
        before && tailRef !== undefined
          ? { ...before, tailChainageM: Math.max(before.tailChainageM, tailRef) }
          : before;
      if (live && shouldLaunchWave(ref, h, lastWaveMs[h.hazardId], nowMs)) {
        waves.push(makeWave(h, nowMs));
        lastWaveMs[h.hazardId] = nowMs;
        lastWaveTailM[h.hazardId] = h.tailChainageM;
      }
      const ms = latencySample(before, h, live, serverMs);
      if (ms !== null) latency.push(ms);
      history[h.hazardId] = h;
    }
    // A hazard that left its band was cleared or expired: keep it in the feed as CLEARED.
    for (const gone of prev?.hazards ?? []) {
      if (nowIds.has(gone.hazardId)) continue;
      const last = history[gone.hazardId];
      if (last && last.status !== 'CLEARED') {
        history[gone.hazardId] = { ...last, status: 'CLEARED', updatedMs: nowMs };
      }
    }
    set({
      bands: { ...s.bands, [key]: band },
      hazardHistory: history,
      lastWaveMs,
      lastWaveTailM,
      waves: waves.slice(-MAX_WAVES),
      latencySamples: latency.slice(-MAX_LATENCY_SAMPLES),
      lastMessageMs: live ? nowMs : s.lastMessageMs,
    });
  },

  applyFlow: (flow) =>
    set((s) => ({
      flows: { ...s.flows, [flowKey(flow.corridor, flow.cw)]: flow },
      lastMessageMs: Date.now(),
    })),
  applyFog: (fog) =>
    set((s) => ({ fog: { ...s.fog, [fog.corridor]: fog }, lastMessageMs: Date.now() })),
  applyIncident: (inc) =>
    set((s) => {
      const prev = s.incidents[inc.incidentId];
      if (prev && prev.updatedMs > inc.updatedMs) return s;
      // A plain IncidentEvent (older publisher) must not erase a known accident block.
      const merged = prev?.accident && !inc.accident ? { ...inc, accident: prev.accident } : inc;
      return { incidents: { ...s.incidents, [inc.incidentId]: merged }, lastMessageMs: Date.now() };
    }),

  applySnapshot(snap, nowMs) {
    for (const band of snap.hazardBands) get().applyBand(band, false, nowMs);
    // Bands the server no longer holds (expired or cleared) disappear, unless newer live data arrived.
    const inSnap = new Set(snap.hazardBands.map((b) => bandKey(b.corridor, b.cw, b.band)));
    for (const [key, b] of Object.entries(get().bands)) {
      if (inSnap.has(key) || b.hazards.length === 0) continue;
      if (b.publishedMs < snap.tMs - 3000) {
        get().applyBand({ ...b, hazards: [], publishedMs: snap.tMs }, false, nowMs);
      }
    }
    const flows = { ...get().flows };
    for (const f of snap.flows) {
      const k = flowKey(f.corridor, f.cw);
      if (!flows[k] || flows[k].tMs <= f.tMs) flows[k] = f;
    }
    const fog = { ...get().fog };
    for (const f of snap.fog) {
      if (!fog[f.corridor] || fog[f.corridor]!.tMs <= f.tMs) fog[f.corridor] = f;
    }
    set({ flows, fog, snapshot: { state: 'ok', tMs: snap.tMs } });
  },

  setSnapshotStatus: (snapshot) => set({ snapshot }),
  pruneWaves(nowMs) {
    const s = get();
    const keep = s.waves.filter((w) => nowMs - w.startMs <= w.durationMs);
    if (keep.length !== s.waves.length) set({ waves: keep });
  },
  reset() {
    vehicleBook.clear();
    set({
      ...EMPTY,
      snapshot: { state: 'idle' },
      selectedSid: null,
      selectedHazardId: null,
      cameraRequest: null,
      fleetFocusPending: false,
    });
  },
}));

/** Route one validated MQTT message into the stores. */
export function ingestMessage(msg: KkMessage, nowMs = Date.now()): void {
  const st = useControlStore.getState();
  switch (msg.type) {
    case 'tel':
      vehicleBook.ingestTelemetry(msg, nowMs);
      break;
    case 'telb':
      vehicleBook.ingestBatch(msg, nowMs);
      break;
    case 'hazband':
      st.applyBand(msg, true, nowMs);
      break;
    case 'flow':
      st.applyFlow(msg);
      break;
    case 'fog':
      st.applyFog(msg);
      break;
    case 'inc':
      st.applyIncident(msg as IncidentEventX);
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------------------------
// Derived views (pure functions of the state, used by the map and the panel)
// ---------------------------------------------------------------------------------------------

/** Hazards currently active: in a band snapshot, not cleared, not expired. */
export function activeHazards(
  bands: Record<string, HazardBand>,
  nowMs: number,
  corridorId?: string,
): HazardState[] {
  const out: HazardState[] = [];
  for (const b of Object.values(bands)) {
    if (corridorId && b.corridor !== corridorId) continue;
    for (const h of b.hazards) {
      if (h.status !== 'CLEARED' && h.expiresMs > nowMs) out.push(h);
    }
  }
  return out;
}

/** Hazards first seen within the last 10 minutes (any status): the "alerts" KPI. */
export function recentAlertCount(
  history: Record<string, HazardState>,
  incidents: Record<string, IncidentEventX>,
  nowMs: number,
): number {
  const ids = new Set<string>();
  for (const h of Object.values(history))
    if (nowMs - h.firstSeenMs <= ALERT_WINDOW_MS) ids.add(h.hazardId);
  for (const i of Object.values(incidents))
    if (nowMs - i.openedMs <= ALERT_WINDOW_MS) ids.add(i.hazardId);
  return ids.size;
}

export interface LatencyStats {
  p50: number;
  p95: number;
  n: number;
}

/** Detect-to-map latency percentiles; null until there are enough samples to mean something. */
export function latencyStats(samples: readonly number[]): LatencyStats | null {
  if (samples.length < MIN_LATENCY_SAMPLES) return null;
  return { p50: percentile(samples, 0.5), p95: percentile(samples, 0.95), n: samples.length };
}

export interface FeedItem {
  key: string;
  kind: 'incident' | 'hazard';
  tMs: number;
  corridor: string;
  cw: string;
  chainageM: number;
  /** Head of the queue (tail + extent), for the camera. */
  headM: number;
  lat: number;
  lon: number;
  vehicles: number;
  status: string;
  demo: boolean;
  hazardId: string;
  /** Incidents only: id for POST /v1/incidents/{id}/ack, and who acknowledged it. */
  incidentId?: string;
  ackBy?: string;
  /** The full incident (status chips), incidents only. */
  incident?: IncidentEventX;
}

/** Incident feed: incidents first (they carry ack state), hazards without an incident next. */
export function buildFeed(
  history: Record<string, HazardState>,
  incidents: Record<string, IncidentEventX>,
  limit = 40,
): FeedItem[] {
  const items: FeedItem[] = [];
  const covered = new Set<string>();
  for (const i of Object.values(incidents)) {
    covered.add(i.hazardId);
    items.push({
      key: `inc:${i.incidentId}`,
      kind: 'incident',
      tMs: i.updatedMs,
      corridor: i.corridor,
      cw: i.cw,
      chainageM: i.chainageM,
      headM: history[i.hazardId]?.headChainageM ?? i.chainageM + Math.max(60, i.vehicles * 8),
      lat: i.lat,
      lon: i.lon,
      vehicles: i.vehicles,
      status: i.status,
      demo: i.demo,
      hazardId: i.hazardId,
      incidentId: i.incidentId,
      ...(i.ackBy ? { ackBy: i.ackBy } : {}),
      incident: i,
    });
  }
  for (const h of Object.values(history)) {
    if (covered.has(h.hazardId)) continue;
    items.push({
      key: `haz:${h.hazardId}`,
      kind: 'hazard',
      tMs: h.updatedMs,
      corridor: h.corridor,
      cw: h.cw,
      chainageM: h.tailChainageM,
      headM: h.headChainageM,
      lat: h.lat,
      lon: h.lon,
      vehicles: h.vehicles,
      status: h.status,
      demo: h.demo,
      hazardId: h.hazardId,
    });
  }
  // Open accidents first, then newest first.
  const rank = (i: FeedItem) => (i.incident?.accident && i.incident.status !== 'CLOSED' ? 1 : 0);
  return items.sort((a, b) => rank(b) - rank(a) || b.tMs - a.tMs).slice(0, limit);
}
