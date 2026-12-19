import { readFileSync } from 'node:fs';
import { loadCorridor } from '@kk/core/geo';
import type { Corridor } from '@kk/core/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/live/session', () => ({
  startLive: vi.fn(),
  stopLive: vi.fn(async () => null),
  shutdownLive: vi.fn(async () => undefined),
}));

import {
  nearestCorridor,
  nearestCorridorByRoad,
  resolveStartCorridorId,
  type CorridorIndexEntry,
} from '../src/lib/corridors';
import {
  resetDriveStore,
  startLiveDrive,
  stopLiveDrive,
  useDriveStore,
} from '../src/features/drive/driveStore';
import { navigateTo, useNavStore } from '../src/features/drive/nav/navStore';
import { safetyLevel } from '../src/features/drive/SafetyChip';
import { sensorHub } from '../src/live/sensorHub';
import * as session from '../src/live/session';
import type { FollowState } from '../src/live/following';
import type { LiveSettings } from '../src/live/settings';

const read = (id: string): Corridor =>
  loadCorridor(
    JSON.parse(
      readFileSync(new URL(`../../../data/corridors/${id}.json`, import.meta.url), 'utf8'),
    ),
  );
const corridors = new Map(['test-highway-a', 'test-highway-b', 'zone-street'].map((id) => [id, read(id)]));
// test-highway-a first: the old box tie-break (index order) then picks it for a test-highway-b start.
const entries: CorridorIndexEntry[] = [...corridors.values()].map((c) => ({
  id: c.id,
  name: c.name,
  bbox: c.bbox as [number, number, number, number],
  carriageways: [],
}));
const load = async (id: string) => {
  const c = corridors.get(id);
  if (!c) throw new Error('missing ' + id);
  return c;
};

describe('start corridor by road distance', () => {
  it('a start on test-highway-b (south-west part) picks test-highway-b, not the overlapping test-highway-a box', async () => {
    const sb = corridors.get('test-highway-b')!.carriageways.find((c) => c.id === 'sb')!;
    const verts = sb.coords.filter(([, lat]) => lat >= 25.523 && lat <= 25.539);
    expect(verts.length).toBeGreaterThan(2);
    for (const [lon, lat] of verts) {
      expect((await nearestCorridorByRoad(entries, lat, lon, load))?.entry.id).toBe('test-highway-b');
      expect(await resolveStartCorridorId('auto', entries, { lat, lon }, load)).toBe('test-highway-b');
    }
    // The old box-only answer is wrong here (index order tie-break).
    const [lon, lat] = verts[0]!;
    expect(nearestCorridor(entries, lat, lon)?.entry.id).toBe('test-highway-a');
  });

  it('a start on an test-highway-a vertex picks test-highway-a', async () => {
    const [lon, lat] = corridors.get('test-highway-a')!.carriageways[0]!.coords[40]!;
    expect((await nearestCorridorByRoad(entries, lat, lon, load))?.entry.id).toBe('test-highway-a');
  });

  it('falls back to the nearest box when no carriageway is within 100 m, and skips failed loads', async () => {
    const far = { lat: 25.55, lon: 85.0 }; // west of every road
    const r = await nearestCorridorByRoad(entries, far.lat, far.lon, load);
    expect(r?.entry.id).toBe(nearestCorridor(entries, far.lat, far.lon)?.entry.id);
    const broken = async () => Promise.reject(new Error('offline'));
    const [lon, lat] = corridors.get('test-highway-b')!.carriageways[0]!.coords[4]!;
    expect((await nearestCorridorByRoad(entries, lat, lon, broken))?.entry.id).toBe(
      nearestCorridor(entries, lat, lon)?.entry.id,
    );
    // An explicit choice is never overridden.
    expect(await resolveStartCorridorId('zone-street', entries, { lat, lon }, load)).toBe(
      'zone-street',
    );
  });
});

const SETTINGS: LiveSettings = {
  source: 'live',
  corridor: 'auto',
  mode: 'NORMAL',
  cw: 'auto',
} as LiveSettings;

describe('leaving Drive cancels a pending start', () => {
  beforeEach(() => {
    vi.mocked(session.startLive).mockReset();
    vi.mocked(session.shutdownLive).mockClear();
    useDriveStore.setState({ status: 'idle', frame: null });
  });

  it('an aborted signal never calls startLive', async () => {
    const ac = new AbortController();
    ac.abort();
    expect(await startLiveDrive(SETTINGS, null, {}, ac.signal)).toBe(false);
    expect(session.startLive).not.toHaveBeenCalled();
    expect(useDriveStore.getState().status).toBe('idle');
  });

  it('resetDriveStore while startLive is in flight leaves no running session', async () => {
    let finish!: (ok: boolean) => void;
    vi.mocked(session.startLive).mockReturnValue(new Promise<boolean>((r) => (finish = r)));
    const p = startLiveDrive(SETTINGS, null, {});
    resetDriveStore(); // user navigated away
    vi.mocked(session.shutdownLive).mockClear();
    finish(true);
    expect(await p).toBe(false);
    expect(useDriveStore.getState().status).toBe('idle');
    expect(session.shutdownLive).toHaveBeenCalledTimes(1); // the half-started session is torn down
  });

  it('a normal start still runs', async () => {
    vi.mocked(session.startLive).mockResolvedValue(true);
    expect(await startLiveDrive(SETTINGS, null, {})).toBe(true);
    expect(useDriveStore.getState().status).toBe('running');
  });
});

describe('Stop and leaving Drive', () => {
  afterEach(() => vi.restoreAllMocks());

  it('Stop switches GPS and motion off, unless a destination is still showing', async () => {
    const stop = vi.spyOn(sensorHub, 'stop').mockImplementation(() => undefined);
    await stopLiveDrive();
    expect(stop).toHaveBeenCalledTimes(1);
    useNavStore.setState({ destination: { label: 'x', lat: 1, lon: 2 } as never });
    await stopLiveDrive();
    expect(stop).toHaveBeenCalledTimes(1);
    useNavStore.setState({ destination: null });
  });

  it('leaving Drive clears the destination and route', async () => {
    await navigateTo({ label: 'Town', lat: 24.8, lon: 85.0 } as never);
    expect(useNavStore.getState().destination).not.toBeNull();
    resetDriveStore();
    const s = useNavStore.getState();
    expect([s.destination, s.route, s.status]).toEqual([null, null, 'idle']);
  });
});

describe('safety verdict without a match', () => {
  const clear: FollowState = {
    level: 'UNKNOWN',
    gapM: null,
    timeGapS: null,
    recommendedGapM: null,
    sid: null,
  };
  it('is neutral SAFE_SPEED_ONLY, never green SAFE, when there is no GPS match or fix', () => {
    expect(safetyLevel(clear, 'NONE', false)).toBe('SAFE_SPEED_ONLY');
    expect(safetyLevel(clear, 'NONE', true)).toBe('SAFE');
    expect(safetyLevel(clear, 'NONE')).toBe('SAFE');
    expect(safetyLevel({ ...clear, level: 'TOO_CLOSE' }, 'NONE', false)).toBe('TOO_CLOSE');
    expect(safetyLevel(clear, 'CRITICAL', false)).toBe('DANGER');
  });
});

describe('safety chip without a live connection (19 Dec road test)', () => {
  it('never claims SAFE while offline, but alerts and following distance still win', () => {
    const clear = { level: 'OK' } as unknown as FollowState;
    expect(safetyLevel(clear, 'NONE', true, false)).toBe('SAFE');
    expect(safetyLevel(clear, 'NONE', true, true)).toBe('OFFLINE');
    expect(safetyLevel(clear, 'NONE', false, true)).toBe('OFFLINE');
    expect(safetyLevel(clear, 'CRITICAL', true, true)).toBe('DANGER');
    expect(safetyLevel(clear, 'WARNING', true, true)).toBe('HAZARD');
    const tooClose = { level: 'TOO_CLOSE' } as unknown as FollowState;
    expect(safetyLevel(tooClose, 'NONE', true, true)).toBe('TOO_CLOSE');
  });
});
