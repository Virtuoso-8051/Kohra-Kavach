import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  analyzeFlow,
  bandFlows,
  detectPasses,
  flowCondition,
  flowParams,
  flowSamples,
  harmonicMeanSpeed,
  lwrShockSpeed,
  shockwaves,
} from '../src/flow/index.js';
import type { HazardHead } from '../src/flow/index.js';
import { applyPassing, applyReport, emptyFusionState, fusionParams, logOddsAt, sequentialIdFactory } from '../src/fusion/index.js';
import { FlowState } from '../src/protocol/index.js';
import type { HazardReport, Telemetry, TelemetryBatch } from '../src/protocol/index.js';

const T0 = 1_766_000_000_000;
const P = flowParams();

function tel(sid: string, chainageM: number, speedMps: number, tMs: number, extra: Partial<Telemetry> = {}): Telemetry {
  return {
    v: 1,
    type: 'tel',
    sid,
    src: 'phone',
    corridor: 'yamuna-exp',
    cw: 'sb',
    band: Math.floor(chainageM / 2000),
    chainageM,
    lat: 27.5,
    lon: 77.6,
    speedMps,
    accelMps2: 0,
    headingDeg: 180,
    matchConf: 0.9,
    fogMode: true,
    demo: false,
    tMs,
    ...extra,
  };
}

function batch(vehicles: Array<[sid: string, chainageM: number, speedMps: number]>, tMs: number): TelemetryBatch {
  return {
    v: 1,
    type: 'telb',
    src: 'ghost',
    corridor: 'yamuna-exp',
    cw: 'sb',
    band: 0,
    demo: true,
    tMs,
    vehicles: vehicles.map(([sid, chainageM, speedMps]) => ({ sid, chainageM, lat: 27.5, lon: 77.6, speedMps, accelMps2: 0 })),
  };
}

describe('flow: space-mean speed (harmonic mean)', () => {
  it('golden: [10, 20, 30] -> 3 / (1/10 + 1/20 + 1/30) = 16.364 m/s (arithmetic would be 20)', () => {
    expect(harmonicMeanSpeed([10, 20, 30], 0.5)).toBeCloseTo(16.363636, 5);
  });

  it('golden: a stopped vehicle is floored at 0.5 m/s: [0, 25] -> 2 / (2 + 0.04) = 0.980 m/s', () => {
    expect(harmonicMeanSpeed([0, 25], 0.5)).toBeCloseTo(0.980392, 5);
    expect(harmonicMeanSpeed([], 0.5)).toBeNaN();
  });

  it('property: harmonic mean lies between min and max (floored) and below the arithmetic mean', () => {
    fc.assert(
      fc.property(fc.array(fc.double({ min: 0.5, max: 60, noNaN: true }), { minLength: 1, maxLength: 30 }), (v) => {
        const h = harmonicMeanSpeed(v, 0.5);
        expect(h).toBeGreaterThanOrEqual(Math.min(...v) - 1e-9);
        expect(h).toBeLessThanOrEqual(Math.max(...v) + 1e-9);
        expect(h).toBeLessThanOrEqual(v.reduce((a, b) => a + b, 0) / v.length + 1e-9);
      }),
    );
  });

  it('conditions: JAM < 4.2 m/s <= SLOW <= 13.9 m/s < FREE', () => {
    expect(flowCondition(4.19)).toBe('JAM');
    expect(flowCondition(4.2)).toBe('SLOW');
    expect(flowCondition(13.9)).toBe('SLOW');
    expect(flowCondition(13.91)).toBe('FREE');
  });
});

describe('flow: LWR shockwave w = (q2 - q1) / (k2 - k1)', () => {
  it('golden: free k1 = 0.02 veh/m at 25 m/s (q1 0.5) into jam k2 = 0.1 at 2 m/s (q2 0.2): w = -0.3 / 0.08 = -3.75 m/s', () => {
    expect(lwrShockSpeed(0.02, 25, 0.1, 2)).toBeCloseTo(-3.75, 9);
  });

  it('no shock when densities are (nearly) equal', () => {
    expect(lwrShockSpeed(0.05, 20, 0.05, 10)).toBeNull();
    expect(lwrShockSpeed(0.05, 20, 0.051, 10, 0.002)).toBeNull();
  });

  it('property: the shock speed is invariant to a uniform penetration scaling', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.001, max: 0.2, noNaN: true }),
        fc.double({ min: 0, max: 40, noNaN: true }),
        fc.double({ min: 0.001, max: 0.2, noNaN: true }),
        fc.double({ min: 0, max: 40, noNaN: true }),
        fc.double({ min: 0.01, max: 1, noNaN: true }),
        (k1, v1, k2, v2, pen) => {
          fc.pre(Math.abs(k2 - k1) > 1e-3);
          const w = lwrShockSpeed(k1, v1, k2, v2) as number;
          const ws = lwrShockSpeed(k1 / pen, v1, k2 / pen, v2) as number;
          expect(ws).toBeCloseTo(w, 6);
        },
      ),
    );
  });
});

describe('flow: analyzeFlow over a telemetry window', () => {
  // Band 0: 2 vehicles at 25 m/s; band 1: 10 vehicles at 2 m/s (a queue). Penetration 5 %:
  // k0 = 2 / (0.05 x 2000) = 0.02 veh/m, k1 = 10 / 100 = 0.1 veh/m -> w = -3.75 m/s at band 1.
  const msgs = (t: number) => [
    tel('veh_free01', 500, 25, t),
    tel('veh_free02', 1500, 25, t),
    batch(
      Array.from({ length: 10 }, (_, i) => [`veh_jam${String(i).padStart(3, '0')}`, 2100 + i * 20, 2] as [string, number, number]),
      t,
    ),
  ];

  it('golden: band speeds, counts, conditions and the shockwave; schema-valid', () => {
    const fs = analyzeFlow([...msgs(T0 - 10_000), ...msgs(T0)], 'yamuna-exp', 'sb', T0);
    expect(FlowState.safeParse(fs).success).toBe(true);
    expect(fs.windowS).toBe(30);
    expect(fs.bands).toEqual([
      { band: 0, meanSpeedMps: 25, n: 2, condition: 'FREE' },
      { band: 1, meanSpeedMps: 2, n: 10, condition: 'JAM' },
    ]);
    expect(fs.shockwaves).toHaveLength(1);
    expect(fs.shockwaves[0]?.band).toBe(1);
    expect(fs.shockwaves[0]?.speedMps).toBeCloseTo(-3.75, 9);
  });

  it('density estimate divides equipped counts by the assumed penetration and clips the last band', () => {
    const b = bandFlows(flowSamples(msgs(T0)), 'yamuna-exp', 'sb', T0, P);
    expect(b[0]?.densityVehPerM).toBeCloseTo(0.02, 12);
    expect(b[1]?.flowVehPerS).toBeCloseTo(0.2, 12);
    const clipped = bandFlows(flowSamples(msgs(T0)), 'yamuna-exp', 'sb', T0, P, 3000);
    expect(clipped[1]?.densityVehPerM).toBeCloseTo(10 / (0.05 * 1000), 12);
  });

  it('drops samples outside the 30 s window and other carriageways; per-vehicle harmonic first', () => {
    const fs = analyzeFlow(
      [
        tel('veh_a00001', 100, 10, T0 - 31_000),
        tel('veh_a00001', 100, 20, T0 - 5_000),
        tel('veh_a00001', 120, 30, T0),
        tel('veh_b00001', 150, 10, T0),
        tel('veh_c00001', 150, 1, T0, { cw: 'nb' }),
        tel('veh_d00001', 150, 1, T0 + 1),
      ],
      'yamuna-exp',
      'sb',
      T0,
    );
    // veh_a: hm(20, 30) = 24; band: hm(24, 10) = 2 / (1/24 + 1/10) = 14.118
    expect(fs.bands).toHaveLength(1);
    expect(fs.bands[0]?.n).toBe(2);
    expect(fs.bands[0]?.meanSpeedMps).toBeCloseTo(14.117647, 5);
  });

  it('non-adjacent bands have no shockwave', () => {
    const b = bandFlows(flowSamples([tel('veh_a00001', 100, 25, T0), tel('veh_b00001', 4100, 2, T0)]), 'yamuna-exp', 'sb', T0);
    expect(shockwaves(b)).toEqual([]);
  });
});

describe('flow: passes over hazard heads for fusion.applyPassing', () => {
  const hz: HazardHead = { hazardId: 'hz_000001', corridor: 'yamuna-exp', cw: 'sb', headChainageM: 5000, status: 'CONFIRMED' };

  it('a vehicle crossing the head at speed is a pass (once); the latest sample of each vehicle is a sighting', () => {
    const obs = detectPasses(
      [tel('veh_fast01', 4980, 20, T0 - 2000), tel('veh_fast01', 5000, 20, T0 - 1000), tel('veh_fast01', 5020, 20, T0), tel('veh_fast01', 4990, 20, T0 - 1500)],
      [hz],
      T0,
    );
    expect(obs.filter((o) => o.type === 'pass')).toEqual([{ type: 'pass', hazardId: 'hz_000001', sid: 'veh_fast01', speedMps: 20, tMs: T0 - 1000 }]);
    const sightings = obs.filter((o) => o.type === 'sighting');
    expect(sightings).toHaveLength(1);
    expect(sightings[0]).toMatchObject({ sid: 'veh_fast01', chainageM: 5020, tMs: T0 });
  });

  it('no pass when slow, when samples are > 10 s apart, for CLEARED hazards or test corridors', () => {
    const passes = (msgs: Telemetry[], h: HazardHead = hz) => detectPasses(msgs, [h], T0).filter((o) => o.type === 'pass');
    expect(passes([tel('veh_slow01', 4990, 11, T0 - 1000), tel('veh_slow01', 5010, 30, T0)])).toEqual([]);
    expect(passes([tel('veh_gap001', 4800, 20, T0 - 11_000), tel('veh_gap001', 5020, 20, T0)])).toEqual([]);
    expect(passes([tel('veh_fast01', 4990, 20, T0 - 1000), tel('veh_fast01', 5010, 20, T0)], { ...hz, status: 'CLEARED' })).toEqual([]);
    expect(detectPasses([tel('veh_fast01', 4990, 20, T0, { corridor: 'smoke-test' })], [hz], T0)).toEqual([]);
  });

  it('end to end: three fast vehicles past the head clear a confirmed hazard', () => {
    const fp = fusionParams();
    const base: HazardReport = {
      v: 1, type: 'rep', eventId: '00000000-0000-4000-8000-0000000000aa', sid: 'sid_lead01', src: 'phone', kind: 'HARD_BRAKE',
      corridor: 'yamuna-exp', cw: 'sb', band: 2, chainageM: 5000, lat: 27.5, lon: 77.6, speedBeforeMps: 20, peakDecelMps2: 5,
      matchConf: 0.9, eventConf: 0.9, fogMode: true, demo: false, tDetectMs: T0 - 60_000, seq: 1,
    };
    let s = applyReport(emptyFusionState(), base, T0 - 60_000, fp, sequentialIdFactory()).state;
    s = applyReport(s, { ...base, eventId: '00000000-0000-4000-8000-0000000000ab', kind: 'STOPPED', seq: 2 }, T0 - 60_000, fp, sequentialIdFactory('hz', 2)).state;
    expect(s.hazards['hz_000001']?.status).toBe('CONFIRMED');
    const msgs = ['veh_p00001', 'veh_p00002', 'veh_p00003'].flatMap((sid) => [tel(sid, 4990, 22, T0 - 1000), tel(sid, 5010, 22, T0)]);
    const r = applyPassing(s, detectPasses(msgs, [{ ...hz }], T0), T0);
    // L = 1.75 e^(-60/180) - 3 x 1.2 = 1.254 - 3.6 = -2.346 -> p 0.087 -> CLEARED
    expect(logOddsAt(r.state.hazards['hz_000001']!.evidence, T0)).toBeCloseTo(1.75 * Math.exp(-1 / 3) - 3.6, 9);
    expect(r.changed[0]?.status).toBe('CLEARED');
  });
});
