import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { STREAM, Xoshiro128, clipSd, deriveSeed, hashString, lognormalFrom, mix32, rngFor } from '../src/sim/rng.js';
import { bootstrapMeanCi, mean, median, pairedBootstrapCi, quantileSorted } from '../src/sim/stats.js';
import { simParams, SIM_PARAMS } from '../src/sim/params.js';
import { laneMixes, pickClass } from '../src/sim/vehicles.js';

describe('xoshiro128**', () => {
  it('matches the reference algorithm from state (1, 2, 3, 4)', () => {
    // Hand-computed: out1 = rotl(2 * 5, 7) * 9 = 1280 * 9 = 11520; the state update gives s1 = 0, so
    // out2 = 0; then s1 = 1029: out3 = rotl(5145, 7) * 9 = 658560 * 9 = 5927040.
    const g = Xoshiro128.fromState(1, 2, 3, 4);
    expect([g.nextU32(), g.nextU32(), g.nextU32()]).toEqual([11520, 0, 5927040]);
    expect(() => Xoshiro128.fromState(0, 0, 0, 0)).toThrow(RangeError);
  });

  it('is deterministic per (seed, labels) and labels separate the streams', () => {
    const a = rngFor(7, STREAM.vehicle, 0, 3);
    const b = rngFor(7, STREAM.vehicle, 0, 3);
    const c = rngFor(7, STREAM.vehicle, 0, 4);
    const xa = [a.nextU32(), a.nextU32(), a.nextU32()];
    expect([b.nextU32(), b.nextU32(), b.nextU32()]).toEqual(xa);
    expect([c.nextU32(), c.nextU32(), c.nextU32()]).not.toEqual(xa);
    expect(deriveSeed(1, 2, 3)).not.toBe(deriveSeed(1, 3, 2));
  });

  it('uniform() is in the open interval (0, 1) and int(n) in [0, n)', () => {
    fc.assert(
      fc.property(fc.nat({ max: 0xffffffff }), fc.integer({ min: 1, max: 1000 }), (seed, n) => {
        const g = new Xoshiro128(seed);
        for (let k = 0; k < 50; k++) {
          const u = g.uniform();
          expect(u).toBeGreaterThan(0);
          expect(u).toBeLessThan(1);
          const i = g.int(n);
          expect(Number.isInteger(i) && i >= 0 && i < n).toBe(true);
        }
      }),
      { numRuns: 50 },
    );
  });

  it('normal() has mean about 0 and variance about 1', () => {
    const g = new Xoshiro128(123);
    const xs = Array.from({ length: 20000 }, () => g.normal());
    const m = mean(xs);
    const v = mean(xs.map((x) => (x - m) ** 2));
    expect(Math.abs(m)).toBeLessThan(0.03);
    expect(Math.abs(v - 1)).toBeLessThan(0.05);
  });

  it('rejects invalid seeds and helpers behave', () => {
    expect(() => new Xoshiro128(-1)).toThrow(RangeError);
    expect(() => deriveSeed(1.5)).toThrow(RangeError);
    expect(() => new Xoshiro128(1).int(0)).toThrow(RangeError);
    expect(mix32(0)).toBe(0);
    expect(hashString('p30-v50-k20')).toBe(hashString('p30-v50-k20'));
    expect(hashString('a')).not.toBe(hashString('b'));
    expect(clipSd(5, 3)).toBe(3);
    expect(clipSd(-5, 3)).toBe(-3);
    expect(lognormalFrom(0, 1.25, 0.3)).toBe(1.25);
    expect(lognormalFrom(1, 1, Math.log(2))).toBeCloseTo(2, 12);
  });
});

describe('statistics', () => {
  it('mean, median and type-7 quantiles (golden)', () => {
    expect(mean([1, 2, 3, 4])).toBe(2.5);
    expect(Number.isNaN(mean([]))).toBe(true);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    // h = (4 - 1) * 0.25 = 0.75 -> 1 + 0.75 * (2 - 1) = 1.75
    expect(quantileSorted([1, 2, 3, 4], 0.25)).toBe(1.75);
    expect(quantileSorted([1, 2, 3, 4], 1)).toBe(4);
    expect(() => quantileSorted([1], 1.5)).toThrow(RangeError);
  });

  it('bootstrap CI of a constant sample is that constant; the CI brackets the mean', () => {
    const ci0 = bootstrapMeanCi([3, 3, 3], new Xoshiro128(1), 200, 0.95);
    expect(ci0).toEqual({ low: 3, high: 3 });
    const g = new Xoshiro128(9);
    const xs = Array.from({ length: 200 }, () => g.normal() + 10);
    const ci = bootstrapMeanCi(xs, new Xoshiro128(2), 1000, 0.95);
    expect(ci.low).toBeLessThan(mean(xs));
    expect(ci.high).toBeGreaterThan(mean(xs));
    expect(ci.high - ci.low).toBeLessThan(0.5);
    expect(() => bootstrapMeanCi(xs, new Xoshiro128(2), 0, 0.95)).toThrow(RangeError);
    expect(() => bootstrapMeanCi(xs, new Xoshiro128(2), 10, 1)).toThrow(RangeError);
  });

  it('paired bootstrap: a constant shift gives an exact CI; relative change is null for a zero baseline', () => {
    const base = [5, 7, 9, 11];
    const treated = base.map((b) => b - 2);
    const ci = pairedBootstrapCi(base, treated, new Xoshiro128(3), 500, 0.95);
    expect(ci.diff.low).toBeCloseTo(-2, 12);
    expect(ci.diff.high).toBeCloseTo(-2, 12);
    expect(ci.relative).not.toBeNull();
    expect(pairedBootstrapCi([0, 0], [1, 2], new Xoshiro128(3), 100, 0.95).relative).toBeNull();
    expect(() => pairedBootstrapCi([1], [1, 2], new Xoshiro128(3), 100, 0.95)).toThrow(RangeError);
  });
});

describe('sim parameters and traffic mix', () => {
  it('every parameter has provenance; consistency checks throw', () => {
    for (const [key, def] of Object.entries(SIM_PARAMS)) {
      expect(def.provenance.ref.length, key).toBeGreaterThan(0);
    }
    expect(() => simParams({ truckShare: 0.7, busShare: 0.5 })).toThrow();
    expect(() => simParams({ reactionMinS: 2, reactionMaxS: 1.5 })).toThrow();
    expect(simParams({ fogSpeedFactor: 2 }).fogSpeedFactor).toBe(2);
  });

  it('lane mixes are probability vectors that keep the carriageway heavy share (unless a lane saturates)', () => {
    const p = simParams();
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 8 }), (lanes) => {
        const mixes = laneMixes(p, lanes);
        let heavy = 0;
        for (const m of mixes) {
          expect(m.car + m.truck + m.bus + m.twoWheeler).toBeCloseTo(1, 12);
          heavy += m.truck + m.bus;
        }
        // Up to 5 lanes no lane saturates, so the heavy share is kept exactly; beyond, it can only drop.
        if (lanes <= 5) expect(heavy / lanes).toBeCloseTo(p.truckShare + p.busShare, 9);
        else expect(heavy / lanes).toBeLessThanOrEqual(p.truckShare + p.busShare + 1e-12);
        // Heavy vehicles keep left.
        for (let l = 1; l < lanes; l++) expect(mixes[l]!.truck).toBeLessThanOrEqual(mixes[l - 1]!.truck);
      }),
    );
    const mix = { car: 0.5, truck: 0.3, bus: 0.2, twoWheeler: 0 };
    expect(pickClass(mix, 0.1)).toBe('TRUCK');
    expect(pickClass(mix, 0.4)).toBe('BUS');
    expect(pickClass(mix, 0.9)).toBe('CAR');
  });
});
