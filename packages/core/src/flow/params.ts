/**
 * Flow analysis parameters (plan §6.5). ENGINEERING values carry the reason in `note`.
 */
import { defineParams, valuesOf } from '../params/registry.js';

const DESIGN = 'Kohra Kavach design (plan §6.5)';

export const FLOW_PARAMS = defineParams('flow', {
  windowS: {
    value: 30,
    unit: 's',
    description: 'Telemetry window aggregated into one FlowState.',
    range: [5, 600],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Plan §6.5: 30 s windows; long enough for ~30 samples per vehicle at 1 Hz, short enough to follow a forming queue.' },
  },
  slowSpeedMps: {
    value: 13.9,
    unit: 'm/s',
    description: 'Space-mean speed at or below this (50 km/h) is SLOW.',
    range: [2, 40],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Half the 100 km/h expressway limit: clearly impeded flow.' },
  },
  jamSpeedMps: {
    value: 4.2,
    unit: 'm/s',
    description: 'Space-mean speed below this (15 km/h) is JAM.',
    range: [0.5, 20],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Stop-and-go speeds; a queue tail is inside this band.' },
  },
  harmonicFloorMps: {
    value: 0.5,
    unit: 'm/s',
    description: 'Speeds below this are raised to it in the harmonic mean (1/0 is undefined).',
    range: [0.01, 5],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'A stopped vehicle then weighs as 50x a 25 m/s one, which is the correct space-mean behaviour without infinities.' },
  },
  penetrationAssumed: {
    value: 0.05,
    unit: '1',
    description: 'Assumed share of vehicles that are equipped (ESTIMATE): equipped counts are divided by this to estimate density.',
    range: [0.001, 1],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Labelled estimate. The LWR shock speed is invariant to a uniform penetration (it cancels in (q2-q1)/(k2-k1)); only the absolute density depends on it.',
    },
  },
  minVehiclesPerBand: {
    value: 1,
    unit: '1',
    description: 'Bands with fewer vehicles in the window are omitted.',
    range: [1, 100],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Low adoption means one vehicle is often all we have; the count n is published so consumers can weigh it.' },
  },
  minDensityDiffVehPerM: {
    value: 0.002,
    unit: 'veh/m',
    description: 'Adjacent bands whose density estimates differ by less than this have no shock (division by ~0).',
    range: [0, 1],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: '2 veh/km: below the resolution of an estimate scaled from a few equipped vehicles.' },
  },
  passMinSpeedMps: {
    value: 11,
    unit: 'm/s',
    description: 'A head crossing is reported as a pass only if both bracketing samples are faster than this.',
    range: [0, 40],
    provenance: { kind: 'ENGINEERING', ref: 'plan §6.4 clearing rule (> 11 m/s)', note: 'Same threshold as fusion.passSpeedMps; fusion re-checks it.' },
  },
  maxPassGapS: {
    value: 10,
    unit: 's',
    description: 'Two samples of a vehicle further apart than this are not used to detect a head crossing.',
    range: [1, 120],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'At 1 Hz telemetry, 10 s covers short drop-outs without linking unrelated positions.' },
  },
});

export type FlowParams = ReturnType<typeof flowParams>;

export function flowParams(overrides: Parameters<typeof valuesOf<typeof FLOW_PARAMS>>[1] = {}) {
  return valuesOf(FLOW_PARAMS, overrides);
}
