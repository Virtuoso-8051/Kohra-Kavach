import { describe, expect, it } from 'vitest';
import { pointInPolygon } from '@kk/core';
import { bufferRing, buildStrokes, onewayOf, rejectReason, zoneEdges } from './zone-lib.js';
import type { LonLatT, OverpassWay } from './zone-lib.js';

/** Grid helper: node id -> position (about 100 m per step). */
const STEP = 0.001;
const pos = new Map<number, LonLatT>();
const node = (id: number, x: number, y: number) => {
  pos.set(id, [85 + x * STEP, 25 + y * STEP]);
  return id;
};
const way = (id: number, nodes: number[], tags: Record<string, string> = { highway: 'residential' }): OverpassWay => ({
  type: 'way',
  id,
  nodes,
  geometry: nodes.map((n) => ({ lon: pos.get(n)![0], lat: pos.get(n)![1] })),
  tags,
});
const BIG: LonLatT[] = [[84, 24], [86, 24], [86, 26], [84, 26], [84, 24]];

describe('street selection', () => {
  it('keeps vehicle roads, drops paths, driveways and private service roads', () => {
    node(1, 0, 0);
    node(2, 1, 0);
    expect(rejectReason(way(1, [1, 2]))).toBeNull();
    expect(rejectReason(way(1, [1, 2], { highway: 'living_street' }))).toBeNull();
    expect(rejectReason(way(1, [1, 2], { highway: 'service', service: 'alley' }))).toBeNull();
    expect(rejectReason(way(1, [1, 2], { highway: 'residential', access: 'private' }))).toBeNull();
    const rejected: Array<Record<string, string>> = [
      { highway: 'footway' },
      { highway: 'path' },
      { highway: 'cycleway' },
      { highway: 'steps' },
      { highway: 'track' },
      { highway: 'service', service: 'driveway' },
      { highway: 'service', service: 'parking_aisle' },
      { highway: 'service', access: 'private' },
    ];
    for (const tags of rejected) expect(rejectReason(way(1, [1, 2], tags))).not.toBeNull();
    expect(onewayOf(way(1, [1, 2], { highway: 'residential', oneway: '-1' }))).toBe(-1);
    expect(onewayOf(way(1, [1, 2], { highway: 'residential', junction: 'roundabout' }))).toBe(1);
  });
});

describe('strokes', () => {
  it('a street crossed by side streets stays one street; the crossing street is another', () => {
    // Main street west-east (two OSM ways meeting at the crossing), crossing street south-north.
    node(10, 0, 0);
    node(11, 1, 0);
    node(12, 2, 0);
    node(13, 3, 0);
    node(14, 1, -1);
    node(15, 1, 1);
    node(16, 2, 1);
    const edges = zoneEdges(
      [way(100, [10, 11, 12]), way(101, [12, 13]), way(102, [14, 11, 15]), way(103, [12, 16])],
      BIG,
      new Set(),
    );
    const strokes = buildStrokes(edges);
    const lens = strokes.map((s) => s.coords.length).sort();
    // Main street 10-11-12-13 (4 nodes), crossing street 14-11-15 (3), stub 12-16 (2).
    expect(lens).toEqual([2, 3, 4]);
    const main = strokes.find((s) => s.coords.length === 4)!;
    expect(main.wayIds.sort()).toEqual([100, 101]);
  });

  it('a bend where only two pieces meet is one street; a T-junction branch is not glued at a right angle', () => {
    node(20, 10, 0);
    node(21, 11, 0);
    node(22, 11, 1); // 90° bend, only two pieces meet at 21
    const bend = buildStrokes(zoneEdges([way(200, [20, 21]), way(201, [21, 22])], BIG, new Set()));
    expect(bend).toHaveLength(1);
    node(23, 12, 0);
    // T: through street 20-21-23, branch 21-22 at 90°: the branch is its own street.
    const t = buildStrokes(zoneEdges([way(202, [20, 21]), way(203, [21, 23]), way(204, [21, 22])], BIG, new Set()));
    expect(t.map((s) => s.coords.length).sort()).toEqual([2, 3]);
  });

  it('one-way pieces never join two-way ones, and join only head to tail', () => {
    node(30, 20, 0);
    node(31, 21, 0);
    node(32, 22, 0);
    const mixed = buildStrokes(zoneEdges([way(300, [30, 31]), way(301, [31, 32], { highway: 'residential', oneway: 'yes' })], BIG, new Set()));
    expect(mixed).toHaveLength(2);
    expect(mixed.find((s) => s.oneway)?.coords[0]).toEqual(pos.get(31));
    const oneway = buildStrokes(
      zoneEdges(
        [way(302, [30, 31], { highway: 'residential', oneway: 'yes' }), way(303, [32, 31], { highway: 'residential', oneway: '-1' })],
        BIG,
        new Set(),
      ),
    );
    expect(oneway).toHaveLength(1);
    expect(oneway[0]!.coords).toEqual([pos.get(30), pos.get(31), pos.get(32)]);
  });

  it('clips ways to the zone and leaves out excluded (member highway) ways', () => {
    node(40, 30, 0);
    node(41, 31, 0);
    node(42, 32, 0);
    const ring: LonLatT[] = [[85 + 29.5 * STEP, 24.999], [85 + 31.5 * STEP, 24.999], [85 + 31.5 * STEP, 25.001], [85 + 29.5 * STEP, 25.001], [85 + 29.5 * STEP, 24.999]];
    const edges = zoneEdges([way(400, [40, 41, 42]), way(401, [40, 41])], ring, new Set([401]));
    expect(edges).toHaveLength(1);
    expect(edges[0]!.nodes).toEqual([40, 41]);
  });
});

describe('zone boundary', () => {
  it('the buffered ring contains the original ring and points within the margin outside it', () => {
    const ring: LonLatT[] = [[85, 25], [85.01, 25], [85.01, 25.02], [85, 25.02], [85, 25]];
    for (const r of [ring, [...ring].reverse()]) {
      const out = bufferRing(r, 50);
      for (const [x, y] of ring) expect(pointInPolygon(x, y, out)).toBe(true);
      expect(pointInPolygon(85.0053, 25.0204, out)).toBe(true); // ~44 m north of the north edge
      expect(pointInPolygon(85.0053, 25.0215, out)).toBe(false); // ~170 m north
    }
  });
});
