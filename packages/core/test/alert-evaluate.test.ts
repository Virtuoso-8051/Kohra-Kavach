import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  AlertStateMachine,
  LEVEL_RANK,
  alertParams,
  evaluateHazardsAhead,
  hazardFromReport,
  kmhToMps,
  stopBeforeTailSpeedMps,
  stoppingDistanceM,
} from '../src/alert/index.js';
import type { HazardLike } from '../src/alert/index.js';

const P = alertParams();
const hz = (tail: number, w = 0, extra: Partial<HazardLike> = {}): HazardLike => ({
  hazardId: `hz_${Math.round(tail)}`,
  cw: 'sb',
  status: 'CONFIRMED',
  tailChainageM: tail,
  headChainageM: tail + 100,
  tailSpeedMps: w,
  ...extra,
});
const at = (v: number, s = 10_000) => ({ cw: 'sb', chainageM: s, speedMps: v });
const level = (gap: number, v: number, w = 0) => evaluateHazardsAhead(at(v), [hz(10_000 + gap, w)], null, P).level;

describe('alert levels: golden values (t_r 1.5 s, b_comf 3.4, b_emg 5.4, margins 300/50 m, horizon 45 s)', () => {
  it('80 km/h: D_comf = 33.33 + 72.62 = 105.96 m, D_emg = 33.33 + 45.73 = 79.06 m', () => {
    const v = kmhToMps(80);
    expect(stoppingDistanceM(v, 1.5, 3.4)).toBeCloseTo(105.955, 2);
    expect(stoppingDistanceM(v, 1.5, 5.4)).toBeCloseTo(79.058, 2);
    // stationary tail: CRITICAL iff gap <= 79.06 + 50 = 129.06 m; WARNING iff gap <= v*45 = 1000 m
    expect(level(129, v)).toBe('CRITICAL');
    expect(level(130, v)).toBe('WARNING');
    expect(level(999, v)).toBe('WARNING');
    expect(level(1001, v)).toBe('ADVISORY');
    expect(level(5000, v)).toBe('ADVISORY');
    expect(level(5001, v)).toBe('NONE');
    // queue growing towards me at 3 m/s: d_eff = 22.22/25.22 gap = 0.8811 gap -> CRITICAL iff gap <= 146.48 m;
    // t* = gap / 25.22 <= 45 -> WARNING iff gap <= 1135 m
    expect(level(146, v, -3)).toBe('CRITICAL');
    expect(level(147, v, -3)).toBe('WARNING');
    expect(level(1134, v, -3)).toBe('WARNING');
    expect(level(1136, v, -3)).toBe('ADVISORY');
  });
  it('40 km/h: D_comf = 16.67 + 18.16 = 34.82 m, D_emg = 16.67 + 11.43 = 28.10 m', () => {
    const v = kmhToMps(40);
    // CRITICAL iff gap <= 78.10 m; WARNING iff gap <= max(11.11*45 = 500, 34.82 + 300 = 334.8) = 500 m
    expect(level(78, v)).toBe('CRITICAL');
    expect(level(79, v)).toBe('WARNING');
    expect(level(499, v)).toBe('WARNING');
    expect(level(501, v)).toBe('ADVISORY');
    const ev = evaluateHazardsAhead(at(v), [hz(10_300)], 50, P);
    expect(ev.hazard?.stopDistComfortM).toBeCloseTo(34.822, 2);
    expect(ev.hazard?.stopDistEmergencyM).toBeCloseTo(28.098, 2);
    expect(ev.hazard?.explanation.rules.find((r) => r.level === 'WARNING')?.satisfied).toBe(true);
    // fog safe speed (V = 50 m, b = 4): 4(-1.5 + sqrt(27.25)) = 14.881 m/s; stop-before-tail at 300 m is far higher -> recommended = 14.881
    expect(ev.fogSafeSpeedMps).toBeCloseTo(14.881, 3);
    expect(ev.recommendedSpeedMps).toBeCloseTo(14.881, 3);
  });
  it('stop-before-tail speed: stationary tail equals the safe-speed formula; a growing queue lowers it', () => {
    // gap 50 m, w = 0, b = 4: 4(-1.5 + sqrt(2.25 + 25)) = 14.881 m/s
    expect(stopBeforeTailSpeedMps(50, 0, 1.5, 4)).toBeCloseTo(14.881, 3);
    expect(stopBeforeTailSpeedMps(50, -3, 1.5, 4)).toBeLessThan(14.88);
    expect(stopBeforeTailSpeedMps(4, -3, 1.5, 4)).toBe(0);
    const ev = evaluateHazardsAhead(at(20), [hz(10_040)], 200, P);
    expect(ev.recommendedSpeedMps).toBe(ev.stopBeforeTailSpeedMps);
  });
});

describe('who counts', () => {
  it('only hazards ahead on my carriageway that are not CLEARED; most severe wins, ties go to the nearest', () => {
    const v = kmhToMps(80);
    const list = [hz(9_900), hz(10_500, 0, { cw: 'nb' }), hz(10_200, 0, { status: 'CLEARED' }), hz(10_800), hz(10_600)];
    const ev = evaluateHazardsAhead(at(v), list, null, P);
    expect(ev.assessments.map((a) => a.hazardId)).toEqual(['hz_10600', 'hz_10800']);
    expect(ev.hazard?.hazardId).toBe('hz_10600');
    expect(ev.level).toBe('WARNING');
    expect(evaluateHazardsAhead(at(v), [hz(10_000)], null, P).level).toBe('NONE'); // gap 0: not ahead
    expect(evaluateHazardsAhead(at(v), [], null, P)).toMatchObject({ level: 'NONE', hazard: null, recommendedSpeedMps: null });
  });
  it('a stopped follower gets at most ADVISORY, even with the queue growing towards it', () => {
    expect(level(30, 0, -3)).toBe('ADVISORY');
  });
  it('a fast-path report becomes a stationary provisional hazard', () => {
    const h = hazardFromReport({ eventId: '0b6b6a3e-5f0e-4b1a-9d7e-3c2f1a0b9e11', cw: 'sb', chainageM: 10_100 });
    expect(h).toMatchObject({ cw: 'sb', tailChainageM: 10_100, tailSpeedMps: 0, status: 'CANDIDATE' });
    expect(evaluateHazardsAhead(at(kmhToMps(80)), [h], null, P).level).toBe('CRITICAL');
  });
  it('rejects inconsistent parameter overrides', () => {
    expect(() => evaluateHazardsAhead(at(20), [], null, alertParams({ decelEmergencyMps2: 3, decelComfortMps2: 4 }))).toThrow();
  });
});

describe('properties', () => {
  const arb = fc.record({
    gap: fc.double({ min: 0.1, max: 8000, noNaN: true }),
    v: fc.double({ min: 0, max: 45, noNaN: true }),
    w: fc.double({ min: -8, max: 0, noNaN: true }),
    tr: fc.double({ min: 0.7, max: 3, noNaN: true }),
    bc: fc.double({ min: 2, max: 5, noNaN: true }),
    be: fc.double({ min: 5, max: 9, noNaN: true }),
    mc: fc.double({ min: 0, max: 300, noNaN: true }),
  });
  it('CRITICAL region is inside the WARNING region', () => {
    fc.assert(
      fc.property(arb, ({ gap, v, w, tr, bc, be, mc }) => {
        const p = alertParams({ reactionTimeS: tr, decelComfortMps2: bc, decelEmergencyMps2: be, criticalMarginM: mc, warningMarginM: Math.max(mc, 50) });
        const ev = evaluateHazardsAhead(at(v), [hz(10_000 + gap, w)], null, p);
        if (ev.level === 'CRITICAL') {
          const rules = ev.hazard!.explanation.rules;
          expect(rules.filter((r) => r.level === 'WARNING').some((r) => r.satisfied)).toBe(true);
        }
      }),
    );
  });
  it('the level never increases with distance', () => {
    fc.assert(
      fc.property(arb, fc.double({ min: 0, max: 3000, noNaN: true }), ({ gap, v, w }, d) => {
        expect(LEVEL_RANK[level(gap + d, v, w)]).toBeLessThanOrEqual(LEVEL_RANK[level(gap, v, w)]);
      }),
    );
  });
});

describe('AlertStateMachine', () => {
  const v = kmhToMps(80);
  const evalAt = (gap: number) => evaluateHazardsAhead(at(v), [hz(10_000 + gap, 0, { hazardId: "hz_fixed" })], null, P);
  it('escalates immediately and de-escalates only after the 5 s hold', () => {
    const sm = new AlertStateMachine(P);
    expect(sm.update(evalAt(100), 0)).toMatchObject({ level: 'CRITICAL', previous: 'NONE', changed: true });
    expect(sm.update(evaluateHazardsAhead(at(v), [], null, P), 1000).level).toBe('CRITICAL');
    expect(sm.update(evaluateHazardsAhead(at(v), [], null, P), 4900).level).toBe('CRITICAL');
    expect(sm.update(evaluateHazardsAhead(at(v), [], null, P), 6000)).toMatchObject({ level: 'NONE', changed: true });
  });
  it('fires each countdown cue once per hazard; jumping past several speaks only the nearest', () => {
    const sm = new AlertStateMachine(P);
    const spoken: number[] = [];
    let t = 0;
    for (let gap = 900; gap > 100; gap -= 22) spoken.push(...sm.update(evalAt(gap), (t += 1000)).cues.map((c) => c.thresholdM));
    expect(spoken).toEqual([500, 300, 150]);
    const sm2 = new AlertStateMachine(P);
    expect(sm2.update(evalAt(280), 0).cues.map((c) => c.thresholdM)).toEqual([300]);
    expect(sm2.update(evalAt(270), 1000).cues).toEqual([]);
  });
});

describe('walking-test alert overrides (labelled demo)', () => {
  it('a follower walking at 0.8 m/s gets WARNING inside ~50 m and CRITICAL inside ~16 m', async () => {
    const { WALKING_TEST_ALERT_OVERRIDES, alertParams: ap, evaluateHazardsAhead: ev } = await import('../src/alert/index.js');
    const p = ap(WALKING_TEST_ALERT_OVERRIDES);
    const hz = (tail: number) => [{ hazardId: 'hz-walk-1', cw: 'sb', status: 'CANDIDATE' as const, tailChainageM: tail, headChainageM: tail, tailSpeedMps: 0 }];
    const me = { cw: 'sb', chainageM: 100, speedMps: 0.8 };
    expect(ev(me, hz(200), null, p).level).toBe('ADVISORY');
    expect(ev(me, hz(140), null, p).level).toBe('WARNING');
    expect(ev(me, hz(110), null, p).level).toBe('CRITICAL');
    // The registry (car) values give only the silent ADVISORY at this pace.
    expect(ev(me, hz(110), null, ap()).level).toBe('ADVISORY');
  });
});
