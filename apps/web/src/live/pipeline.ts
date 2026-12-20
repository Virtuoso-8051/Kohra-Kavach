/**
 * The live Drive pipeline (plan §6.1–6.3, §6.9). Pure TypeScript, no DOM: sensors, transport,
 * clock and bus are injected, so the same class runs in the app and in unit tests.
 *
 *   GPS fix / motion row -> HazardEventDetector (core: map matching, Kalman, CUSUM, stop detector)
 *     -> detection: `detect` line + HazardReport on kk/v1/rep/{corridor}/{cw}/{band} (QoS 1)
 *   1 Hz Telemetry on kk/v1/tel/{corridor}/{cw}/{band} (QoS 0)
 *   subscriptions: rep + haz for the current band and the next two (re-subscribed on band change),
 *     plus fog/{corridor}
 *   hazards: raw reports from other vehicles (FAST path) + fused HazardBand snapshots (CONFIRM)
 *     -> evaluateHazardsAhead + AlertStateMachine (core) -> AlertView frame on the bus
 *   every received report / hazard update -> LatencySample on kk/v1/lat/{sid} (QoS 0)
 */
import {
  AlertStateMachine,
  WALKING_TEST_ALERT_OVERRIDES,
  alertParams,
  evaluateHazardsAhead,
  hazardFromReport,
  safeSpeedMps,
  stoppingDistanceM,
  type AlertParams,
  type HazardLike,
} from '@kk/core/alert';
import {
  DEMO_DETECT_OVERRIDES,
  HazardEventDetector,
  WALKING_TEST_DETECT_OVERRIDES,
  buildHazardReport,
  detectParams,
  type HazardEvent,
} from '@kk/core/detect';
import {
  WALKING_TEST_GEO_OVERRIDES,
  carriagewayOf,
  geoParams,
  haversineM,
  lastBand,
  projectToPolyline,
  type MatchResult,
} from '@kk/core/geo';
import {
  FogState,
  HazardBand,
  HazardReport,
  LatencySample,
  Telemetry,
  bandOf,
  driverHazardTopics,
  topics,
  type AlertLevel,
  type Corridor,
  type HazardKind,
  type HazardState,
  type HazardStatus,
  type RecordingRole,
} from '@kk/core/protocol';
import { paramsView, ruleOf } from '../demo/demoFeed';
import type { AlertHazardView, AlertView, DriveFrame } from '../features/drive/types';
import type { EventBus } from '../lib/events/bus';
import { fogCategoryOf } from '../lib/fog';
import type { MotionValues, RecGpsLine } from './samples';
import type { LiveTransport } from './transport';

export type LiveMode = 'FIELD' | 'WALKING' | 'NORMAL';

/** Labelled override sets from the core registry (never edited constants). */
export function detectParamsFor(mode: LiveMode) {
  if (mode === 'FIELD') return detectParams(DEMO_DETECT_OVERRIDES);
  if (mode === 'WALKING') return detectParams(WALKING_TEST_DETECT_OVERRIDES);
  return detectParams();
}

/** Alert parameters per mode: walking pace needs the labelled walking-test override set. */
export function alertParamsFor(mode: LiveMode) {
  return mode === 'WALKING' ? alertParams(WALKING_TEST_ALERT_OVERRIDES) : alertParams();
}

export const LIVE_TUNING = {
  /**
   * A raw report (FAST path) stays an alert source this long after it arrived unless a fused
   * hazard covers it. ENGINEERING: equals the fusion association window (plan §6.4, 180 s).
   */
  fastHazardTtlMs: 180_000,
  /** A fused hazard within this distance of a raw report replaces it (fusion association, §6.4). */
  associateM: 200,
  telemetryIntervalMs: 1_000,
  /** Position is extrapolated from the last fix by at most this long (smooth countdown). */
  maxExtrapolateMs: 2_000,
  /** A manually chosen carriageway is used only within this distance of its centreline. */
  manualCwMaxDistM: 60,
  /** Unsent reports are kept and retried this long (fusion still benefits after a short outage). */
  reportQueueMaxAgeMs: 60_000,
  /** CONFIRM latency is measured only for updates this fresh (a retained snapshot is not a latency). */
  confirmLatencyMaxMs: 30_000,
  /**
   * A hazard within this distance of my own stop is a queue I am part of: never alert on it (field
   * walk 18 Dec: the lead was warned about its own stop). Only while I am still there: a stop is
   * forgotten once I have driven on (more than ownSpotM away at ownLeftSpeedMps or faster, the
   * fusion's memberLeaveRadiusM / memberMovingSpeedMps), and a hazard that merely lists me as a
   * reporter (I braked hard on the way to it, or stopped in it earlier) is mine only while I stand
   * within ownSpotM of it. Otherwise a stop ahead is a stop ahead: with the server fusion in the
   * loop, a follower that braked firmly 120 m short of a stopped vehicle joined its hazard, lost the
   * alert and heard "Road clear" while still rolling towards it (test/ownHazard.test.ts).
   */
  ownSpotM: 30,
  ownSpotMemoryMs: 600_000,
  ownLeftSpeedMps: 2,
  /**
   * A hazard tail closer than my GPS accuracy (clamped to this range) is at my position: I am in
   * it or passing it, so it is not "ahead".
   */
  selfRadiusMinM: 8,
  selfRadiusMaxM: 15,
  /** Fog mode turns on below this visibility (plan §6.6). */
  fogModeBelowM: 1_000,
  /**
   * Test modes (Field, Walking) forget a fused hazard whose last report is older than this, whatever
   * its status: takes are repeated on the same stretch within minutes, and on the 19 Dec road test
   * the previous take's stop (CONFIRMED / CLEARING, last report 284-314 s old, its phones long gone)
   * warned the next take. Normal journeys keep the fusion's own clearing (a real queue can stand
   * for many minutes). Equals the fast-path lifetime: in a test nothing older than 3 minutes alerts.
   */
  testHazardMaxAgeMs: 180_000,
} as const;

/** Clock of the pipeline: server-time estimate (Cristian) plus the current offset, if known. */
export interface LiveClock {
  serverNow(): number;
  readonly estimate: { offsetMs: number; rttMs: number } | null;
}

export interface LivePipelineOptions {
  corridor: Corridor;
  /**
   * Fog source when the corridor has no fog estimate of its own (a nodal-zone street): the fog of
   * this corridor is used, worst band (the zone is a few km across, so its fog is one estimate).
   */
  fogCorridor?: string;
  mode: LiveMode;
  role: RecordingRole;
  sid: string;
  transport: LiveTransport;
  clock: LiveClock;
  bus: EventBus;
  newId: () => string;
  /** Device clock (ms). */
  now?: () => number;
  /** Carriageway chosen by the user (null = automatic map matching). */
  cwOverride?: string | null;
  alertParams?: AlertParams;
  onDetect?: (ev: HazardEvent, published: boolean) => void;
}

export interface LivePosition {
  cw: string;
  chainageM: number;
  band: number;
  matchConf: number;
  lat: number;
  lon: number;
  distanceM: number;
  bearingDeg: number;
  manual: boolean;
}

export interface LiveStats {
  fixes: number;
  motionRows: number;
  detections: number;
  reportsSent: number;
  reportsQueued: number;
  reportsDropped: number;
  telemetrySent: number;
  repsReceived: number;
  hazBandsReceived: number;
  latencySent: number;
  lastLatency: { path: 'FAST' | 'CONFIRM'; ms: number } | null;
  lastDetect: { kind: HazardKind; tMs: number; published: boolean } | null;
  hazardsKnown: number;
  subscribedBands: number[];
  position: LivePosition | null;
  visibilityM: number | null;
  speedMps: number;
  detectMode: 'FUSED' | 'GPS_ONLY';
  calibrated: boolean;
}

interface BookHazard {
  like: HazardLike;
  kind: HazardKind;
  status: HazardStatus;
  confidence: number;
  vehicles: number;
  firstSeenMs: number;
  path: 'FAST' | 'CONFIRM';
  /** Phones behind this hazard: the reporter (FAST) or the fused reporters (CONFIRM; may be empty). */
  sids: readonly string[];
}

/** Where this phone reported its own stop (snapped position), and when. */
interface OwnStop {
  cw: string;
  chainageM: number;
  lat: number;
  lon: number;
  tMs: number;
}

/** Hazards known to this phone: raw reports (FAST) and fused band snapshots (CONFIRM). */
export class HazardBook {
  private readonly reps = new Map<string, { report: HazardReport; receivedMs: number }>();
  private readonly bands = new Map<string, HazardState[]>();
  private readonly firstSeen = new Map<string, number>();

  addRep(r: HazardReport, nowMs: number): void {
    if (!this.reps.has(r.eventId)) this.reps.set(r.eventId, { report: r, receivedMs: nowMs });
  }

  setBand(b: HazardBand, nowMs: number): void {
    this.bands.set(`${b.cw}/${b.band}`, b.hazards);
    for (const h of b.hazards)
      if (!this.firstSeen.has(h.hazardId)) this.firstSeen.set(h.hazardId, nowMs);
  }

  /**
   * Hazards to evaluate. `isOwn` marks fused hazards this phone is part of: they are not returned,
   * but still cover raw reports (I am in that queue). A CANDIDATE whose last report is older than
   * the fast-path lifetime is stale (e.g. left over from an earlier take): ignored entirely, and so
   * is any fused hazard whose last report is older than `maxReportAgeMs` (test modes).
   */
  list(
    nowMs: number,
    isOwn: (h: HazardState) => boolean = () => false,
    maxReportAgeMs: number | null = null,
  ): BookHazard[] {
    const fused: HazardState[] = [];
    for (const hs of this.bands.values())
      for (const h of hs) {
        if (h.expiresMs <= nowMs) continue;
        const reportAgeMs = nowMs - h.lastReportTDetectMs;
        if (h.status === 'CANDIDATE' && reportAgeMs > LIVE_TUNING.fastHazardTtlMs) continue;
        if (maxReportAgeMs !== null && reportAgeMs > maxReportAgeMs) continue;
        fused.push(h);
      }
    const out: BookHazard[] = [];
    for (const h of fused) {
      if (h.status === 'CLEARED' || isOwn(h)) continue;
      out.push({
        like: h,
        kind: h.kinds[0] ?? 'STOPPED',
        status: h.status,
        confidence: h.confidence,
        vehicles: h.vehicles,
        firstSeenMs: this.firstSeen.get(h.hazardId) ?? nowMs,
        path: 'CONFIRM',
        sids: h.reporterSids ?? [],
      });
    }
    for (const [id, { report: r, receivedMs }] of this.reps) {
      if (nowMs - receivedMs > LIVE_TUNING.fastHazardTtlMs) {
        this.reps.delete(id);
        continue;
      }
      // A fused hazard (even a cleared one) that covers this report replaces it.
      const covered = fused.some(
        (h) =>
          h.lastEventId === r.eventId ||
          (h.cw === r.cw &&
            r.chainageM >= h.tailChainageM - LIVE_TUNING.associateM &&
            r.chainageM <= h.headChainageM + LIVE_TUNING.associateM),
      );
      if (covered) continue;
      out.push({
        like: hazardFromReport(r),
        kind: r.kind,
        status: 'CANDIDATE',
        confidence: r.eventConf,
        vehicles: 1,
        firstSeenMs: receivedMs,
        path: 'FAST',
        sids: [r.sid],
      });
    }
    return out;
  }
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const RANK: Record<AlertLevel, number> = { NONE: 0, ADVISORY: 1, WARNING: 2, CRITICAL: 3 };

/** Bounded set of recently seen keys (dedupe of QoS 1 redeliveries). */
class RecentKeys {
  private readonly set = new Set<string>();
  constructor(private readonly max = 1000) {}
  /** True if new. */
  add(key: string): boolean {
    if (this.set.has(key)) return false;
    this.set.add(key);
    if (this.set.size > this.max) this.set.delete(this.set.values().next().value as string);
    return true;
  }
}

export class LivePipeline {
  private readonly o: LivePipelineOptions;
  private readonly now: () => number;
  private readonly detector: HazardEventDetector;
  private readonly params: AlertParams;
  private readonly machine: AlertStateMachine;
  private readonly book = new HazardBook();
  private readonly subs = new Map<string, () => void>();
  private readonly seenRep = new RecentKeys();
  private readonly seenConfirm = new RecentKeys();
  private readonly ownIds = new Set<string>();
  /** My own STOPPED reports that I have not driven on from (see LIVE_TUNING.ownSpotM). */
  private ownSpots: OwnStop[] = [];
  private fogOff: (() => void) | null = null;
  private fog: FogState | null = null;
  private lastFix: RecGpsLine | null = null;
  private subKey: string | null = null;
  private seq = 0;
  private queue: Array<{ topic: string; report: HazardReport; queuedMs: number }> = [];
  private lastTelMs = 0;
  private lastLevel: AlertLevel = 'NONE';
  private lastAtShownMs = 0;
  /** Other phones in my own vehicle right now (set by the session from telemetry, see coLocation.ts). */
  private coLocated: ReadonlySet<string> = new Set();
  private readonly startedMs: number;
  private disposed = false;
  private readonly s: LiveStats = {
    fixes: 0,
    motionRows: 0,
    detections: 0,
    reportsSent: 0,
    reportsQueued: 0,
    reportsDropped: 0,
    telemetrySent: 0,
    repsReceived: 0,
    hazBandsReceived: 0,
    latencySent: 0,
    lastLatency: null,
    lastDetect: null,
    hazardsKnown: 0,
    subscribedBands: [],
    position: null,
    visibilityM: null,
    speedMps: 0,
    detectMode: 'GPS_ONLY',
    calibrated: false,
  };

  constructor(o: LivePipelineOptions) {
    this.o = o;
    this.now = o.now ?? (() => Date.now());
    this.startedMs = this.now();
    this.params = o.alertParams ?? alertParamsFor(o.mode);
    this.machine = new AlertStateMachine(this.params);
    this.detector = new HazardEventDetector({
      clock: () => Math.round(o.clock.serverNow()),
      newId: o.newId,
      params: detectParamsFor(o.mode),
      corridor: o.corridor,
      ...(o.mode === 'WALKING' ? { geoParams: geoParams(WALKING_TEST_GEO_OVERRIDES) } : {}),
    });
    const fogId = o.fogCorridor ?? o.corridor.id;
    this.fogOff = o.transport.subscribe(topics.fog(fogId), FogState, (f) => {
      if (f.corridor === fogId) this.fog = f;
    });
  }

  get demo(): boolean {
    return this.o.mode !== 'NORMAL';
  }

  /**
   * Phones that are in my own vehicle (or alongside, moving like me) right now: their stop and
   * hard-brake reports are about my own vehicle, so they never alert me (owner's two-phone car,
   * 19 Dec). Called by the session before every tick; an empty set changes nothing.
   */
  setCoLocated(sids: ReadonlySet<string>): void {
    this.coLocated = sids;
  }

  stats(): LiveStats {
    return { ...this.s, subscribedBands: [...this.s.subscribedBands] };
  }

  dispose(): void {
    this.disposed = true;
    for (const off of this.subs.values()) off();
    this.subs.clear();
    this.fogOff?.();
    this.fogOff = null;
  }

  onGps(fix: RecGpsLine): void {
    if (this.disposed) return;
    this.s.fixes++;
    this.lastFix = fix;
    this.handle(this.detector.push(fix));
    const pos = this.position();
    this.s.position = pos;
    if (pos) this.updateSubscriptions(pos);
  }

  onMotion(tMs: number, v: MotionValues): void {
    if (this.disposed) return;
    this.s.motionRows++;
    this.handle(
      this.detector.push({
        type: 'motion',
        t0Ms: tMs,
        rows: [[0, v[0], v[1], v[2], v[3], v[4], v[5]]],
      }),
    );
  }

  /** Periodic step (about 4 Hz): alert evaluation, telemetry, queued reports. Returns the frame. */
  tick(): DriveFrame {
    const nowMs = this.now();
    const serverMs = this.o.clock.serverNow();
    this.flushQueue(nowMs);
    const snap = this.detector.snapshot();
    this.s.detectMode = snap.mode;
    this.s.calibrated = snap.calibration.ready;
    const speed = clamp(this.lastFix ? snap.speedMps : 0, 0, 80);
    this.s.speedMps = speed;
    const pos = this.position();
    this.s.position = pos;

    const visibilityM = pos ? this.visibilityAt(pos) : null;
    this.s.visibilityM = visibilityM;
    const fogMode = visibilityM !== null && visibilityM < LIVE_TUNING.fogModeBelowM;
    this.detector.setFogMode(fogMode);

    let chainageNow: number | null = null;
    if (pos && this.lastFix) {
      const ageMs = clamp(nowMs - this.lastFix.tMs, 0, LIVE_TUNING.maxExtrapolateMs);
      const cw = carriagewayOf(this.o.corridor, pos.cw);
      chainageNow = clamp(pos.chainageM + (speed * ageMs) / 1000, 0, cw?.lengthM ?? Infinity);
    }

    // My own stops: forgotten after ownSpotMemoryMs, or once I have driven on from them (along the
    // road when I am matched to that carriageway, else in a straight line).
    const fixNow = this.lastFix;
    const drivenOn = (o: OwnStop): boolean => {
      if (speed < LIVE_TUNING.ownLeftSpeedMps) return false;
      if (pos && chainageNow !== null && pos.cw === o.cw)
        return Math.abs(chainageNow - o.chainageM) > LIVE_TUNING.ownSpotM;
      return (
        fixNow !== null && haversineM(fixNow.lat, fixNow.lon, o.lat, o.lon) > LIVE_TUNING.ownSpotM
      );
    };
    this.ownSpots = this.ownSpots.filter(
      (o) => nowMs - o.tMs <= LIVE_TUNING.ownSpotMemoryMs && !drivenOn(o),
    );
    const at = (cwId: string, chainageM: number, h: HazardState) =>
      cwId === h.cw &&
      chainageM >= h.tailChainageM - LIVE_TUNING.ownSpotM &&
      chainageM <= h.headChainageM + LIVE_TUNING.ownSpotM;
    const isOwn = (h: HazardState) =>
      // I stopped here and have not driven on: I am in this queue.
      this.ownSpots.some((o) => at(o.cw, o.chainageM, h)) ||
      // I reported into it, I am at it and I am not driving (also covers a pipeline rebuilt on a
      // street switch). While I am still driving, a stop ahead warns me whoever reported it.
      (((h.reporterSids?.includes(this.o.sid) ?? false) || this.ownIds.has(h.lastEventId)) &&
        speed < LIVE_TUNING.ownLeftSpeedMps &&
        pos !== null &&
        chainageNow !== null &&
        at(pos.cw, chainageNow, h));
    const selfR = clamp(
      this.lastFix?.accuracyM ?? LIVE_TUNING.selfRadiusMaxM,
      LIVE_TUNING.selfRadiusMinM,
      LIVE_TUNING.selfRadiusMaxM,
    );
    const co = this.coLocated;
    const hazards = this.book
      .list(serverMs, isOwn, this.demo ? LIVE_TUNING.testHazardMaxAgeMs : null)
      .filter(
        (h) =>
          // Reported only by phones in my own vehicle: not a vehicle ahead of me.
          !(h.sids.length > 0 && h.sids.every((sid) => sid === this.o.sid || co.has(sid))),
      )
      .filter(
        (h) =>
          !pos ||
          chainageNow === null ||
          h.like.cw !== pos.cw ||
          h.like.tailChainageM - chainageNow > selfR ||
          h.like.tailChainageM - chainageNow <= 0,
      );
    this.s.hazardsKnown = hazards.length;
    const ev = evaluateHazardsAhead(
      { cw: pos?.cw ?? '', chainageM: chainageNow ?? 0, speedMps: speed },
      pos ? hazards.map((h) => h.like) : [],
      visibilityM,
      this.params,
    );
    const upd = this.machine.update(ev, nowMs);
    if (RANK[ev.level] >= RANK[upd.level]) this.lastAtShownMs = nowMs;
    const near = ev.hazard ?? ev.assessments[0] ?? null;
    const book = near ? hazards.find((h) => h.like.hazardId === near.hazardId) : undefined;
    const p = this.params;
    const fogSafe =
      visibilityM !== null
        ? safeSpeedMps(visibilityM, p.reactionTimeS, p.decelSafeSpeedMps2)
        : Infinity;
    const hazardView: AlertHazardView | null =
      near && book
        ? {
            hazardId: book.like.hazardId,
            kind: book.kind,
            status: book.status,
            confidence: book.confidence,
            vehicles: book.vehicles,
            tailChainageM: book.like.tailChainageM,
            tailSpeedMps: book.like.tailSpeedMps,
            firstSeenS: Math.max(
              0,
              (book.firstSeenMs - (serverMs - (nowMs - this.startedMs))) / 1000,
            ),
            path: book.path,
          }
        : null;
    const alert: AlertView = {
      level: upd.level,
      targetLevel: ev.level,
      rule: ruleOf(near ?? undefined, ev.level),
      holdRemainingS:
        RANK[ev.level] < RANK[upd.level]
          ? Math.max(0, p.deescalateHoldS - (nowMs - this.lastAtShownMs) / 1000)
          : null,
      hazard: hazardView,
      speedMps: speed,
      gapM: near ? near.gapM : null,
      tailSpeedMps: near ? near.tailSpeedMps : 0,
      visibilityM: visibilityM ?? Infinity,
      timeToTailS: near?.timeToTailS ?? Infinity,
      effectiveDistanceM: near?.effectiveDistanceM ?? Infinity,
      stopComfortM:
        near?.stopDistComfortM ?? stoppingDistanceM(speed, p.reactionTimeS, p.decelComfortMps2),
      stopEmergencyM:
        near?.stopDistEmergencyM ?? stoppingDistanceM(speed, p.reactionTimeS, p.decelEmergencyMps2),
      safeSpeedMps: fogSafe,
      params: paramsView(p),
      explanation: near?.explanation ?? null,
      source: 'LIVE',
    };

    if (upd.changed || upd.cues.length > 0) {
      this.o.bus.emit({
        type: 'alert',
        tMs: nowMs,
        level: upd.level,
        ...(near ? { hazardId: near.hazardId, distanceM: Math.round(near.gapM) } : {}),
        detail: {
          rule: alert.rule,
          targetLevel: ev.level,
          previous: upd.previous,
          speedMps: Math.round(speed * 100) / 100,
          path: book?.path ?? null,
          cues: upd.cues.map((c) => c.thresholdM),
          demo: this.demo,
        },
      });
    }
    this.lastLevel = upd.level;

    if (pos && chainageNow !== null && nowMs - this.lastTelMs >= LIVE_TUNING.telemetryIntervalMs) {
      this.lastTelMs = nowMs;
      this.sendTelemetry(pos, chainageNow, speed, snap.accelMps2, fogMode, serverMs);
    }

    const loc = this.lastFix ? { lat: this.lastFix.lat, lon: this.lastFix.lon } : null;
    const cwInfo = pos ? carriagewayOf(this.o.corridor, pos.cw) : undefined;
    return {
      tMs: nowMs - this.startedMs,
      phase: 'live',
      playbackRate: 1,
      speedMps: speed,
      accelMps2: snap.accelMps2,
      chainageM: chainageNow ?? 0,
      corridorName: cwInfo ? `${this.o.corridor.name} · ${cwInfo.towards}` : this.o.corridor.name,
      visibilityM: visibilityM ?? Infinity,
      fogCategory: visibilityM !== null ? fogCategoryOf(visibilityM) : 'CLEAR',
      fogSource: visibilityM !== null ? 'METAR' : 'UNKNOWN',
      safeSpeedMps: fogSafe,
      location: loc ?? this.corridorCentre(),
      alert,
    };
  }

  /** Current alert level after hysteresis. */
  get level(): AlertLevel {
    return this.lastLevel;
  }

  // ---------------------------------------------------------------- internals

  private corridorCentre(): { lat: number; lon: number } {
    const [a, b, c, d] = this.o.corridor.bbox;
    return { lat: (b + d) / 2, lon: (a + c) / 2 };
  }

  private visibilityAt(pos: LivePosition): number | null {
    const f = this.fog;
    if (!f) return null;
    if (this.o.fogCorridor) {
      // Proxy fog (zone street): the worst visibility of the zone's fog corridor.
      let worst: number | null = null;
      for (const b of f.bands) if (worst === null || b.visibilityM < worst) worst = b.visibilityM;
      return worst;
    }
    const band = f.bands.find((b) => b.cw === pos.cw && b.band === pos.band);
    return band ? band.visibilityM : null;
  }

  /** My position on the corridor: core map matching, or the user's carriageway choice. */
  private position(): LivePosition | null {
    const fix = this.lastFix;
    if (!fix) return null;
    const m = this.detector.lastMatch;
    const override = this.o.cwOverride ?? null;
    if (override && (!m || m.cw !== override)) {
      const proj = this.project(override, fix.lat, fix.lon);
      if (proj) return proj;
      return null;
    }
    if (!m) return null;
    return {
      cw: m.cw,
      chainageM: m.chainageM,
      band: m.band,
      matchConf: m.matchConf,
      lat: m.lat,
      lon: m.lon,
      distanceM: m.distanceM,
      bearingDeg: m.bearingDeg,
      manual: false,
    };
  }

  private project(cwId: string, lat: number, lon: number): LivePosition | null {
    const cw = carriagewayOf(this.o.corridor, cwId);
    if (!cw) return null;
    const p = projectToPolyline(cw, lat, lon);
    if (p.distanceM > LIVE_TUNING.manualCwMaxDistM) return null;
    const chainageM = clamp(p.chainageM, 0, cw.lengthM);
    return {
      cw: cwId,
      chainageM,
      band: bandOf(chainageM),
      // The user chose the carriageway; the matcher's probability is about another one.
      matchConf: 0.5,
      lat: p.lat,
      lon: p.lon,
      distanceM: p.distanceM,
      bearingDeg: p.segBearingDeg,
      manual: true,
    };
  }

  private updateSubscriptions(pos: LivePosition): void {
    const key = `${pos.cw}/${pos.band}`;
    if (key === this.subKey) return;
    this.subKey = key;
    const cw = carriagewayOf(this.o.corridor, pos.cw);
    if (!cw) return;
    const wanted = driverHazardTopics(this.o.corridor.id, pos.cw, pos.band, lastBand(cw));
    for (const [topic, off] of this.subs) {
      if (!wanted.includes(topic)) {
        off();
        this.subs.delete(topic);
      }
    }
    for (const topic of wanted) {
      if (this.subs.has(topic)) continue;
      const isRep = topic.includes('/rep/');
      const off = isRep
        ? this.o.transport.subscribe(topic, HazardReport, (r) => this.onRep(r))
        : this.o.transport.subscribe(topic, HazardBand, (b) => this.onHazBand(b));
      this.subs.set(topic, off);
    }
    this.s.subscribedBands = [
      ...new Set(wanted.map((t) => Number(t.slice(t.lastIndexOf('/') + 1)))),
    ];
  }

  private onRep(r: HazardReport): void {
    if (this.disposed || r.sid === this.o.sid || r.corridor !== this.o.corridor.id) return;
    if (!this.seenRep.add(r.eventId)) return;
    const serverMs = this.o.clock.serverNow();
    this.s.repsReceived++;
    this.book.addRep(r, serverMs);
    this.latency('FAST', r.eventId, serverMs - r.tDetectMs, r.demo);
  }

  private onHazBand(b: HazardBand): void {
    if (this.disposed || b.corridor !== this.o.corridor.id) return;
    const serverMs = this.o.clock.serverNow();
    this.s.hazBandsReceived++;
    this.book.setBand(b, serverMs);
    for (const h of b.hazards) {
      if (!this.seenConfirm.add(`${h.hazardId}:${h.lastEventId}`)) continue;
      const ms = serverMs - h.lastReportTDetectMs;
      if (ms <= LIVE_TUNING.confirmLatencyMaxMs) this.latency('CONFIRM', h.lastEventId, ms, h.demo);
    }
  }

  private latency(path: 'FAST' | 'CONFIRM', eventId: string, rawMs: number, demo: boolean): void {
    const est = this.o.clock.estimate;
    const latencyMs = Math.round(rawMs);
    this.s.lastLatency = { path, ms: latencyMs };
    if (!est) {
      this.note(`latency ${path} ${eventId} ${latencyMs} ms not published: clock offset unknown`);
      return;
    }
    if (latencyMs < -5_000 || latencyMs > 120_000) {
      this.note(`latency ${path} ${eventId} ${latencyMs} ms out of range, not published`);
      return;
    }
    const sample: LatencySample = {
      v: 1,
      type: 'lat',
      sid: this.o.sid,
      path,
      eventId,
      latencyMs,
      clockOffsetMs: clamp(Math.round(est.offsetMs), -3_600_000, 3_600_000),
      rttMs: clamp(Math.round(est.rttMs), 0, 60_000),
      demo: demo || this.demo,
      tMs: Math.round(this.o.clock.serverNow()),
    };
    if (!this.o.transport.connected()) {
      this.note(`latency ${path} ${eventId} ${latencyMs} ms not published: offline`);
      return;
    }
    this.o.transport
      .publish(topics.lat(this.o.sid), LatencySample, sample, { qos: 0 })
      .then(() => this.s.latencySent++)
      .catch((err: unknown) => this.note(`latency publish failed: ${String(err)}`));
  }

  private handle(events: HazardEvent[]): void {
    for (const ev of events) this.onEvent(ev);
  }

  private onEvent(ev: HazardEvent): void {
    this.s.detections++;
    const match = this.reportMatch(ev);
    this.o.bus.emit({
      type: 'detect',
      tMs: this.now(),
      event: {
        eventId: ev.eventId,
        kind: ev.kind,
        peakDecelMps2: ev.peakDecelMps2,
        speedBeforeMps: ev.speedBeforeMps,
        speedMps: ev.speedMps,
        eventConf: ev.eventConf,
        tDetectMs: ev.tDetectMs,
        tSampleMs: ev.tSampleMs,
        mode: ev.mode,
        fogMode: ev.fogMode,
        detectorMatch: ev.match
          ? { cw: ev.match.cw, chainageM: ev.match.chainageM, matchConf: ev.match.matchConf }
          : null,
        reportMatch: match
          ? { cw: match.cw, chainageM: match.chainageM, manual: match !== ev.match }
          : null,
      },
    });
    let report: HazardReport | null = null;
    try {
      report = match
        ? buildHazardReport(
            { ...ev, match },
            {
              sid: this.o.sid,
              src: 'phone',
              corridor: this.o.corridor.id,
              demo: this.demo,
              seq: this.seq++,
            },
          )
        : null;
    } catch (err) {
      this.note(`report for ${ev.eventId} invalid: ${String(err).slice(0, 300)}`);
    }
    if (!report) {
      this.note(`${ev.kind} detected off the corridor: not reported`);
      this.s.lastDetect = { kind: ev.kind, tMs: this.now(), published: false };
      this.o.onDetect?.(ev, false);
      return;
    }
    this.s.lastDetect = { kind: ev.kind, tMs: this.now(), published: true };
    this.ownIds.add(report.eventId);
    if (report.kind === 'STOPPED')
      this.ownSpots.push({
        cw: report.cw,
        chainageM: report.chainageM,
        lat: report.lat,
        lon: report.lon,
        tMs: this.now(),
      });
    this.queue.push({
      topic: topics.rep(report.corridor, report.cw, report.band),
      report,
      queuedMs: this.now(),
    });
    this.s.reportsQueued = this.queue.length;
    this.flushQueue(this.now());
    this.o.onDetect?.(ev, true);
  }

  /** The detector's match, or the event re-projected onto the user's chosen carriageway. */
  private reportMatch(ev: HazardEvent): MatchResult | null {
    const override = this.o.cwOverride ?? null;
    if (!override || ev.match?.cw === override) return ev.match;
    const fix = this.lastFix;
    if (!fix) return ev.match;
    const p = this.project(override, ev.match?.lat ?? fix.lat, ev.match?.lon ?? fix.lon);
    if (!p) return ev.match;
    return {
      cw: p.cw,
      chainageM: p.chainageM,
      band: p.band,
      matchConf: ev.match ? Math.max(0.5, ev.match.matchConf) : 0.5,
      lat: p.lat,
      lon: p.lon,
      distanceM: p.distanceM,
      lateralOffsetM: 0,
      bearingDeg: p.bearingDeg,
      tMs: ev.tSampleMs,
    };
  }

  private sending = false;

  private flushQueue(nowMs: number): void {
    if (this.sending || this.queue.length === 0) return;
    const fresh = this.queue.filter((q) => nowMs - q.queuedMs <= LIVE_TUNING.reportQueueMaxAgeMs);
    const dropped = this.queue.length - fresh.length;
    if (dropped > 0) {
      this.s.reportsDropped += dropped;
      this.note(`${dropped} hazard report(s) dropped: not sent within 60 s`);
    }
    this.queue = fresh;
    this.s.reportsQueued = this.queue.length;
    if (!this.o.transport.connected() || this.queue.length === 0) return;
    const item = this.queue[0]!;
    this.sending = true;
    this.o.transport
      .publish(item.topic, HazardReport, item.report, { qos: 1 })
      .then(() => {
        this.queue = this.queue.filter((q) => q !== item);
        this.s.reportsSent++;
      })
      .catch((err: unknown) =>
        this.note(`report publish failed (will retry): ${String(err).slice(0, 200)}`),
      )
      .finally(() => {
        this.sending = false;
        this.s.reportsQueued = this.queue.length;
        if (this.queue.length > 0 && this.o.transport.connected()) this.flushQueue(this.now());
      });
  }

  private sendTelemetry(
    pos: LivePosition,
    chainageM: number,
    speed: number,
    accel: number,
    fogMode: boolean,
    serverMs: number,
  ): void {
    if (!this.o.transport.connected()) return;
    const heading = this.lastFix?.headingDeg ?? pos.bearingDeg;
    const band = bandOf(chainageM);
    const tel: Telemetry = {
      v: 1,
      type: 'tel',
      sid: this.o.sid,
      src: 'phone',
      corridor: this.o.corridor.id,
      cw: pos.cw,
      band,
      chainageM: Math.round(chainageM * 10) / 10,
      lat: this.lastFix?.lat ?? pos.lat,
      lon: this.lastFix?.lon ?? pos.lon,
      speedMps: Math.round(clamp(speed, 0, 80) * 100) / 100,
      accelMps2: Math.round(clamp(accel, -20, 20) * 100) / 100,
      headingDeg: (((Math.round(heading * 10) / 10) % 360) + 360) % 360,
      matchConf: clamp(pos.matchConf, 0, 1),
      fogMode,
      demo: this.demo,
      tMs: Math.round(serverMs),
    };
    this.o.transport
      .publish(topics.tel(tel.corridor, tel.cw, band), Telemetry, tel, { qos: 0 })
      .then(() => this.s.telemetrySent++)
      .catch(() => undefined);
  }

  private note(text: string): void {
    this.o.bus.emit({ type: 'note', tMs: this.now(), text: text.slice(0, 500) });
  }
}
