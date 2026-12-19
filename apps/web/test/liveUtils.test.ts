import { RecGps, RecMotionBatch } from '@kk/core/protocol';
import { describe, expect, it } from 'vitest';
import { createEventBus, type BusEvent } from '../src/lib/events/bus';
import { distanceToBboxM, nearestCorridor, resolveCorridorId } from '../src/lib/corridors';
import { ClockSync, bestOffset, offsetOf } from '../src/live/clockSync';
import { allGreen, evaluatePreflight, type PreflightInputs } from '../src/live/preflight';
import { MotionBatcher, gpsFromPosition, motionValues } from '../src/live/samples';

const T0 = 1_766_000_000_000;

describe('clock sync (Cristian, best of 5)', () => {
  it('offset is server time minus the request midpoint', () => {
    expect(offsetOf({ sentMs: 1000, receivedMs: 1200, serverMs: 5100 })).toEqual({
      offsetMs: 4000,
      rttMs: 200,
    });
  });

  it('keeps the sample with the smallest round trip', () => {
    const best = bestOffset([
      { sentMs: 0, receivedMs: 400, serverMs: 1000 },
      { sentMs: 1000, receivedMs: 1060, serverMs: 1330 },
      { sentMs: 2000, receivedMs: 2900, serverMs: 3000 },
      { sentMs: 3000, receivedMs: 2990, serverMs: 0 },
    ]);
    expect(best).toEqual({ offsetMs: 300, rttMs: 60 });
    expect(bestOffset([])).toBeNull();
  });

  it('syncOnce queries 5 times, emits a clock line and serves server time', async () => {
    let t = T0;
    const rtts = [300, 80, 200, 150, 400];
    let i = 0;
    const events: BusEvent[] = [];
    const bus = createEventBus();
    bus.onAny((e) => events.push(e));
    const sync = new ClockSync({
      now: () => t,
      bus,
      fetchServerMs: async () => {
        const rtt = rtts[i++]!;
        const server = t + rtt / 2 - 315; // device is 315 ms ahead of the server
        t += rtt;
        return server;
      },
    });
    const est = await sync.syncOnce();
    expect(i).toBe(5);
    expect(est?.rttMs).toBe(80);
    expect(est?.offsetMs).toBe(-315);
    expect(sync.serverNow()).toBe(t - 315);
    expect(events).toEqual([{ type: 'clock', tMs: t, offsetMs: -315, rttMs: 80 }]);
  });

  it('a failed round keeps the previous estimate', async () => {
    let fail = false;
    const sync = new ClockSync({
      now: () => T0,
      fetchServerMs: async () => {
        if (fail) throw new Error('offline');
        return T0 + 50;
      },
    });
    await sync.syncOnce();
    fail = true;
    expect(await sync.syncOnce()).toBeNull();
    expect(sync.estimate?.offsetMs).toBe(50);
  });
});

describe('sensor samples', () => {
  it('converts a fix to a valid RecGps, NaN heading -> null', () => {
    const g = gpsFromPosition(
      {
        latitude: 25.57,
        longitude: 85.12,
        accuracy: 4.04,
        altitude: null,
        speed: 7.123456,
        heading: NaN,
      },
      T0 - 50,
      T0,
    );
    expect(RecGps.parse(g)).toEqual(g);
    expect(g?.headingDeg).toBeNull();
    expect(g?.speedMps).toBe(7.123);
    expect(g?.fixMs).toBe(T0 - 50);
    expect(
      gpsFromPosition(
        { latitude: 25, longitude: 85, accuracy: 5, altitude: null, speed: null, heading: null },
        12345,
        T0,
      )?.fixMs,
    ).toBe(T0);
  });

  it('batches motion rows into ~1 s RecMotionBatch lines', () => {
    const b = new MotionBatcher();
    const out = [];
    for (let k = 0; k < 130; k++) {
      const v = motionValues({ x: 0.1, y: null, z: 0.3 }, { x: 0, y: 9.81, z: 0.2 })!;
      const batch = b.add(T0 + k * 16.7, v);
      if (batch) out.push(batch);
    }
    const last = b.flush();
    if (last) out.push(last);
    expect(out.length).toBe(3);
    for (const batch of out) expect(RecMotionBatch.safeParse(batch).success).toBe(true);
    expect(out.reduce((n, x) => n + x.rows.length, 0)).toBe(130);
    expect(out[0]!.rows[0]).toEqual([0, 0.1, null, 0.3, 0, 9.81, 0.2]);
  });
});

describe('corridor selection', () => {
  const entries = [
    {
      id: 'test-highway-b',
      name: 'Test Highway B',
      bbox: [85.10899, 25.523245, 85.127969, 25.579499] as [number, number, number, number],
      carriageways: [],
    },
    {
      id: 'yamuna-exp',
      name: 'Yamuna',
      bbox: [77.49843, 27.223908, 78.120769, 28.447979] as [number, number, number, number],
      carriageways: [],
    },
  ];
  it('picks the nearest corridor to the first fix, else the field-test default', () => {
    expect(distanceToBboxM(25.55, 85.12, entries[0]!.bbox)).toBe(0);
    expect(nearestCorridor(entries, 27.5, 77.7)?.entry.id).toBe('yamuna-exp');
    expect(resolveCorridorId('auto', entries, { lat: 27.5, lon: 77.7 })).toBe('yamuna-exp');
    expect(resolveCorridorId('auto', entries, { lat: 19, lon: 72.8 })).toBe('test-highway-b');
    expect(resolveCorridorId('auto', entries, null)).toBe('test-highway-b');
    expect(resolveCorridorId('yamuna-exp', entries, { lat: 25.55, lon: 85.12 })).toBe('yamuna-exp');
  });
});

describe('pre-flight', () => {
  const green: PreflightInputs = {
    secure: true,
    gps: {
      supported: true,
      running: true,
      fixes: 20,
      rateHz: 1,
      accuracyM: 4,
      speedSeen: true,
      error: null,
    },
    motion: {
      supported: true,
      running: true,
      events: 600,
      rateHz: 60,
      linearSeen: true,
      error: null,
    },
    network: { transport: 'mqtt', status: 'connected', rttMs: 89, lost: 0, lastError: null },
    clock: { offsetMs: -315, rttMs: 201 },
    clockError: null,
    voice: 'ready',
    recorder: { probe: 'ok', writeFailures: 0, backend: 'indexeddb' },
    storage: { usageB: 1e6, quotaB: 2e9 },
    battery: { level: 0.8, charging: false },
    wake: 'held',
    road: { name: 'Test Highway B', distanceM: 6 },
  };
  it('the real phone numbers are all green', () => {
    expect(allGreen(evaluatePreflight(green))).toBe(true);
  });
  it('flags poor GPS, a lost echo and a missing clock', () => {
    const rows = evaluatePreflight({
      ...green,
      gps: { ...green.gps, accuracyM: 25 },
      network: { ...green.network, lost: 1 },
      clock: null,
      clockError: 'HTTP 500',
    });
    const state = (id: string) => rows.find((r) => r.id === id)?.state;
    expect(state('gps')).toBe('warn');
    expect(state('iot')).toBe('warn');
    expect(state('clock')).toBe('bad');
    expect(allGreen(rows)).toBe(false);
  });
  it('warns when the phone is on Wi-Fi (a hotspot in another vehicle drops on every approach)', () => {
    const on = (connectionType: string | null) =>
      evaluatePreflight({ ...green, network: { ...green.network, connectionType } }).find(
        (r) => r.id === 'net-type',
      );
    expect(on('wifi')?.state).toBe('warn');
    expect(on('wifi')?.hint).toMatch(/mobile data/);
    expect(on('cellular')?.state).toBe('ok');
    expect(on('none')?.state).toBe('bad');
    expect(on(null)).toBeUndefined();
    expect(
      allGreen(
        evaluatePreflight({ ...green, network: { ...green.network, connectionType: 'cellular' } }),
      ),
    ).toBe(true);
  });
});
