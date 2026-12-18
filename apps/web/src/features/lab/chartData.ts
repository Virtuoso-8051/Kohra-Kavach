/** Turns a Monte Carlo aggregate into chart rows and table rows. Pure, unit tested. */
import type { ConfigAggregate, MonteCarloAggregate } from '@kk/core/sim';

export interface ChartRow {
  /** Adoption in percent. */
  readonly adoptionPct: number;
  /** Per visibility: mean, and the error-bar offsets [mean - low, high - mean]. */
  readonly [key: string]: number | readonly [number, number] | null;
}

export interface ChartModel {
  readonly densities: number[];
  readonly visibilities: number[];
  readonly density: number;
  readonly rows: ChartRow[];
  readonly runsPerConfig: number;
}

export const meanKey = (v: number): string => `v${v}`;
export const errKey = (v: number): string => `v${v}Err`;

const uniqSorted = (xs: number[]): number[] => [...new Set(xs)].sort((a, b) => a - b);

/** Chart rows at one density: x = adoption %, one mean and error bar per visibility. */
export function buildChart(agg: MonteCarloAggregate, density?: number): ChartModel {
  const densities = uniqSorted(agg.configs.map((c) => c.densityVehPerKmPerLane));
  const chosen =
    density !== undefined && densities.includes(density)
      ? density
      : (densities.find((d) => d === 20) ?? densities[Math.floor(densities.length / 2)] ?? 20);
  const at = agg.configs.filter((c) => c.densityVehPerKmPerLane === chosen);
  const visibilities = uniqSorted(at.map((c) => c.visibilityM));
  const adoptions = uniqSorted(at.map((c) => Math.round(c.adoption * 1000) / 10));
  const rows: ChartRow[] = adoptions.map((pct) => {
    const row: Record<string, number | readonly [number, number] | null> = { adoptionPct: pct };
    for (const v of visibilities) {
      const c = at.find((x) => x.visibilityM === v && Math.round(x.adoption * 1000) / 10 === pct);
      const m = c?.metrics.collisions;
      if (!m || m.mean === null) {
        row[meanKey(v)] = null;
        row[errKey(v)] = null;
        continue;
      }
      row[meanKey(v)] = m.mean;
      row[errKey(v)] = [
        Math.max(0, m.mean - (m.ciLow ?? m.mean)),
        Math.max(0, (m.ciHigh ?? m.mean) - m.mean),
      ];
    }
    return row as ChartRow;
  });
  return {
    densities,
    visibilities,
    density: chosen,
    rows,
    runsPerConfig: at[0]?.runs ?? 0,
  };
}

export interface ReductionCell {
  readonly relativeChange: number | null;
  readonly relLow: number | null;
  readonly relHigh: number | null;
  readonly n: number;
}

export interface ReductionRow {
  readonly adoptionPct: number;
  readonly cells: Record<number, ReductionCell | null>;
}

/** Paired change in collisions against 0% adoption on the same seeds, with 95% CI. */
export function buildReductionTable(agg: MonteCarloAggregate, density: number): ReductionRow[] {
  const at = agg.configs.filter((c) => c.densityVehPerKmPerLane === density && c.adoption > 0);
  const adoptions = uniqSorted(at.map((c) => Math.round(c.adoption * 1000) / 10));
  return adoptions.map((pct) => {
    const cells: Record<number, ReductionCell | null> = {};
    for (const c of at) {
      if (Math.round(c.adoption * 1000) / 10 !== pct) continue;
      const p = c.vsBaseline?.collisions;
      cells[c.visibilityM] = p
        ? { relativeChange: p.relativeChange, relLow: p.relCiLow, relHigh: p.relCiHigh, n: p.n }
        : null;
    }
    return { adoptionPct: pct, cells };
  });
}

export function formatPercentChange(x: number | null): string {
  if (x === null) return 'n/a';
  const pct = Math.round(x * 100);
  return `${pct > 0 ? '+' : pct < 0 ? '\u2212' : ''}${Math.abs(pct)}%`;
}

export function totalRuns(configs: readonly ConfigAggregate[]): number {
  return configs.reduce((s, c) => s + c.runs, 0);
}

export interface HeadlineStat {
  readonly visibilityM: number;
  readonly density: number;
  readonly from: number;
  readonly to: number;
  readonly fromCi: readonly [number, number];
  readonly toCi: readonly [number, number];
  readonly relativeChange: number | null;
}

/** Collisions per run at 0% vs the highest adoption, for the thickest fog in the grid at one density. */
export function headlineStat(agg: MonteCarloAggregate, density = 20): HeadlineStat | null {
  const at = agg.configs.filter((c) => c.densityVehPerKmPerLane === density);
  if (at.length === 0) return null;
  const v = Math.min(...at.map((c) => c.visibilityM));
  const row = at.filter((c) => c.visibilityM === v).sort((a, b) => a.adoption - b.adoption);
  const first = row[0];
  const last = row[row.length - 1];
  const f = first?.metrics.collisions;
  const l = last?.metrics.collisions;
  if (!first || !last || first === last || !f || !l || f.mean === null || l.mean === null)
    return null;
  return {
    visibilityM: v,
    density,
    from: f.mean,
    to: l.mean,
    fromCi: [f.ciLow ?? f.mean, f.ciHigh ?? f.mean],
    toCi: [l.ciLow ?? l.mean, l.ciHigh ?? l.mean],
    relativeChange: f.mean === 0 ? null : l.mean / f.mean - 1,
  };
}
