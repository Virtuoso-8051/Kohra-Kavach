import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  RoadGrid,
  loadCorridor,
  loadZoneManifest,
  pointInPolygon,
  projectToPolyline,
  streetCorridor,
  zoneMemberIds,
  zoneStreetCorridors,
} from '../src/geo/index.js';
import type { ZoneStreetFeature } from '../src/geo/index.js';
import type { Corridor } from '../src/protocol/index.js';

const SRC = { builtMs: 1_797_552_000_000, attribution: 'test' };
const feature = (corridor: string, coords: Array<[number, number]>, oneway = false): ZoneStreetFeature => ({
  type: 'Feature',
  properties: { corridor, kind: 'street', oneway, cls: 'residential', name: `Street ${corridor}`, lengthM: 0 },
  geometry: { type: 'LineString', coordinates: coords },
});

const zoneText = readFileSync(new URL('../../../data/zones/nodal-zone-1.json', import.meta.url), 'utf8');
const readCorridor = (id: string) =>
  loadCorridor(readFileSync(new URL(`../../../data/corridors/${id}.json`, import.meta.url), 'utf8'));

describe('zone street corridors', () => {
  it('a two-way street gets fwd along the line and rev the other way, with mirrored chainage', () => {
    const c = streetCorridor(feature('z9-s0001', [[85.1, 25.5], [85.101, 25.5], [85.101, 25.501]]), SRC);
    expect(loadCorridor(c).kind).toBe('TWO_WAY');
    const [fwd, rev] = c.carriageways;
    expect(fwd?.id).toBe('fwd');
    expect(rev?.id).toBe('rev');
    expect(fwd!.lengthM).toBeGreaterThan(200);
    expect(rev!.coords[0]).toEqual(fwd!.coords.at(-1));
    expect(rev!.cumM[0]).toBe(0);
    expect(rev!.cumM.at(-1)).toBe(fwd!.lengthM);
    expect(fwd!.towards).toBe('towards north-east');
  });

  it('a one-way street has only fwd, in drawing (travel) direction', () => {
    const c = loadCorridor(streetCorridor(feature('z9-s0002', [[85.1, 25.5], [85.1, 25.502]], true), SRC));
    expect(c.carriageways.map((w) => w.id)).toEqual(['fwd']);
    expect(c.carriageways[0]!.towards).toBe('one-way, towards north');
  });
});

describe('Nodal Zone 1 file', () => {
  const zone = loadZoneManifest(zoneText);
  const streets = zoneStreetCorridors(zone);

  it('is one small file with generic names, every street a valid corridor inside the boundary', () => {
    expect(zoneText.length).toBeLessThan(250_000);
    expect(zone.name).toBe('Nodal Zone 1');
    expect(zoneMemberIds(zone)).toEqual(['test-highway-a', 'test-highway-b']);
    expect(streets.length).toBeGreaterThan(200);
    expect(zone.corridorIds).toHaveLength(streets.length + 2);
    for (const c of streets) {
      expect(loadCorridor(c).id).toMatch(/^z1-s\d{4}$/);
      expect(c.name).toMatch(/^Zone 1 street \d{4}$/);
      const [lon, lat] = c.carriageways[0]!.coords[Math.floor(c.carriageways[0]!.coords.length / 2)]!;
      expect(pointInPolygon(lon, lat, zone.polygon)).toBe(true);
    }
    const [w, s, e, n] = zone.bbox;
    expect(zone.centre[0]).toBeGreaterThan(w);
    expect(zone.centre[0]).toBeLessThan(e);
    expect(zone.centre[1]).toBeGreaterThan(s);
    expect(zone.centre[1]).toBeLessThan(n);
  });

  it('both boundary highways lie inside the zone from their meeting point up', () => {
    for (const id of ['test-highway-a', 'test-highway-b']) {
      for (const cw of readCorridor(id).carriageways) {
        const inZoneLat = cw.coords.filter(([, lat]) => lat >= zone.bbox[1] + 0.0005);
        expect(inZoneLat.length).toBeGreaterThan(3);
        for (const [lon, lat] of inZoneLat) expect(pointInPolygon(lon, lat, zone.polygon)).toBe(true);
      }
    }
  });

  it('rejects a file whose streets are not listed in corridorIds', () => {
    const raw = JSON.parse(zoneText) as { corridorIds: string[] };
    raw.corridorIds = raw.corridorIds.filter((id) => id !== 'z1-s0001');
    expect(() => loadZoneManifest(raw)).toThrow(/z1-s0001/);
  });
});

describe('RoadGrid', () => {
  const zone = loadZoneManifest(zoneText);
  const all: Corridor[] = [...zoneStreetCorridors(zone), readCorridor('test-highway-a'), readCorridor('test-highway-b'), readCorridor('yamuna-exp')];
  const grid = new RoadGrid(all);
  const [w, s, e, n] = zone.bbox;

  it('finds exactly the carriageways a brute-force projection finds within the radius', () => {
    fc.assert(
      fc.property(fc.double({ min: w, max: e, noNaN: true }), fc.double({ min: s, max: n, noNaN: true }), fc.integer({ min: 10, max: 120 }), (lon, lat, r) => {
        const fast = grid.near(lat, lon, r);
        const brute: Array<{ id: string; cw: string; d: number }> = [];
        for (const c of all) {
          for (const cw of c.carriageways) {
            const d = projectToPolyline(cw, lat, lon).distanceM;
            if (d <= r) brute.push({ id: c.id, cw: cw.id, d });
          }
        }
        // Planar vs. local-frame projection differ by millimetres: ignore hits right at the radius.
        const solid = brute.filter((b) => b.d < r - 0.05);
        for (const b of solid) {
          const hit = fast.find((f) => f.corridor.id === b.id && f.cw === b.cw);
          expect(hit, `${b.id}/${b.cw}`).toBeDefined();
          expect(Math.abs(hit!.distanceM - b.d)).toBeLessThan(0.5);
        }
        expect(fast.length).toBeLessThanOrEqual(brute.length + 2);
      }),
      { numRuns: 200 },
    );
  });

  it('best() follows the course at a crossing', () => {
    const a = streetCorridor(feature('z9-s0003', [[85.1, 25.5], [85.102, 25.5]]), SRC); // west-east
    const b = streetCorridor(feature('z9-s0004', [[85.101, 25.499], [85.101, 25.501]]), SRC); // south-north
    const g = new RoadGrid([a, b]);
    const at = { lat: 25.5, lon: 85.101 };
    expect(g.best(at.lat, at.lon, 30, 90)?.corridor.id).toBe('z9-s0003');
    expect(g.best(at.lat, at.lon, 30, 270)?.corridor.id).toBe('z9-s0003');
    expect(g.best(at.lat, at.lon, 30, 0)?.corridor.id).toBe('z9-s0004');
    expect(g.best(at.lat, at.lon, 30, 180)?.cw).toBe('rev');
    expect(g.best(25.6, 85.2, 30)).toBeNull();
  });

  it('answers a nearest-street query over the whole zone in well under a millisecond', () => {
    const N = 5000;
    const t0 = performance.now();
    let found = 0;
    for (let i = 0; i < N; i++) {
      const lon = w + ((i * 7919) % 1000) / 1000 * (e - w);
      const lat = s + ((i * 104729) % 1000) / 1000 * (n - s);
      if (grid.best(lat, lon, 45, (i * 37) % 360)) found++;
    }
    const perQueryMs = (performance.now() - t0) / N;
    expect(found).toBeGreaterThan(N * 0.05);
    expect(perQueryMs).toBeLessThan(0.5);
  });
});
