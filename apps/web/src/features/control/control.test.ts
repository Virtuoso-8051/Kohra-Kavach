import { describe, expect, it } from 'vitest';
import type { HazardState } from '@kk/core/protocol';
import {
  dotState,
  fleetRange,
  ingestSample,
  poseAt,
  renderVehicleOf,
  stretchView,
  warnedSids,
  type RenderVehicle,
} from './geometry';
import {
  canAcknowledge,
  parseIncidentList,
  timelineOf,
  type IncidentEventX,
} from './incidentSchema';
import { latencySample, setClockOffset, serverNow, useControlStore } from './store';
import { displayNamesOf, fallbackZone, inZone, insideRing, parseZone, pathsOf } from './zone';

const RING = [
  [85.1, 25.5],
  [85.12, 25.5],
  [85.12, 25.52],
  [85.1, 25.52],
  [85.1, 25.5],
];

describe('zone loader', () => {
  it('accepts a GeoJSON Feature polygon, `center`, and a FeatureCollection of streets', () => {
    const z = parseZone({
      id: 'nodal-zone-1',
      name: 'Nodal Zone 1',
      nameHi: 'नोडल ज़ोन 1',
      polygon: { type: 'Feature', geometry: { type: 'Polygon', coordinates: [RING] } },
      corridorIds: ['street-a', 'street-b', 7],
      center: [85.11, 25.51],
      streets: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: {
              type: 'LineString',
              coordinates: [
                [85.1, 25.5],
                [85.11, 25.51],
              ],
            },
          },
          {
            type: 'Feature',
            geometry: {
              type: 'MultiLineString',
              coordinates: [
                [
                  [85.1, 25.51],
                  [85.12, 25.51],
                ],
                [
                  [85.11, 25.5],
                  [85.11, 25.52],
                ],
              ],
            },
          },
        ],
      },
    })!;
    expect(z.ring).toHaveLength(5);
    expect(z.corridorIds).toEqual(['street-a', 'street-b']);
    expect(z.centre).toEqual([85.11, 25.51]);
    expect(z.bbox).toEqual([85.1, 25.5, 85.12, 25.52]);
    expect(z.streets).toHaveLength(3);
    expect(z.fallback).toBe(false);
  });

  it('accepts a bare ring and an explicit bbox; rejects files without id or extent', () => {
    const c = parseZone({ id: 'z1', polygon: RING, bbox: [85.1, 25.5, 85.12, 25.52] })!.centre;
    expect(c[0]).toBeCloseTo(85.11, 9);
    expect(c[1]).toBeCloseTo(25.51, 9);
    expect(parseZone({ polygon: RING })).toBeNull();
    expect(parseZone({ id: 'z1' })).toBeNull();
    expect(parseZone('nope')).toBeNull();
    expect(
      parseZone({
        id: 'z1',
        polygon: [
          [999, 0],
          [1, 1],
        ],
      }),
    ).toBeNull();
  });

  it('falls back to the shipped corridors (minus the Yamuna demo road)', () => {
    const z = fallbackZone([
      { id: 'street-a', name: 'A', bbox: [85.1, 25.5, 85.11, 25.51], carriageways: [] },
      { id: 'street-b', name: 'B', bbox: [85.105, 25.505, 85.12, 25.52], carriageways: [] },
      { id: 'yamuna-exp', name: 'Y', bbox: [77.4, 27.2, 78.1, 28.4], carriageways: [] },
    ])!;
    expect(z.corridorIds).toEqual(['street-a', 'street-b']);
    expect(z.bbox).toEqual([85.1, 25.5, 85.12, 25.52]);
    expect(z.fallback).toBe(true);
    expect(fallbackZone([])).toBeNull();
  });

  it('decides which vehicles belong to the zone', () => {
    const z = {
      corridorIds: ['street-a'],
      bbox: [85.1, 25.5, 85.12, 25.52] as [number, number, number, number],
    };
    expect(inZone(z, 'street-a', 0, 0)).toBe(true);
    expect(inZone(z, 'other', 85.11, 25.51)).toBe(true);
    expect(inZone(z, 'yamuna-exp', 77.6, 27.9)).toBe(false);
    expect(insideRing(RING as [number, number][], 85.11, 25.51)).toBe(true);
    expect(insideRing(RING as [number, number][], 85.13, 25.51)).toBe(false);
    expect(
      pathsOf({
        type: 'GeometryCollection',
        geometries: [
          {
            type: 'LineString',
            coordinates: [
              [1, 1],
              [2, 2],
            ],
          },
        ],
      }),
    ).toHaveLength(1);
  });

  it('reads display names from the raw config, ignoring bad values', () => {
    expect(displayNamesOf({ zoneDisplayName: '  Area  ', zoneDisplayNameHi: 'क्षेत्र' })).toEqual({
      zoneDisplayName: 'Area',
      zoneDisplayNameHi: 'क्षेत्र',
    });
    expect(displayNamesOf({ zoneDisplayName: 42 })).toEqual({});
    expect(displayNamesOf(null)).toEqual({});
  });
});

const base: IncidentEventX = {
  v: 1,
  type: 'inc',
  incidentId: 'hz_000000001',
  hazardId: 'hz_000000001',
  corridor: 'yamuna-exp',
  cw: 'nb',
  status: 'OPEN',
  chainageM: 20_000,
  lat: 27.9,
  lon: 77.6,
  vehicles: 4,
  openedMs: 1_800_000_001_000,
  updatedMs: 1_800_000_002_000,
  demo: true,
};

describe('incident timeline', () => {
  it('normal incidents: Open -> Acknowledged / Escalated -> Cleared', () => {
    expect(timelineOf(base).map((c) => [c.label, c.state])).toEqual([
      ['Open', 'current'],
      ['Acknowledged', 'pending'],
      ['Cleared', 'pending'],
    ]);
    expect(timelineOf({ ...base, status: 'ESCALATED' }).map((c) => c.label)).toEqual([
      'Open',
      'Escalated',
      'Cleared',
    ]);
    expect(
      timelineOf({ ...base, status: 'CLOSED', ackBy: 'Officer' }).every((c) => c.state === 'done'),
    ).toBe(true);
  });

  it('accidents walk through the five chips, with "No answer – auto" when nobody acknowledged', () => {
    const notified = timelineOf({
      ...base,
      accident: { stage: 'NOTIFIED', suspectedMs: 1, notifiedMs: 2, vehicles: 4, rule: 'r' },
    });
    expect(notified.map((c) => c.label)).toEqual([
      'Suspected accident',
      'Officer notified',
      'Acknowledged',
      'Emergency services notified',
      'Cleared',
    ]);
    expect(notified.map((c) => c.state)).toEqual([
      'done',
      'current',
      'pending',
      'pending',
      'pending',
    ]);
    const auto = timelineOf({
      ...base,
      status: 'ESCALATED',
      accident: {
        stage: 'DISPATCHED',
        suspectedMs: 1,
        notifiedMs: 2,
        dispatchedMs: 3,
        dispatchBy: 'auto',
        vehicles: 4,
        rule: 'r',
      },
    });
    expect(auto[2]!.label).toBe('No answer – auto');
    expect(auto.map((c) => c.state)).toEqual(['done', 'done', 'done', 'current', 'pending']);
    expect(
      canAcknowledge({
        status: 'ACKED',
        accident: { stage: 'NOTIFIED', suspectedMs: 1, vehicles: 3, rule: 'r' },
      }),
    ).toBe(true);
    expect(canAcknowledge({ status: 'ACKED' })).toBe(false);
    expect(
      canAcknowledge({
        status: 'CLOSED',
        accident: { stage: 'NOTIFIED', suspectedMs: 1, vehicles: 3, rule: 'r' },
      }),
    ).toBe(false);
  });

  it('parses the incident list leniently and keeps the accident block', () => {
    const list = parseIncidentList({
      incidents: [
        {
          ...base,
          accident: { stage: 'SUSPECTED', suspectedMs: 1_800_000_001_500, vehicles: 3, rule: 'r' },
        },
        { ...base, incidentId: 'hz_000000002', accident: { stage: 'FUTURE' } },
        { nope: true },
      ],
    });
    expect(list).toHaveLength(2);
    expect(list[0]!.accident?.stage).toBe('SUSPECTED');
    expect(list[1]!.accident).toBeUndefined();
    expect(() => parseIncidentList({})).toThrow();
  });

  it('a plain incident update never erases a known accident block', () => {
    const st = useControlStore.getState();
    st.reset();
    st.applyIncident({
      ...base,
      accident: { stage: 'NOTIFIED', suspectedMs: 1, vehicles: 3, rule: 'r' },
    });
    st.applyIncident({ ...base, status: 'ACKED', updatedMs: 1_800_000_003_000 });
    expect(useControlStore.getState().incidents[base.incidentId]!.accident?.stage).toBe('NOTIFIED');
  });
});

describe('detect-to-screen sampling', () => {
  const h = (lastEventId: string, lastReportTDetectMs: number) =>
    ({ lastEventId, lastReportTDetectMs }) as Pick<
      HazardState,
      'lastEventId' | 'lastReportTDetectMs'
    >;
  const E1 = '00000000-0000-4000-8000-000000000001';
  const E2 = '00000000-0000-4000-8000-000000000002';
  it('samples only when a new report was fused, and only live', () => {
    expect(latencySample(undefined, h(E1, 10_000), true, 10_250)).toBe(250);
    // Republish (decay, sightings, refresh) 12 s later carries the same report: no sample.
    expect(latencySample(h(E1, 10_000), h(E1, 10_000), true, 22_000)).toBeNull();
    expect(latencySample(h(E1, 10_000), h(E2, 21_700), true, 22_000)).toBe(300);
    expect(latencySample(undefined, h(E1, 10_000), false, 10_250)).toBeNull();
    expect(latencySample(undefined, h(E1, 10_000), true, 9_000)).toBeNull();
    expect(latencySample(undefined, h(E1, 10_000), true, 60_000)).toBeNull();
    // First live sight of a hazard born long ago (page opened mid-incident): no sample.
    expect(latencySample(undefined, { ...h(E1, 20_000), firstSeenMs: 1_000 }, true, 20_400)).toBeNull();
    expect(latencySample(undefined, { ...h(E1, 20_000), firstSeenMs: 20_000 }, true, 20_400)).toBe(400);
  });
  it('uses the server clock offset', () => {
    setClockOffset(1500);
    expect(serverNow(1000)).toBe(2500);
    setClockOffset(0);
  });
});

describe('live dots', () => {
  const v = (over: Partial<RenderVehicle> = {}): RenderVehicle => ({
    sid: 'a',
    lat: 27.9,
    lon: 77.6,
    headingDeg: 0,
    speedMps: 15,
    prevSpeedMps: 15,
    accelMps2: 0,
    src: 'ghost',
    vclass: 'CAR',
    crashed: false,
    demo: true,
    corridor: 'yamuna-exp',
    cw: 'nb',
    chainageM: 18_000,
    ...over,
  });
  it('classifies moving, braking, stopped and warned', () => {
    const none = new Set<string>();
    expect(dotState(v(), none)).toBe('moving');
    expect(dotState(v({ accelMps2: -3 }), none)).toBe('braking');
    expect(dotState(v({ prevSpeedMps: 18, speedMps: 15 }), none)).toBe('braking');
    expect(dotState(v({ speedMps: 0.2 }), none)).toBe('stopped');
    expect(dotState(v({ crashed: true }), none)).toBe('stopped');
    expect(dotState(v(), new Set(['a']))).toBe('warned');
  });
  it('warns vehicles approaching a hazard within the reach, and its reporters', () => {
    const hz = [
      {
        hazardId: 'h',
        corridor: 'yamuna-exp',
        cw: 'nb',
        tailChainageM: 20_000,
        reporterSids: ['r1'],
      },
    ];
    const w = warnedSids(
      [
        v({ sid: 'near', chainageM: 18_500 }),
        v({ sid: 'far', chainageM: 15_000 }),
        v({ sid: 'past', chainageM: 20_500 }),
        v({ sid: 'other', cw: 'sb', chainageM: 19_000 }),
      ],
      hz,
    );
    expect([...w].sort()).toEqual(['near', 'r1']);
  });
  it('interpolates smoothly between telemetry samples and carries braking info', () => {
    const s = {
      sid: 'a',
      corridor: 'yamuna-exp',
      cw: 'nb',
      chainageM: 1,
      lat: 27.9,
      lon: 77.6,
      speedMps: 20,
      headingDeg: 0,
      src: 'ghost' as const,
      demo: true,
    };
    const t1 = ingestSample(undefined, s, 1000);
    const t2 = ingestSample(t1, { ...s, lat: 27.9002, speedMps: 16, accelMps2: -4 }, 2000);
    const mid = poseAt(t2, 2500);
    expect(mid.lat).toBeGreaterThan(27.9);
    expect(mid.lat).toBeLessThan(27.9002);
    const r = renderVehicleOf(t2, 2500);
    expect(r).toMatchObject({
      prevSpeedMps: 20,
      speedMps: 16,
      accelMps2: -4,
      corridor: 'yamuna-exp',
    });
  });
  it('frames the fleet: chainage range and a camera along the road', () => {
    expect(fleetRange([1, 2, 3])).toBeNull();
    const r = fleetRange(Array.from({ length: 100 }, (_, i) => 15_000 + i * 50))!;
    expect(r[0]).toBeLessThan(15_300);
    expect(r[1]).toBeGreaterThan(19_500);
    const cam = stretchView(
      (m) => ({ lat: 27 + m / 111_320, lon: 77.6, bearingDeg: 0 }),
      15_000,
      21_000,
      900,
    );
    expect(cam.bearing).toBeCloseTo(0, 3);
    expect(cam.zoom).toBeGreaterThan(10);
    expect(cam.zoom).toBeLessThan(15);
  });
});
