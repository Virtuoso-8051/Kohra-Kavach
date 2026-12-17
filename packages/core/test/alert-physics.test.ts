import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  ALERT_PARAMS,
  alertParams,
  effectiveDistanceM,
  kmhToMps,
  mpsToKmh,
  safeSpeedMps,
  stoppingDistanceM,
  timeToTailS,
} from '../src/alert/index.js';

describe('stopping distance (golden values, hand-computed)', () => {
  it('80 km/h, t_r 1.5 s, b 3.4 m/s² -> 33.33 + 72.62 = 105.95 m', () => {
    const v = kmhToMps(80); // 22.222 m/s
    expect(stoppingDistanceM(v, 1.5, 3.4)).toBeCloseTo(105.95, 1);
  });
  it('is zero at rest and rejects nonsense inputs', () => {
    expect(stoppingDistanceM(0, 1.5, 3.4)).toBe(0);
    expect(() => stoppingDistanceM(-1, 1.5, 3.4)).toThrow(RangeError);
    expect(() => stoppingDistanceM(10, 1.5, 0)).toThrow(RangeError);
    expect(() => stoppingDistanceM(Number.NaN, 1.5, 3.4)).toThrow(RangeError);
  });
});

describe('fog safe speed', () => {
  it('matches the plan examples (t_r 1.5 s, b 4 m/s²)', () => {
    expect(mpsToKmh(safeSpeedMps(50, 1.5, 4))).toBeCloseTo(53.6, 1);
    expect(mpsToKmh(safeSpeedMps(30, 1.5, 4))).toBeCloseTo(38.2, 1);
    expect(safeSpeedMps(0, 1.5, 4)).toBe(0);
  });
  it('is the exact inverse of stopping distance (property)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 2000, noNaN: true }),
        fc.double({ min: 0.5, max: 3, noNaN: true }),
        fc.double({ min: 2, max: 9, noNaN: true }),
        (vis, tr, b) => {
          const v = safeSpeedMps(vis, tr, b);
          expect(stoppingDistanceM(v, tr, b)).toBeCloseTo(vis, 6);
        },
      ),
    );
  });
  it('increases with visibility (property)', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 1000, noNaN: true }), fc.double({ min: 0.01, max: 500, noNaN: true }), (a, d) => {
        expect(safeSpeedMps(a + d, 1.5, 4)).toBeGreaterThan(safeSpeedMps(a, 1.5, 4));
      }),
    );
  });
});

describe('moving queue tail', () => {
  it('stationary tail: t* = gap / v and d_eff = gap', () => {
    expect(timeToTailS(600, 20, 0)).toBeCloseTo(30, 9);
    expect(effectiveDistanceM(600, 20, 0)).toBeCloseTo(600, 9);
  });
  it('queue growing towards the follower at 3 m/s shortens the effective distance', () => {
    // t* = 600 / (20 - (-3)) = 26.087 s ; d_eff = 20 * 26.087 = 521.7 m
    expect(timeToTailS(600, 20, -3)).toBeCloseTo(26.087, 3);
    expect(effectiveDistanceM(600, 20, -3)).toBeCloseTo(521.74, 2);
  });
  it('not closing in -> Infinity; already at the tail -> 0', () => {
    expect(timeToTailS(600, 0, 0)).toBe(Number.POSITIVE_INFINITY);
    expect(effectiveDistanceM(600, 0, 0)).toBe(Number.POSITIVE_INFINITY);
    expect(timeToTailS(0, 20, 0)).toBe(0);
    expect(timeToTailS(-5, 20, 0)).toBe(0);
  });
});

describe('alert parameters', () => {
  it('declare provenance and resolve with overrides', () => {
    expect(ALERT_PARAMS.reactionTimeS.provenance.kind).toBe('LITERATURE');
    expect(alertParams().reactionTimeS).toBe(1.5);
    expect(alertParams({ warningHorizonS: 30 }).warningHorizonS).toBe(30);
    expect(() => alertParams({ reactionTimeS: 10 })).toThrow(/outside/);
  });
});
