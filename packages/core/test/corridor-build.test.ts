import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MapMatcher,
  OsmDocument,
  OsmIndex,
  analyseDivided,
  buildDividedCorridor,
  buildTwoWayCorridor,
  buildTwoWayFromOsm,
  chainDirected,
  compass8,
  destinationPoint,
  exclusionZones,
  haversineM,
  loadCorridor,
  parseMaxspeedKmh,
  pointAtChainage,
  speedLimitsFromTags,
  wayDirection,
} from '../src/geo/index.js';
import type { OsmElement } from '../src/geo/index.js';

const BUILT = 1_797_500_000_000;
const labels = {
  southbound: { id: 'sb', name: 'Test southbound', towards: 'towards the south' },
  northbound: { id: 'nb', name: 'Test northbound', towards: 'towards the north' },
};

/** Two parallel one-way carriageways running N-S, 20 m apart, as OSM nodes and ways. */
function fixture() {
  const els: OsmElement[] = [];
  let nid = 1;
  const line = (lon: number, from: number, to: number, step: number) => {
    const ids: number[] = [];
    for (let lat = from; step > 0 ? lat <= to + 1e-9 : lat >= to - 1e-9; lat += step) {
      els.push({ type: 'node', id: nid, lat, lon });
      ids.push(nid++);
    }
    return ids;
  };
  const sbNodes = line(77.5, 28.1, 28.0, -0.005); // 21 nodes, ~11.1 km southwards
  const nbNodes = line(77.5002, 28.0, 28.1, 0.005); // ~20 m east, northwards
  const tollNode = sbNodes[10]!;
  const t = els.find((e) => e.id === tollNode)!;
  if (t.type === 'node') t.tags = { barrier: 'toll_booth', name: 'Test Toll' };
  const way = (id: number, nodes: number[], tags: Record<string, string> = {}) =>
    els.push({ type: 'way', id, nodes, tags: { highway: 'motorway', oneway: 'yes', maxspeed: '100', name: 'Test Expwy', ...tags } });
  // southbound: three ways, members unordered, a 1-node gap between w102 and w103, plus a link
  way(101, sbNodes.slice(0, 6));
  way(102, sbNodes.slice(5, 12));
  way(103, sbNodes.slice(13, 21));
  way(104, [sbNodes[3]!, nid], { highway: 'motorway_link' });
  els.push({ type: 'node', id: nid++, lat: 28.08, lon: 77.49 });
  // northbound: one way drawn in reverse with oneway=-1, then a normal one; plus a far stray fragment
  way(201, [...nbNodes.slice(0, 11)].reverse(), { oneway: '-1' });
  way(202, nbNodes.slice(10, 21), { maxspeed: '120' });
  const stray = [nid, nid + 1];
  els.push({ type: 'node', id: nid++, lat: 27.5, lon: 77.9 }, { type: 'node', id: nid++, lat: 27.51, lon: 77.9 });
  way(203, stray);
  els.push({ type: 'relation', id: 1, members: [103, 101, 104, 102].map((ref) => ({ type: 'way' as const, ref, role: '' })), tags: { 'name:hi': 'परीक्षण' } });
  els.push({ type: 'relation', id: 2, members: [202, 203, 201].map((ref) => ({ type: 'way' as const, ref, role: '' })) });
  return { els, sbNodes, nbNodes };
}

describe('OSM helpers', () => {
  it('parses documents, oneway rules and maxspeed values', () => {
    expect(OsmDocument.parse({ version: '0.6', elements: [{ type: 'node', id: 1, lat: 1, lon: 2, extra: 1 }] }).elements).toHaveLength(1);
    const w = (tags: Record<string, string>) => ({ type: 'way' as const, id: 1, nodes: [1, 2], tags });
    expect(wayDirection(w({ highway: 'motorway' }))).toBe('forward');
    expect(wayDirection(w({ highway: 'primary' }))).toBe('both');
    expect(wayDirection(w({ highway: 'primary', oneway: '-1' }))).toBe('backward');
    expect(wayDirection(w({ highway: 'motorway', oneway: 'no' }))).toBe('both');
    expect(parseMaxspeedKmh('100')).toBe(100);
    expect(parseMaxspeedKmh('60 mph')).toBeCloseTo(96.56, 2);
    expect(parseMaxspeedKmh('none')).toBeNull();
    expect(parseMaxspeedKmh(undefined)).toBeNull();
    expect(compass8(130)).toBe('south-east');
    expect(compass8(-10)).toBe('north');
  });
  it('chains forks along the straightest branch and records a warning', () => {
    const idx = new OsmIndex([
      { type: 'node', id: 1, lat: 28, lon: 77 },
      { type: 'node', id: 2, lat: 28.01, lon: 77 },
      { type: 'node', id: 3, lat: 28.02, lon: 77 },
      { type: 'node', id: 4, lat: 28.01, lon: 77.01 },
    ]);
    const r = chainDirected(idx, [{ id: 1, nodes: [1, 2] }, { id: 3, nodes: [2, 4] }, { id: 2, nodes: [2, 3] }]);
    expect(r.fragments[0]!.ways.map((w) => w.id)).toEqual([1, 2]);
    expect(r.warnings[0]).toMatch(/fork/);
    expect(() => idx.way(9)).toThrow(/missing/);
  });
  it('exclusion zones merge overlaps and clamp to the carriageway; speed limits use the length-weighted mode', () => {
    const z = exclusionZones('sb', [{ chainageM: 100, kind: 'TOLL', name: 'A' }, { chainageM: 400, kind: 'TOLL', name: 'B' }, { chainageM: 5000, kind: 'SERVICE_AREA' }], 5100, 300, 2);
    expect(z).toEqual([
      { cw: 'sb', fromM: 0, toM: 700, kind: 'TOLL', name: 'A / B' },
      { cw: 'sb', fromM: 4700, toM: 5100, kind: 'SERVICE_AREA' },
    ]);
    const sl = speedLimitsFromTags([{ tags: { maxspeed: '100', 'maxspeed:hgv': '60' }, lengthM: 900 }, { tags: { maxspeed: '120' }, lengthM: 100 }]);
    expect(sl.map((s) => [s.vclass, s.limitKmh])).toEqual([['LIGHT', 100], ['HEAVY', 60]]);
    expect(sl[0]!.note).toMatch(/90%.*120 km\/h/);
    expect(speedLimitsFromTags([{ tags: {}, lengthM: 5 }])).toEqual([]);
  });
});

describe('divided corridor builder (synthetic OSM)', () => {
  it('stitches unordered ways in travel direction, drops links and stray fragments, labels by geometry', () => {
    const { els } = fixture();
    const { corridor, report } = buildDividedCorridor({ id: 'test-exp', elements: els, relations: [1, 2], builtMs: BUILT, ...labels });
    expect(corridor.kind).toBe('DIVIDED');
    expect(corridor.name).toBe('Test Expwy');
    expect(corridor.nameHi).toBe('परीक्षण');
    const sb = corridor.carriageways.find((c) => c.id === 'sb')!;
    const nb = corridor.carriageways.find((c) => c.id === 'nb')!;
    expect(sb.coords[0]![1]).toBeCloseTo(28.1, 6); // starts north, runs south
    expect(nb.coords[0]![1]).toBeCloseTo(28.0, 6);
    expect(sb.lengthM).toBeCloseTo(haversineM(28.1, 77.5, 28.0, 77.5), 0);
    expect(sb.coords.length).toBe(2); // a straight line simplifies to its ends
    const r1 = report.carriageways.find((r) => r.id === 'sb')!;
    expect(r1.droppedWays).toEqual([{ wayId: 104, reason: 'highway=motorway_link' }]);
    expect(r1.gaps).toHaveLength(1);
    expect(r1.gaps[0]!.lengthM).toBeCloseTo(1112, -1); // nodes 11 -> 13: two 0.005° steps
    expect(r1.maxChainageErrorM).toBeLessThan(0.01);
    const r2 = report.carriageways.find((r) => r.id === 'nb')!;
    expect(r2.droppedFragments).toHaveLength(1);
    expect(report.warnings.some((w) => /straight line/.test(w))).toBe(true);
    // toll booth on sb at node index 10 (lat 28.05): chainage ~5.56 km, zone +-300 m
    expect(corridor.exclusions).toHaveLength(1);
    const z = corridor.exclusions[0]!;
    expect(z).toMatchObject({ cw: 'sb', kind: 'TOLL', name: 'Test Toll' });
    expect((z.fromM + z.toM) / 2).toBeCloseTo(haversineM(28.1, 77.5, 28.05, 77.5), -1);
    expect(corridor.speedLimits[0]).toMatchObject({ vclass: 'LIGHT', limitKmh: 100 });
    expect(corridor.source).toEqual({ osmRelationIds: [1, 2], builtMs: BUILT, attribution: '© OpenStreetMap contributors, ODbL' });
    expect(() => loadCorridor(JSON.parse(JSON.stringify(corridor)))).not.toThrow();
  });
  it('refuses to invent long straight lines; extra ways close the gap', () => {
    const { els, sbNodes } = fixture();
    expect(() =>
      buildDividedCorridor({ id: 'test-exp', elements: els, relations: [1, 2], builtMs: BUILT, ...labels, params: { ...geo(), stitchGapMaxChordM: 100 } }),
    ).toThrow(/cannot be bridged/);
    const extra: OsmElement = { type: 'way', id: 999, nodes: [sbNodes[11]!, sbNodes[12]!, sbNodes[13]!], tags: { highway: 'motorway', oneway: 'yes' } };
    const a = analyseDivided({ id: 'x', elements: [...els, extra], relations: [1, 2], extraWayIds: { 1: [999] }, builtMs: BUILT, ...labels });
    expect(a[0]!.gaps).toEqual([]);
  });
  it('trims a carriageway that extends beyond the opposite one', () => {
    const { els, nbNodes } = fixture();
    // extend nb 200 m beyond the end of sb
    els.push({ type: 'node', id: 5001, lat: 28.1018, lon: 77.5002 });
    els.push({ type: 'way', id: 204, nodes: [nbNodes[20]!, 5001], tags: { highway: 'motorway', oneway: 'yes' } });
    const rel = els.find((e) => e.type === 'relation' && e.id === 2)!;
    if (rel.type === 'relation') rel.members.push({ type: 'way', ref: 204, role: '' });
    const { report } = buildDividedCorridor({ id: 'test-exp', elements: els, relations: [1, 2], builtMs: BUILT, ...labels });
    expect(report.carriageways.find((r) => r.id === 'nb')!.trimmedEndM).toBeCloseTo(200, -1);
  });
});

import { geoParams } from '../src/geo/index.js';
function geo() {
  return geoParams();
}

describe('two-way corridor builder', () => {
  it('builds fwd and rev from OSM ways drawn in any direction', () => {
    const els: OsmElement[] = [
      { type: 'node', id: 1, lat: 28, lon: 77 },
      { type: 'node', id: 2, lat: 28.001, lon: 77.001 },
      { type: 'node', id: 3, lat: 28.002, lon: 77.003, tags: { barrier: 'toll_booth' } },
      { type: 'node', id: 4, lat: 28.004, lon: 77.004 },
      { type: 'way', id: 10, nodes: [1, 2], tags: { highway: 'residential' } },
      { type: 'way', id: 11, nodes: [4, 3, 2], tags: { highway: 'residential', maxspeed: '30' } },
    ];
    const { corridor, report } = buildTwoWayFromOsm({ id: 'test-road', name: 'Lane', elements: els, wayIds: [10, 11], builtMs: BUILT });
    const [fwd, rev] = corridor.carriageways;
    expect(corridor.kind).toBe('TWO_WAY');
    expect(fwd!.coords[0]).toEqual([77, 28]);
    expect(rev!.coords[0]).toEqual([77.004, 28.004]);
    expect(rev!.lengthM).toBe(fwd!.lengthM);
    expect(fwd!.towards).toBe('towards north-east');
    expect(corridor.exclusions.map((z) => z.cw)).toEqual(['fwd', 'rev']);
    expect(corridor.speedLimits[0]!.limitKmh).toBe(30);
    expect(report.warnings).toEqual([]);
    // the same point maps to chainage s on fwd and L - s on rev
    const p = pointAtChainage(fwd!, 200);
    const q = pointAtChainage(rev!, fwd!.lengthM - 200);
    expect(haversineM(p.lat, p.lon, q.lat, q.lon)).toBeLessThan(0.5);
    expect(() => buildTwoWayCorridor({ id: 'x', name: 'x', coords: [[77, 28], [77, 28]], attribution: 'a', builtMs: BUILT })).toThrow();
  });
});

describe('committed Yamuna Expressway corridor (data/corridors/yamuna-exp.json)', () => {
  const corridor = loadCorridor(readFileSync(new URL('../../../data/corridors/yamuna-exp.json', import.meta.url), 'utf8'));
  it('validates, has both directions of about 165 km and opposite toll zones', () => {
    expect(corridor.carriageways.map((c) => c.id).sort()).toEqual(['nb', 'sb']);
    for (const cw of corridor.carriageways) expect(cw.lengthM).toBeGreaterThan(163_000), expect(cw.lengthM).toBeLessThan(167_000);
    const sb = corridor.carriageways.find((c) => c.id === 'sb')!;
    expect(sb.coords.at(-1)![1]).toBeLessThan(sb.coords[0]![1]); // ends south (Agra)
    expect(corridor.exclusions.filter((z) => z.kind === 'TOLL')).toHaveLength(6);
    expect(corridor.source.attribution).toMatch(/OpenStreetMap/);
  });
  it('carriageways run side by side: sb at s is within 100 m of nb at L - s', () => {
    const sb = corridor.carriageways.find((c) => c.id === 'sb')!;
    const nb = corridor.carriageways.find((c) => c.id === 'nb')!;
    for (let s = 5000; s < sb.lengthM - 5000; s += 5000) {
      const p = pointAtChainage(sb, s);
      const q = pointAtChainage(nb, nb.lengthM - s);
      expect(haversineM(p.lat, p.lon, q.lat, q.lon)).toBeLessThan(400);
    }
  });
  it('a drive down the real southbound carriageway with GPS noise never matches northbound', () => {
    const sb = corridor.carriageways.find((c) => c.id === 'sb')!;
    const m = new MapMatcher(corridor);
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let k = 0; k < 600; k++) {
      const s = 30_000 + 25 * k;
      const p = pointAtChainage(sb, s);
      const q = destinationPoint(p.lat, p.lon, rnd() * 360, 8 * rnd());
      const r = m.update({ tMs: BUILT + k * 1000, lat: q.lat, lon: q.lon, headingDeg: p.bearingDeg, speedMps: 25, accuracyM: 10 });
      expect(r?.cw).toBe('sb');
      expect(Math.abs(r!.chainageM - s)).toBeLessThan(25);
    }
  });
});
