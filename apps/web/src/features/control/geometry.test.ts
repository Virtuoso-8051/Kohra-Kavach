import { pointAtChainage, slicePolyline } from '@kk/core/geo';
import type { Carriageway, FlowState, HazardBand, HazardState } from '@kk/core/protocol';
import { describe, expect, it } from 'vitest';
import {
  CAR_LENGTH_M,
  expandBbox,
  flowColor,
  fogStyle,
  hazardColor,
  ingestSample,
  lerpAngleDeg,
  makeWave,
  metersPerPixel,
  percentile,
  poseAt,
  shouldLaunchWave,
  vehicleFootprint,
  vehicleScale,
  waveSegment,
  type VehicleSample,
} from './geometry';
import { activeHazards, buildFeed, latencyStats, recentAlertCount, useControlStore } from './store';

const sample = (over: Partial<VehicleSample> = {}): VehicleSample => ({
  sid: 'veh-00000001',
  corridor: 'test-highway-b',
  cw: 'sb',
  chainageM: 100,
  lat: 25.5,
  lon: 85.1,
  speedMps: 20,
  headingDeg: 90,
  src: 'phone',
  demo: false,
  ...over,
});

describe('vehicle interpolation', () => {
  it('lerps angles along the shorter arc', () => {
    expect(lerpAngleDeg(350, 10, 0.5)).toBeCloseTo(0, 6);
    expect(lerpAngleDeg(10, 350, 0.5)).toBeCloseTo(0, 6);
    expect(lerpAngleDeg(0, 90, 0.5)).toBeCloseTo(45, 6);
  });

  it('starts a track at the first sample', () => {
    const t = ingestSample(undefined, sample(), 1000);
    expect(poseAt(t, 1000)).toMatchObject({ lat: 25.5, lon: 85.1, headingDeg: 90 });
  });

  it('is continuous when a new sample arrives (no jump)', () => {
    const t1 = ingestSample(undefined, sample(), 1000);
    const t2 = ingestSample(t1, sample({ lon: 85.1002 }), 2000);
    const shownBefore = poseAt(t1, 2000);
    const shownAfter = poseAt(t2, 2000);
    expect(shownAfter.lat).toBeCloseTo(shownBefore.lat, 9);
    expect(shownAfter.lon).toBeCloseTo(shownBefore.lon, 9);
  });

  it('blends linearly over the sample interval and then dead-reckons, capped', () => {
    const t1 = ingestSample(undefined, sample(), 1000);
    const t2 = ingestSample(t1, sample({ lon: 85.1002, speedMps: 20 }), 2000);
    const mid = poseAt(t2, 2500);
    expect(mid.lon).toBeGreaterThan(t2.from.lon);
    expect(mid.lon).toBeLessThan(85.1002);
    const after = poseAt(t2, 3200);
    expect(after.lon).toBeGreaterThan(85.1002);
    const much = poseAt(t2, 60_000);
    const capped = poseAt(t2, 2000 + t2.intervalMs + 1500);
    expect(much.lon).toBeCloseTo(capped.lon, 12);
  });

  it('does not extrapolate a stopped vehicle', () => {
    const t = ingestSample(undefined, sample({ speedMps: 0 }), 1000);
    expect(poseAt(t, 5000)).toEqual(t.to);
  });

  it('snaps on a teleport instead of sliding across the map', () => {
    const t1 = ingestSample(undefined, sample(), 1000);
    const t2 = ingestSample(t1, sample({ lat: 25.6 }), 2000);
    expect(t2.from).toEqual(t2.to);
  });

  it('derives heading from movement, else from the road', () => {
    const t1 = ingestSample(
      undefined,
      sample({ headingDeg: undefined, roadBearingDeg: 200 }),
      1000,
    );
    expect(t1.to.headingDeg).toBe(200);
    const t2 = ingestSample(t1, sample({ headingDeg: undefined, lat: 25.5004 }), 2000);
    expect(t2.to.headingDeg).toBeLessThan(1);
  });
});

describe('vehicle footprint and scale', () => {
  it('is car-sized and points along the heading', () => {
    const ring = vehicleFootprint(25.5, 85.1, 90, 1);
    expect(ring).toHaveLength(5);
    const nose = ring[3]!;
    expect(nose[0]).toBeGreaterThan(85.1); // heading east: the nose has the largest longitude
    expect(nose[1]).toBeCloseTo(25.5, 6);
    const lonSpan = Math.max(...ring.map((p) => p[0])) - Math.min(...ring.map((p) => p[0]));
    expect(lonSpan * 111_320 * Math.cos((25.5 * Math.PI) / 180)).toBeCloseTo(CAR_LENGTH_M, 1);
  });

  it('enlarges far out and is true size when close', () => {
    expect(vehicleScale(14, 25.5)).toBeGreaterThan(5);
    expect(vehicleScale(20, 25.5)).toBe(1);
    expect(metersPerPixel(0, 0)).toBeCloseTo(78271.517, 2);
  });
});

const line: Carriageway = {
  id: 'sb',
  name: 'test',
  towards: 'south',
  lengthM: 4000,
  coords: [
    [85.1, 25.6],
    [85.1, 25.564], // about 4 km south
  ],
  cumM: [0, 4003.6],
};

describe('warning wave', () => {
  const hz = { hazardId: 'hz-000001', corridor: 'test-highway-b', cw: 'sb', tailChainageM: 3000 };

  it('travels upstream (towards lower chainage) and fades', () => {
    const w = makeWave(hz, 0);
    const a = waveSegment(w, 500)!;
    const b = waveSegment(w, 2500)!;
    const c = waveSegment(w, 4500)!;
    expect(a.toM).toBeLessThanOrEqual(3000);
    expect(b.fromM).toBeLessThan(a.fromM);
    expect(c.fromM).toBeLessThan(b.fromM);
    expect(c.alpha).toBeLessThan(b.alpha);
    expect(waveSegment(w, -1)).toBeNull();
    expect(waveSegment(w, 5001)).toBeNull();
  });

  it('never goes past the start of the road or past the hazard', () => {
    const w = makeWave({ ...hz, tailChainageM: 500 }, 0);
    expect(w.reachM).toBe(500);
    for (let t = 0; t <= 5000; t += 250) {
      const s = waveSegment(w, t);
      if (!s) continue;
      expect(s.fromM).toBeGreaterThanOrEqual(0);
      expect(s.toM).toBeLessThanOrEqual(500);
      expect(s.fromM).toBeLessThan(s.toM);
    }
  });

  it('reduced motion lights the reach statically', () => {
    const w = makeWave(hz, 0);
    const s = waveSegment(w, 2500, true)!;
    expect(s.fromM).toBe(0);
    expect(s.toM).toBe(3000);
  });

  it('lies on the real carriageway geometry', () => {
    const w = makeWave(hz, 0);
    const s = waveSegment(w, 1500)!;
    const sliced = slicePolyline(line, s.fromM, s.toM);
    const p = pointAtChainage(line, s.toM);
    const last = sliced.coords.at(-1)!;
    expect(last[0]).toBeCloseTo(p.lon, 6);
    expect(last[1]).toBeCloseTo(p.lat, 6);
  });

  it('launches on new and escalated hazards, not on repeats or clearing', () => {
    const base = { status: 'CANDIDATE' as const, tailChainageM: 3000, updatedMs: 1 };
    expect(shouldLaunchWave(undefined, base, undefined, 100)).toBe(true);
    expect(shouldLaunchWave(base, { ...base, updatedMs: 2 }, 100, 9000)).toBe(false);
    expect(shouldLaunchWave(base, { ...base, status: 'CONFIRMED' }, 100, 9000)).toBe(true);
    expect(shouldLaunchWave(base, { ...base, tailChainageM: 2900 }, 100, 9000)).toBe(true);
    expect(shouldLaunchWave(base, { ...base, status: 'CONFIRMED' }, 100, 2000)).toBe(false);
    expect(shouldLaunchWave(base, { ...base, status: 'CLEARING' }, undefined, 9000)).toBe(false);
  });
});

describe('colour mapping', () => {
  it('flow goes from red (jam) through amber to green (free)', () => {
    const jam = flowColor(0);
    const slow = flowColor(35 / 3.6);
    const free = flowColor(90 / 3.6);
    expect(jam[0]).toBeGreaterThan(jam[1]);
    expect(slow).toEqual([240, 140, 0, 230]);
    expect(free[1]).toBeGreaterThan(free[0]);
  });

  it('hazard colours follow the alert language', () => {
    expect(hazardColor('CANDIDATE').slice(0, 3)).toEqual([37, 99, 235]);
    expect(hazardColor('CONFIRMED').slice(0, 3)).toEqual([240, 140, 0]);
    expect(hazardColor('GROWING').slice(0, 3)).toEqual([229, 72, 77]);
  });

  it('fog gets denser and wider as visibility drops, clear draws nothing', () => {
    expect(fogStyle('CLEAR')).toBeNull();
    expect(fogStyle('VERY_DENSE')!.alpha).toBeGreaterThan(fogStyle('SHALLOW')!.alpha);
    expect(fogStyle('DENSE')!.widthM).toBeGreaterThan(fogStyle('MODERATE')!.widthM);
  });
});

describe('statistics and camera maths', () => {
  it('percentile interpolates', () => {
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(percentile([10], 0.95)).toBe(10);
    expect(percentile([], 0.5)).toBeNaN();
    expect(percentile([1, 2, 3, 4, 5], 1)).toBe(5);
  });

  it('expands a bbox by metres', () => {
    const [w, s, e, n] = expandBbox([85, 25, 85.1, 25.1], 1000);
    expect(s).toBeCloseTo(25 - 1000 / 111_320, 6);
    expect(n).toBeCloseTo(25.1 + 1000 / 111_320, 6);
    expect(w).toBeLessThan(85);
    expect(e).toBeGreaterThan(85.1);
  });
});

const hazard = (over: Partial<HazardState> = {}): HazardState => ({
  hazardId: 'hz-000001',
  corridor: 'test-highway-b',
  cw: 'sb',
  band: 1,
  status: 'CONFIRMED',
  headChainageM: 3100,
  tailChainageM: 3000,
  tailSpeedMps: -2,
  confidence: 0.8,
  vehicles: 3,
  kinds: ['STOPPED'],
  lat: 25.55,
  lon: 85.12,
  firstSeenMs: 1_800_000_000_000,
  updatedMs: 1_800_000_001_000,
  expiresMs: 1_800_000_090_000,
  lastReportTDetectMs: 1_800_000_000_700,
  lastEventId: '00000000-0000-4000-8000-000000000001',
  demo: true,
  ...over,
});
const band = (hazards: HazardState[], publishedMs: number): HazardBand => ({
  v: 1,
  type: 'hazband',
  corridor: 'test-highway-b',
  cw: 'sb',
  band: 1,
  hazards,
  publishedMs,
});
const T0 = 1_800_000_001_300;

describe('control store', () => {
  it('launches a wave and a latency sample for a live hazard, not for a snapshot', () => {
    useControlStore.getState().reset();
    useControlStore.getState().applyBand(band([hazard()], T0 - 300), false, T0);
    expect(useControlStore.getState().waves).toHaveLength(0);
    useControlStore.getState().reset();
    useControlStore.getState().applyBand(band([hazard()], T0 - 300), true, T0);
    const s = useControlStore.getState();
    expect(s.waves).toHaveLength(1);
    expect(s.waves[0]!.originM).toBe(3000);
    expect(s.latencySamples).toEqual([600]);
  });

  it('keeps cleared hazards in the feed and drops them from the active set', () => {
    useControlStore.getState().reset();
    const st = useControlStore.getState();
    st.applyBand(band([hazard()], T0), true, T0);
    expect(activeHazards(useControlStore.getState().bands, T0)).toHaveLength(1);
    st.applyBand(band([], T0 + 1000), true, T0 + 1000);
    const s = useControlStore.getState();
    expect(activeHazards(s.bands, T0 + 1000)).toHaveLength(0);
    expect(buildFeed(s.hazardHistory, s.incidents)[0]!.status).toBe('CLEARED');
    expect(recentAlertCount(s.hazardHistory, s.incidents, T0 + 1000)).toBe(1);
    expect(recentAlertCount(s.hazardHistory, s.incidents, T0 + 11 * 60_000)).toBe(0);
  });

  it('ignores a stale band and hides latency until there are enough samples', () => {
    useControlStore.getState().reset();
    const st = useControlStore.getState();
    st.applyBand(band([hazard()], T0), true, T0);
    st.applyBand(band([], T0 - 5000), true, T0);
    expect(activeHazards(useControlStore.getState().bands, T0)).toHaveLength(1);
    expect(latencyStats([300, 400])).toBeNull();
    expect(latencyStats([300, 400, 500])!.p50).toBe(400);
  });

  it('applies a snapshot: flows and fog by recency, expired bands cleared', () => {
    useControlStore.getState().reset();
    const st = useControlStore.getState();
    st.applyBand(band([hazard()], T0 - 10_000), true, T0 - 10_000);
    const flow: FlowState = {
      v: 1,
      type: 'flow',
      corridor: 'test-highway-b',
      cw: 'sb',
      windowS: 30,
      tMs: T0,
      bands: [{ band: 0, meanSpeedMps: 3, n: 4, condition: 'JAM' }],
      shockwaves: [],
    };
    useControlStore
      .getState()
      .applySnapshot({ tMs: T0, hazardBands: [], flows: [flow], fog: [] }, T0);
    const s = useControlStore.getState();
    expect(Object.keys(s.flows)).toEqual(['test-highway-b/sb']);
    expect(activeHazards(s.bands, T0)).toHaveLength(0);
    expect(s.snapshot.state).toBe('ok');
  });
});
