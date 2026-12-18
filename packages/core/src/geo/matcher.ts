/**
 * Online HMM map matching (Newson & Krumm 2009) over every carriageway of a corridor.
 *
 *  - Candidates: projections onto carriageway segments within matchRadiusM of the fix (one per
 *    carriageway stretch; a road passing twice gives two).
 *  - Emission: Gaussian on the perpendicular distance, log e = -0.5 (d / sigma)², with sigma widened
 *    when the browser reports poor accuracy; plus a heading-agreement term. With a reliable heading,
 *    a candidate whose carriageway bearing differs by more than headingGateDeg is removed outright:
 *    this is what keeps the opposite carriageway (and a crossing flyover) from ever matching.
 *  - Transition: same carriageway: log p = -|(s_j - s_i) - d_gc| / beta, where the route distance
 *    is the signed chainage difference (moving against a carriageway's direction is penalised);
 *    different carriageway: log p = -cwSwitchPenaltyNats (plus cwHoldNoHeadingNats when the fix has
 *    no reliable heading: a stopped vehicle cannot change carriageway).
 *  - Viterbi (max-product) picks the state; the forward pass (sum-product) gives matchConf as the
 *    posterior probability of the chosen carriageway times an on-road probability for the distance.
 *  - Fixed lag: smoothed() returns the best path's state viterbiLagSamples fixes back.
 */
import type { Corridor } from '../protocol/corridor.js';
import { bandOf } from '../protocol/topics.js';
import { geoParams } from './params.js';
import type { GeoParams } from './params.js';
import { projectionsWithin } from './polyline.js';
import type { Projection } from './polyline.js';
import { angleDiffDeg, haversineM } from './sphere.js';

export interface GpsFix {
  /** Fix time, epoch ms. */
  readonly tMs: number;
  readonly lat: number;
  readonly lon: number;
  /** Course over ground in degrees (GeolocationCoordinates.heading); null/NaN when unknown. */
  readonly headingDeg?: number | null;
  readonly speedMps?: number | null;
  /** Reported 95% accuracy radius in metres (GeolocationCoordinates.accuracy). */
  readonly accuracyM?: number | null;
}

export interface MatchResult {
  readonly cw: string;
  readonly chainageM: number;
  readonly band: number;
  /** Probability that the vehicle is on this carriageway, 0..1. */
  readonly matchConf: number;
  /** Snapped position on the carriageway. */
  readonly lat: number;
  readonly lon: number;
  readonly distanceM: number;
  /** Signed offset from the centreline, + = right of the travel direction. */
  readonly lateralOffsetM: number;
  /** Carriageway bearing at the snapped point (travel direction). */
  readonly bearingDeg: number;
  readonly tMs: number;
}

interface Candidate {
  readonly cwIndex: number;
  readonly cw: string;
  readonly proj: Projection;
  readonly logE: number;
}

interface Column {
  readonly tMs: number;
  readonly lat: number;
  readonly lon: number;
  readonly sigmaM: number;
  readonly cands: readonly Candidate[];
  /** Viterbi scores (max-normalised to 0), backpointers into the previous column (-1 = none). */
  readonly delta: readonly number[];
  readonly back: readonly number[];
  /** Forward log-probabilities, normalised to sum to 1. */
  readonly logAlpha: readonly number[];
  readonly best: number;
}

function logSumExp(xs: readonly number[]): number {
  let m = Number.NEGATIVE_INFINITY;
  for (const x of xs) if (x > m) m = x;
  if (m === Number.NEGATIVE_INFINITY) return m;
  let s = 0;
  for (const x of xs) s += Math.exp(x - m);
  return m + Math.log(s);
}

export class MapMatcher {
  private readonly corridor: Corridor;
  private readonly p: GeoParams;
  /** Rayleigh quantile factor: radius containing `gpsAccuracyConfidence` of a 2-D Gaussian = k·sigma. */
  private readonly accuracyToSigma: number;
  private cols: Column[] = [];

  constructor(corridor: Corridor, params: GeoParams = geoParams()) {
    this.corridor = corridor;
    this.p = params;
    this.accuracyToSigma = Math.sqrt(-2 * Math.log(1 - params.gpsAccuracyConfidence));
  }

  /** Forget all history (e.g. after the user switches corridor). */
  reset(): void {
    this.cols = [];
  }

  /**
   * Match one fix. Returns null when no carriageway passes the radius and heading tests
   * (off-corridor, or on a crossing road), or when the fix is invalid or older than the last one.
   */
  update(fix: GpsFix): MatchResult | null {
    if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lon) || !Number.isFinite(fix.tMs)) return null;
    const prev = this.cols.at(-1);
    if (prev && fix.tMs < prev.tMs) return null;
    const sigmaM = this.sigmaFor(fix);
    const cands = this.candidates(fix, sigmaM);
    if (cands.length === 0) return null;

    const linked = prev !== undefined && fix.tMs - prev.tMs <= this.p.matchResetGapS * 1000;
    const n = cands.length;
    const delta = new Array<number>(n).fill(0);
    const back = new Array<number>(n).fill(-1);
    const logAlpha = new Array<number>(n).fill(0);
    if (linked && prev) {
      const dGc = haversineM(prev.lat, prev.lon, fix.lat, fix.lon, this.p.earthRadiusM);
      // Without a reliable heading there is no evidence of direction: hold the carriageway.
      const switchPenalty =
        this.p.cwSwitchPenaltyNats + (this.reliableHeading(fix) === null ? this.p.cwHoldNoHeadingNats : 0);
      for (let j = 0; j < n; j++) {
        const cj = cands[j]!;
        let bestScore = Number.NEGATIVE_INFINITY;
        let bestI = -1;
        const terms: number[] = [];
        for (let i = 0; i < prev.cands.length; i++) {
          const ci = prev.cands[i]!;
          const logT =
            ci.cwIndex === cj.cwIndex
              ? -Math.abs(cj.proj.chainageM - ci.proj.chainageM - dGc) / this.p.betaM
              : -switchPenalty;
          const score = prev.delta[i]! + logT;
          if (score > bestScore) {
            bestScore = score;
            bestI = i;
          }
          terms.push(prev.logAlpha[i]! + logT);
        }
        delta[j] = cj.logE + bestScore;
        back[j] = bestI;
        logAlpha[j] = cj.logE + logSumExp(terms);
      }
    } else {
      this.cols = [];
      for (let j = 0; j < n; j++) {
        delta[j] = cands[j]!.logE;
        logAlpha[j] = cands[j]!.logE;
      }
    }
    const dMax = Math.max(...delta);
    for (let j = 0; j < n; j++) delta[j] = delta[j]! - dMax;
    const z = logSumExp(logAlpha);
    for (let j = 0; j < n; j++) logAlpha[j] = logAlpha[j]! - z;
    let best = 0;
    for (let j = 1; j < n; j++) if (delta[j]! > delta[best]!) best = j;

    const col: Column = { tMs: fix.tMs, lat: fix.lat, lon: fix.lon, sigmaM, cands, delta, back, logAlpha, best };
    this.cols.push(col);
    const keep = this.p.viterbiLagSamples + 1;
    if (this.cols.length > keep) this.cols.splice(0, this.cols.length - keep);
    return this.resultFor(col, best);
  }

  /**
   * Fixed-lag smoothed estimate: the state of the current best Viterbi path viterbiLagSamples fixes
   * back (or the oldest one kept). Null before the first matched fix.
   */
  smoothed(): MatchResult | null {
    let colIdx = this.cols.length - 1;
    const last = this.cols[colIdx];
    if (!last) return null;
    let j = last.best;
    while (colIdx > 0) {
      const b = this.cols[colIdx]!.back[j]!;
      if (b < 0) break;
      j = b;
      colIdx--;
    }
    return this.resultFor(this.cols[colIdx]!, j);
  }

  private sigmaFor(fix: GpsFix): number {
    const acc = fix.accuracyM;
    if (acc === null || acc === undefined || !Number.isFinite(acc) || acc <= 0) return this.p.sigmaZM;
    return Math.max(this.p.sigmaZM, acc / this.accuracyToSigma);
  }

  private reliableHeading(fix: GpsFix): number | null {
    const h = fix.headingDeg;
    if (h === null || h === undefined || !Number.isFinite(h)) return null;
    const v = fix.speedMps;
    if (v !== null && v !== undefined && Number.isFinite(v) && v < this.p.headingMinSpeedMps) return null;
    return h;
  }

  private candidates(fix: GpsFix, sigmaM: number): Candidate[] {
    const heading = this.reliableHeading(fix);
    const r = this.p.matchRadiusM;
    const all: Candidate[] = [];
    this.corridor.carriageways.forEach((cw, cwIndex) => {
      const kept: Projection[] = [];
      for (const proj of projectionsWithin(cw, fix.lat, fix.lon, r, this.p.earthRadiusM)) {
        if (heading !== null && angleDiffDeg(heading, proj.segBearingDeg) > this.p.headingGateDeg) continue;
        if (kept.some((k) => Math.abs(k.chainageM - proj.chainageM) < 2 * r)) continue;
        kept.push(proj);
      }
      for (const proj of kept) {
        const dz = proj.distanceM / sigmaM;
        let logE = -0.5 * dz * dz;
        if (heading !== null) {
          const dh = angleDiffDeg(heading, proj.segBearingDeg) / this.p.headingSigmaDeg;
          logE -= 0.5 * dh * dh;
        }
        all.push({ cwIndex, cw: cw.id, proj, logE });
      }
    });
    all.sort(
      (a, b) => a.proj.distanceM - b.proj.distanceM || a.cwIndex - b.cwIndex || a.proj.chainageM - b.proj.chainageM,
    );
    return all.slice(0, this.p.maxCandidates);
  }

  /** P(on road | distance d): Gaussian on-road model versus a uniform off-road model across the radius. */
  private onRoadProbability(distanceM: number, sigmaM: number): number {
    const prior = this.p.onRoadPrior;
    const z = distanceM / sigmaM;
    const on = (prior * Math.exp(-0.5 * z * z)) / (sigmaM * Math.sqrt(2 * Math.PI));
    const off = (1 - prior) / (2 * this.p.matchRadiusM);
    return on / (on + off);
  }

  private resultFor(col: Column, j: number): MatchResult {
    const c = col.cands[j]!;
    let cwMass = 0;
    col.cands.forEach((o, k) => {
      if (o.cwIndex === c.cwIndex) cwMass += Math.exp(col.logAlpha[k]!);
    });
    const matchConf = Math.min(1, Math.max(0, cwMass * this.onRoadProbability(c.proj.distanceM, col.sigmaM)));
    return {
      cw: c.cw,
      chainageM: c.proj.chainageM,
      band: bandOf(c.proj.chainageM),
      matchConf,
      lat: c.proj.lat,
      lon: c.proj.lon,
      distanceM: c.proj.distanceM,
      lateralOffsetM: c.proj.lateralOffsetM,
      bearingDeg: c.proj.segBearingDeg,
      tMs: col.tMs,
    };
  }
}
