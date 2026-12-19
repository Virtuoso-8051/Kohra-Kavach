/**
 * Two phones in one vehicle (owner's tablet screenshot, 19 Dec: "Vehicle ahead · 5 m" for a phone
 * lying next to it). A phone within max(GPS accuracy radii, 15 m) of mine, moving like me, for 5 s
 * is my own vehicle: never an alarm source, never "the vehicle in front", shown as "with you".
 * A real stop ahead (follower still rolling) is never merged.
 */
import { readFileSync } from 'node:fs';
import { carriagewayOf, loadCorridor, pointAtChainage } from '@kk/core/geo';
import { topics, type Corridor, type HazardReport } from '@kk/core/protocol';
import { describe, expect, it } from 'vitest';
import { createEventBus } from '../src/lib/events/bus';
import {
  CO_LOCATION,
  CoLocationTracker,
  coLocationRadiusM,
  isCoLocated,
  type CoLocationMe,
} from '../src/live/coLocation';
import { evaluateFollowing } from '../src/live/following';
import { LivePipeline } from '../src/live/pipeline';
import type { RecGpsLine } from '../src/live/samples';
import { TRAFFIC_TUNING, TrafficWatcher, type OtherVehicle } from '../src/live/traffic';
import { LoopbackBroker, LoopbackTransport } from '../src/live/transport';

const T0 = 1_766_000_000_000;
const me = (o: Partial<CoLocationMe> = {}): CoLocationMe => ({
  lat: 25.57,
  lon: 85.126,
  cw: 'sb',
  chainageM: 1000,
  speedMps: 8,
  headingDeg: 195,
  accuracyM: 5,
  ...o,
});
const veh = (o: Partial<OtherVehicle> = {}): OtherVehicle => ({
  sid: 's-other-0001',
  cw: 'sb',
  chainageM: 1005,
  lat: 25.57,
  lon: 85.126,
  speedMps: 8,
  headingDeg: 190,
  receivedMs: T0,
  demo: false,
  ...o,
});

describe('isCoLocated (instantaneous test)', () => {
  it('a phone 5 m away at my speed and course is in my vehicle', () => {
    expect(isCoLocated(me(), veh(), T0)).toBe(true);
    // Both standing still side by side (the owner's tablet + phone on a table).
    expect(isCoLocated(me({ speedMps: 0 }), veh({ speedMps: 0, chainageM: 994 }), T0)).toBe(true);
  });

  it('a real vehicle ahead is not: too far, stopped while I roll, other direction, other course, stale', () => {
    expect(isCoLocated(me(), veh({ chainageM: 1150 }), T0)).toBe(false); // 150 m ahead
    expect(isCoLocated(me({ speedMps: 2.5 }), veh({ speedMps: 0, chainageM: 1012 }), T0)).toBe(
      false,
    ); // 19 Dec take 3: car crawling up to the stopped bike
    expect(isCoLocated(me(), veh({ cw: 'nb' }), T0)).toBe(false);
    expect(isCoLocated(me(), veh({ headingDeg: 15 }), T0)).toBe(false);
    expect(isCoLocated(me(), veh(), T0 + CO_LOCATION.maxAgeMs + 1)).toBe(false);
  });

  it('radius: 15 m, grows with poor accuracy (both phones), capped at 30 m', () => {
    expect(coLocationRadiusM(5)).toBe(15);
    expect(coLocationRadiusM(12)).toBe(24);
    expect(coLocationRadiusM(100)).toBe(30);
    expect(coLocationRadiusM(null)).toBe(15);
    expect(isCoLocated(me({ accuracyM: 12 }), veh({ chainageM: 1020 }), T0)).toBe(true);
    expect(isCoLocated(me({ accuracyM: 4 }), veh({ chainageM: 1020 }), T0)).toBe(false);
  });

  it('off the road: straight-line distance', () => {
    expect(isCoLocated(me({ cw: null, chainageM: null }), veh({ lat: 25.57005 }), T0)).toBe(true);
    expect(isCoLocated(me({ cw: null, chainageM: null }), veh({ lat: 25.571 }), T0)).toBe(false);
  });
});

describe('CoLocationTracker (merge after 5 s, unmerge at once)', () => {
  it('merges only after the test held for coLocatedHoldS and drops it the moment it fails', () => {
    const tr = new CoLocationTracker();
    const at = (s: number, v: Partial<OtherVehicle> = {}) =>
      tr.update(me(), [veh({ receivedMs: T0 + s * 1000, ...v })], T0 + s * 1000);
    expect(at(0).size).toBe(0);
    expect(at(4).size).toBe(0);
    expect([...at(5)]).toEqual(['s-other-0001']);
    // It brakes to a stop in front of me while I still roll: unmerged immediately.
    expect(at(6, { speedMps: 0 }).size).toBe(0);
    expect(at(7).size).toBe(0); // and the 5 s start over
  });
});

describe('following distance ignores phones in my vehicle', () => {
  it('a merged phone 9 m ahead is not "the vehicle in front"', () => {
    const v = veh({ chainageM: 1009, receivedMs: T0 });
    const base = { me: { cw: 'sb', chainageM: 1000, speedMps: 8, accuracyM: 3 }, nowMs: T0 };
    expect(evaluateFollowing({ ...base, vehicles: [v] }).level).toBe('CLOSE');
    expect(evaluateFollowing({ ...base, vehicles: [{ ...v, coLocated: true }] }).level).toBe('OK');
  });
});

describe('traffic: only live reports', () => {
  it('a telemetry message stamped more than 20 s ago (late after a stall) is not drawn', () => {
    const corridor = { id: 'c', carriageways: [] } as unknown as Corridor;
    let now = T0;
    const tw = new TrafficWatcher({
      corridor,
      sid: 's-me',
      transport: {
        kind: 'loopback',
        connected: () => true,
        publish: async () => {},
        subscribe: () => () => {},
      },
      now: () => now,
      serverNow: () => now,
    });
    const tel = (tMs: number, sid: string) => ({
      v: 1 as const,
      type: 'tel' as const,
      sid,
      src: 'phone' as const,
      corridor: 'c',
      cw: 'sb',
      band: 0,
      chainageM: 10,
      lat: 25.5,
      lon: 85.1,
      speedMps: 5,
      accelMps2: 0,
      headingDeg: 0,
      matchConf: 1,
      fogMode: false,
      demo: false,
      tMs,
    });
    tw.onMessage(tel(T0 - TRAFFIC_TUNING.maxMessageAgeMs - 1000, 's-late'));
    tw.onMessage(tel(T0 - 500, 's-fresh'));
    expect(tw.list().map((v) => v.sid)).toEqual(['s-fresh']);
    now += TRAFFIC_TUNING.staleMs + 1;
    expect(tw.list()).toEqual([]);
  });
});

// ---------------------------------------------------------------- pipeline integration

const corridor: Corridor = loadCorridor(
  JSON.parse(
    readFileSync(new URL('../../../data/corridors/test-highway-b.json', import.meta.url), 'utf8'),
  ),
);
const cw = carriagewayOf(corridor, 'sb')!;
function fixAt(chainageM: number, speedMps: number, tMs: number): RecGpsLine {
  const p = pointAtChainage(cw, chainageM);
  return {
    type: 'gps',
    tMs,
    fixMs: tMs,
    lat: p.lat,
    lon: p.lon,
    accuracyM: 5,
    altitudeM: null,
    speedMps,
    headingDeg: Math.round(p.bearingDeg * 10) / 10,
  };
}
function report(sid: string, chainageM: number, tMs: number, n: number): HazardReport {
  const p = pointAtChainage(cw, chainageM);
  return {
    v: 1,
    type: 'rep',
    eventId: `7e1c0000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`,
    sid,
    src: 'phone',
    kind: 'STOPPED',
    corridor: corridor.id,
    cw: 'sb',
    band: Math.floor(chainageM / 2000),
    chainageM,
    lat: p.lat,
    lon: p.lon,
    speedBeforeMps: 8,
    peakDecelMps2: 3,
    matchConf: 0.9,
    eventConf: 0.9,
    fogMode: false,
    demo: true,
    tDetectMs: tMs,
    seq: n,
  };
}

describe('pipeline: reports from phones in my own vehicle never alarm, real stops ahead still do', () => {
  function drive(coLocated: ReadonlySet<string>, reporter: string, aheadM: number) {
    const broker = new LoopbackBroker();
    let t = T0;
    const bus = createEventBus();
    const p = new LivePipeline({
      corridor,
      mode: 'FIELD',
      role: 'FOLLOWER',
      sid: 's-me-000001',
      transport: new LoopbackTransport(broker, bus),
      clock: { serverNow: () => t, estimate: { offsetMs: 0, rttMs: 50 } },
      bus,
      newId: () => '00000000-0000-4000-8000-000000000001',
      now: () => t,
    });
    p.setCoLocated(coLocated);
    let s = 1200;
    const levels: string[] = [];
    for (let i = 0; i < 12; i++) {
      t += 1000;
      s += 7;
      p.onGps(fixAt(s, 7, t));
      if (i === 3)
        broker.publish(
          topics.rep(corridor.id, 'sb', Math.floor((s + aheadM) / 2000)),
          report(reporter, s + aheadM, t, i),
          false,
          bus,
        );
      levels.push(p.tick().alert.level);
    }
    return levels;
  }

  it('a phone in my car reports a stop 20 m "ahead" (GPS error): silent once merged', () => {
    expect(drive(new Set(), 's-mycar-0001', 20)).toContain('CRITICAL');
    expect(drive(new Set(['s-mycar-0001']), 's-mycar-0001', 20).every((l) => l === 'NONE')).toBe(
      true,
    );
  });

  it('the bike 200 m ahead (not merged) warns as before, whatever else is merged', () => {
    const levels = drive(new Set(['s-mycar-0001']), 's-bike-00001', 200);
    expect(levels.some((l) => l === 'WARNING' || l === 'CRITICAL')).toBe(true);
  });
});
