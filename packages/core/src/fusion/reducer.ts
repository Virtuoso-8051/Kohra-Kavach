/**
 * Server hazard fusion (plan §3.4, §6.4) as a pure reducer. The state is plain JSON (no Maps, no
 * classes) so the fusion Lambda can store it in DynamoDB and replays reproduce it exactly.
 *
 * Confidence in log-odds with exponential decay:
 *   L(t) = L0 + sum_i w_i r_i exp(-(t - t_i) / tau),   p = sigmoid(L)
 * Each piece of evidence is keyed (one per reporter and kind, one per passing vehicle, one per member
 * moving again), so a single phone can never push a hazard up by repeating itself.
 *
 * Status machine:
 *   CANDIDATE -> CONFIRMED          p > confirmProbability
 *   CONFIRMED <-> GROWING           tail speed < -growingTailSpeedMps (queue growing upstream)
 *   CONFIRMED/GROWING -> CLEARING   clearing evidence present and p <= confirmProbability, or p < clearingProbability
 *   CLEARING -> CONFIRMED           a new positive report lifts p above confirmProbability
 *   any -> CLEARED                  p < clearedProbability, positive support < supportFloorLogOdds,
 *                                   or no new report for hardTtlS
 * CLEARED hazards stay for clearedRetentionS (so clients see the transition), then are removed.
 *
 * Chainage increases downstream: tail (most upstream stopped member) <= head.
 */
import { HazardBand, HazardState } from '../protocol/messages.js';
import type { HazardKind, HazardReport, HazardStatus } from '../protocol/messages.js';
import type { Source } from '../protocol/ids.js';
import { bandOf } from '../protocol/topics.js';
import { fusionParams, isIgnoredCorridor } from './params.js';
import type { FusionParams } from './params.js';

const HAZARD_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
/** Negative evidence smaller than this (after decay) no longer counts as "clearing evidence present". */
const NEGATIVE_EPS = 0.01;

export interface Evidence {
  readonly tMs: number;
  /** Signed log-odds contribution before decay (w_i * r_i, or a clearing weight). */
  readonly weight: number;
}

export interface FusionMember {
  readonly sid: string;
  readonly kind: HazardKind;
  readonly chainageM: number;
  readonly lat: number;
  readonly lon: number;
  readonly tMs: number;
  /** Reported STOPPED/OPS, or seen stopped in telemetry. */
  readonly stopped: boolean;
  /**
   * Left the hazard: seen faster than memberMovingSpeedMps or further than memberLeaveRadiusM from
   * its report position. Members that left do not shape head and tail. `chainageM` stays the
   * report (stop) position: sightings never move a member, so the hazard cannot walk with a phone.
   */
  readonly moving: boolean;
}

export interface TailPoint {
  readonly tMs: number;
  readonly chainageM: number;
}

export interface FusedHazard {
  readonly hazardId: string;
  readonly corridor: string;
  readonly cw: string;
  readonly status: HazardStatus;
  readonly headChainageM: number;
  readonly tailChainageM: number;
  readonly tailSpeedMps: number;
  readonly lat: number;
  readonly lon: number;
  readonly firstSeenMs: number;
  /** Last time the public snapshot changed. */
  readonly updatedMs: number;
  /** Time of the last positive report (association age and hard TTL). */
  readonly lastReportMs: number;
  readonly lastReportTDetectMs: number;
  readonly lastEventId: string;
  readonly demo: boolean;
  readonly clearedMs: number | null;
  /**
   * Since when no stopped member remains after a member left (null/absent = not orphaned).
   * Optional so states stored before this field existed still load.
   */
  readonly orphanSinceMs?: number | null;
  /** Reached CONFIRMED at least once (optional for states stored before this field existed). */
  readonly everConfirmed?: boolean;
  readonly evidence: Readonly<Record<string, Evidence>>;
  readonly members: Readonly<Record<string, FusionMember>>;
  readonly tailTrack: readonly TailPoint[];
  /** Confidence and signature at the last reported change (drives `changed` in tick). */
  readonly publishedConfidence: number;
  readonly publishedSig: string;
  /** Optimistic-concurrency version, incremented on every reported change. */
  readonly version: number;
}

export interface VacatedBand {
  readonly corridor: string;
  readonly cw: string;
  readonly band: number;
  readonly tMs: number;
}

export interface FusionState {
  readonly hazards: Readonly<Record<string, FusedHazard>>;
  /** eventId -> time first seen (dedupe). */
  readonly seen: Readonly<Record<string, number>>;
  /** Bands that recently lost their last hazard: published empty so retained topics are cleared. */
  readonly vacated: readonly VacatedBand[];
}

export type ReportOutcome =
  | 'NEW'
  | 'JOINED'
  | 'DUPLICATE'
  | 'IGNORED_CORRIDOR'
  | 'STALE'
  | 'FUTURE'
  | 'FOG_ONLY'
  | 'LOW_CONFIDENCE';

export interface FusionResult {
  readonly state: FusionState;
  /** Public snapshots of hazards whose published state changed (including those now CLEARED). */
  readonly changed: HazardState[];
  /** Hazards dropped from state (CLEARED past retention): delete them from storage. */
  readonly removed: string[];
}

export interface ReportResult extends FusionResult {
  readonly outcome: ReportOutcome;
  readonly hazardId: string | null;
}

/** Clearing / support evidence from the flow analyzer. */
export type FusionObservation =
  | {
      /** A vehicle crossed the hazard head (upstream to downstream) at `speedMps`. */
      readonly type: 'pass';
      readonly hazardId: string;
      readonly sid: string;
      readonly speedMps: number;
      readonly tMs: number;
    }
  | {
      /** Latest telemetry of a vehicle; fusion checks whether it is a member (moving / still stopped). */
      readonly type: 'sighting';
      readonly sid: string;
      readonly corridor: string;
      readonly cw: string;
      readonly chainageM: number;
      readonly lat: number;
      readonly lon: number;
      readonly speedMps: number;
      readonly tMs: number;
    };

export interface ReportOptions {
  /** Reporter reliability r_i in [0, 1]; defaults by message source. */
  readonly reliability?: number;
}

export type IdFactory = () => string;

// ---------------------------------------------------------------------------------------------
// Math helpers

export function sigmoid(x: number): number {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

export function logit(p: number): number {
  return Math.log(p / (1 - p));
}

/** Log-odds weight w of a report kind. */
export function kindWeight(kind: HazardKind, params: FusionParams = fusionParams()): number {
  switch (kind) {
    case 'STOPPED':
      return params.weightStopped;
    case 'HARD_BRAKE':
      return params.weightHardBrake;
    case 'SLOWDOWN':
      return params.weightSlowdown;
    case 'MANUAL_FOG':
      return params.weightManualFog;
    case 'OPS':
      return params.weightOps;
  }
}

/** Default reporter reliability r by message source. */
export function sourceReliability(src: Source, params: FusionParams = fusionParams()): number {
  switch (src) {
    case 'phone':
      return params.reliabilityPhone;
    case 'ghost':
      return params.reliabilityGhost;
    case 'telematics':
      return params.reliabilityTelematics;
    case 'ops':
      return params.reliabilityOps;
  }
}

function decayed(e: Evidence, nowMs: number, tauS: number): number {
  const dtS = Math.max(0, nowMs - e.tMs) / 1000;
  return e.weight * Math.exp(-dtS / tauS);
}

/** L(t) = L0 + sum of decayed evidence. */
export function logOddsAt(
  evidence: Readonly<Record<string, Evidence>>,
  nowMs: number,
  params: FusionParams = fusionParams(),
): number {
  let L = params.priorLogOdds;
  for (const e of Object.values(evidence)) L += decayed(e, nowMs, params.decayTauS);
  return L;
}

/** Sum of decayed positive evidence only ("support"). */
export function supportAt(
  evidence: Readonly<Record<string, Evidence>>,
  nowMs: number,
  params: FusionParams = fusionParams(),
): number {
  let s = 0;
  for (const e of Object.values(evidence)) if (e.weight > 0) s += decayed(e, nowMs, params.decayTauS);
  return s;
}

function negativeAt(evidence: Readonly<Record<string, Evidence>>, nowMs: number, tauS: number): number {
  let s = 0;
  for (const e of Object.values(evidence)) if (e.weight < 0) s += decayed(e, nowMs, tauS);
  return s;
}

/** p = sigmoid(L(t)). Pass a whole FusedHazard to get the single-reporter CANDIDATE decay. */
export function confidenceAt(
  h: Pick<FusedHazard, 'evidence'> & Partial<Pick<FusedHazard, 'status' | 'members' | 'everConfirmed'>>,
  nowMs: number,
  params: FusionParams = fusionParams(),
): number {
  return sigmoid(logOddsAt(h.evidence, nowMs, hazardParams(h, params)));
}

/**
 * Effective parameters for one hazard: a never-confirmed CANDIDATE with at most one reporter decays
 * with candidateTauS (also once CLEARED, so its published confidence keeps falling instead of jumping).
 */
export function hazardParams(
  h: Partial<Pick<FusedHazard, 'status' | 'members' | 'everConfirmed'>>,
  params: FusionParams,
): FusionParams {
  const candidate = h.status === 'CANDIDATE' || (h.status === 'CLEARED' && h.everConfirmed === false);
  if (!candidate || !h.members || Object.keys(h.members).length > 1) return params;
  return { ...params, decayTauS: params.candidateTauS };
}

/** Orphaned: some member left and no stopped member remains. */
function isOrphan(members: Readonly<Record<string, FusionMember>>): boolean {
  const ms = Object.values(members);
  return ms.some((m) => m.moving) && !ms.some((m) => m.stopped && !m.moving);
}

function trackOrphan(h: FusedHazard, nowMs: number): FusedHazard {
  const since = isOrphan(h.members) ? (h.orphanSinceMs ?? nowMs) : null;
  return since === (h.orphanSinceMs ?? null) ? h : { ...h, orphanSinceMs: since };
}

/**
 * Tail speed: least-squares slope of tail chainage over time for points within the window
 * (needs >= tailMinPoints and a non-zero time spread, else 0), clamped to [tailSpeedMinMps, 0].
 */
export function tailSpeedFromTrack(
  track: readonly TailPoint[],
  nowMs: number,
  params: FusionParams = fusionParams(),
): number {
  const fromMs = nowMs - params.tailWindowS * 1000;
  const pts = track.filter((p) => p.tMs >= fromMs && p.tMs <= nowMs);
  if (pts.length < params.tailMinPoints) return 0;
  let mt = 0;
  let mx = 0;
  for (const p of pts) {
    mt += p.tMs / 1000;
    mx += p.chainageM;
  }
  mt /= pts.length;
  mx /= pts.length;
  let num = 0;
  let den = 0;
  for (const p of pts) {
    const dt = p.tMs / 1000 - mt;
    num += dt * (p.chainageM - mx);
    den += dt * dt;
  }
  if (den <= 1e-12) return 0;
  const slope = num / den;
  // `+ 0` turns -0 into 0 so snapshots compare cleanly.
  return Math.min(0, Math.max(params.tailSpeedMinMps, slope)) + 0;
}

// ---------------------------------------------------------------------------------------------
// State helpers

export function emptyFusionState(): FusionState {
  return { hazards: {}, seen: {}, vacated: [] };
}

/** Deterministic id factory: hz_000001, hz_000002, ... (seedable by `start`). */
export function sequentialIdFactory(prefix = 'hz', start = 1): IdFactory {
  let n = start;
  return () => `${prefix}_${String(n++).padStart(6, '0')}`;
}

/** Hazards of one carriageway, sorted by tail chainage. */
export function hazardsOf(state: FusionState, corridor: string, cw: string): FusedHazard[] {
  return Object.values(state.hazards)
    .filter((h) => h.corridor === corridor && h.cw === cw)
    .sort((a, b) => a.tailChainageM - b.tailChainageM || a.hazardId.localeCompare(b.hazardId));
}

function distanceToInterval(x: number, lo: number, hi: number): number {
  if (x < lo) return lo - x;
  if (x > hi) return x - hi;
  return 0;
}

/**
 * The open hazard a report joins: same corridor and carriageway, not CLEARED, a report within
 * associationMaxAgeS, and chainage within associationRadiusM of [tail, head]. Nearest wins, then
 * the oldest. Null when it starts a new hazard.
 */
export function associate(
  state: FusionState,
  report: Pick<HazardReport, 'corridor' | 'cw' | 'chainageM'>,
  nowMs: number,
  params: FusionParams = fusionParams(),
): FusedHazard | null {
  let best: FusedHazard | null = null;
  let bestD = Infinity;
  for (const h of Object.values(state.hazards)) {
    if (h.corridor !== report.corridor || h.cw !== report.cw || h.status === 'CLEARED') continue;
    if (nowMs - h.lastReportMs > params.associationMaxAgeS * 1000) continue;
    const d = distanceToInterval(report.chainageM, h.tailChainageM, h.headChainageM);
    if (d > params.associationRadiusM) continue;
    if (
      best === null ||
      d < bestD ||
      (d === bestD && (h.firstSeenMs < best.firstSeenMs || (h.firstSeenMs === best.firstSeenMs && h.hazardId < best.hazardId)))
    ) {
      best = h;
      bestD = d;
    }
  }
  return best;
}

function geometry(members: Readonly<Record<string, FusionMember>>): {
  tail: FusionMember | null;
  headM: number | null;
} {
  const all = Object.values(members);
  if (all.length === 0) return { tail: null, headM: null };
  const active = all.filter((m) => !m.moving);
  const set = active.length > 0 ? active : all;
  const stopped = set.filter((m) => m.stopped);
  const tailSet = stopped.length > 0 ? stopped : set;
  let tail = tailSet[0] as FusionMember;
  for (const m of tailSet) if (m.chainageM < tail.chainageM || (m.chainageM === tail.chainageM && m.sid < tail.sid)) tail = m;
  let headM = -Infinity;
  for (const m of set) headM = Math.max(headM, m.chainageM);
  return { tail, headM };
}

function kindsOf(h: FusedHazard): HazardKind[] {
  const order: HazardKind[] = ['STOPPED', 'HARD_BRAKE', 'SLOWDOWN', 'MANUAL_FOG', 'OPS'];
  const present = new Set<string>();
  for (const [key, e] of Object.entries(h.evidence)) {
    if (e.weight <= 0) continue;
    const kind = key.split('|')[1];
    if (kind) present.add(kind);
  }
  return order.filter((k) => present.has(k));
}

function activeVehicles(h: FusedHazard): number {
  return Object.values(h.members).filter((m) => !m.moving).length;
}

function signature(h: FusedHazard): string {
  return JSON.stringify([
    h.status,
    Math.round(h.headChainageM),
    Math.round(h.tailChainageM),
    h.tailSpeedMps.toFixed(2),
    activeVehicles(h),
    kindsOf(h).join(','),
    bandOf(h.tailChainageM),
  ]);
}

/** Recompute head, tail, tail position, tail track and tail speed from the members. */
function reshape(h: FusedHazard, tMs: number, nowMs: number, params: FusionParams): FusedHazard {
  const { tail, headM } = geometry(h.members);
  if (!tail || headM === null) return h;
  const windowFrom = nowMs - params.tailWindowS * 1000;
  const track = [...h.tailTrack.filter((p) => p.tMs >= windowFrom), { tMs: Math.min(tMs, nowMs), chainageM: tail.chainageM }];
  return {
    ...h,
    tailChainageM: tail.chainageM,
    headChainageM: Math.max(headM, tail.chainageM),
    lat: tail.lat,
    lon: tail.lon,
    tailTrack: track,
    tailSpeedMps: tailSpeedFromTrack(track, nowMs, params),
  };
}

/** Advance the status machine at nowMs. `positiveReport`: a supporting report just arrived. */
function evolve(h: FusedHazard, nowMs: number, baseParams: FusionParams, positiveReport: boolean): FusedHazard {
  if (h.status === 'CLEARED') return h;
  const params = hazardParams(h, baseParams);
  const orphaned = h.orphanSinceMs != null && nowMs - h.orphanSinceMs >= params.orphanClearS * 1000;
  const L = logOddsAt(h.evidence, nowMs, params);
  const p = sigmoid(L);
  const support = supportAt(h.evidence, nowMs, params);
  const expired = nowMs - h.lastReportMs >= params.hardTtlS * 1000;
  if (expired || orphaned || p < params.clearedProbability || support < params.supportFloorLogOdds) {
    return { ...h, status: 'CLEARED', clearedMs: nowMs };
  }
  const growing = h.tailSpeedMps < -params.growingTailSpeedMps;
  const confirmedOrGrowing: HazardStatus = growing ? 'GROWING' : 'CONFIRMED';
  let status: HazardStatus = h.status;
  switch (h.status) {
    case 'CANDIDATE':
      if (p > params.confirmProbability) status = confirmedOrGrowing;
      break;
    case 'CONFIRMED':
    case 'GROWING': {
      const clearingEvidence = negativeAt(h.evidence, nowMs, params.decayTauS) < -NEGATIVE_EPS;
      if ((clearingEvidence && p <= params.confirmProbability) || p < params.clearingProbability) status = 'CLEARING';
      else status = confirmedOrGrowing;
      break;
    }
    case 'CLEARING':
      if (positiveReport && p > params.confirmProbability) status = confirmedOrGrowing;
      break;
  }
  if (status === h.status) return h;
  return { ...h, status, ...(status === 'CONFIRMED' || status === 'GROWING' ? { everConfirmed: true } : {}) };
}

/** Mark as changed (version, updatedMs, published fields) when the public view moved enough. */
function commit(
  h: FusedHazard,
  nowMs: number,
  params: FusionParams,
  force: boolean,
): { hazard: FusedHazard; changed: boolean } {
  const sig = signature(h);
  const p = confidenceAt(h, nowMs, params);
  const moved = Math.abs(p - h.publishedConfidence) >= params.confidencePublishDelta;
  if (!force && sig === h.publishedSig && !moved) return { hazard: h, changed: false };
  return {
    hazard: { ...h, publishedSig: sig, publishedConfidence: p, updatedMs: nowMs, version: h.version + 1 },
    changed: true,
  };
}

function vacateIfMoved(
  vacated: VacatedBand[],
  before: FusedHazard | undefined,
  after: FusedHazard | undefined,
  nowMs: number,
): void {
  if (!before) return;
  const oldBand = bandOf(before.tailChainageM);
  if (after && bandOf(after.tailChainageM) === oldBand) return;
  vacated.push({ corridor: before.corridor, cw: before.cw, band: oldBand, tMs: nowMs });
}

/** Public, schema-valid snapshot of a fused hazard at nowMs. */
export function toHazardState(h: FusedHazard, nowMs: number, params: FusionParams = fusionParams()): HazardState {
  return {
    hazardId: h.hazardId,
    corridor: h.corridor,
    cw: h.cw,
    band: bandOf(h.tailChainageM),
    status: h.status,
    headChainageM: h.headChainageM,
    tailChainageM: h.tailChainageM,
    tailSpeedMps: h.tailSpeedMps,
    confidence: confidenceAt(h, nowMs, params),
    vehicles: activeVehicles(h),
    kinds: kindsOf(h),
    lat: h.lat,
    lon: h.lon,
    firstSeenMs: Math.round(h.firstSeenMs),
    updatedMs: Math.round(h.updatedMs),
    expiresMs: Math.round(h.lastReportMs + params.hardTtlS * 1000),
    lastReportTDetectMs: Math.round(h.lastReportTDetectMs),
    lastEventId: h.lastEventId,
    demo: h.demo,
    reporterSids: Object.keys(h.members).sort().slice(0, 20),
  };
}

// ---------------------------------------------------------------------------------------------
// Reducers

/**
 * Fold one HazardReport into the state. Dedupes by eventId, ignores test corridors, stale and
 * future-stamped reports, and MANUAL_FOG taps that match no hazard (fog taps feed the fog estimate,
 * they never create a hazard on their own).
 */
export function applyReport(
  state: FusionState,
  report: HazardReport,
  nowMs: number,
  params: FusionParams = fusionParams(),
  idFactory: IdFactory = sequentialIdFactory(),
  options: ReportOptions = {},
): ReportResult {
  const unchanged = (outcome: ReportOutcome, s: FusionState = state): ReportResult => ({
    state: s,
    changed: [],
    removed: [],
    outcome,
    hazardId: null,
  });
  if (isIgnoredCorridor(report.corridor)) return unchanged('IGNORED_CORRIDOR');
  if (state.seen[report.eventId] !== undefined) return unchanged('DUPLICATE');
  const seen = { ...state.seen, [report.eventId]: nowMs };
  if (report.tDetectMs > nowMs + params.maxFutureSkewS * 1000) return unchanged('FUTURE', { ...state, seen });
  if (nowMs - report.tDetectMs > params.maxReportAgeS * 1000) return unchanged('STALE', { ...state, seen });
  const automatic = report.kind === 'STOPPED' || report.kind === 'HARD_BRAKE' || report.kind === 'SLOWDOWN';
  if (automatic && report.eventConf < params.minEventConf) return unchanged('LOW_CONFIDENCE', { ...state, seen });

  const tMs = Math.min(report.tDetectMs, nowMs);
  const r = options.reliability ?? sourceReliability(report.src, params);
  if (!(r >= 0 && r <= 1)) throw new RangeError(`reliability must be in [0, 1], got ${r}`);
  const weight = kindWeight(report.kind, params) * r;
  const existing = associate(state, report, nowMs, params);
  if (!existing && report.kind === 'MANUAL_FOG') return unchanged('FOG_ONLY', { ...state, seen });

  let h: FusedHazard;
  let outcome: ReportOutcome;
  if (existing) {
    h = existing;
    outcome = 'JOINED';
  } else {
    const hazardId = idFactory();
    if (!HAZARD_ID_RE.test(hazardId) || state.hazards[hazardId]) {
      throw new Error(`idFactory returned an invalid or duplicate hazard id: ${hazardId}`);
    }
    h = {
      hazardId,
      corridor: report.corridor,
      cw: report.cw,
      status: 'CANDIDATE',
      headChainageM: report.chainageM,
      tailChainageM: report.chainageM,
      tailSpeedMps: 0,
      lat: report.lat,
      lon: report.lon,
      firstSeenMs: nowMs,
      updatedMs: nowMs,
      lastReportMs: nowMs,
      lastReportTDetectMs: report.tDetectMs,
      lastEventId: report.eventId,
      demo: report.demo,
      clearedMs: null,
      orphanSinceMs: null,
      everConfirmed: false,
      evidence: {},
      members: {},
      tailTrack: [],
      publishedConfidence: -1,
      publishedSig: '',
      version: 0,
    };
    outcome = 'NEW';
  }

  const key = `${report.sid}|${report.kind}`;
  const prev = h.evidence[key];
  const evidence = { ...h.evidence, [key]: prev && prev.tMs > tMs ? prev : { tMs, weight } };
  let members = h.members;
  if (report.kind !== 'MANUAL_FOG') {
    const old = h.members[report.sid];
    const stopped = (old?.stopped ?? false) || report.kind === 'STOPPED' || report.kind === 'OPS';
    members = {
      ...h.members,
      [report.sid]: {
        sid: report.sid,
        kind: report.kind,
        chainageM: report.chainageM,
        lat: report.lat,
        lon: report.lon,
        tMs,
        stopped,
        moving: false,
      },
    };
  }
  h = {
    ...h,
    evidence,
    members,
    lastReportMs: nowMs,
    lastReportTDetectMs: report.tDetectMs,
    lastEventId: report.eventId,
    demo: h.demo || report.demo,
  };
  if (report.kind !== 'MANUAL_FOG') h = reshape(h, tMs, nowMs, params);
  h = trackOrphan(h, nowMs);
  h = evolve(h, nowMs, params, true);
  const { hazard } = commit(h, nowMs, params, true);

  const vacated = [...state.vacated];
  vacateIfMoved(vacated, existing ?? undefined, hazard, nowMs);
  const next: FusionState = { hazards: { ...state.hazards, [hazard.hazardId]: hazard }, seen, vacated };
  return { state: next, changed: [toHazardState(hazard, nowMs, params)], removed: [], outcome, hazardId: hazard.hazardId };
}

/**
 * Fold clearing and support observations from the flow analyzer:
 * - `pass` at > passSpeedMps adds weightPass (once per vehicle per hazard);
 * - a member `sighting` faster than memberMovingSpeedMps, or further than memberLeaveRadiusM from
 *   its report position, means the member left: weightReporterMoving (once per member), and it no
 *   longer shapes head/tail. When no stopped member remains the hazard clears after orphanClearS;
 * - a member `sighting` slower than memberStoppedSpeedMps within memberLeaveRadiusM refreshes the
 *   time of its STOPPED evidence (a standing queue does not decay away while its vehicles stay
 *   stopped). Sightings never move a member, head or tail.
 */
export function applyPassing(
  state: FusionState,
  observations: readonly FusionObservation[],
  nowMs: number,
  params: FusionParams = fusionParams(),
): FusionResult {
  const hazards: Record<string, FusedHazard> = { ...state.hazards };
  const touched = new Set<string>();
  const minMs = nowMs - params.maxReportAgeS * 1000;
  const maxMs = nowMs + params.maxFutureSkewS * 1000;
  for (const o of observations) {
    if (o.tMs < minMs || o.tMs > maxMs) continue;
    const tMs = Math.min(o.tMs, nowMs);
    if (o.type === 'pass') {
      const h = hazards[o.hazardId];
      if (!h || h.status === 'CLEARED' || o.speedMps <= params.passSpeedMps) continue;
      const key = `pass|${o.sid}`;
      if (h.evidence[key]) continue;
      hazards[h.hazardId] = { ...h, evidence: { ...h.evidence, [key]: { tMs, weight: params.weightPass } } };
      touched.add(h.hazardId);
      continue;
    }
    if (isIgnoredCorridor(o.corridor)) continue;
    for (const h of Object.values(hazards)) {
      if (h.status === 'CLEARED' || h.corridor !== o.corridor || h.cw !== o.cw) continue;
      const m = h.members[o.sid];
      // Telemetry from before the member's report says nothing about it since (e.g. pre-brake speed).
      if (!m || m.moving || tMs < m.tMs) continue;
      const left = o.speedMps > params.memberMovingSpeedMps || Math.abs(o.chainageM - m.chainageM) > params.memberLeaveRadiusM;
      if (left) {
        const key = `moving|${o.sid}`;
        hazards[h.hazardId] = {
          ...h,
          members: { ...h.members, [o.sid]: { ...m, moving: true, tMs } },
          evidence: { ...h.evidence, [key]: { tMs, weight: params.weightReporterMoving } },
        };
        touched.add(h.hazardId);
      } else if (o.speedMps < params.memberStoppedSpeedMps && m.stopped) {
        const evidence: Record<string, Evidence> = { ...h.evidence };
        for (const kind of ['STOPPED', 'OPS'] as const) {
          const e = evidence[`${o.sid}|${kind}`];
          if (e && e.tMs < tMs) evidence[`${o.sid}|${kind}`] = { ...e, tMs };
        }
        hazards[h.hazardId] = {
          ...h,
          evidence,
          members: { ...h.members, [o.sid]: { ...m, tMs } },
        };
        touched.add(h.hazardId);
      }
    }
  }
  const changed: HazardState[] = [];
  const vacated = [...state.vacated];
  for (const id of [...touched].sort()) {
    const before = state.hazards[id];
    let h = hazards[id] as FusedHazard;
    h = reshape(h, nowMs, nowMs, params);
    h = trackOrphan(h, nowMs);
    h = evolve(h, nowMs, params, false);
    const res = commit(h, nowMs, params, false);
    hazards[id] = res.hazard;
    vacateIfMoved(vacated, before, res.hazard, nowMs);
    if (res.changed) changed.push(toHazardState(res.hazard, nowMs, params));
  }
  return { state: { ...state, hazards, vacated }, changed, removed: [] };
}

/**
 * Periodic maintenance: decay, status transitions (CLEARING, CLEARED, hard TTL), removal of CLEARED
 * hazards past clearedRetentionS, and pruning of dedupe ids, old evidence and vacated bands.
 */
export function tick(state: FusionState, nowMs: number, params: FusionParams = fusionParams()): FusionResult {
  const hazards: Record<string, FusedHazard> = {};
  const changed: HazardState[] = [];
  const removed: string[] = [];
  const vacated = state.vacated.filter((v) => nowMs - v.tMs <= params.vacatedRetentionS * 1000);
  const evidenceHorizonMs = 10 * params.decayTauS * 1000;
  for (const id of Object.keys(state.hazards).sort()) {
    const before = state.hazards[id] as FusedHazard;
    if (before.status === 'CLEARED' && before.clearedMs !== null && nowMs - before.clearedMs >= params.clearedRetentionS * 1000) {
      removed.push(id);
      vacated.push({ corridor: before.corridor, cw: before.cw, band: bandOf(before.tailChainageM), tMs: nowMs });
      continue;
    }
    // Evidence older than 10 tau (factor e^-10) is dropped to keep stored items small.
    const evidence: Record<string, Evidence> = {};
    for (const [k, e] of Object.entries(before.evidence)) if (nowMs - e.tMs <= evidenceHorizonMs) evidence[k] = e;
    let h: FusedHazard = { ...before, evidence };
    h = {
      ...h,
      tailSpeedMps: tailSpeedFromTrack(h.tailTrack, nowMs, params),
      tailTrack: h.tailTrack.filter((p) => p.tMs >= nowMs - params.tailWindowS * 1000),
    };
    h = evolve(h, nowMs, params, false);
    const res = commit(h, nowMs, params, false);
    hazards[id] = res.hazard;
    if (res.changed) changed.push(toHazardState(res.hazard, nowMs, params));
  }
  const seen: Record<string, number> = {};
  for (const [k, t] of Object.entries(state.seen)) if (nowMs - t <= params.dedupeRetentionS * 1000) seen[k] = t;
  return { state: { hazards, seen, vacated }, changed, removed };
}

/**
 * Retained band snapshots for one carriageway: every band holding a hazard tail (at most
 * maxHazardsPerBand, active first, then by confidence), plus an EMPTY snapshot for each band that
 * lost its last hazard within vacatedRetentionS (publish these to clear the retained topic).
 * Sorted by band; every message is validated against the HazardBand schema.
 */
export function toHazardBands(
  state: FusionState,
  corridor: string,
  cw: string,
  nowMs: number,
  params: FusionParams = fusionParams(),
): HazardBand[] {
  const byBand = new Map<number, HazardState[]>();
  for (const h of hazardsOf(state, corridor, cw)) {
    const s = toHazardState(h, nowMs, params);
    const list = byBand.get(s.band) ?? [];
    list.push(s);
    byBand.set(s.band, list);
  }
  for (const v of state.vacated) {
    if (v.corridor !== corridor || v.cw !== cw || nowMs - v.tMs > params.vacatedRetentionS * 1000) continue;
    if (!byBand.has(v.band)) byBand.set(v.band, []);
  }
  const publishedMs = Math.round(nowMs);
  return [...byBand.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([band, list]) => {
      const sorted = [...list].sort(
        (a, b) =>
          Number(a.status === 'CLEARED') - Number(b.status === 'CLEARED') ||
          b.confidence - a.confidence ||
          a.tailChainageM - b.tailChainageM ||
          a.hazardId.localeCompare(b.hazardId),
      );
      return HazardBand.parse({
        v: 1,
        type: 'hazband',
        corridor,
        cw,
        band,
        hazards: sorted.slice(0, params.maxHazardsPerBand),
        publishedMs,
      });
    });
}

/**
 * MQTT 5 message expiry (seconds) for a band snapshot: until the latest hazard expiry, at least 1 s;
 * empty snapshots expire after vacatedRetentionS.
 */
export function hazardBandExpiryS(msg: HazardBand, nowMs: number, params: FusionParams = fusionParams()): number {
  if (msg.hazards.length === 0) return Math.max(1, Math.round(params.vacatedRetentionS));
  const latest = Math.max(...msg.hazards.map((h) => h.expiresMs));
  return Math.max(1, Math.ceil((latest - nowMs) / 1000));
}

/** Validate a hazard snapshot (throws on contract violations). */
export function assertHazardState(s: HazardState): HazardState {
  return HazardState.parse(s);
}

// ---------------------------------------------------------------------------------------------
// Rate limiting (per client, per minute; mirrors the DynamoDB RateLimit table pk = clientId#minute)

export interface RateLimitState {
  readonly counts: Readonly<Record<string, number>>;
}

export function rateLimitKey(clientId: string, nowMs: number): string {
  return `${clientId}#${Math.floor(nowMs / 60_000)}`;
}

/** DynamoDB TTL (epoch seconds) for a rate-limit counter: end of the minute plus 60 s. */
export function rateLimitTtlEpochS(nowMs: number): number {
  return (Math.floor(nowMs / 60_000) + 2) * 60;
}

/** Count one report for a client; `allowed` is false once the per-minute limit is exceeded. */
export function rateLimitStep(
  state: RateLimitState,
  clientId: string,
  nowMs: number,
  params: FusionParams = fusionParams(),
): { allowed: boolean; count: number; state: RateLimitState } {
  const key = rateLimitKey(clientId, nowMs);
  const minuteSuffix = `#${Math.floor(nowMs / 60_000)}`;
  const counts: Record<string, number> = {};
  for (const [k, c] of Object.entries(state.counts)) if (k.endsWith(minuteSuffix)) counts[k] = c;
  const count = (counts[key] ?? 0) + 1;
  counts[key] = count;
  return { allowed: count <= params.maxReportsPerMinute, count, state: { counts } };
}
