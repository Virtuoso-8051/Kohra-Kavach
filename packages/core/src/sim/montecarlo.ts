/**
 * Monte Carlo helpers (plan §6.7, §8.3): expand a MonteCarloRequest into run items (config × seed)
 * with stable ids, run batches (one SimBatch Lambda = one batch), and aggregate per configuration:
 * mean, median, 95% bootstrap CI, and paired differences against adoption 0 using common random
 * numbers (the same seed index means the same vehicles, drivers and trigger at every adoption).
 * Item, result and aggregate shapes are zod schemas because they travel through S3 between Lambdas
 * and the web app.
 */
import { z } from 'zod';
import { MonteCarloRequest } from '../protocol/api.js';
import { runSimulation } from './run.js';
import { STREAM, deriveSeed, hashString, rngFor } from './rng.js';
import { buildScenario } from './scenario.js';
import type { ScenarioOptions } from './scenario.js';
import { simParams } from './params.js';
import { bootstrapMeanCi, mean, median, pairedBootstrapCi, quantileSorted } from './stats.js';
import type { SimConfig } from './config.js';
import type { SimMetrics } from './types.js';

export const MonteCarloItem = z.object({
  /** Stable, unique id, e.g. "p30-v50-k20-s0007". */
  id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  /** Configuration without the seed, e.g. "p30-v50-k20". */
  configKey: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  /** Everything but the adoption, e.g. "v50-k20-s0007": runs with the same pairKey share random numbers. */
  pairKey: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  seedIndex: z.number().int().min(0),
  seed: z.number().int().min(0).max(0xffff_ffff),
  adoption: z.number().min(0).max(1),
  visibilityM: z.number().min(5).max(20_000),
  densityVehPerKmPerLane: z.number().min(0).max(150),
  lanes: z.number().int().min(1).max(8),
  roadLengthM: z.number().min(100).max(200_000),
});
export type MonteCarloItem = z.output<typeof MonteCarloItem>;

/** Number formatting for keys: at most 4 decimals, "." replaced by "_" (12.5 -> "12_5"). */
function keyNum(x: number): string {
  return Number(x.toFixed(4)).toString().replace('.', '_');
}

/** Key of one configuration (adoption in percent, visibility in m, density in veh/km/lane). */
export function configKeyOf(adoption: number, visibilityM: number, densityVehPerKmPerLane: number): string {
  return `p${keyNum(adoption * 100)}-v${keyNum(visibilityM)}-k${keyNum(densityVehPerKmPerLane)}`;
}

const pad4 = (k: number): string => k.toString().padStart(4, '0');

export interface ExpandOptions {
  /** Base seed of the whole experiment; run seeds are derived from it and the seed index. */
  readonly baseSeed?: number;
}

/**
 * All (adoption × visibility × density × seed) runs of a request. Seeds depend only on the seed
 * index, so they are shared across adoption (paired comparison), visibility and density.
 * Duplicate grid values are ignored.
 */
export function expandGrid(request: z.input<typeof MonteCarloRequest>, options: ExpandOptions = {}): MonteCarloItem[] {
  const req = MonteCarloRequest.parse(request);
  const baseSeed = options.baseSeed ?? 0;
  const seeds = Array.from({ length: req.seedsPerConfig }, (_, k) => deriveSeed(baseSeed, STREAM.monteCarloSeed, k));
  const uniq = (xs: number[]): number[] => [...new Set(xs)];
  const items: MonteCarloItem[] = [];
  for (const visibilityM of uniq(req.visibilityM)) {
    for (const density of uniq(req.densityVehPerKmPerLane)) {
      for (const adoption of uniq(req.adoption)) {
        const configKey = configKeyOf(adoption, visibilityM, density);
        for (let k = 0; k < req.seedsPerConfig; k++) {
          items.push({
            id: `${configKey}-s${pad4(k)}`,
            configKey,
            pairKey: `v${keyNum(visibilityM)}-k${keyNum(density)}-s${pad4(k)}`,
            seedIndex: k,
            seed: seeds[k]!,
            adoption,
            visibilityM,
            densityVehPerKmPerLane: density,
            lanes: req.lanes,
            roadLengthM: req.roadLengthM,
          });
        }
      }
    }
  }
  return items;
}

/** The simulation configuration of one item; `scenario` holds experiment-wide overrides. */
export function itemConfig(item: MonteCarloItem, scenario: ScenarioOptions = {}): SimConfig {
  return buildScenario({
    ...scenario,
    seed: item.seed,
    lanes: item.lanes,
    roadLengthM: item.roadLengthM,
    densityVehPerKmPerLane: item.densityVehPerKmPerLane,
    visibilityM: item.visibilityM,
    adoption: item.adoption,
  });
}

/** Per-run numbers kept by the Monte Carlo (compact JSON). */
export const RunSummary = z.object({
  vehicles: z.number().int().min(0),
  collisions: z.number().int().min(0),
  vehiclesInvolved: z.number().int().min(0),
  maxChainLength: z.number().int().min(0),
  highEnergyCollisions: z.number().int().min(0),
  deltaVsMps: z.array(z.number().min(0)),
  meanDeltaVMps: z.number().nullable(),
  maxDeltaVMps: z.number().nullable(),
  firstCollisionS: z.number().nullable(),
  meanSpeedAtTailArrivalMps: z.number().nullable(),
  alertedVehicles: z.number().int().min(0),
  firstReportS: z.number().nullable(),
});
export type RunSummary = z.output<typeof RunSummary>;

const round3 = (x: number): number => Math.round(x * 1000) / 1000;
const round3OrNull = (x: number | null): number | null => (x === null ? null : round3(x));

export function summarize(m: SimMetrics): RunSummary {
  return {
    vehicles: m.vehicles,
    collisions: m.collisions,
    vehiclesInvolved: m.vehiclesInvolved,
    maxChainLength: m.maxChainLength,
    highEnergyCollisions: m.highEnergyCollisions,
    deltaVsMps: m.deltaVsMps.map(round3),
    meanDeltaVMps: round3OrNull(m.meanDeltaVMps),
    maxDeltaVMps: round3OrNull(m.maxDeltaVMps),
    firstCollisionS: m.firstCollisionS,
    meanSpeedAtTailArrivalMps: round3OrNull(m.meanSpeedAtTailArrivalMps),
    alertedVehicles: m.alertedVehicles,
    firstReportS: m.firstReportS,
  };
}

export const MonteCarloRunResult = MonteCarloItem.extend({ summary: RunSummary });
export type MonteCarloRunResult = z.output<typeof MonteCarloRunResult>;

export interface BatchOptions {
  /** Experiment-wide scenario overrides (must be the same for every batch of an experiment). */
  readonly scenario?: ScenarioOptions;
  readonly onProgress?: (done: number, total: number) => void;
}

/** Run items sequentially (one SimBatch Lambda invocation). Deterministic per item. */
export function runBatch(items: readonly MonteCarloItem[], options: BatchOptions = {}): MonteCarloRunResult[] {
  return items.map((item, k) => {
    const { metrics } = runSimulation(itemConfig(item, options.scenario));
    options.onProgress?.(k + 1, items.length);
    return { ...item, summary: summarize(metrics) };
  });
}

/** Metrics aggregated per configuration. */
export const AGGREGATE_METRICS = [
  'collisions',
  'vehiclesInvolved',
  'maxChainLength',
  'highEnergyCollisions',
  'meanSpeedAtTailArrivalMps',
] as const;
export type AggregateMetric = (typeof AGGREGATE_METRICS)[number];

export const MetricSummary = z.object({
  n: z.number().int().min(0),
  mean: z.number().nullable(),
  median: z.number().nullable(),
  ciLow: z.number().nullable(),
  ciHigh: z.number().nullable(),
});
export type MetricSummary = z.output<typeof MetricSummary>;

export const PairedSummary = z.object({
  /** Number of seed pairs. */
  n: z.number().int().min(0),
  baselineMean: z.number().nullable(),
  /** mean(metric at this adoption - metric at adoption 0), same seeds. */
  meanDiff: z.number().nullable(),
  ciLow: z.number().nullable(),
  ciHigh: z.number().nullable(),
  /** mean(this) / mean(baseline) - 1 (e.g. -0.6 = 60% fewer); null when the baseline mean is 0. */
  relativeChange: z.number().nullable(),
  relCiLow: z.number().nullable(),
  relCiHigh: z.number().nullable(),
});
export type PairedSummary = z.output<typeof PairedSummary>;

export const DeltaVSummary = z.object({
  count: z.number().int().min(0),
  meanMps: z.number().nullable(),
  p50Mps: z.number().nullable(),
  p90Mps: z.number().nullable(),
  maxMps: z.number().nullable(),
  /** Share of collisions above the high-energy threshold. */
  highEnergyShare: z.number().nullable(),
});
export type DeltaVSummary = z.output<typeof DeltaVSummary>;

const metricRecord = <T extends z.ZodType>(schema: T) =>
  z.object({
    collisions: schema,
    vehiclesInvolved: schema,
    maxChainLength: schema,
    highEnergyCollisions: schema,
    meanSpeedAtTailArrivalMps: schema,
  });

export const ConfigAggregate = z.object({
  configKey: z.string(),
  adoption: z.number().min(0).max(1),
  visibilityM: z.number(),
  densityVehPerKmPerLane: z.number(),
  lanes: z.number().int(),
  roadLengthM: z.number(),
  runs: z.number().int().min(0),
  metrics: metricRecord(MetricSummary),
  /** Paired comparison with adoption 0 at the same seeds; null for the baseline itself or if absent. */
  vsBaseline: metricRecord(PairedSummary).nullable(),
  deltaV: DeltaVSummary,
});
export type ConfigAggregate = z.output<typeof ConfigAggregate>;

export const MonteCarloAggregate = z.object({
  resamples: z.number().int().min(1),
  confidence: z.number().gt(0).lt(1),
  seed: z.number().int().min(0),
  highEnergyDeltaVMps: z.number().gt(0),
  configs: z.array(ConfigAggregate),
});
export type MonteCarloAggregate = z.output<typeof MonteCarloAggregate>;

export interface AggregateOptions {
  /** Bootstrap resamples (default 1000). */
  readonly resamples?: number;
  /** Confidence level of the intervals (default 0.95). */
  readonly confidence?: number;
  /** Seed of the bootstrap streams (default 0). */
  readonly seed?: number;
  /** Threshold for the high-energy share of the Δv summary (default SIM_PARAMS.highEnergyDeltaVMps). */
  readonly highEnergyDeltaVMps?: number;
}

const DEFAULT_RESAMPLES = 1000;
const DEFAULT_CONFIDENCE = 0.95;

function metricValue(s: RunSummary, metric: AggregateMetric): number | null {
  return s[metric];
}

function summarizeMetric(values: number[], rng: ReturnType<typeof rngFor>, resamples: number, confidence: number): MetricSummary {
  if (values.length === 0) return { n: 0, mean: null, median: null, ciLow: null, ciHigh: null };
  const ci = bootstrapMeanCi(values, rng, resamples, confidence);
  return { n: values.length, mean: mean(values), median: median(values), ciLow: ci.low, ciHigh: ci.high };
}

function emptyPaired(): PairedSummary {
  return { n: 0, baselineMean: null, meanDiff: null, ciLow: null, ciHigh: null, relativeChange: null, relCiLow: null, relCiHigh: null };
}

/**
 * Aggregate run results per configuration. Independent of the order of `results`; bootstrap streams
 * are seeded per (configuration, metric), so the output is reproducible.
 */
export function aggregate(results: readonly MonteCarloRunResult[], options: AggregateOptions = {}): MonteCarloAggregate {
  const resamples = options.resamples ?? DEFAULT_RESAMPLES;
  const confidence = options.confidence ?? DEFAULT_CONFIDENCE;
  const seed = options.seed ?? 0;
  const highEnergy = options.highEnergyDeltaVMps ?? simParams().highEnergyDeltaVMps;

  const groups = new Map<string, MonteCarloRunResult[]>();
  for (const r of [...results].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const list = groups.get(r.configKey);
    if (list === undefined) groups.set(r.configKey, [r]);
    else list.push(r);
  }
  const baselineKey = (r: MonteCarloRunResult): string =>
    `${r.visibilityM}|${r.densityVehPerKmPerLane}|${r.lanes}|${r.roadLengthM}`;
  const baselines = new Map<string, Map<number, MonteCarloRunResult>>();
  for (const list of groups.values()) {
    const first = list[0]!;
    if (first.adoption !== 0) continue;
    baselines.set(baselineKey(first), new Map(list.map((r) => [r.seedIndex, r])));
  }

  const configs: ConfigAggregate[] = [];
  for (const [configKey, list] of groups) {
    const first = list[0]!;
    const keyHash = hashString(configKey);
    const metricsOut = {} as Record<AggregateMetric, MetricSummary>;
    AGGREGATE_METRICS.forEach((metric, mi) => {
      const values = list.map((r) => metricValue(r.summary, metric)).filter((x): x is number => x !== null);
      metricsOut[metric] = summarizeMetric(values, rngFor(seed, STREAM.bootstrap, keyHash, mi, 0), resamples, confidence);
    });

    let vsBaseline: Record<AggregateMetric, PairedSummary> | null = null;
    const base = baselines.get(baselineKey(first));
    if (first.adoption !== 0 && base !== undefined) {
      const out = {} as Record<AggregateMetric, PairedSummary>;
      AGGREGATE_METRICS.forEach((metric, mi) => {
        const b: number[] = [];
        const t: number[] = [];
        for (const r of list) {
          const pair = base.get(r.seedIndex);
          if (pair === undefined || pair.seed !== r.seed) continue;
          const tv = metricValue(r.summary, metric);
          const bv = metricValue(pair.summary, metric);
          if (tv === null || bv === null) continue;
          b.push(bv);
          t.push(tv);
        }
        if (b.length === 0) {
          out[metric] = emptyPaired();
          return;
        }
        const ci = pairedBootstrapCi(b, t, rngFor(seed, STREAM.bootstrap, keyHash, mi, 1), resamples, confidence);
        const baselineMean = mean(b);
        const treatedMean = mean(t);
        out[metric] = {
          n: b.length,
          baselineMean,
          meanDiff: treatedMean - baselineMean,
          ciLow: ci.diff.low,
          ciHigh: ci.diff.high,
          relativeChange: baselineMean !== 0 ? treatedMean / baselineMean - 1 : null,
          relCiLow: ci.relative?.low ?? null,
          relCiHigh: ci.relative?.high ?? null,
        };
      });
      vsBaseline = out;
    }

    const dvs = list.flatMap((r) => r.summary.deltaVsMps).sort((a, b) => a - b);
    configs.push({
      configKey,
      adoption: first.adoption,
      visibilityM: first.visibilityM,
      densityVehPerKmPerLane: first.densityVehPerKmPerLane,
      lanes: first.lanes,
      roadLengthM: first.roadLengthM,
      runs: list.length,
      metrics: metricsOut,
      vsBaseline,
      deltaV: {
        count: dvs.length,
        meanMps: dvs.length > 0 ? mean(dvs) : null,
        p50Mps: dvs.length > 0 ? quantileSorted(dvs, 0.5) : null,
        p90Mps: dvs.length > 0 ? quantileSorted(dvs, 0.9) : null,
        maxMps: dvs.length > 0 ? dvs[dvs.length - 1]! : null,
        highEnergyShare: dvs.length > 0 ? dvs.filter((d) => d > highEnergy).length / dvs.length : null,
      },
    });
  }
  configs.sort(
    (a, b) =>
      a.visibilityM - b.visibilityM ||
      a.densityVehPerKmPerLane - b.densityVehPerKmPerLane ||
      a.adoption - b.adoption ||
      a.lanes - b.lanes ||
      a.roadLengthM - b.roadLengthM,
  );
  return { resamples, confidence, seed, highEnergyDeltaVMps: highEnergy, configs };
}
