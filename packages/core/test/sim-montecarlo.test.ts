import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  MonteCarloAggregate,
  MonteCarloItem,
  MonteCarloRunResult,
  aggregate,
  configKeyOf,
  expandGrid,
  itemConfig,
  runBatch,
} from '../src/sim/montecarlo.js';
import type { RunSummary } from '../src/sim/montecarlo.js';

const REQUEST = {
  adoption: [0, 0.3, 1],
  visibilityM: [30, 50],
  densityVehPerKmPerLane: [20],
  seedsPerConfig: 10,
};

function summary(collisions: number, chain = collisions > 0 ? collisions + 1 : 0, dvs: number[] = []): RunSummary {
  return {
    vehicles: 100,
    collisions,
    vehiclesInvolved: chain,
    maxChainLength: chain,
    highEnergyCollisions: dvs.filter((d) => d > 30 / 3.6).length,
    deltaVsMps: dvs,
    meanDeltaVMps: dvs.length > 0 ? dvs.reduce((s, d) => s + d, 0) / dvs.length : null,
    maxDeltaVMps: dvs.length > 0 ? Math.max(...dvs) : null,
    firstCollisionS: collisions > 0 ? 25 : null,
    meanSpeedAtTailArrivalMps: 10,
    alertedVehicles: 0,
    firstReportS: null,
  };
}

describe('expandGrid', () => {
  it('produces every (V x k x p x seed) item with unique ids and paired seeds', () => {
    const items = expandGrid(REQUEST);
    expect(items.length).toBe(2 * 1 * 3 * 10);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    for (const it of items) expect(MonteCarloItem.parse(it)).toEqual(it);
    expect(items[0]!.id).toBe('p0-v30-k20-s0000');
    expect(configKeyOf(0.3, 50, 12.5)).toBe('p30-v50-k12_5');
    // Same seed index => same seed and pairKey at every adoption, visibility and density.
    const bySeed = new Map<number, Set<number>>();
    for (const it of items) {
      const s = bySeed.get(it.seedIndex) ?? new Set<number>();
      s.add(it.seed);
      bySeed.set(it.seedIndex, s);
    }
    for (const s of bySeed.values()) expect(s.size).toBe(1);
    expect(new Set(items.map((i) => i.seed)).size).toBe(10);
    const pairs = items.filter((i) => i.pairKey === 'v50-k20-s0003');
    expect(pairs.map((i) => i.adoption).sort()).toEqual([0, 0.3, 1]);
    // Request defaults are applied.
    expect(items[0]!.lanes).toBe(3);
    expect(items[0]!.roadLengthM).toBe(6000);
  });

  it('ignores duplicate grid values; the base seed changes all seeds; invalid requests throw', () => {
    const dup = expandGrid({ ...REQUEST, adoption: [0, 0, 1] });
    expect(dup.length).toBe(2 * 2 * 10);
    const a = expandGrid(REQUEST);
    const b = expandGrid(REQUEST, { baseSeed: 99 });
    expect(b.map((i) => i.id)).toEqual(a.map((i) => i.id));
    expect(b[0]!.seed).not.toBe(a[0]!.seed);
    expect(() => expandGrid({ ...REQUEST, seedsPerConfig: 1 })).toThrow();
    expect(() => expandGrid({ ...REQUEST, adoption: [1.5] })).toThrow();
  });

  it('item count is the product of the distinct grid sizes (property)', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 0, max: 100 }), { minLength: 1, maxLength: 5 }),
        fc.uniqueArray(fc.integer({ min: 10, max: 500 }), { minLength: 1, maxLength: 4 }),
        fc.integer({ min: 10, max: 20 }),
        (pPct, vis, seeds) => {
          const items = expandGrid({ adoption: pPct.map((x) => x / 100), visibilityM: vis, densityVehPerKmPerLane: [12, 20], seedsPerConfig: seeds });
          expect(items.length).toBe(pPct.length * vis.length * 2 * seeds);
        },
      ),
      { numRuns: 30 },
    );
  });

  it('itemConfig maps an item to a validated scenario', () => {
    const item = expandGrid(REQUEST)[25]!;
    const cfg = itemConfig(item, { durationS: 50 });
    expect(cfg.seed).toBe(item.seed);
    expect(cfg.adoption).toBe(item.adoption);
    expect(cfg.visibilityM).toBe(item.visibilityM);
    expect(cfg.densityVehPerKmPerLane).toBe(item.densityVehPerKmPerLane);
    expect(cfg.durationS).toBe(50);
    expect(cfg.trigger).not.toBeNull();
  });
});

describe('runBatch', { timeout: 60_000 }, () => {
  it('runs items deterministically and returns schema-valid results', () => {
    const items = expandGrid({ adoption: [0, 1], visibilityM: [30], densityVehPerKmPerLane: [12], seedsPerConfig: 10, roadLengthM: 1500 }).filter(
      (i) => i.seedIndex < 2,
    );
    const progress: number[] = [];
    const out = runBatch(items, { scenario: { durationS: 60 }, onProgress: (done) => progress.push(done) });
    expect(out.length).toBe(4);
    expect(progress).toEqual([1, 2, 3, 4]);
    for (const r of out) expect(MonteCarloRunResult.parse(r)).toEqual(r);
    expect(runBatch(items, { scenario: { durationS: 60 } })).toEqual(out);
  });
});

describe('aggregate', { timeout: 60_000 }, () => {
  const item = (adoption: number, seedIndex: number) =>
    expandGrid({ adoption: [adoption], visibilityM: [50], densityVehPerKmPerLane: [20], seedsPerConfig: 10 })[seedIndex]!;

  function synthetic(): MonteCarloRunResult[] {
    const out: MonteCarloRunResult[] = [];
    for (let k = 0; k < 10; k++) {
      out.push({ ...item(0, k), summary: summary(k + 2, k + 3, [5, 12]) });
      out.push({ ...item(1, k), summary: summary(k, k > 0 ? k + 1 : 0, k > 0 ? [3] : []) });
    }
    return out;
  }

  it('gives exact means and paired differences for a constant treatment effect', () => {
    const agg = aggregate(synthetic(), { resamples: 300 });
    expect(MonteCarloAggregate.parse(agg)).toEqual(agg);
    expect(agg.configs.map((c) => c.adoption)).toEqual([0, 1]);
    const [base, full] = agg.configs;
    expect(base!.runs).toBe(10);
    // Baseline collisions 2..11: mean 6.5, median 6.5.
    expect(base!.metrics.collisions.mean).toBe(6.5);
    expect(base!.metrics.collisions.median).toBe(6.5);
    expect(base!.vsBaseline).toBeNull();
    expect(full!.metrics.collisions.mean).toBe(4.5);
    const d = full!.vsBaseline!.collisions;
    expect(d.n).toBe(10);
    expect(d.baselineMean).toBe(6.5);
    expect(d.meanDiff).toBe(-2);
    expect(d.ciLow).toBeCloseTo(-2, 12);
    expect(d.ciHigh).toBeCloseTo(-2, 12);
    // 4.5 / 6.5 - 1
    expect(d.relativeChange).toBeCloseTo(-0.3076923, 6);
    // Delta-v summary: baseline 10 runs x [5, 12] m/s; 12 m/s > 30 km/h (8.33 m/s).
    expect(base!.deltaV.count).toBe(20);
    expect(base!.deltaV.highEnergyShare).toBe(0.5);
    expect(base!.deltaV.maxMps).toBe(12);
    expect(full!.deltaV.count).toBe(9);
    expect(full!.deltaV.highEnergyShare).toBe(0);
    expect(base!.metrics.collisions.ciLow!).toBeLessThanOrEqual(6.5);
    expect(base!.metrics.collisions.ciHigh!).toBeGreaterThanOrEqual(6.5);
  });

  it('is independent of input order and reproducible', () => {
    const r = synthetic();
    const a = aggregate(r, { resamples: 200, seed: 4 });
    const b = aggregate([...r].reverse(), { resamples: 200, seed: 4 });
    expect(b).toEqual(a);
  });

  it('skips unpaired seeds and handles a missing baseline', () => {
    const r = synthetic().filter((x) => !(x.adoption === 0 && x.seedIndex === 0));
    const agg = aggregate(r, { resamples: 100 });
    expect(agg.configs[1]!.vsBaseline!.collisions.n).toBe(9);
    const noBase = aggregate(
      synthetic().filter((x) => x.adoption === 1),
      { resamples: 100 },
    );
    expect(noBase.configs.length).toBe(1);
    expect(noBase.configs[0]!.vsBaseline).toBeNull();
    expect(aggregate([], { resamples: 10 }).configs).toEqual([]);
  });

  it('end to end: expandGrid -> runBatch -> aggregate', () => {
    const items = expandGrid({ adoption: [0, 1], visibilityM: [30], densityVehPerKmPerLane: [12], seedsPerConfig: 10, roadLengthM: 1500 }).filter(
      (i) => i.seedIndex < 3,
    );
    const agg = aggregate(runBatch(items, { scenario: { durationS: 80 } }), { resamples: 100 });
    expect(agg.configs.length).toBe(2);
    expect(agg.configs[1]!.vsBaseline!.collisions.n).toBe(3);
  });
});
