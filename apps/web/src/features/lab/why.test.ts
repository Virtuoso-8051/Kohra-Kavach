import { ALERT_PARAMS, kmhToMps, mpsToKmh, safeSpeedMps, stoppingDistanceM } from '@kk/core/alert';
import { SIM_PARAMS, createSimulation, expandGrid, itemConfig, simParams } from '@kk/core/sim';
import { describe, expect, it } from 'vitest';
import awsResult from './data/aws-monte-carlo.json';
import { parseResult } from './mcApi';
import { BRAKING_DECEL_MPS2, mapWindow, vehicleState } from './Minimap';
import { DEFAULT_SETTINGS, FOG_PRESETS, SETTING_LIMITS, type LabSettings } from './protocol';
import { chasePose, displayVisibilityM, dronePose, overheadPose } from './scene/camera';
import { buildLabConfig, runSide } from './simRunner';
import { explain, mcAverageFor, mcGridOf, whyText } from './why';

const at = (over: Partial<LabSettings>): LabSettings => ({ ...DEFAULT_SETTINGS, ...over });

describe('explain: stopping distance against visibility, from the registry', () => {
  it('uses the simulator rule for the fog speed and the simulated drivers for the stop', () => {
    const f = explain(at({ visibilityM: 40 }));
    const safe = safeSpeedMps(
      40,
      ALERT_PARAMS.reactionTimeS.value,
      ALERT_PARAMS.decelSafeSpeedMps2.value,
    );
    expect(f.safeSpeedMps).toBeCloseTo(safe, 9);
    expect(f.fogSpeedMps).toBeCloseTo(SIM_PARAMS.fogSpeedFactor.value * safe, 9);
    expect(f.stoppingDistanceM).toBeCloseTo(
      stoppingDistanceM(
        f.fogSpeedMps,
        SIM_PARAMS.reactionMedianS.value,
        SIM_PARAMS.carMaxDecelMeanMps2.value,
      ),
      9,
    );
    expect(f.reactionDistanceM + f.brakingDistanceM).toBeCloseTo(f.stoppingDistanceM, 9);
    // The calibrated numbers a viewer sees at 40 m: 74 km/h, 58 m to stop.
    expect(Math.round(mpsToKmh(f.fogSpeedMps))).toBe(74);
    expect(Math.round(f.stoppingDistanceM)).toBe(58);
    expect(f.canStop).toBe(false);
    expect(f.shortfallM).toBeCloseTo(f.stoppingDistanceM - 40, 9);
  });

  it('matches the speed the engine gives a median car driver', () => {
    for (const visibilityM of [30, 40, 50, 100]) {
      const sim = createSimulation(buildLabConfig(at({ visibilityM }), 0));
      const cars = sim.vehicles
        .filter((v) => v.vclass === 'CAR')
        .map((v) => v.fogDesiredSpeedMps)
        .sort((x, y) => x - y);
      const median = cars[Math.floor(cars.length / 2)]!;
      const f = explain(at({ visibilityM }));
      expect(Math.abs(median - f.fogSpeedMps) / f.fogSpeedMps).toBeLessThan(0.03);
    }
  });

  it('dense fog: drivers out-run their sight; light fog: they can stop', () => {
    expect(explain(at({ visibilityM: 30 })).canStop).toBe(false);
    expect(explain(at({ visibilityM: 50 })).canStop).toBe(false);
    const light = explain(at({ visibilityM: 100 }));
    expect(light.canStop).toBe(true);
    expect(light.atClearSpeed).toBe(true);
    expect(light.fogSpeedMps).toBeCloseTo(kmhToMps(100), 9);
  });

  it('at the safe speed (factor 1) a simulated driver stops inside the visibility', () => {
    for (const visibilityM of [20, 30, 40, 50, 80]) {
      const f = explain(at({ visibilityM, fogSpeedFactor: 1 }));
      expect(f.canStop).toBe(true);
      expect(f.stoppingDistanceM).toBeLessThan(visibilityM);
    }
  });

  it('driving faster always needs more room', () => {
    let prev = 0;
    const { min, max, step } = SETTING_LIMITS.fogSpeedFactor;
    for (let k = min; k <= max + 1e-9; k += step) {
      const d = explain(at({ visibilityM: 40, fogSpeedFactor: k })).stoppingDistanceM;
      expect(d).toBeGreaterThan(prev);
      prev = d;
    }
  });

  it('spacing against visibility: who can follow tail lights', () => {
    expect(explain(at({ visibilityM: 40, densityVehPerKmPerLane: 20 })).leaderInSight).toBe(false);
    expect(explain(at({ visibilityM: 40, densityVehPerKmPerLane: 28 })).leaderInSight).toBe(true);
    expect(explain(at({ visibilityM: 30, densityVehPerKmPerLane: 28 })).leaderInSight).toBe(false);
    expect(explain(at({ visibilityM: 40, densityVehPerKmPerLane: 20 })).spacingM).toBe(50);
  });
});

describe('whyText', () => {
  it('states the numbers plainly', () => {
    const t = whyText(explain(at({ visibilityM: 40 })), null);
    expect(t.headline).toBe('At 74 km/h a driver needs 58 m to stop; visibility is 40 m.');
    expect(t.verdict).toContain('18 m short');
    expect(t.tone).toBe('danger');
    expect(t.outcome).toBeNull();
  });
  it('says so when drivers can stop within what they see', () => {
    const t = whyText(explain(at({ visibilityM: 100 })), { without: 0, withKavach: 0 });
    expect(t.verdict).toBe('At this speed drivers can stop within what they can see.');
    expect(t.tone).toBe('safe');
    expect(t.outcome).toBe('This run: no collisions on either side.');
  });
  it('explains a quiet draw in dangerous fog instead of hiding it', () => {
    const f = explain(at({ visibilityM: 40 }));
    expect(whyText(f, { without: 1, withKavach: 0 }).outcome).toContain('one roll of the dice');
    expect(whyText(f, { without: 0, withKavach: 0 }).outcome).toContain('Shuffle the traffic');
    expect(whyText(f, { without: 16, withKavach: 4 }).outcome).toBe(
      'This run: 16 collisions without Kohra Kavach, 4 with.',
    );
  });
});

describe('the lab runs the Monte Carlo scenario', () => {
  it('default settings give exactly the configuration of the AWS experiment', () => {
    // The request of the bundled 16,800-run AWS experiment, expanded exactly as the Lambdas did.
    const items = expandGrid((awsResult as { request: Parameters<typeof expandGrid>[0] }).request);
    expect(items).toHaveLength(16800);
    for (const visibilityM of [30, 40, 100]) {
      for (const adoption of [0, 1]) {
        const item = items.find(
          (i) =>
            i.visibilityM === visibilityM &&
            i.adoption === adoption &&
            i.densityVehPerKmPerLane === DEFAULT_SETTINGS.densityVehPerKmPerLane,
        )!;
        const mc = itemConfig(item);
        const lab = buildLabConfig({ ...DEFAULT_SETTINGS, visibilityM, seed: item.seed }, adoption);
        expect(simParams(lab.params)).toEqual(simParams(mc.params));
        expect({ ...lab, params: undefined }).toEqual({ ...mc, params: undefined });
      }
    }
  });

  it('the bundled AWS averages are looked up for grid settings only', () => {
    const agg = parseResult(awsResult)!.aggregate;
    const dense = mcAverageFor(agg, DEFAULT_SETTINGS)!;
    expect(dense.without).toBeCloseTo(17.4, 1);
    expect(dense.withKavach!).toBeCloseTo(1.46, 2);
    expect(dense.runsPerConfig).toBe(200);
    const forty = mcAverageFor(agg, at({ visibilityM: 40 }))!;
    expect(forty.without).toBeCloseTo(6.9, 1);
    expect(forty.withKavach!).toBeCloseTo(0.57, 2);
    expect(mcAverageFor(agg, at({ visibilityM: 45 }))).toBeNull();
    expect(mcAverageFor(agg, at({ fogSpeedFactor: 1.2 }))).toBeNull();
    expect(mcAverageFor(agg, at({ alertLatencyS: 1 }))).toBeNull();
    expect(mcAverageFor(agg, at({ adoption: 0.45 }))!.withKavach).toBeNull();
    const grid = mcGridOf(agg);
    expect(grid.visibilities).toEqual([30, 40, 50, 100]);
    expect(grid.densities).toEqual([12, 20, 28]);
    expect(grid.totalRuns).toBe(16800);
  });

  it('fog presets and the speed control stay inside the slider limits', () => {
    for (const p of FOG_PRESETS) {
      expect(p.visibilityM).toBeGreaterThanOrEqual(SETTING_LIMITS.visibilityM.min);
      expect(p.visibilityM).toBeLessThanOrEqual(SETTING_LIMITS.visibilityM.max);
    }
    expect(DEFAULT_SETTINGS.fogSpeedFactor).toBe(SIM_PARAMS.fogSpeedFactor.value);
    expect(DEFAULT_SETTINGS.fogSpeedFactor).toBeLessThanOrEqual(SETTING_LIMITS.fogSpeedFactor.max);
  });
});

describe('what the lab shows at 30, 40 and 100 m (default traffic draw)', () => {
  it('pile-up without Kavach in dense fog, far fewer with it, none in light fog', () => {
    const run = (visibilityM: number) => ({
      without: runSide(at({ visibilityM }), 'without').collisions.length,
      withKavach: runSide(at({ visibilityM }), 'with').collisions.length,
    });
    const v30 = run(30);
    const v40 = run(40);
    const v100 = run(100);
    expect(v30.without).toBeGreaterThanOrEqual(10);
    expect(v30.withKavach).toBeLessThanOrEqual(4);
    expect(v40.without).toBeGreaterThanOrEqual(10);
    expect(v40.withKavach).toBeLessThan(v40.without / 2);
    expect(v100).toEqual({ without: 0, withKavach: 0 });
  });

  it('a slower fog speed means fewer collisions without Kavach (same traffic)', () => {
    const fast = runSide(at({ visibilityM: 40 }), 'without').collisions.length;
    const safe = runSide(at({ visibilityM: 40, fogSpeedFactor: 1 }), 'without').collisions.length;
    expect(safe).toBeLessThan(fast / 4);
  });
});

describe('strip map', () => {
  it('classifies a vehicle by what matters most', () => {
    expect(vehicleState(1, 0, 0)).toBe('crashed');
    expect(vehicleState(2, 0, 0)).toBe('hazard');
    expect(vehicleState(1 | 16, 0, 9)).toBe('crashed');
    expect(vehicleState(8, 0.2, 0)).toBe('stopped');
    expect(vehicleState(8 | 16, 12, 3)).toBe('warned');
    expect(vehicleState(8 | 16, 0.1, 0)).toBe('stopped');
    expect(vehicleState(0, 12, BRAKING_DECEL_MPS2 + 0.1)).toBe('braking');
    expect(vehicleState(0, 12, 0.2)).toBe('moving');
  });
  it('shows the road behind the stopped truck, wider on wider screens', () => {
    const phone = mapWindow(2000, 340);
    const desk = mapWindow(2000, 720);
    expect(phone.hi).toBeGreaterThan(2000);
    expect(desk.hi - desk.lo).toBeGreaterThan(phone.hi - phone.lo);
    expect(2000 - phone.lo).toBeGreaterThanOrEqual(200);
    expect(2000 - desk.lo).toBeLessThanOrEqual(400);
  });
});

describe('camera and the fog that is drawn', () => {
  it('see-through never draws the fog thicker than the truth, and keeps the order', () => {
    expect(displayVisibilityM(30, false)).toBe(30);
    expect(displayVisibilityM(30, true)).toBeGreaterThan(200);
    expect(displayVisibilityM(40, true)).toBeGreaterThan(displayVisibilityM(30, true));
    expect(displayVisibilityM(2000, true)).toBeGreaterThanOrEqual(2000);
  });
  it('the drone sits behind and beside the queue tail, low enough to read the vehicles', () => {
    const p = dronePose(2000);
    expect(p.px).toBeLessThan(2000);
    expect(p.py).toBeLessThan(15);
    expect(p.lx).toBeGreaterThan(2000);
    expect(p.topDown).toBe(false);
    expect(overheadPose(2000).topDown).toBe(true);
  });
  it('the road camera closes in when the fog is thick', () => {
    const thick = chasePose(2000, 30);
    const thin = chasePose(2000, 400);
    expect(2000 - thick.px).toBeLessThan(2000 - thin.px);
    expect(thick.py).toBeLessThan(thin.py);
    expect(2000 - thick.px).toBeLessThan(30 * 0.5);
  });
});
