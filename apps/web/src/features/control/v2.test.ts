import { pointAtChainage } from '@kk/core/geo';
import type { Carriageway, HazardState } from '@kk/core/protocol';
import { describe, expect, it } from 'vitest';
import { holderFromConflict, startGhostFleet, stopGhostFleet } from './ghostFleet';
import {
  VEHICLE_SIZE,
  partRing,
  queueView,
  smoothingK,
  vehicleSpecs,
  type PartSpec,
} from './geometry';
import { useControlStore } from './store';

describe('3D vehicle shapes', () => {
  const inside = (kind: Parameters<typeof vehicleSpecs>[0]) => {
    const { length, width } = VEHICLE_SIZE[kind];
    for (const p of vehicleSpecs(kind, true)) {
      expect(p.a0).toBeLessThan(p.a1);
      expect(p.z0).toBeLessThan(p.z1);
      expect(Math.abs(p.a0)).toBeLessThanOrEqual(length / 2 + 1e-9);
      expect(Math.abs(p.a1)).toBeLessThanOrEqual(length / 2 + 1e-9);
      expect(Math.abs(p.c0)).toBeLessThanOrEqual(width / 2 + 0.05);
      expect(Math.abs(p.c1)).toBeLessThanOrEqual(width / 2 + 0.05);
    }
  };
  it('every part stays within the vehicle body', () => {
    (['CAR', 'TRUCK', 'BUS', 'TWO_WHEELER'] as const).forEach(inside);
  });
  it('close-up detail adds wheels and lamps, far zoom stays light', () => {
    const far = vehicleSpecs('CAR', false);
    const near = vehicleSpecs('CAR', true);
    expect(far.length).toBeLessThan(near.length);
    expect(far.every((p) => p.name === 'body' || p.name === 'cabin')).toBe(true);
    expect(near.filter((p) => p.name === 'wheel')).toHaveLength(4);
  });
  it('trucks have a cab and a taller cargo box; buses are the longest', () => {
    const t = vehicleSpecs('TRUCK', false);
    const cab = t.find((p) => p.name === 'cabin')!;
    const cargo = t.find((p) => p.name === 'cargo')!;
    expect(cargo.z1).toBeGreaterThan(cab.z1);
    expect(VEHICLE_SIZE.BUS.length).toBeGreaterThan(VEHICLE_SIZE.CAR.length * 2);
  });
  it('rotates parts with the heading: the front of an east-facing car has the larger longitude', () => {
    const spec: PartSpec = { name: 'body', a0: 1, a1: 2, c0: -1, c1: 1, z0: 0, z1: 1 };
    const ring = partRing(25.5, 85.1, 90, spec, 1);
    const lons = ring.map((p) => p[0]);
    expect(Math.min(...lons)).toBeGreaterThan(85.1);
  });
});

describe('camera maths', () => {
  const line: Carriageway = {
    id: 'sb',
    name: 'test',
    towards: 'south',
    lengthM: 4000,
    coords: [
      [85.1, 25.6],
      [85.1, 25.564],
    ],
    cumM: [0, 4003.6],
  };
  it('smoothing is frame-rate independent', () => {
    const one = 1 - (1 - smoothingK(0.1, 0.4)) ** 10;
    expect(smoothingK(1, 0.4)).toBeCloseTo(one, 9);
    expect(smoothingK(0, 0.4)).toBe(0);
  });
  it('queue view looks down the road from upstream and zooms in on short queues', () => {
    const at = (m: number) => pointAtChainage(line, m);
    const short = queueView(at, 2000, 2060);
    const long = queueView(at, 2000, 2800);
    expect(short.zoom).toBeGreaterThan(long.zoom);
    expect(short.bearing).toBeGreaterThan(170); // heading south
    expect(short.bearing).toBeLessThan(190);
    expect(short.center[1]).toBeLessThan(25.6);
  });
});

describe('ghost fleet client', () => {
  const reply = (status: number, body: unknown) => async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const run = {
    runId: 'scenario-abc123',
    kind: 'SCENARIO',
    status: 'RUNNING',
    startedMs: 1_800_000_000_000,
  };
  it('reads the run id out of a 409 so the UI can follow the active fleet', async () => {
    const msg =
      'Another SCENARIO run is active (scenario-xyz789). Poll GET /v1/runs/scenario-xyz789 and retry.';
    expect(holderFromConflict(msg)).toBe('scenario-xyz789');
    const r = await startGhostFleet(
      'https://api.test',
      null,
      reply(409, { error: 'run_in_progress', message: msg }),
    );
    expect(r).toMatchObject({ ok: false, kind: 'conflict', holder: 'scenario-xyz789' });
  });
  it('starts with the demo preset and sends the demo key when given', async () => {
    let seen: { url: string; init?: RequestInit } | null = null;
    const r = await startGhostFleet('https://api.test/', 'k1', async (url, init) => {
      seen = { url, ...(init ? { init } : {}) };
      return reply(202, run)();
    });
    expect(r).toMatchObject({ ok: true });
    expect(seen!.url).toBe('https://api.test/v1/scenarios');
    expect(JSON.parse(String(seen!.init!.body))).toEqual({ preset: 'demo' });
    expect((seen!.init!.headers as Record<string, string>)['x-kk-demo-key']).toBe('k1');
  });
  it('maps auth, throttling and network failures to plain messages', async () => {
    expect(await startGhostFleet('https://a', null, reply(401, {}))).toMatchObject({ kind: 'key' });
    expect(await startGhostFleet('https://a', null, reply(429, {}))).toMatchObject({
      kind: 'error',
    });
    const down = await startGhostFleet('https://a', null, async () => {
      throw new Error('x');
    });
    expect(down).toMatchObject({ ok: false, kind: 'unreachable' });
  });
});

describe('ghost fleet stop client', () => {
  const reply = (status: number, body: unknown) => async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const running = {
    runId: 'sc-202612200000-abcd1234',
    kind: 'SCENARIO',
    status: 'RUNNING',
    startedMs: 1_800_000_000_000,
  };
  it('posts to /v1/runs/{id}/stop with the demo key and keeps waiting while the run still says RUNNING', async () => {
    let seen: { url: string; init?: RequestInit } | null = null;
    const r = await stopGhostFleet('https://api.test/', running.runId, 'k1', async (url, init) => {
      seen = { url, ...(init ? { init } : {}) };
      return reply(202, running)();
    });
    expect(seen!.url).toBe(`https://api.test/v1/runs/${running.runId}/stop`);
    expect(seen!.init!.method).toBe('POST');
    expect((seen!.init!.headers as Record<string, string>)['x-kk-demo-key']).toBe('k1');
    expect(r).toMatchObject({ ok: true, finished: false });
  });
  it('treats a finished run (200 SUCCEEDED or 409) as stopped, 404 and 401 as errors', async () => {
    expect(
      await stopGhostFleet(
        'https://a',
        'sc-1234567',
        null,
        reply(200, { ...running, status: 'SUCCEEDED' }),
      ),
    ).toMatchObject({ ok: true, finished: true });
    expect(
      await stopGhostFleet('https://a', 'sc-1234567', null, reply(409, { message: 'done' })),
    ).toMatchObject({ ok: true, finished: true });
    expect(await stopGhostFleet('https://a', 'sc-1234567', null, reply(404, {}))).toMatchObject({
      ok: false,
      kind: 'not-found',
    });
    expect(await stopGhostFleet('https://a', 'sc-1234567', null, reply(401, {}))).toMatchObject({
      ok: false,
      kind: 'key',
    });
    const down = await stopGhostFleet('https://a', 'sc-1234567', null, async () => {
      throw new Error('x');
    });
    expect(down).toMatchObject({ ok: false, kind: 'unreachable' });
  });
});

describe('view and selection state', () => {
  it('selecting a vehicle starts the chase; switching view drops it', () => {
    const st = useControlStore.getState();
    st.reset();
    st.setView('zone');
    st.selectVehicle('veh-00000001');
    expect(useControlStore.getState()).toMatchObject({
      followMode: 'vehicle',
      selectedSid: 'veh-00000001',
    });
    st.setView('yamuna');
    expect(useControlStore.getState()).toMatchObject({
      followMode: 'auto',
      selectedSid: null,
      view: 'yamuna',
    });
  });
  it('a camera request ends a vehicle chase, keeps auto-follow, and carries an increasing nonce', () => {
    const st = useControlStore.getState();
    st.setFollowMode('auto');
    st.requestCamera({ kind: 'point', lat: 1, lon: 2 });
    const a = useControlStore.getState().cameraRequest!.nonce;
    st.requestCamera({ kind: 'point', lat: 1, lon: 2 });
    expect(useControlStore.getState().cameraRequest!.nonce).toBe(a + 1);
    expect(useControlStore.getState().followMode).toBe('auto');
    st.selectVehicle('veh-00000002');
    st.requestCamera({ kind: 'point', lat: 1, lon: 2 });
    expect(useControlStore.getState()).toMatchObject({ followMode: 'off', selectedSid: null });
  });
});
