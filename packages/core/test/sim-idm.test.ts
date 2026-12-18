import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  ballisticDisplacementM,
  ballisticSpeedMps,
  equilibriumGapM,
  equilibriumSpeedMps,
  fogDesiredSpeedMps,
  idmAccel,
  idmDesiredGapM,
  idmFreeAccelMps2,
} from '../src/sim/idm.js';
import type { IdmParams } from '../src/sim/idm.js';

const CAR: IdmParams = {
  desiredSpeedMps: 30,
  timeGapS: 1.5,
  minGapM: 2,
  accelMps2: 0.73,
  comfortDecelMps2: 1.67,
  delta: 4,
};

describe('IDM (golden values)', () => {
  it('equilibrium gap s_e(v) = (s0 + vT) / sqrt(1 - (v/v0)^4)', () => {
    // v = 15, v0 = 30: (v/v0)^4 = 0.0625; sqrt(0.9375) = 0.9682458; (2 + 22.5) / 0.9682458 = 25.30348
    expect(equilibriumGapM(CAR, 15)).toBeCloseTo(25.30348, 4);
    // v = 20: (2/3)^4 = 0.1975309; sqrt(0.8024691) = 0.8958064; 32 / 0.8958064 = 35.72198
    expect(equilibriumGapM(CAR, 20)).toBeCloseTo(35.72198, 4);
    expect(equilibriumGapM(CAR, 0)).toBe(2);
    expect(equilibriumGapM(CAR, 30)).toBe(Number.POSITIVE_INFINITY);
    expect(() => equilibriumGapM(CAR, -1)).toThrow(RangeError);
  });

  it('desired dynamic gap s* = s0 + vT + v dv / (2 sqrt(ab))', () => {
    // sqrt(0.73 * 1.67) = 1.1041286; 20 * 5 / 2.2082572 = 45.28459; 2 + 30 + 45.28459 = 77.28459
    expect(idmDesiredGapM(20, 5, 1.5, 2, 0.73, 1.67)).toBeCloseTo(77.28459, 4);
    // A much faster leader never pulls s* below s0.
    expect(idmDesiredGapM(10, -100, 1.5, 2, 0.73, 1.67)).toBe(2);
  });

  it('free-road acceleration a [1 - (v/v0)^4]', () => {
    // 0.73 * (1 - 0.0625) = 0.684375
    expect(idmFreeAccelMps2(15, 30, 0.73, 4)).toBeCloseTo(0.684375, 9);
    expect(idmFreeAccelMps2(30, 30, 0.73, 4)).toBeCloseTo(0, 12);
    expect(idmFreeAccelMps2(36, 30, 0.73, 4)).toBeLessThan(0);
    // delta != 4 path: 0.73 * (1 - 0.5^2) = 0.5475
    expect(idmFreeAccelMps2(15, 30, 0.73, 2)).toBeCloseTo(0.5475, 9);
  });

  it('overlap (gap <= 0) asks for unbounded braking', () => {
    expect(idmAccel(CAR, 10, 0, 0)).toBe(Number.NEGATIVE_INFINITY);
    expect(idmAccel(CAR, 10, -1, 0)).toBe(Number.NEGATIVE_INFINITY);
  });

  it('fog desired speed = min(clear, k * v_safe(V))', () => {
    // v_safe(50 m; 1.5 s, 4 m/s²) = 4 (-1.5 + sqrt(2.25 + 25)) = 14.880613; * 1.6 = 23.808981
    expect(fogDesiredSpeedMps(27.7778, 50, 1.6, 1.5, 4)).toBeCloseTo(23.808981, 5);
    // Clear air: the clear-weather speed wins.
    expect(fogDesiredSpeedMps(27.7778, 1000, 1.6, 1.5, 4)).toBe(27.7778);
  });

  it('ballistic update never produces negative speeds or backward motion', () => {
    // v = 2, a = -5, dt = 1: stops inside the step after v² / (2|a|) = 0.4 m.
    expect(ballisticSpeedMps(2, -5, 1)).toBe(0);
    expect(ballisticDisplacementM(2, -5, 1)).toBeCloseTo(0.4, 12);
    // Regular step: 10 * 0.05 + 0.5 * 1 * 0.0025 = 0.50125
    expect(ballisticDisplacementM(10, 1, 0.05)).toBeCloseTo(0.50125, 12);
    expect(ballisticSpeedMps(10, 1, 0.05)).toBeCloseTo(10.05, 12);
  });
});

describe('IDM (properties)', () => {
  const params = fc.record({
    desiredSpeedMps: fc.double({ min: 5, max: 45, noNaN: true }),
    timeGapS: fc.double({ min: 0.5, max: 3, noNaN: true }),
    minGapM: fc.double({ min: 0.5, max: 5, noNaN: true }),
    accelMps2: fc.double({ min: 0.2, max: 3, noNaN: true }),
    comfortDecelMps2: fc.double({ min: 0.5, max: 4, noNaN: true }),
    delta: fc.constantFrom(4, 2, 6),
  });

  it('acceleration is zero at the equilibrium gap with no speed difference', () => {
    fc.assert(
      fc.property(params, fc.double({ min: 0, max: 0.95, noNaN: true }), (p, frac) => {
        const v = frac * p.desiredSpeedMps;
        const s = equilibriumGapM(p, v);
        expect(Math.abs(idmAccel(p, v, s, 0))).toBeLessThan(1e-9);
      }),
    );
  });

  it('equilibriumSpeedMps inverts equilibriumGapM', () => {
    fc.assert(
      fc.property(params, fc.double({ min: 0.01, max: 0.95, noNaN: true }), (p, frac) => {
        const v = frac * p.desiredSpeedMps;
        expect(equilibriumSpeedMps(p, equilibriumGapM(p, v))).toBeCloseTo(v, 6);
      }),
    );
  });

  it('equilibrium gap grows with speed', () => {
    fc.assert(
      fc.property(params, fc.double({ min: 0, max: 0.9, noNaN: true }), (p, frac) => {
        const v = frac * p.desiredSpeedMps;
        expect(equilibriumGapM(p, v + 0.01)).toBeGreaterThan(equilibriumGapM(p, v));
      }),
    );
  });

  it('a gap at or below s0 has zero equilibrium speed', () => {
    expect(equilibriumSpeedMps(CAR, 2)).toBe(0);
    expect(equilibriumSpeedMps(CAR, 1)).toBe(0);
  });

  it('ballistic speed is never negative and displacement never backwards', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 60, noNaN: true }),
        fc.double({ min: -15, max: 4, noNaN: true }),
        fc.double({ min: 0.005, max: 0.25, noNaN: true }),
        (v, a, dt) => {
          expect(ballisticSpeedMps(v, a, dt)).toBeGreaterThanOrEqual(0);
          expect(ballisticDisplacementM(v, a, dt)).toBeGreaterThanOrEqual(0);
        },
      ),
    );
  });
});
