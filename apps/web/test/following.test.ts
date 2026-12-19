import { describe, expect, it } from 'vitest';
import { FOLLOW_PARAMS, evaluateFollowing, roundGapM } from '../src/live/following';
import type { OtherVehicle } from '../src/live/traffic';

const T0 = 1_766_000_000_000;
const veh = (sid: string, chainageM: number, speedMps = 0, cw = 'sb'): OtherVehicle => ({
  sid,
  cw,
  chainageM,
  lat: 25.5,
  lon: 85.1,
  speedMps,
  headingDeg: null,
  receivedMs: T0,
  demo: false,
});
const me = (chainageM: number, speedMps: number, accuracyM: number | null = 5) => ({
  cw: 'sb',
  chainageM,
  speedMps,
  accuracyM,
});

describe('evaluateFollowing (2-second rule)', () => {
  it('is UNKNOWN when I am not matched to the road', () => {
    expect(evaluateFollowing({ me: null, vehicles: [veh('a', 100)], nowMs: T0 }).level).toBe(
      'UNKNOWN',
    );
  });

  it('is OK with no vehicle ahead and recommends speed x 2 s', () => {
    const s = evaluateFollowing({ me: me(1000, 20), vehicles: [veh('b', 900)], nowMs: T0 });
    expect(s.level).toBe('OK');
    expect(s.gapM).toBeNull();
    expect(s.recommendedGapM).toBe(40);
  });

  it('flags CLOSE under 2 s and TOO_CLOSE under 1 s', () => {
    // 20 m/s: 30 m = 1.5 s, 15 m = 0.75 s, 60 m = 3 s.
    const at = (gap: number) =>
      evaluateFollowing({ me: me(1000, 20), vehicles: [veh('x', 1000 + gap, 20)], nowMs: T0 });
    expect(at(60).level).toBe('OK');
    expect(at(30).level).toBe('CLOSE');
    expect(at(30).timeGapS).toBeCloseTo(1.5);
    expect(at(15).level).toBe('TOO_CLOSE');
  });

  it('picks the nearest vehicle ahead on my carriageway only', () => {
    const s = evaluateFollowing({
      me: me(1000, 20),
      vehicles: [veh('far', 1200), veh('near', 1030), veh('other-cw', 1012, 0, 'nb')],
      nowMs: T0,
    });
    expect(s.sid).toBe('near');
  });

  it('ignores vehicles within my GPS accuracy (same car) and beyond the range', () => {
    const s = evaluateFollowing({
      me: me(1000, 20, 12),
      vehicles: [veh('same-car', 1010), veh('far', 1000 + FOLLOW_PARAMS.maxRangeM + 5)],
      nowMs: T0,
    });
    expect(s.level).toBe('OK');
    expect(s.sid).toBeNull();
  });

  it('does not warn when I am crawling, but walking mode uses a walking threshold', () => {
    const v = [veh('x', 1010.5)];
    expect(evaluateFollowing({ me: me(1000, 1.4), vehicles: v, nowMs: T0 }).level).toBe('OK');
    // 10.5 m at 1.4 m/s = 7.5 s: OK in walking mode too, but the gap is computed.
    const w = evaluateFollowing({ me: me(1000, 1.4), vehicles: v, nowMs: T0, mode: 'WALKING' });
    expect(w.timeGapS).toBeCloseTo(7.5);
  });

  it('dead-reckons the vehicle ahead from its last report', () => {
    // Reported 20 m ahead at 10 m/s, 1 s ago: now 30 m ahead (1.5 s at 20 m/s).
    const s = evaluateFollowing({
      me: me(1000, 20),
      vehicles: [veh('x', 1020, 10)],
      nowMs: T0 + 1000,
    });
    expect(s.gapM).toBeCloseTo(30);
    expect(s.level).toBe('CLOSE');
  });

  it('rounds the displayed gap to 5 m', () => {
    expect(roundGapM(41)).toBe(40);
    expect(roundGapM(1)).toBe(5);
  });
});
