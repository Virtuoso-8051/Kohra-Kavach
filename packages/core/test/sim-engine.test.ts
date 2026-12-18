import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  STREAM,
  VEHICLE_FLAG,
  buildScenario,
  createSimulation,
  deriveSeed,
  equilibriumGapM,
  parseSimConfig,
  runSimulation,
} from '../src/sim/index.js';
import type { ScenarioOptions, SimConfigInput, SimMetrics, SimVehicleSpecInput } from '../src/sim/index.js';

const seedOf = (k: number): number => deriveSeed(0, STREAM.monteCarloSeed, k);

function runSeeds(n: number, options: ScenarioOptions): SimMetrics[] {
  return Array.from({ length: n }, (_, k) => runSimulation(buildScenario({ ...options, seed: seedOf(k) })).metrics);
}

const sum = (xs: number[]): number => xs.reduce((s, x) => s + x, 0);

/** A two-vehicle scene on an otherwise empty road. */
function scene(vehicles: SimVehicleSpecInput[], extra: Partial<SimConfigInput> = {}): SimConfigInput {
  return {
    seed: 1,
    lanes: 1,
    roadLengthM: 20_000,
    densityVehPerKmPerLane: 0,
    visibilityM: 5000,
    adoption: 0,
    durationS: 60,
    vehicles,
    ...extra,
  };
}

describe('simulator: single-vehicle physics (golden)', () => {
  it('a follower settles at the IDM equilibrium gap behind a steady leader', () => {
    const cfg = scene(
      [
        { lane: 0, xM: 1000, speedMps: 20, vclass: 'CAR', desiredSpeedMps: 20 },
        { lane: 0, xM: 940, speedMps: 20, vclass: 'CAR', desiredSpeedMps: 30, timeGapS: 1.5, reactionTimeS: 0.5, lengthM: 4.5 },
      ],
      { durationS: 300 },
    );
    const sim = createSimulation(cfg);
    while (!sim.done) sim.step(1000);
    const s = sim.snapshot();
    const [lead, fol] = s.vehicles;
    const gap = lead!.xM - lead!.lengthM - fol!.xM;
    // s_e(20) with v0 = 30, T = 1.5, s0 = 2: 32 / sqrt(1 - (2/3)^4) = 35.72198 m (see sim-idm golden).
    const expected = equilibriumGapM(
      { desiredSpeedMps: 30, timeGapS: 1.5, minGapM: 2, accelMps2: sim.params.carAccelMps2, comfortDecelMps2: sim.params.carComfortDecelMps2, delta: 4 },
      20,
    );
    expect(expected).toBeCloseTo(35.72198, 4);
    expect(gap).toBeCloseTo(expected, 1);
    expect(fol!.speedMps).toBeCloseTo(20, 3);
    expect(s.collisions).toBe(0);
  });

  it('clear air: a car stops behind a stalled truck without touching it', () => {
    const cfg = scene(
      [
        { lane: 0, xM: 1500, vclass: 'TRUCK', stalled: true },
        { lane: 0, xM: 200, speedMps: 25, vclass: 'CAR', desiredSpeedMps: 25 },
      ],
      { durationS: 150 },
    );
    const { metrics } = runSimulation(cfg);
    expect(metrics.collisions).toBe(0);
    const sim = createSimulation(cfg);
    while (!sim.done) sim.step(1000);
    const [truck, car] = sim.snapshot().vehicles;
    expect(car!.speedMps).toBeLessThan(0.5);
    expect(truck!.xM - truck!.lengthM - car!.xM).toBeGreaterThan(0);
  });

  it('fog: a car at 25 m/s sees a stalled truck at 30 m and hits it before reacting (dv = 25 m/s)', () => {
    // Reaction 1.25 s at 25 m/s covers 31.25 m > 30 m of sight: no braking before contact.
    const cfg = scene(
      [
        { lane: 0, xM: 1500, vclass: 'TRUCK', stalled: true },
        { lane: 0, xM: 1000, speedMps: 25, vclass: 'CAR', desiredSpeedMps: 25, reactionTimeS: 1.25, maxDecelMps2: 6.5 },
      ],
      { visibilityM: 30, params: { fogSpeedFactor: 3 } },
    );
    const m = runSimulation(cfg).metrics;
    expect(m.collisions).toBe(1);
    expect(m.deltaVsMps[0]).toBeCloseTo(25, 6);
    expect(m.highEnergyCollisions).toBe(1);
    expect(m.collisionEvents[0]!.xM).toBeCloseTo(1500 - 12, 6);
  });

  it('fog: at 60 m sight the car brakes after its reaction and hits at about 16 m/s', () => {
    // Seen at a gap in (58.75, 60] m (1.25 m per step); 31.25 m reaction distance leaves 27.5-28.75 m of
    // braking at 6.5 m/s²: v = sqrt(625 - 13 * d) = 15.85..16.36 m/s.
    const cfg = scene(
      [
        { lane: 0, xM: 1500, vclass: 'TRUCK', stalled: true },
        { lane: 0, xM: 1000, speedMps: 25, vclass: 'CAR', desiredSpeedMps: 25, reactionTimeS: 1.25, maxDecelMps2: 6.5 },
      ],
      { visibilityM: 60, params: { fogSpeedFactor: 3 } },
    );
    const m = runSimulation(cfg).metrics;
    expect(m.collisions).toBe(1);
    expect(m.deltaVsMps[0]).toBeGreaterThan(15.7);
    expect(m.deltaVsMps[0]).toBeLessThan(16.5);
    expect(m.maxChainLength).toBe(2);
  });

  it('crashed vehicles become fixed obstacles and the chain continues', () => {
    const cfg = scene(
      [
        { lane: 0, xM: 1500, vclass: 'TRUCK', stalled: true },
        { lane: 0, xM: 1400, speedMps: 25, vclass: 'CAR', desiredSpeedMps: 25, reactionTimeS: 1.5 },
        { lane: 0, xM: 1370, speedMps: 25, vclass: 'CAR', desiredSpeedMps: 25, reactionTimeS: 1.5 },
      ],
      { visibilityM: 30, params: { fogSpeedFactor: 3 } },
    );
    const m = runSimulation(cfg).metrics;
    expect(m.collisions).toBe(2);
    expect(m.maxChainLength).toBe(3);
    expect(m.vehiclesInvolved).toBe(3);
  });
});

// Whole-run tests: generous timeout for a loaded CI machine (each run takes ~0.1 s alone).
describe('simulator: invariants', { timeout: 60_000 }, () => {
  it('no negative speeds and no overtaking within a lane, at every step (property over seeds)', () => {
    fc.assert(
      fc.property(fc.nat({ max: 0xffffffff }), fc.constantFrom(30, 50, 300), (seed, visibilityM) => {
        const sim = createSimulation(
          buildScenario({ seed, visibilityM, roadLengthM: 2000, durationS: 60, densityVehPerKmPerLane: 20, adoption: 0.5 }),
        );
        const lanes = sim.config.lanes;
        // Generated vehicles are numbered lane by lane, downstream first.
        const byLane: number[][] = Array.from({ length: lanes }, () => []);
        sim.vehicles.forEach((v) => byLane[v.lane]!.push(v.id));
        const len = sim.vehicles.map((v) => v.lengthM);
        while (!sim.done) {
          sim.step(1);
          const f = sim.frame();
          for (let i = 0; i < f.speedMps.length; i++) {
            if (!(f.speedMps[i]! >= 0) || !Number.isFinite(f.xM[i]!)) return false;
          }
          for (const ids of byLane) {
            let prev = -1;
            for (const i of ids) {
              if ((f.flags[i]! & VEHICLE_FLAG.EXITED) !== 0) continue;
              // Frames round positions to 1 cm.
              if (prev >= 0 && f.xM[prev]! - len[prev]! < f.xM[i]! - 0.011) return false;
              prev = i;
            }
          }
        }
        return true;
      }),
      { numRuns: 4 },
    );
  });

  it('is deterministic: the same configuration gives identical metrics and recordings', () => {
    const cfg = buildScenario({ seed: 42, visibilityM: 30, roadLengthM: 3000, durationS: 90, adoption: 0.3 });
    const a = runSimulation(cfg, { recordEveryS: 1 });
    const b = runSimulation(cfg, { recordEveryS: 1 });
    expect(b.metrics).toEqual(a.metrics);
    expect(b.recording).toEqual(a.recording);
    expect(a.recording!.frames.length).toBe(91);
    expect(a.recording!.recordEveryS).toBeCloseTo(1, 12);
    expect(() => runSimulation(cfg, { recordEveryS: 0 })).toThrow(RangeError);
  });

  it('equipped sets are nested across adoption and drivers are identical (common random numbers)', () => {
    const levels = [0, 0.1, 0.3, 0.7, 1];
    const sims = levels.map((adoption) => createSimulation(buildScenario({ seed: 7, adoption, roadLengthM: 3000 })));
    const n = sims[0]!.vehicles.length;
    expect(n).toBeGreaterThan(100);
    for (let k = 1; k < sims.length; k++) {
      expect(sims[k]!.vehicles.length).toBe(n);
      for (let i = 0; i < n; i++) {
        const lo = sims[k - 1]!.vehicles[i]!;
        const hi = sims[k]!.vehicles[i]!;
        if (lo.equipped) expect(hi.equipped).toBe(true);
        expect({ ...hi, equipped: false }).toEqual({ ...lo, equipped: false });
      }
    }
    expect(sims[0]!.vehicles.every((v) => !v.equipped)).toBe(true);
    expect(sims[4]!.vehicles.every((v) => v.equipped)).toBe(true);
    const share = sims[2]!.vehicles.filter((v) => v.equipped).length / n;
    expect(share).toBeGreaterThan(0.2);
    expect(share).toBeLessThan(0.4);
  });

  it('fog close-up only shortens gaps in thick fog', () => {
    const clear = createSimulation(buildScenario({ seed: 3, visibilityM: 300, roadLengthM: 2000 })).vehicles;
    const fog = createSimulation(buildScenario({ seed: 3, visibilityM: 30, roadLengthM: 2000 })).vehicles;
    let shortened = 0;
    clear.forEach((c, i) => {
      const f = fog[i]!;
      expect(f.closesUpInFog).toBe(c.closesUpInFog);
      expect(f.timeGapS).toBeLessThanOrEqual(c.timeGapS + 1e-12);
      if (!c.closesUpInFog) expect(f.timeGapS).toBe(c.timeGapS);
      if (f.timeGapS < c.timeGapS) shortened++;
    });
    expect(shortened).toBeGreaterThan(0);
  });

  it('validates its configuration', () => {
    expect(() => parseSimConfig({ seed: -1, lanes: 3, roadLengthM: 1000, densityVehPerKmPerLane: 10, visibilityM: 50, adoption: 0, durationS: 10 })).toThrow();
    expect(() => createSimulation(buildScenario({ lanes: 2, trigger: { lane: 2 } }))).toThrow(RangeError);
    expect(() =>
      createSimulation(scene([{ lane: 0, xM: 100 }, { lane: 0, xM: 98 }])),
    ).toThrow(RangeError);
    // The default trigger lane is clamped on narrow roads.
    expect(buildScenario({ lanes: 1 }).trigger!.lane).toBe(0);
    expect(buildScenario().trigger!.lane).toBe(1);
  });
});

// Whole-run tests: generous timeout for a loaded CI machine (each run takes ~0.1 s alone).
describe('simulator: calibration sanity (plan §6.7)', { timeout: 60_000 }, () => {
  it('clear weather (V = 300 m) gives about zero collisions', () => {
    const runs = [12, 20, 28].flatMap((densityVehPerKmPerLane) => runSeeds(8, { visibilityM: 300, densityVehPerKmPerLane }));
    // At most the occasional low-speed bump right behind the emergency-stopping truck.
    expect(sum(runs.map((m) => m.collisions)) / runs.length).toBeLessThan(0.2);
    expect(Math.max(...runs.map((m) => m.maxChainLength))).toBeLessThanOrEqual(2);
    expect(sum(runs.map((m) => m.highEnergyCollisions))).toBe(0);
  });

  it('free traffic without a trigger does not crash, even when dense', () => {
    const runs = runSeeds(6, { visibilityM: 300, densityVehPerKmPerLane: 28, trigger: null });
    expect(sum(runs.map((m) => m.collisions))).toBe(0);
  });

  it('very dense fog (V = 30 m) and heavy traffic without Kavach -> multi-vehicle pile-ups', () => {
    const runs = runSeeds(10, { visibilityM: 30, densityVehPerKmPerLane: 20, adoption: 0 });
    const chains = runs.map((m) => m.maxChainLength);
    expect(sum(chains) / runs.length).toBeGreaterThanOrEqual(5);
    expect(Math.max(...chains)).toBeGreaterThanOrEqual(7);
    expect(chains.filter((c) => c >= 5).length).toBeGreaterThanOrEqual(7);
    expect(sum(runs.map((m) => m.highEnergyCollisions))).toBeGreaterThan(0);
  });

  it('100% adoption gives fewer collisions than 0% at the same seeds (paired)', () => {
    const base = runSeeds(10, { visibilityM: 30, densityVehPerKmPerLane: 20, adoption: 0 });
    const full = runSeeds(10, { visibilityM: 30, densityVehPerKmPerLane: 20, adoption: 1 });
    const part = runSeeds(10, { visibilityM: 30, densityVehPerKmPerLane: 20, adoption: 0.3 });
    const c0 = sum(base.map((m) => m.collisions));
    const c30 = sum(part.map((m) => m.collisions));
    const c100 = sum(full.map((m) => m.collisions));
    expect(c100).toBeLessThan(0.5 * c0);
    expect(c30).toBeLessThan(c0);
    expect(c100).toBeLessThan(c30);
    // Paired: Kavach helps (or is neutral) in nearly every seed.
    const better = base.filter((m, k) => full[k]!.collisions <= m.collisions).length;
    expect(better).toBeGreaterThanOrEqual(9);
    expect(sum(full.map((m) => m.highEnergyCollisions))).toBeLessThan(sum(base.map((m) => m.highEnergyCollisions)));
    expect(full.every((m) => m.alertedVehicles > 0 && m.reports > 0)).toBe(true);
    expect(base.every((m) => m.alertedVehicles === 0 && m.reports === 0)).toBe(true);
  });

  it("reporting 'all' lets unequipped phones report (upper bound) but only equipped vehicles are alerted", () => {
    const opts: ScenarioOptions = { seed: seedOf(0), visibilityM: 30, adoption: 0.3, roadLengthM: 3000 };
    const eq = runSimulation(buildScenario(opts)).metrics;
    const all = runSimulation(buildScenario({ ...opts, reporting: 'all' })).metrics;
    expect(all.reports).toBeGreaterThanOrEqual(eq.reports);
    expect(all.firstReportS!).toBeLessThanOrEqual(eq.firstReportS ?? Number.POSITIVE_INFINITY);
    expect(all.alertedVehicles).toBeLessThanOrEqual(all.equippedVehicles);
  });

  it('a forced-equipped trigger truck reports its stop after the hold time', () => {
    const cfg = buildScenario({ seed: seedOf(1), visibilityM: 50, adoption: 0, trigger: { equipped: true }, roadLengthM: 3000 });
    const sim = createSimulation(cfg);
    while (!sim.done) sim.step(1000);
    const log = sim.reportLog();
    const m = sim.metrics();
    expect(log.length).toBeGreaterThan(0);
    expect(log[0]!.vehicleId).toBe(m.triggerVehicleId);
    expect(log[0]!.kind).toBe('STOPPED');
    // Report time >= trigger + braking time + stoppedHoldS.
    expect(log[0]!.tS).toBeGreaterThanOrEqual(m.triggerTimeS! + sim.params.stoppedHoldS);
    expect(sim.vehicles[m.triggerVehicleId!]!.equipped).toBe(true);
    expect(sim.vehicles[m.triggerVehicleId!]!.vclass).toBe('TRUCK');
  });

  it('performance: about 500 vehicles x 120 s in well under 1.5 s', () => {
    const cfg = buildScenario({ seed: 5, densityVehPerKmPerLane: 28, visibilityM: 50, adoption: 0.3, durationS: 120 });
    const t0 = performance.now();
    const { metrics } = runSimulation(cfg);
    const ms = performance.now() - t0;
    expect(metrics.vehicles).toBeGreaterThanOrEqual(480);
    expect(ms).toBeLessThan(1500);
  });
});
