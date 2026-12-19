import { buildScenario, runSimulation } from '@kk/core/sim';
import { describe, expect, it } from 'vitest';
import { countersAt, timeAtFraction } from './counters';
import { DEFAULT_SETTINGS, FRAME_DT_S, type SideRecording, type WorkerResponse } from './protocol';
import { Playback, frameAt } from './playback';
import { buildLabConfig, createRunner, runSide } from './simRunner';

describe('runSide', () => {
  const without = runSide(DEFAULT_SETTINGS, 'without');
  const withK = runSide(DEFAULT_SETTINGS, 'with');

  it('records both sides with the same traffic', () => {
    expect(without.vehicleCount).toBe(withK.vehicleCount);
    expect(without.vehicles.map((v) => v.lane)).toEqual(withK.vehicles.map((v) => v.lane));
    expect(without.frameCount).toBe(Math.round(200 / FRAME_DT_S) + 1);
    expect(without.x.length).toBe(without.frameCount * without.vehicleCount);
    expect(without.adoption).toBe(0);
    expect(withK.adoption).toBe(1);
  });

  it('Kavach cuts collisions at the default seed (calibration: ~19 vs ~2)', () => {
    expect(without.collisions.length).toBeGreaterThanOrEqual(10);
    expect(withK.collisions.length).toBeLessThan(without.collisions.length / 3);
  });

  it('is deterministic', () => {
    const again = runSide(DEFAULT_SETTINGS, 'without');
    expect(again.collisions).toEqual(without.collisions);
    expect(Array.from(again.x.slice(0, 50))).toEqual(Array.from(without.x.slice(0, 50)));
  });

  it('counters at the end equal the engine metrics', () => {
    const metrics = runSimulation(buildLabConfig(DEFAULT_SETTINGS, 0)).metrics;
    const c = countersAt(without.collisions, 1e9, without.highEnergyDeltaVMps);
    expect(c.collisions).toBe(metrics.collisions);
    expect(c.vehiclesInvolved).toBe(metrics.vehiclesInvolved);
    expect(c.longestChain).toBe(metrics.maxChainLength);
    expect(c.highEnergy).toBe(metrics.highEnergyCollisions);
  });

  it('the camera focus starts at the trigger vehicle and settles on the queue tail upstream of it', () => {
    const last = without.focusX[without.frameCount - 1]!;
    expect(Number.isFinite(last)).toBe(true);
    // The trigger vehicle drives on after 20 s before it stops; the pile-up grows behind it.
    expect(without.triggerM).toBeGreaterThan(without.focusX[0]!);
    expect(last).toBeLessThan(without.triggerM);
    expect(without.triggerM - last).toBeLessThan(400);
  });

  it('records when the truck stops and the engine arrival speed as it develops', () => {
    expect(without.triggerTimeS).toBe(20);
    expect(without.arrivalSpeedMps.length).toBe(without.frameCount);
    expect(Number.isNaN(without.arrivalSpeedMps[0]!)).toBe(true);
    const metrics = runSimulation(buildLabConfig(DEFAULT_SETTINGS, 0)).metrics;
    const last = without.frameCount - 1;
    expect(without.arrivalSpeedMps[last]!).toBeCloseTo(metrics.meanSpeedAtTailArrivalMps!, 4);
    expect(without.arrivals[last]).toBe(metrics.tailArrivals);
    // Warned drivers reach the queue slower.
    expect(withK.arrivalSpeedMps[last]!).toBeLessThan(without.arrivalSpeedMps[last]!);
    expect(withK.warnedCum[last]!).toBeGreaterThan(50);
    expect(without.warnedCum[last]).toBe(0);
  });

  it('clear air has no collisions', () => {
    const clear = runSide({ ...DEFAULT_SETTINGS, visibilityM: 300 }, 'without');
    expect(clear.collisions.length).toBe(0);
  });
});

describe('createRunner (worker message handling)', () => {
  const settings = { ...DEFAULT_SETTINGS, seed: 3 };
  const collect = () => {
    const out: WorkerResponse[] = [];
    return {
      out,
      post: (m: WorkerResponse, transfer?: Transferable[]) => void (out.push(m), transfer),
    };
  };

  it('answers a run with started, one message per side, then done', () => {
    const { out, post } = collect();
    createRunner(post)({ type: 'run', runId: 5, settings });
    expect(out.map((m) => m.type)).toEqual(['started', 'side', 'side', 'done']);
    const sides = out.filter(
      (m): m is Extract<WorkerResponse, { type: 'side' }> => m.type === 'side',
    );
    expect(sides.map((m) => m.recording.side)).toEqual(['without', 'with']);
    expect(out.every((m) => m.runId === 5)).toBe(true);
  });

  it('reports invalid settings as an error message instead of throwing', () => {
    const { out, post } = collect();
    createRunner(post)({ type: 'run', runId: 1, settings: { ...settings, visibilityM: 1 } });
    expect(out.at(-1)?.type).toBe('error');
  });
});

describe('counters and playback helpers', () => {
  const cfg = buildScenario({ seed: 7, visibilityM: 30, adoption: 0 });
  it('counters grow monotonically with time', () => {
    const rec: SideRecording = runSide(DEFAULT_SETTINGS, 'without');
    let prev = 0;
    for (let t = 0; t <= cfg.durationS; t += 10) {
      const c = countersAt(rec.collisions, t, rec.highEnergyDeltaVMps);
      expect(c.collisions).toBeGreaterThanOrEqual(prev);
      prev = c.collisions;
    }
    expect(timeAtFraction(rec.collisions, 0.5)).toBeGreaterThan(0);
    expect(timeAtFraction([], 0.5)).toBeNull();
  });

  it('frameAt clamps and interpolates', () => {
    expect(frameAt(11, 0.1, -3)).toEqual({ f0: 0, f1: 1, a: 0 });
    const mid = frameAt(11, 0.1, 0.25);
    expect(mid.f0).toBe(2);
    expect(mid.a).toBeCloseTo(0.5, 6);
    const end = frameAt(11, 0.1, 99);
    expect(end.f1).toBe(10);
    expect(end.a).toBeCloseTo(1, 6);
  });

  it('Playback advances at the chosen rate, stops at the end and restarts', () => {
    const p = new Playback();
    p.setDuration(10);
    p.setRate(4);
    p.playing = true;
    p.advance(1);
    expect(p.timeS).toBe(4);
    p.advance(5);
    expect(p.timeS).toBe(10);
    expect(p.playing).toBe(false);
    p.seek(-5);
    expect(p.timeS).toBe(0);
    p.seek(99);
    expect(p.timeS).toBe(10);
  });
});
