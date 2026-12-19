import { describe, expect, it } from 'vitest';
import {
  CRUISE_MPS,
  GAP_M,
  PULSE_START_S,
  TRUCK_BRAKE_START_S,
  TRUCK_STOPPED_S,
  TRUCK_STOP_Z,
  WAVE_MPS,
  WAVE_START_S,
  buildScenario,
  stoppedAtS,
  vehiclePose,
  waveZ,
} from '../src/features/landing/scene/kinematics';
import {
  BEAT_COUNT,
  BEAT_EDGES,
  beatAt,
  beatMid,
  timeAt,
} from '../src/features/landing/scene/stages';

describe('landing scenario', () => {
  const sc = buildScenario(4);

  it('every vehicle ends at its slot, at rest', () => {
    for (const v of sc.vehicles) {
      const end = vehiclePose(v, sc.settledS + 1);
      expect(end.speedMps).toBe(0);
      expect(end.z).toBeCloseTo(v.slotZ, 6);
    }
    expect(vehiclePose(sc.vehicles[0]!, TRUCK_STOPPED_S + 0.01).z).toBeCloseTo(TRUCK_STOP_Z, 1);
  });

  it('nobody touches anybody: same-lane gaps stay at least the queue gap, all the time', () => {
    const lanes = new Map<number, typeof sc.vehicles>();
    for (const v of sc.vehicles) lanes.set(v.x, [...(lanes.get(v.x) ?? []), v]);
    for (const list of lanes.values()) {
      for (let t = 0; t <= sc.settledS + 1; t += 0.05) {
        // Sort front (smallest z) to back.
        const ordered = [...list].sort((a, b) => vehiclePose(a, t).z - vehiclePose(b, t).z);
        for (let i = 1; i < ordered.length; i++) {
          const front = ordered[i - 1]!;
          const back = ordered[i]!;
          const gap =
            vehiclePose(back, t).z - vehiclePose(front, t).z - front.lengthM / 2 - back.lengthM / 2;
          expect(gap).toBeGreaterThan(GAP_M - 0.05);
        }
      }
    }
  });

  it('the wave outruns the traffic and overtakes each follower before it brakes', () => {
    expect(WAVE_MPS).toBeGreaterThan(CRUISE_MPS);
    const followers = sc.vehicles.filter((v) => v.role === 'follower');
    expect(followers.length).toBe(4);
    for (const f of followers) {
      const meetS = f.warnedAtS!;
      expect(f.brakeStartS).toBeCloseTo(meetS, 9);
      // At that moment the wave front and the vehicle are at the same place.
      expect(vehiclePose(f, meetS).z).toBeCloseTo(waveZ(meetS)!, 6);
      // And it is gentle: well under hard-braking.
      expect(f.decelMps2).toBeLessThan(3.2);
    }
  });

  it('the queue forms before the phone pulses, and the pulse before the wave', () => {
    const queue = sc.vehicles.filter((v) => v.role !== 'follower');
    for (const v of queue) expect(stoppedAtS(v)).toBeLessThanOrEqual(PULSE_START_S);
    expect(TRUCK_STOPPED_S).toBeLessThan(PULSE_START_S);
    expect(PULSE_START_S).toBeLessThan(WAVE_START_S);
    expect(waveZ(WAVE_START_S - 0.01)).toBeNull();
    expect(waveZ(WAVE_START_S)).toBe(TRUCK_STOP_Z);
  });

  it('the convoy cruises until the truck brakes', () => {
    for (const v of sc.vehicles.filter((x) => x.role !== 'follower')) {
      expect(vehiclePose(v, TRUCK_BRAKE_START_S - 0.01).braking).toBe(false);
    }
  });

  it('phones draw fewer followers', () => {
    expect(buildScenario(2).vehicles.length).toBe(6);
    expect(buildScenario(0).vehicles.length).toBe(4);
  });
});

describe('scroll beats', () => {
  it('has six beats and maps progress to monotonic script time', () => {
    expect(BEAT_COUNT).toBe(6);
    let last = -1;
    for (let p = 0; p <= 1; p += 0.01) {
      const t = timeAt(p);
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
    }
    expect(timeAt(0)).toBe(0);
    expect(timeAt(BEAT_EDGES[1])).toBeCloseTo(TRUCK_BRAKE_START_S, 9);
    expect(timeAt(1)).toBeGreaterThan(buildScenario(4).settledS - 0.5);
  });

  it('beatAt and beatMid agree', () => {
    for (let i = 0; i < BEAT_COUNT; i++) expect(beatAt(beatMid(i))).toBe(i);
    expect(beatAt(1)).toBe(BEAT_COUNT - 1);
  });
});
