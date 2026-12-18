/**
 * Who gets alerted, and how loudly (plan §6.3). Levels are computed from the follower's speed,
 * the visibility and the moving queue tail, never from fixed distances:
 *   gap = s_tail - s_me,  t* = gap / (v - w),  d_eff = v t*,  D(v) = v t_r + v² / (2b)
 *   CRITICAL  d_eff <= D_emg(v) + criticalMargin
 *   WARNING   t* <= warningHorizon  or  d_eff <= D_comf(v) + warningMargin
 *   ADVISORY  gap <= advisoryRange
 * Only hazards ahead on the same carriageway (gap > 0) and not CLEARED count. Below
 * minAlertSpeedMps the follower gets at most ADVISORY.
 */
import type { AlertLevel, HazardReport, HazardState } from '../protocol/messages.js';
import type { AlertParams } from './params.js';
import { effectiveDistanceM, safeSpeedMps, stoppingDistanceM, timeToTailS } from './physics.js';

export type HazardLike = Pick<HazardState, 'hazardId' | 'cw' | 'status' | 'tailChainageM' | 'headChainageM' | 'tailSpeedMps'>;

export interface Follower {
  readonly cw: string;
  readonly chainageM: number;
  readonly speedMps: number;
}

export const LEVEL_RANK: Readonly<Record<AlertLevel, number>> = { NONE: 0, ADVISORY: 1, WARNING: 2, CRITICAL: 3 };
const LEVELS: readonly AlertLevel[] = ['NONE', 'ADVISORY', 'WARNING', 'CRITICAL'];

export interface ExplainTerm {
  readonly symbol: string;
  readonly label: string;
  readonly value: number;
  readonly unit: string;
  /** Registry key (alert.*) for the "Parameters & Sources" link, when the term is a parameter. */
  readonly paramKey?: string;
}

export interface AlertExplanation {
  readonly formulas: readonly string[];
  readonly inputs: readonly ExplainTerm[];
  readonly thresholds: readonly ExplainTerm[];
  /** Each rule with its numbers and whether it held, e.g. "CRITICAL: d_eff 85.0 m <= 129.1 m". */
  readonly rules: ReadonlyArray<{ readonly level: AlertLevel; readonly rule: string; readonly satisfied: boolean }>;
}

export interface HazardAssessment {
  readonly hazardId: string;
  readonly level: AlertLevel;
  readonly gapM: number;
  readonly timeToTailS: number;
  readonly effectiveDistanceM: number;
  readonly tailSpeedMps: number;
  readonly stopDistComfortM: number;
  readonly stopDistEmergencyM: number;
  readonly explanation: AlertExplanation;
}

export interface AlertEvaluation {
  readonly level: AlertLevel;
  /** The most severe hazard ahead (ties -> nearest), or null. */
  readonly hazard: HazardAssessment | null;
  /** Every hazard ahead on my carriageway, nearest first. */
  readonly assessments: readonly HazardAssessment[];
  readonly fogSafeSpeedMps: number | null;
  readonly stopBeforeTailSpeedMps: number | null;
  /** min(fog safe speed, highest speed that can still stop before the tail); null if neither applies. */
  readonly recommendedSpeedMps: number | null;
}

/** The parameter relations that make CRITICAL a subset of WARNING. Throws if violated. */
export function checkAlertParams(p: AlertParams): void {
  if (p.decelEmergencyMps2 < p.decelComfortMps2) throw new Error('alert params: decelEmergencyMps2 must be >= decelComfortMps2');
  if (p.criticalMarginM > p.warningMarginM) throw new Error('alert params: criticalMarginM must be <= warningMarginM');
}

/**
 * Highest speed that can still stop before a queue tail gapM ahead that grows towards the follower
 * at |w|: v t_r + v²/(2b) <= gap - |w| (t_r + v/b). Solves the quadratic; 0 if already too close.
 */
export function stopBeforeTailSpeedMps(gapM: number, tailSpeedMps: number, reactionTimeS: number, decelMps2: number): number {
  const w = Math.max(0, -tailSpeedMps);
  const room = gapM - w * reactionTimeS;
  if (!(room > 0)) return 0;
  const k = reactionTimeS + w / decelMps2;
  return decelMps2 * (-k + Math.sqrt(k * k + (2 * room) / decelMps2));
}

const fmt = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '∞');

function assess(me: Follower, h: HazardLike, p: AlertParams): HazardAssessment {
  const v = me.speedMps;
  const w = h.tailSpeedMps;
  const gap = h.tailChainageM - me.chainageM;
  const tStar = timeToTailS(gap, v, w);
  const dEff = effectiveDistanceM(gap, v, w);
  const dComf = stoppingDistanceM(v, p.reactionTimeS, p.decelComfortMps2);
  const dEmg = stoppingDistanceM(v, p.reactionTimeS, p.decelEmergencyMps2);
  const moving = v >= p.minAlertSpeedMps;
  const critLim = dEmg + p.criticalMarginM;
  const warnLim = dComf + p.warningMarginM;
  const crit = moving && dEff <= critLim;
  const warnT = moving && tStar <= p.warningHorizonS;
  const warnD = moving && dEff <= warnLim;
  const adv = gap <= p.advisoryRangeM;
  const level: AlertLevel = crit ? 'CRITICAL' : warnT || warnD ? 'WARNING' : adv ? 'ADVISORY' : 'NONE';
  const explanation: AlertExplanation = {
    formulas: [
      'gap = s_tail - s_me',
      't* = gap / (v - w)',
      'd_eff = v · t*',
      'D(v) = v · t_r + v² / (2b)',
      'CRITICAL if d_eff <= D_emg(v) + m_crit',
      'WARNING if t* <= T_warn or d_eff <= D_comf(v) + m_warn',
      'ADVISORY if gap <= R_adv',
    ],
    inputs: [
      { symbol: 'v', label: 'your speed', value: v, unit: 'm/s' },
      { symbol: 's_me', label: 'your chainage', value: me.chainageM, unit: 'm' },
      { symbol: 's_tail', label: 'queue tail chainage', value: h.tailChainageM, unit: 'm' },
      { symbol: 'w', label: 'tail speed (negative = queue growing towards you)', value: w, unit: 'm/s' },
      { symbol: 'gap', label: 'distance to the queue tail', value: gap, unit: 'm' },
      { symbol: 't*', label: 'time to reach the tail', value: tStar, unit: 's' },
      { symbol: 'd_eff', label: 'distance you will travel before reaching it', value: dEff, unit: 'm' },
      { symbol: 'D_comf', label: 'comfortable stopping distance', value: dComf, unit: 'm' },
      { symbol: 'D_emg', label: 'emergency stopping distance', value: dEmg, unit: 'm' },
    ],
    thresholds: [
      { symbol: 't_r', label: 'reaction time', value: p.reactionTimeS, unit: 's', paramKey: 'alert.reactionTimeS' },
      { symbol: 'b_comf', label: 'comfortable deceleration', value: p.decelComfortMps2, unit: 'm/s²', paramKey: 'alert.decelComfortMps2' },
      { symbol: 'b_emg', label: 'emergency deceleration', value: p.decelEmergencyMps2, unit: 'm/s²', paramKey: 'alert.decelEmergencyMps2' },
      { symbol: 'm_crit', label: 'critical margin', value: p.criticalMarginM, unit: 'm', paramKey: 'alert.criticalMarginM' },
      { symbol: 'm_warn', label: 'warning margin', value: p.warningMarginM, unit: 'm', paramKey: 'alert.warningMarginM' },
      { symbol: 'T_warn', label: 'warning horizon', value: p.warningHorizonS, unit: 's', paramKey: 'alert.warningHorizonS' },
      { symbol: 'R_adv', label: 'advisory range', value: p.advisoryRangeM, unit: 'm', paramKey: 'alert.advisoryRangeM' },
    ],
    rules: [
      { level: 'CRITICAL', rule: `d_eff ${fmt(dEff)} m <= D_emg ${fmt(dEmg)} m + ${p.criticalMarginM} m = ${fmt(critLim)} m`, satisfied: crit },
      { level: 'WARNING', rule: `t* ${fmt(tStar)} s <= ${p.warningHorizonS} s`, satisfied: warnT },
      { level: 'WARNING', rule: `d_eff ${fmt(dEff)} m <= D_comf ${fmt(dComf)} m + ${p.warningMarginM} m = ${fmt(warnLim)} m`, satisfied: warnD },
      { level: 'ADVISORY', rule: `gap ${fmt(gap)} m <= ${p.advisoryRangeM} m`, satisfied: adv },
    ],
  };
  return {
    hazardId: h.hazardId,
    level,
    gapM: gap,
    timeToTailS: tStar,
    effectiveDistanceM: dEff,
    tailSpeedMps: w,
    stopDistComfortM: dComf,
    stopDistEmergencyM: dEmg,
    explanation,
  };
}

/** Evaluate every hazard against the follower; fogVisibilityM null = unknown or clear. */
export function evaluateHazardsAhead(
  me: Follower,
  hazards: readonly HazardLike[],
  fogVisibilityM: number | null,
  params: AlertParams,
): AlertEvaluation {
  checkAlertParams(params);
  const assessments = hazards
    .filter((h) => h.cw === me.cw && h.status !== 'CLEARED' && h.tailChainageM - me.chainageM > 0)
    .map((h) => assess(me, h, params))
    .sort((a, b) => a.gapM - b.gapM);
  let hazard: HazardAssessment | null = null;
  for (const a of assessments) if (!hazard || LEVEL_RANK[a.level] > LEVEL_RANK[hazard.level]) hazard = a;
  const level: AlertLevel = hazard?.level ?? 'NONE';
  if (level === 'NONE') hazard = null;
  const fogSafe =
    fogVisibilityM !== null && Number.isFinite(fogVisibilityM) && fogVisibilityM >= 0
      ? safeSpeedMps(fogVisibilityM, params.reactionTimeS, params.decelSafeSpeedMps2)
      : null;
  const nearest = assessments[0];
  const stopBefore = nearest
    ? stopBeforeTailSpeedMps(nearest.gapM, nearest.tailSpeedMps, params.reactionTimeS, params.decelSafeSpeedMps2)
    : null;
  const cands = [fogSafe, stopBefore].filter((x): x is number => x !== null);
  return {
    level,
    hazard,
    assessments,
    fogSafeSpeedMps: fogSafe,
    stopBeforeTailSpeedMps: stopBefore,
    recommendedSpeedMps: cands.length > 0 ? Math.min(...cands) : null,
  };
}

/** Fast path: treat a raw HazardReport as a provisional stationary hazard at the reporter's position. */
export function hazardFromReport(r: Pick<HazardReport, 'eventId' | 'cw' | 'chainageM'>): HazardLike {
  return {
    hazardId: `rep-${r.eventId}`.slice(0, 64).replace(/[^A-Za-z0-9_-]/g, '-'),
    cw: r.cw,
    status: 'CANDIDATE',
    tailChainageM: r.chainageM,
    headChainageM: r.chainageM,
    tailSpeedMps: 0,
  };
}

export interface CountdownCue {
  readonly hazardId: string;
  readonly thresholdM: number;
  readonly gapM: number;
}

export interface AlertUpdate {
  /** Displayed level after hysteresis. */
  readonly level: AlertLevel;
  readonly previous: AlertLevel;
  readonly changed: boolean;
  readonly cues: readonly CountdownCue[];
}

/**
 * Hysteresis and countdown cues. The displayed level is the highest raw level seen in the last
 * deescalateHoldS: escalation is immediate, de-escalation waits for the hold. During WARNING or
 * CRITICAL the chosen hazard's gap crossing countdownFirst/Second/ThirdM fires one cue each (once per
 * hazard; if several thresholds are crossed at once only the nearest is spoken).
 */
export class AlertStateMachine {
  private readonly p: AlertParams;
  private history: Array<{ t: number; rank: number }> = [];
  private shown: AlertLevel = 'NONE';
  private readonly spoken = new Map<string, { thresholds: Set<number>; lastSeenMs: number }>();

  constructor(params: AlertParams) {
    checkAlertParams(params);
    this.p = params;
  }

  get level(): AlertLevel {
    return this.shown;
  }

  update(ev: AlertEvaluation, nowMs: number): AlertUpdate {
    const holdMs = this.p.deescalateHoldS * 1000;
    this.history.push({ t: nowMs, rank: LEVEL_RANK[ev.level] });
    this.history = this.history.filter((x) => x.t >= nowMs - holdMs || x === this.history[this.history.length - 1]);
    const rank = Math.max(...this.history.map((x) => x.rank));
    const previous = this.shown;
    this.shown = LEVELS[rank]!;

    const cues: CountdownCue[] = [];
    for (const a of ev.assessments) {
      const rec = this.spoken.get(a.hazardId);
      if (rec) rec.lastSeenMs = nowMs;
    }
    const h = ev.hazard;
    if (h && LEVEL_RANK[this.shown] >= LEVEL_RANK.WARNING) {
      let rec = this.spoken.get(h.hazardId);
      if (!rec) {
        rec = { thresholds: new Set(), lastSeenMs: nowMs };
        this.spoken.set(h.hazardId, rec);
      }
      const crossed = [this.p.countdownFirstM, this.p.countdownSecondM, this.p.countdownThirdM].filter(
        (m) => h.gapM <= m && !rec.thresholds.has(m),
      );
      if (crossed.length > 0) {
        const nearest = Math.min(...crossed);
        for (const m of crossed) rec.thresholds.add(m);
        cues.push({ hazardId: h.hazardId, thresholdM: nearest, gapM: h.gapM });
      }
    }
    for (const [id, rec] of this.spoken) if (nowMs - rec.lastSeenMs > this.p.cueMemoryS * 1000) this.spoken.delete(id);
    return { level: this.shown, previous, changed: previous !== this.shown, cues };
  }
}
