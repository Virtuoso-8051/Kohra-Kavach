import { alertParams } from '@kk/core/alert';
import { describe, expect, it } from 'vitest';
import { DEMO_SCRIPT, buildDemoScenario, frameIndexAtRealMs } from '../src/demo/demoFeed';

const p = alertParams();
const sc = buildDemoScenario(p);
const levels = sc.frames.map((f) => f.alert.level);

/** Consecutive distinct levels, e.g. NONE, ADVISORY, WARNING, ... */
function sequence(xs: readonly string[]): string[] {
  return xs.filter((x, i) => i === 0 || x !== xs[i - 1]);
}

describe('demo scenario', () => {
  it('passes through every level in order and ends clear', () => {
    expect(sequence(levels)).toEqual([
      'NONE',
      'ADVISORY',
      'WARNING',
      'CRITICAL',
      'ADVISORY',
      'NONE',
    ]);
    expect(sc.frames.at(-1)?.phase).toBe('clear');
  });

  it('raises ADVISORY at 4 km, WARNING about 1 km out and CRITICAL near 120 m', () => {
    expect(sc.outcome.advisoryGapM).toBeCloseTo(DEMO_SCRIPT.hazardGapM, 0);
    expect(sc.outcome.warningGapM).toBeGreaterThan(900);
    expect(sc.outcome.warningGapM).toBeLessThan(1200);
    expect(sc.outcome.criticalGapM).toBeGreaterThan(100);
    expect(sc.outcome.criticalGapM).toBeLessThan(140);
  });

  it('stops before the queue and never drives through it', () => {
    expect(sc.outcome.stopGapM).toBeGreaterThan(20);
    for (const f of sc.frames) {
      expect(f.speedMps).toBeGreaterThanOrEqual(0);
      if (f.alert.gapM !== null) expect(f.alert.gapM).toBeGreaterThan(0);
    }
  });

  it('cruises at 80 km/h in 60 m fog, above the physics safe speed', () => {
    const first = sc.frames[0]!;
    expect(first.speedMps * 3.6).toBeCloseTo(80, 5);
    expect(first.visibilityM).toBe(60);
    expect(first.fogCategory).toBe('DENSE');
    expect(first.safeSpeedMps * 3.6).toBeGreaterThan(59);
    expect(first.safeSpeedMps * 3.6).toBeLessThan(61);
  });

  it('is deterministic and plays in about a minute at 1x', () => {
    const again = buildDemoScenario(p);
    expect(again.frames.length).toBe(sc.frames.length);
    expect(again.outcome).toEqual(sc.outcome);
    expect(sc.durationRealMs).toBeGreaterThan(45_000);
    expect(sc.durationRealMs).toBeLessThan(90_000);
  });

  it('maps real playback time to frames monotonically', () => {
    let last = -1;
    for (let ms = 0; ms <= sc.durationRealMs; ms += 250) {
      const i = frameIndexAtRealMs(sc, ms);
      expect(i).toBeGreaterThanOrEqual(last);
      last = i;
    }
    expect(frameIndexAtRealMs(sc, sc.durationRealMs + 1)).toBe(sc.frames.length - 1);
  });
});

describe('alert view from core', () => {
  it('explains every alert with the core rule checks', () => {
    const warn = sc.frames.find((f) => f.alert.level === 'WARNING')!;
    expect(warn.alert.explanation?.rules.some((r) => r.satisfied && r.level === 'WARNING')).toBe(
      true,
    );
    expect(['WARNING_TIME', 'WARNING_DISTANCE']).toContain(warn.alert.rule);
    const crit = sc.frames.find((f) => f.alert.level === 'CRITICAL')!;
    expect(crit.alert.rule).toBe('CRITICAL_DISTANCE');
  });

  it('holds a level after the rules ask for less (hysteresis), with a countdown', () => {
    const held = sc.frames.find(
      (f) => f.alert.level !== f.alert.targetLevel && f.alert.holdRemainingS !== null,
    )!;
    expect(held).toBeDefined();
    expect(held.alert.holdRemainingS!).toBeLessThanOrEqual(p.deescalateHoldS);
    expect(held.alert.holdRemainingS!).toBeGreaterThanOrEqual(0);
  });
});
