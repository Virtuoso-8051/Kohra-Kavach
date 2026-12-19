import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  IGNORED_CORRIDORS,
  applyPassing,
  applyReport,
  associate,
  emptyFusionState,
  fusionParams,
  hazardBandExpiryS,
  kindWeight,
  logOddsAt,
  rateLimitKey,
  rateLimitStep,
  rateLimitTtlEpochS,
  sequentialIdFactory,
  sigmoid,
  sourceReliability,
  supportAt,
  tailSpeedFromTrack,
  tick,
  toHazardBands,
} from '../src/fusion/index.js';
import type { FusionObservation, FusionState } from '../src/fusion/index.js';
import { HazardBand, HazardState } from '../src/protocol/index.js';
import type { HazardKind, HazardReport } from '../src/protocol/index.js';

const T0 = 1_766_000_000_000;
const P = fusionParams();
let evt = 0;
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

function rep(kind: HazardKind, chainageM: number, tMs: number, extra: Partial<HazardReport> = {}): HazardReport {
  evt++;
  return {
    v: 1,
    type: 'rep',
    eventId: uuid(evt),
    sid: 'sid_aaaa01',
    src: 'phone',
    kind,
    corridor: 'yamuna-exp',
    cw: 'sb',
    band: Math.floor(chainageM / 2000),
    chainageM,
    lat: 27.5,
    lon: 77.6,
    speedBeforeMps: 20,
    peakDecelMps2: 5,
    matchConf: 0.95,
    eventConf: 0.9,
    fogMode: true,
    demo: false,
    tDetectMs: tMs,
    seq: evt,
    ...extra,
  };
}

/** Fold reports, each processed at its own tDetectMs. */
function fold(reports: HazardReport[], ids = sequentialIdFactory()): FusionState {
  let s = emptyFusionState();
  for (const r of reports) s = applyReport(s, r, r.tDetectMs, P, ids).state;
  return s;
}

const only = (s: FusionState) => {
  const hs = Object.values(s.hazards);
  expect(hs).toHaveLength(1);
  return hs[0]!;
};

describe('fusion: log-odds golden values (w STOPPED 1.5, HARD_BRAKE 1.0, OPS 4.0; phone r = 0.7; tau 180 s)', () => {
  it('weights and reliabilities come from the registry', () => {
    expect(kindWeight('STOPPED')).toBe(1.5);
    expect(kindWeight('HARD_BRAKE')).toBe(1.0);
    expect(kindWeight('SLOWDOWN')).toBe(0.6);
    expect(kindWeight('MANUAL_FOG')).toBe(0.3);
    expect(kindWeight('OPS')).toBe(4.0);
    expect(sourceReliability('phone')).toBe(0.7);
    expect(sourceReliability('ops')).toBe(1);
  });

  it('one phone STOPPED: L = 1.5 x 0.7 = 1.05, p = sigmoid(1.05) = 0.7408 -> CANDIDATE', () => {
    const r = applyReport(emptyFusionState(), rep('STOPPED', 10_000, T0), T0, P, sequentialIdFactory());
    expect(r.outcome).toBe('NEW');
    expect(r.changed).toHaveLength(1);
    const h = r.changed[0]!;
    expect(h.confidence).toBeCloseTo(0.740775, 5);
    expect(h.status).toBe('CANDIDATE');
    expect(h.hazardId).toBe('hz_000001');
    expect(HazardState.safeParse(h).success).toBe(true);
  });

  it('decay: after 180 s the evidence is 1.05 x e^-1 = 0.3863', () => {
    const s = fold([rep('STOPPED', 10_000, T0)]);
    expect(logOddsAt(only(s).evidence, T0 + 180_000)).toBeCloseTo(0.386273, 5);
    expect(supportAt(only(s).evidence, T0 + 180_000)).toBeCloseTo(0.386273, 5);
  });

  it('same phone HARD_BRAKE then STOPPED: L = 0.7 + 1.05 = 1.75, p = 0.8520 -> CONFIRMED', () => {
    const s = fold([rep('HARD_BRAKE', 10_000, T0), rep('STOPPED', 10_020, T0)]);
    const h = only(s);
    expect(sigmoid(logOddsAt(h.evidence, T0))).toBeCloseTo(0.851953, 5);
    expect(h.status).toBe('CONFIRMED');
  });

  it('one OPS report alone confirms: p = sigmoid(4) = 0.9820', () => {
    const s = fold([rep('OPS', 10_000, T0, { src: 'ops' })]);
    expect(sigmoid(logOddsAt(only(s).evidence, T0))).toBeCloseTo(0.982014, 5);
    expect(only(s).status).toBe('CONFIRMED');
  });

  it('a phone repeating the same kind re-stamps its evidence instead of adding (no self-confirmation)', () => {
    const s = fold([rep('STOPPED', 10_000, T0), rep('STOPPED', 10_000, T0 + 1000), rep('STOPPED', 10_000, T0 + 2000)]);
    expect(logOddsAt(only(s).evidence, T0 + 2000)).toBeCloseTo(1.05, 9);
    expect(only(s).status).toBe('CANDIDATE');
  });

  it('explicit reliability overrides the source default and is range-checked', () => {
    const r = applyReport(emptyFusionState(), rep('STOPPED', 10_000, T0), T0, P, sequentialIdFactory(), { reliability: 1 });
    expect(logOddsAt(only(r.state).evidence, T0)).toBeCloseTo(1.5, 9);
    expect(() => applyReport(emptyFusionState(), rep('STOPPED', 10_000, T0), T0, P, sequentialIdFactory(), { reliability: 2 })).toThrow(/reliability/);
  });
});

describe('fusion: report filtering', () => {
  it('dedupes by eventId and returns the same state object', () => {
    const r = rep('STOPPED', 10_000, T0);
    const s1 = applyReport(emptyFusionState(), r, T0, P, sequentialIdFactory()).state;
    const r2 = applyReport(s1, r, T0 + 1000, P, sequentialIdFactory());
    expect(r2.outcome).toBe('DUPLICATE');
    expect(r2.state).toBe(s1);
    expect(r2.changed).toEqual([]);
  });

  it('ignores the smoke-test and diag-test corridors', () => {
    expect(IGNORED_CORRIDORS).toEqual(['smoke-test', 'diag-test']);
    for (const corridor of IGNORED_CORRIDORS) {
      const r = applyReport(emptyFusionState(), rep('STOPPED', 0, T0, { corridor }), T0, P, sequentialIdFactory());
      expect(r.outcome).toBe('IGNORED_CORRIDOR');
      expect(Object.keys(r.state.hazards)).toHaveLength(0);
    }
  });

  it('rejects stale (> 300 s old) and future (> 30 s ahead) reports but remembers their ids', () => {
    const stale = applyReport(emptyFusionState(), rep('STOPPED', 0, T0 - 300_001), T0, P, sequentialIdFactory());
    expect(stale.outcome).toBe('STALE');
    const ok = applyReport(emptyFusionState(), rep('STOPPED', 0, T0 - 300_000), T0, P, sequentialIdFactory());
    expect(ok.outcome).toBe('NEW');
    const future = rep('STOPPED', 0, T0 + 30_001);
    const f = applyReport(emptyFusionState(), future, T0, P, sequentialIdFactory());
    expect(f.outcome).toBe('FUTURE');
    expect(applyReport(f.state, future, T0 + 30_001, P, sequentialIdFactory()).outcome).toBe('DUPLICATE');
  });

  it('a MANUAL_FOG tap never creates a hazard but joins an existing one (without shaping it)', () => {
    const alone = applyReport(emptyFusionState(), rep('MANUAL_FOG', 10_000, T0), T0, P, sequentialIdFactory());
    expect(alone.outcome).toBe('FOG_ONLY');
    expect(Object.keys(alone.state.hazards)).toHaveLength(0);
    const s = fold([rep('STOPPED', 10_000, T0), rep('MANUAL_FOG', 10_150, T0 + 1000, { sid: 'sid_bbbb02' })]);
    const h = only(s);
    expect(h.headChainageM).toBe(10_000);
    expect(logOddsAt(h.evidence, T0 + 1000)).toBeCloseTo(1.05 * Math.exp(-1 / 180) + 0.21, 9);
  });

  it('rejects an id factory that returns invalid or duplicate ids', () => {
    expect(() => applyReport(emptyFusionState(), rep('STOPPED', 0, T0), T0, P, () => 'bad id')).toThrow(/hazard id/);
    const s = fold([rep('STOPPED', 0, T0)]);
    expect(() => applyReport(s, rep('STOPPED', 50_000, T0), T0, P, () => 'hz_000001')).toThrow(/hazard id/);
  });
});

describe('fusion: association (radius 200 m around [tail, head], age <= 180 s)', () => {
  const base = () => fold([rep('STOPPED', 10_000, T0), rep('STOPPED', 10_100, T0, { sid: 'sid_bbbb02' })]);

  it('joins at exactly head + 200 m and tail - 200 m, creates a new hazard just beyond', () => {
    const s = base();
    expect(associate(s, { corridor: 'yamuna-exp', cw: 'sb', chainageM: 10_300 }, T0)).not.toBeNull();
    expect(associate(s, { corridor: 'yamuna-exp', cw: 'sb', chainageM: 9_800 }, T0)).not.toBeNull();
    expect(associate(s, { corridor: 'yamuna-exp', cw: 'sb', chainageM: 10_300.1 }, T0)).toBeNull();
    expect(associate(s, { corridor: 'yamuna-exp', cw: 'sb', chainageM: 9_799.9 }, T0)).toBeNull();
  });

  it('joins at exactly 180 s after the last report, not after', () => {
    const s = base();
    expect(associate(s, { corridor: 'yamuna-exp', cw: 'sb', chainageM: 10_050 }, T0 + 180_000)).not.toBeNull();
    expect(associate(s, { corridor: 'yamuna-exp', cw: 'sb', chainageM: 10_050 }, T0 + 180_001)).toBeNull();
  });

  it('never joins across carriageways or corridors', () => {
    const s = base();
    expect(associate(s, { corridor: 'yamuna-exp', cw: 'nb', chainageM: 10_050 }, T0)).toBeNull();
    expect(associate(s, { corridor: 'test-road', cw: 'sb', chainageM: 10_050 }, T0)).toBeNull();
    const s2 = applyReport(s, rep('STOPPED', 10_050, T0, { cw: 'nb', sid: 'sid_cccc03' }), T0, P, sequentialIdFactory('hz', 5));
    expect(s2.outcome).toBe('NEW');
  });

  it('picks the nearest of two candidate hazards', () => {
    const s = fold([rep('STOPPED', 10_000, T0), rep('STOPPED', 10_500, T0, { sid: 'sid_bbbb02' })]);
    expect(Object.keys(s.hazards)).toHaveLength(2);
    expect(associate(s, { corridor: 'yamuna-exp', cw: 'sb', chainageM: 10_300 }, T0)?.hazardId).toBe('hz_000002');
    expect(associate(s, { corridor: 'yamuna-exp', cw: 'sb', chainageM: 10_190 }, T0)?.hazardId).toBe('hz_000001');
  });

  it('two phones in one queue: tail is the most upstream STOPPED member, head the most downstream', () => {
    const s = fold([
      rep('HARD_BRAKE', 9_900, T0, { sid: 'sid_cccc03' }),
      rep('STOPPED', 10_000, T0),
      rep('STOPPED', 10_150, T0 + 1000, { sid: 'sid_bbbb02' }),
    ]);
    const h = only(s);
    expect(h.tailChainageM).toBe(10_000);
    expect(h.headChainageM).toBe(10_150);
    expect(Object.keys(h.members)).toHaveLength(3);
  });
});

describe('fusion: tail speed (least squares over 60 s, >= 3 points, clamp [-8, 0])', () => {
  it('golden: (0 s, 1000 m), (20 s, 960 m), (40 s, 920 m) -> -2 m/s', () => {
    const track = [
      { tMs: T0, chainageM: 1000 },
      { tMs: T0 + 20_000, chainageM: 960 },
      { tMs: T0 + 40_000, chainageM: 920 },
    ];
    expect(tailSpeedFromTrack(track, T0 + 40_000)).toBeCloseTo(-2, 9);
  });

  it('golden with scatter: (0, 0), (10, -10), (20, -30), (30, -30) -> slope -1.1 m/s', () => {
    // t mean 15, x mean -17.5; sum dt dx = (-15)(17.5)+(-5)(7.5)+(5)(-12.5)+(15)(-12.5) = -550; sum dt^2 = 500.
    const track = [0, 10, 20, 30].map((t, i) => ({ tMs: T0 + t * 1000, chainageM: 1000 + [0, -10, -30, -30][i]! }));
    expect(tailSpeedFromTrack(track, T0 + 30_000)).toBeCloseTo(-1.1, 9);
  });

  it('clamps fast growth to -8, downstream motion to 0, and needs 3 points in the window', () => {
    const pts = (v: number) => [0, 10, 20].map((t) => ({ tMs: T0 + t * 1000, chainageM: 5000 + v * t }));
    expect(tailSpeedFromTrack(pts(-12), T0 + 20_000)).toBe(-8);
    expect(tailSpeedFromTrack(pts(3), T0 + 20_000)).toBe(0);
    expect(tailSpeedFromTrack(pts(-2).slice(0, 2), T0 + 20_000)).toBe(0);
    // At T0 + 70 s the first point (T0) is outside the 60 s window: only 2 points remain.
    expect(tailSpeedFromTrack(pts(-2), T0 + 70_000)).toBe(0);
  });

  it('a queue growing upstream (3 phones stop 40 m further back every 20 s) becomes GROWING', () => {
    const s = fold([
      rep('STOPPED', 1000, T0),
      rep('STOPPED', 960, T0 + 20_000, { sid: 'sid_bbbb02' }),
      rep('STOPPED', 920, T0 + 40_000, { sid: 'sid_cccc03' }),
    ]);
    const h = only(s);
    expect(h.tailChainageM).toBe(920);
    expect(h.headChainageM).toBe(1000);
    expect(h.tailSpeedMps).toBeCloseTo(-2, 9);
    expect(h.status).toBe('GROWING');
    // Without new tail points the window empties and the hazard settles back to CONFIRMED.
    const later = tick(s, T0 + 120_000).state;
    expect(only(later).tailSpeedMps).toBe(0);
    expect(only(later).status).toBe('CONFIRMED');
  });
});

describe('fusion: clearing and status transitions', () => {
  const confirmed = () => fold([rep('HARD_BRAKE', 10_000, T0), rep('STOPPED', 10_000, T0)]);
  const pass = (sid: string, tMs: number, speedMps = 20): FusionObservation => ({ type: 'pass', hazardId: 'hz_000001', sid, speedMps, tMs });

  it('passes at > 11 m/s: L 1.75 -> 0.455 (p 0.612, CLEARING) -> -0.769 (p 0.317) -> -1.928 (p 0.127, CLEARED)', () => {
    let s = confirmed();
    let r = applyPassing(s, [pass('sid_pass01', T0 + 10_000)], T0 + 10_000);
    expect(logOddsAt(only(r.state).evidence, T0 + 10_000)).toBeCloseTo(0.455429, 5);
    expect(r.changed[0]?.status).toBe('CLEARING');
    expect(r.changed[0]?.confidence).toBeCloseTo(0.611929, 5);
    s = r.state;
    r = applyPassing(s, [pass('sid_pass02', T0 + 20_000)], T0 + 20_000);
    expect(r.changed[0]?.confidence).toBeCloseTo(0.316656, 5);
    expect(only(r.state).status).toBe('CLEARING');
    r = applyPassing(r.state, [pass('sid_pass03', T0 + 30_000)], T0 + 30_000);
    expect(r.changed[0]?.status).toBe('CLEARED');
    expect(r.changed[0]?.confidence).toBeCloseTo(0.127015, 5);
  });

  it('slow passes are ignored and one vehicle counts once per hazard', () => {
    const s = confirmed();
    const r = applyPassing(s, [pass('sid_pass01', T0 + 1000, 11), pass('sid_pass02', T0 + 1000), pass('sid_pass02', T0 + 2000)], T0 + 2000);
    const ev = only(r.state).evidence;
    expect(Object.keys(ev).filter((k) => k.startsWith('pass|'))).toEqual(['pass|sid_pass02']);
  });

  it('a reporter moving again adds -0.8 once and leaves head/tail', () => {
    const s = fold([rep('STOPPED', 10_000, T0), rep('STOPPED', 10_100, T0, { sid: 'sid_bbbb02' })]);
    const seen = (speedMps: number, tMs: number): FusionObservation => ({
      type: 'sighting', sid: 'sid_aaaa01', corridor: 'yamuna-exp', cw: 'sb', chainageM: 10_200, lat: 27.5, lon: 77.6, speedMps, tMs,
    });
    const r = applyPassing(s, [seen(8, T0 + 5000), seen(9, T0 + 6000)], T0 + 6000);
    const h = only(r.state);
    expect(h.members['sid_aaaa01']?.moving).toBe(true);
    expect(h.evidence['moving|sid_aaaa01']?.weight).toBe(-0.8);
    expect(h.tailChainageM).toBe(10_100);
    expect(h.headChainageM).toBe(10_100);
    expect(r.changed[0]?.vehicles).toBe(1);
  });

  it('a member still seen stopped refreshes its evidence (a standing queue does not decay away)', () => {
    const s = fold([rep('STOPPED', 10_000, T0)]);
    const stillStopped: FusionObservation = {
      type: 'sighting', sid: 'sid_aaaa01', corridor: 'yamuna-exp', cw: 'sb', chainageM: 10_002, lat: 27.5, lon: 77.6, speedMps: 0.2, tMs: T0 + 60_000,
    };
    const r = applyPassing(s, [stillStopped], T0 + 60_000);
    expect(logOddsAt(only(r.state).evidence, T0 + 60_000)).toBeCloseTo(1.05, 9);
    // Single-reporter CANDIDATE decays with tau 60 s: refreshed -> 1.05 e^-1 = 0.386 at 120 s; not -> 0.142 < 0.25.
    expect(only(tick(r.state, T0 + 120_000).state).status).toBe('CANDIDATE');
    expect(only(tick(s, T0 + 120_000).state).status).toBe('CLEARED');
    // The refresh never moves the member, head or tail.
    expect(only(r.state).headChainageM).toBe(10_000);
    expect(only(r.state).members['sid_aaaa01']?.chainageM).toBe(10_000);
  });

  it('single-reporter CANDIDATE decays with tau 60 s: clears between 86 s and 87 s (60 ln 4.2 = 86.1 s)', () => {
    const s = fold([rep('STOPPED', 10_000, T0)]);
    expect(only(tick(s, T0 + 86_000).state).status).toBe('CANDIDATE');
    const r = tick(s, T0 + 87_000);
    expect(only(r.state).status).toBe('CLEARED');
    expect(r.changed.map((h) => h.status)).toEqual(['CLEARED']);
    expect(r.changed[0]?.confidence).toBeCloseTo(sigmoid(1.05 * Math.exp(-87 / 60)), 9);
  });

  it('a CANDIDATE with two reporters keeps tau 180 s: two SLOWDOWNs (0.84) clear between 218 s and 219 s (180 ln 3.36 = 218.1 s)', () => {
    const s = fold([rep('SLOWDOWN', 10_000, T0), rep('SLOWDOWN', 10_020, T0, { sid: 'sid_bbbb02' })]);
    expect(only(s).status).toBe('CANDIDATE');
    expect(only(tick(s, T0 + 217_900).state).status).toBe('CANDIDATE');
    expect(only(tick(s, T0 + 219_000).state).status).toBe('CLEARED');
  });

  it('CONFIRMED decays to CLEARING below p 0.6 (L 0.405) before support runs out', () => {
    const s = fold([rep('HARD_BRAKE', 10_000, T0), rep('STOPPED', 10_000, T0), rep('STOPPED', 10_050, T0, { sid: 'sid_bbbb02' })]);
    // L0 = 2.8; p < 0.6 when 2.8 e^(-t/180) < ln 1.5, t > 180 ln(6.906) = 347.7 s
    expect(only(tick(s, T0 + 347_000).state).status).toBe('CONFIRMED');
    expect(only(tick(s, T0 + 348_000).state).status).toBe('CLEARING');
  });

  it('CLEARING returns to CONFIRMED when new positive reports lift p above 0.8', () => {
    let s = applyPassing(confirmed(), [pass('sid_pass01', T0 + 10_000)], T0 + 10_000).state;
    expect(only(s).status).toBe('CLEARING');
    s = applyReport(s, rep('STOPPED', 10_050, T0 + 20_000, { sid: 'sid_bbbb02' }), T0 + 20_000, P, sequentialIdFactory('hz', 9)).state;
    // L = 1.75 e^(-20/180) - 1.2 e^(-10/180) + 1.05 = 1.5660 - 1.1352 + 1.05 = 1.4808 -> p 0.8147 > 0.8
    expect(sigmoid(logOddsAt(only(s).evidence, T0 + 20_000))).toBeCloseTo(0.81468, 4);
    expect(only(s).status).toBe('CONFIRMED');
  });

  it('hard TTL: 20 min after the last report the hazard is CLEARED even while members stay stopped', () => {
    let s = fold([rep('OPS', 10_000, T0, { src: 'ops', sid: 'ops_desk01' })]);
    for (let t = 60_000; t <= 1_200_000; t += 60_000) {
      s = applyPassing(s, [{ type: 'sighting', sid: 'ops_desk01', corridor: 'yamuna-exp', cw: 'sb', chainageM: 10_000, lat: 27.5, lon: 77.6, speedMps: 0, tMs: T0 + t }], T0 + t).state;
      s = tick(s, T0 + t).state;
      if (t < 1_200_000) expect(only(s).status).toBe('CONFIRMED');
    }
    expect(only(s).status).toBe('CLEARED');
    expect(only(s).clearedMs).toBe(T0 + 1_200_000);
  });

  it('CLEARED is absorbing and expiresMs = last report + 1200 s', () => {
    const s = fold([rep('STOPPED', 10_000, T0)]);
    const cleared = tick(s, T0 + 260_000).state;
    const again = applyReport(cleared, rep('STOPPED', 10_000, T0 + 261_000, { sid: 'sid_bbbb02' }), T0 + 261_000, P, sequentialIdFactory('hz', 2));
    expect(again.outcome).toBe('NEW');
    expect(again.state.hazards['hz_000001']?.status).toBe('CLEARED');
    expect(again.changed[0]?.expiresMs).toBe(T0 + 261_000 + 1_200_000);
  });
});

describe('fusion: field-test regressions (18 Dec, two phones walking a test highway)', () => {
  const see = (sid: string, chainageM: number, speedMps: number, tMs: number): FusionObservation => ({
    type: 'sighting', sid, corridor: 'yamuna-exp', cw: 'sb', chainageM, lat: 27.5, lon: 77.6, speedMps, tMs,
  });
  const twoStopped = () => fold([rep('STOPPED', 317, T0), rep('STOPPED', 330, T0, { sid: 'sid_bbbb02' })]);

  it('members walking on at 1.5 m/s never drag head or tail forward; they leave beyond 30 m and the hazard clears 60 s later', () => {
    let s = twoStopped();
    expect(only(s).status).toBe('CONFIRMED');
    let leftAt = 0;
    for (let i = 1; i <= 40; i++) {
      const t = T0 + i * 2000;
      const r = applyPassing(s, [see('sid_aaaa01', 317 + 1.5 * 2 * i, 1.5, t), see('sid_bbbb02', 330 + 1.5 * 2 * i, 1.5, t)], t);
      s = tick(r.state, t).state;
      const h = s.hazards['hz_000001']!;
      expect(h.headChainageM).toBeLessThanOrEqual(330);
      expect(h.tailChainageM).toBeGreaterThanOrEqual(317);
      if (!leftAt && h.members['sid_aaaa01']?.moving && h.members['sid_bbbb02']?.moving) leftAt = t;
    }
    // 30 m at 3 m per step: both have left by step 11 (33 m from their stop points).
    expect(leftAt).toBe(T0 + 22_000);
    expect(s.hazards['hz_000001']?.orphanSinceMs).toBe(T0 + 22_000);
    expect(tick(s, T0 + 81_999).state.hazards['hz_000001']?.status).not.toBe('CLEARED');
    expect(tick(s, T0 + 82_000).state.hazards['hz_000001']?.status).toBe('CLEARED');
  });

  it('a member faster than 2 m/s leaves even inside the 30 m radius', () => {
    const r = applyPassing(twoStopped(), [see('sid_aaaa01', 320, 2.5, T0 + 3000)], T0 + 3000);
    const h = only(r.state);
    expect(h.members['sid_aaaa01']?.moving).toBe(true);
    expect(h.tailChainageM).toBe(330);
    expect(h.orphanSinceMs ?? null).toBeNull(); // sid_bbbb02 is still stopped
  });

  it('telemetry older than the member report is ignored (pre-brake speed is not "moving again")', () => {
    const s = fold([rep('STOPPED', 317, T0)]);
    const r = applyPassing(s, [see('sid_aaaa01', 250, 20, T0 - 5000)], T0 + 1000);
    expect(only(r.state).members['sid_aaaa01']?.moving).toBe(false);
    expect(r.changed).toEqual([]);
  });

  it('a new STOPPED report from another vehicle cancels the orphan clock', () => {
    let s = applyPassing(fold([rep('STOPPED', 317, T0)]), [see('sid_aaaa01', 400, 1.5, T0 + 10_000)], T0 + 10_000).state;
    expect(only(s).orphanSinceMs).toBe(T0 + 10_000);
    s = applyReport(s, rep('STOPPED', 320, T0 + 30_000, { sid: 'sid_cccc03' }), T0 + 30_000, P, sequentialIdFactory('hz', 5)).state;
    expect(only(s).orphanSinceMs).toBeNull();
    expect(only(tick(s, T0 + 75_000).state).status).not.toBe('CLEARED');
  });

  it('ignores automatic reports with eventConf < 0.15; human reports (OPS, MANUAL_FOG) are exempt', () => {
    const low = applyReport(emptyFusionState(), rep('STOPPED', 317, T0, { eventConf: 0.149 }), T0, P, sequentialIdFactory());
    expect(low.outcome).toBe('LOW_CONFIDENCE');
    expect(Object.keys(low.state.hazards)).toHaveLength(0);
    expect(applyReport(low.state, rep('STOPPED', 317, T0, { eventConf: 0.15 }), T0, P, sequentialIdFactory()).outcome).toBe('NEW');
    expect(applyReport(emptyFusionState(), rep('OPS', 317, T0, { src: 'ops', eventConf: 0 }), T0, P, sequentialIdFactory()).outcome).toBe('NEW');
    const s = fold([rep('STOPPED', 317, T0)]);
    expect(applyReport(s, rep('MANUAL_FOG', 320, T0, { sid: 'sid_bbbb02', eventConf: 0 }), T0, P, sequentialIdFactory('hz', 5)).outcome).toBe('JOINED');
  });

  it('publishes reporterSids (sorted, members only, max 20) in changed snapshots and band messages', () => {
    const s = fold([rep('STOPPED', 317, T0, { sid: 'sid_zzzz09' }), rep('STOPPED', 330, T0), rep('MANUAL_FOG', 325, T0, { sid: 'sid_fog001' })]);
    const band = toHazardBands(s, 'yamuna-exp', 'sb', T0)[0]!;
    expect(band.hazards[0]?.reporterSids).toEqual(['sid_aaaa01', 'sid_zzzz09']);
    expect(HazardBand.safeParse(band).success).toBe(true);
    let big = emptyFusionState();
    for (let i = 0; i < 25; i++) big = applyReport(big, rep('STOPPED', 317 + i, T0, { sid: `sid_m${String(i).padStart(5, '0')}` }), T0, P, sequentialIdFactory()).state;
    const h = toHazardBands(big, 'yamuna-exp', 'sb', T0)[0]!.hazards[0]!;
    expect(h.reporterSids).toHaveLength(20);
    expect(HazardState.safeParse(h).success).toBe(true);
    // Older snapshots without the field stay valid (backward compatible).
    const { reporterSids: _drop, ...legacy } = h;
    expect(HazardState.safeParse(legacy).success).toBe(true);
  });
});

describe('fusion: tick, removal and band snapshots', () => {
  it('removes CLEARED hazards after 30 s and publishes their band empty for 120 s', () => {
    const s0 = fold([rep('STOPPED', 5_000, T0)]);
    const s1 = tick(s0, T0 + 260_000).state;
    expect(toHazardBands(s1, 'yamuna-exp', 'sb', T0 + 260_000)[0]?.hazards[0]?.status).toBe('CLEARED');
    const r = tick(s1, T0 + 290_000);
    expect(r.removed).toEqual(['hz_000001']);
    expect(Object.keys(r.state.hazards)).toHaveLength(0);
    const bands = toHazardBands(r.state, 'yamuna-exp', 'sb', T0 + 290_000);
    expect(bands).toHaveLength(1);
    expect(bands[0]).toMatchObject({ band: 2, hazards: [], type: 'hazband' });
    expect(hazardBandExpiryS(bands[0]!, T0 + 290_000)).toBe(120);
    expect(toHazardBands(tick(r.state, T0 + 411_000).state, 'yamuna-exp', 'sb', T0 + 411_000)).toHaveLength(0);
  });

  it('a tail moving into another band vacates the old one', () => {
    const s = fold([rep('STOPPED', 4_100, T0), rep('STOPPED', 3_950, T0 + 5000, { sid: 'sid_bbbb02' })]);
    const bands = toHazardBands(s, 'yamuna-exp', 'sb', T0 + 5000);
    expect(bands.map((b) => [b.band, b.hazards.length])).toEqual([
      [1, 1],
      [2, 0],
    ]);
  });

  it('groups by tail band, sorts by band, caps at 20 per band (highest confidence first) and validates', () => {
    const p = fusionParams({ associationRadiusM: 20 });
    let s = emptyFusionState();
    const ids = sequentialIdFactory();
    for (let i = 0; i < 21; i++) {
      const kind: HazardKind = i === 7 ? 'OPS' : 'STOPPED';
      s = applyReport(s, rep(kind, 2_000 + i * 50, T0, { sid: `sid_q${String(i).padStart(5, '0')}` }), T0, p, ids).state;
    }
    s = applyReport(s, rep('STOPPED', 100, T0, { sid: 'sid_other01' }), T0, p, ids).state;
    const bands = toHazardBands(s, 'yamuna-exp', 'sb', T0, p);
    expect(bands.map((b) => b.band)).toEqual([0, 1]);
    expect(bands[1]?.hazards).toHaveLength(20);
    expect(bands[1]?.hazards[0]?.hazardId).toBe('hz_000008');
    for (const b of bands) expect(HazardBand.safeParse(b).success).toBe(true);
    expect(toHazardBands(s, 'yamuna-exp', 'nb', T0)).toEqual([]);
    expect(hazardBandExpiryS(bands[0]!, T0)).toBe(1200);
  });

  it('tick reports a decaying hazard only when confidence moved by >= 0.05', () => {
    const s = fold([rep('HARD_BRAKE', 10_000, T0), rep('STOPPED', 10_000, T0)]);
    expect(tick(s, T0 + 5_000).changed).toEqual([]);
    const r = tick(s, T0 + 60_000); // p 0.852 -> sigmoid(1.75 e^(-1/3)) = 0.783
    expect(r.changed).toHaveLength(1);
    expect(r.changed[0]?.confidence).toBeCloseTo(sigmoid(1.75 * Math.exp(-1 / 3)), 9);
    expect(only(r.state).version).toBe(only(s).version + 1);
  });

  it('prunes dedupe ids after an hour', () => {
    const s = fold([rep('STOPPED', 10_000, T0)]);
    expect(Object.keys(tick(s, T0 + 3_600_000).state.seen)).toHaveLength(1);
    expect(Object.keys(tick(s, T0 + 3_600_001).state.seen)).toHaveLength(0);
  });
});

describe('fusion: rate limit helper (per client per minute)', () => {
  it('keys by minute, allows 30 then blocks, resets next minute', () => {
    expect(rateLimitKey('cli', 120_500)).toBe('cli#2');
    expect(rateLimitTtlEpochS(120_500)).toBe(240);
    let st = { counts: {} };
    let last = { allowed: true, count: 0, state: st };
    for (let i = 0; i < 31; i++) {
      last = rateLimitStep(st, 'cli', T0 + i);
      st = last.state;
      if (i < 30) expect(last.allowed).toBe(true);
    }
    expect(last.allowed).toBe(false);
    expect(last.count).toBe(31);
    const next = rateLimitStep(st, 'cli', T0 + 60_000);
    expect(next.allowed).toBe(true);
    expect(next.count).toBe(1);
    expect(Object.keys(next.state.counts)).toHaveLength(1);
  });
});

describe('fusion: properties', () => {
  const kinds: HazardKind[] = ['STOPPED', 'HARD_BRAKE', 'SLOWDOWN', 'MANUAL_FOG', 'OPS'];
  const arbStep = fc.oneof(
    fc.record({
      t: fc.constant('rep' as const),
      kind: fc.constantFrom(...kinds),
      chainageM: fc.integer({ min: 0, max: 8000 }),
      dtS: fc.integer({ min: 0, max: 120 }),
      sid: fc.integer({ min: 0, max: 5 }),
      cw: fc.constantFrom('nb', 'sb'),
    }),
    fc.record({ t: fc.constant('pass' as const), dtS: fc.integer({ min: 0, max: 120 }), sid: fc.integer({ min: 0, max: 9 }), hz: fc.integer({ min: 1, max: 6 }) }),
    fc.record({ t: fc.constant('see' as const), dtS: fc.integer({ min: 0, max: 120 }), sid: fc.integer({ min: 0, max: 5 }), speed: fc.double({ min: 0, max: 30, noNaN: true }), chainageM: fc.integer({ min: 0, max: 8000 }) }),
    fc.record({ t: fc.constant('tick' as const), dtS: fc.integer({ min: 0, max: 600 }) }),
  );

  it('every published snapshot is schema-valid, tail <= head, p in [0, 1], CLEARED is absorbing', () => {
    fc.assert(
      fc.property(fc.array(arbStep, { maxLength: 40 }), (steps) => {
        let s = emptyFusionState();
        let now = T0;
        const ids = sequentialIdFactory();
        const clearedIds = new Set<string>();
        for (const st of steps) {
          now += st.dtS * 1000;
          let changed: HazardState[] = [];
          if (st.t === 'rep') {
            const r = applyReport(s, rep(st.kind, st.chainageM, now, { sid: `sid_prop${st.sid}0`, cw: st.cw }), now, P, ids);
            s = r.state;
            changed = r.changed;
          } else if (st.t === 'pass') {
            const r = applyPassing(s, [{ type: 'pass', hazardId: `hz_00000${st.hz}`, sid: `sid_pass${st.sid}0`, speedMps: 20, tMs: now }], now);
            s = r.state;
            changed = r.changed;
          } else if (st.t === 'see') {
            const r = applyPassing(s, [{ type: 'sighting', sid: `sid_prop${st.sid}0`, corridor: 'yamuna-exp', cw: 'sb', chainageM: st.chainageM, lat: 27.5, lon: 77.6, speedMps: st.speed, tMs: now }], now);
            s = r.state;
            changed = r.changed;
          } else {
            const r = tick(s, now);
            s = r.state;
            changed = r.changed;
          }
          for (const h of changed) {
            expect(HazardState.safeParse(h).success).toBe(true);
            expect(h.tailChainageM).toBeLessThanOrEqual(h.headChainageM);
            if (clearedIds.has(h.hazardId)) expect(h.status).toBe('CLEARED');
          }
          for (const h of Object.values(s.hazards)) if (h.status === 'CLEARED') clearedIds.add(h.hazardId);
          for (const cw of ['nb', 'sb']) for (const b of toHazardBands(s, 'yamuna-exp', cw, now)) expect(b.hazards.length).toBeLessThanOrEqual(20);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('log-odds decay is monotone toward the prior and confidence stays in (0, 1)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ w: fc.double({ min: -5, max: 5, noNaN: true }), age: fc.integer({ min: 0, max: 3600 }) }), { maxLength: 10 }),
        fc.integer({ min: 1, max: 3600 }),
        (items, dtS) => {
          const evidence = Object.fromEntries(items.map((it, i) => [`k${i}`, { tMs: T0 - it.age * 1000, weight: it.w }]));
          const a = logOddsAt(evidence, T0);
          const b = logOddsAt(evidence, T0 + dtS * 1000);
          expect(Math.abs(b)).toBeLessThanOrEqual(Math.abs(a) + 1e-9 + items.reduce((m, x) => m + Math.abs(x.w), 0));
          const p = sigmoid(b);
          expect(p).toBeGreaterThanOrEqual(0);
          expect(p).toBeLessThanOrEqual(1);
          // Each term shrinks by exactly e^(-dt/tau).
          const sum = items.reduce((m, x) => m + x.w * Math.exp(-x.age / 180), 0);
          expect(a).toBeCloseTo(sum, 9);
          expect(b).toBeCloseTo(sum * Math.exp(-dtS / 180), 9);
        },
      ),
    );
  });
});
