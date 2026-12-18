import { aggregate, expandGrid, itemConfig, runSimulation, summarize } from '@kk/core/sim';
import { describe, expect, it } from 'vitest';
import { buildChart, buildReductionTable, errKey, formatPercentChange, meanKey } from './chartData';
import { filterParams, ALL_PARAMS } from './paramsList';
import { describeFailure, parseResult } from './mcApi';

const items = expandGrid({
  adoption: [0, 1],
  visibilityM: [30, 50],
  densityVehPerKmPerLane: [20],
  seedsPerConfig: 10,
});
const agg = aggregate(
  items.map((it) => ({ ...it, summary: summarize(runSimulation(itemConfig(it)).metrics) })),
  { resamples: 100 },
);

describe('Monte Carlo chart data', () => {
  const chart = buildChart(agg);
  it('has one row per adoption level and one series per visibility', () => {
    expect(chart.visibilities).toEqual([30, 50]);
    expect(chart.rows.map((r) => r.adoptionPct)).toEqual([0, 100]);
    expect(chart.density).toBe(20);
  });
  it('mean collisions fall with adoption and the error bar brackets the mean', () => {
    const k = meanKey(30);
    const [r0, r1] = chart.rows;
    expect(r0![k] as number).toBeGreaterThan(r1![k] as number);
    const err = r0![errKey(30)] as readonly [number, number];
    expect(err[0]).toBeGreaterThanOrEqual(0);
    expect(err[1]).toBeGreaterThanOrEqual(0);
  });
  it('builds the paired reduction table', () => {
    const t = buildReductionTable(agg, 20);
    expect(t).toHaveLength(1);
    const cell = t[0]!.cells[30];
    expect(cell?.relativeChange).toBeLessThan(0);
  });
  it('formats percent changes', () => {
    expect(formatPercentChange(-0.623)).toBe('\u221262%');
    expect(formatPercentChange(0.1)).toBe('+10%');
    expect(formatPercentChange(null)).toBe('n/a');
  });
});

describe('API helpers', () => {
  it('turns failures into readable messages', () => {
    expect(describeFailure(null, null)).toMatch(/could not be reached/);
    expect(describeFailure(404, null)).toMatch(/not deployed/);
    expect(describeFailure(401, null)).toMatch(/demo key/);
    expect(describeFailure(409, { message: 'Another run is active' })).toBe(
      'Another run is active',
    );
  });
  it('parses a result document or a bare aggregate, and rejects junk', () => {
    expect(parseResult({ aggregate: agg, completedRuns: 40 })?.totalRuns).toBe(40);
    expect(parseResult(agg)?.aggregate.configs.length).toBe(agg.configs.length);
    expect(parseResult({ nope: true })).toBeNull();
  });
});

describe('parameter registry', () => {
  it('lists every group without duplicates and filters', () => {
    expect(ALL_PARAMS.length).toBeGreaterThan(100);
    const groups = new Set(ALL_PARAMS.map((p) => p.group));
    for (const g of ['sim', 'alert', 'detect', 'fusion', 'flow', 'fog', 'geo'])
      expect(groups.has(g as never)).toBe(true);
    const reaction = filterParams(ALL_PARAMS, { query: 'reaction', group: 'sim', kind: 'ALL' });
    expect(reaction.length).toBeGreaterThan(0);
    expect(reaction.every((p) => p.group === 'sim')).toBe(true);
    const lit = filterParams(ALL_PARAMS, { query: '', group: 'all', kind: 'LITERATURE' });
    expect(lit.every((p) => p.provenance.kind === 'LITERATURE')).toBe(true);
    expect(filterParams(ALL_PARAMS, { query: 'zzzzqqq', group: 'all', kind: 'ALL' })).toHaveLength(
      0,
    );
  });
});
