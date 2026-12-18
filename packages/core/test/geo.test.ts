import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { Corridor } from '../src/protocol/index.js';
import {
  GEO_PARAMS,
  LocalFrame,
  MapMatcher,
  angleDiffDeg,
  buildCumulative,
  destinationPoint,
  douglasPeucker,
  exclusionAt,
  geoParams,
  haversineM,
  inExclusion,
  initialBearingDeg,
  lastBand,
  lineFromGeoJson,
  loadCorridor,
  normalizeDeg,
  pointAtChainage,
  projectToPolyline,
  projectionsWithin,
  slicePolyline,
} from '../src/geo/index.js';
import type { LonLatTuple } from '../src/geo/index.js';

const R = GEO_PARAMS.earthRadiusM.value;
const DEG_M = (R * Math.PI) / 180; // 111 195.08 m per degree of arc

describe('sphere (golden)', () => {
  it('haversine: 1° along a meridian and the equator is R·π/180 = 111 195.08 m', () => {
    expect(haversineM(0, 0, 1, 0)).toBeCloseTo(DEG_M, 3);
    expect(haversineM(0, 10, 0, 11)).toBeCloseTo(DEG_M, 3);
    expect(DEG_M).toBeCloseTo(111_195.08, 1);
    expect(haversineM(28, 77, 28, 77)).toBe(0);
  });
  it('initial bearing: due north 0°, due east at the equator 90°, (0,0)->(1,1) = atan(cos 1°) = 44.9956°', () => {
    expect(initialBearingDeg(0, 0, 1, 0)).toBeCloseTo(0, 9);
    expect(initialBearingDeg(0, 0, 0, 1)).toBeCloseTo(90, 9);
    expect(initialBearingDeg(0, 0, 1, 1)).toBeCloseTo(44.99563, 4);
    expect(initialBearingDeg(1, 0, 0, 0)).toBeCloseTo(180, 9);
  });
  it('angles normalise and differ correctly', () => {
    expect(normalizeDeg(-90)).toBe(270);
    expect(normalizeDeg(720)).toBe(0);
    expect(angleDiffDeg(350, 10)).toBe(20);
    expect(angleDiffDeg(0, 180)).toBe(180);
  });
  it('destination point round-trips distance and bearing (property)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -60, max: 60, noNaN: true }),
        fc.double({ min: -179, max: 179, noNaN: true }),
        fc.double({ min: 0, max: 359.9, noNaN: true }),
        fc.double({ min: 1, max: 50_000, noNaN: true }),
        (lat, lon, brg, d) => {
          const p = destinationPoint(lat, lon, brg, d);
          expect(haversineM(lat, lon, p.lat, p.lon)).toBeCloseTo(d, 3);
          expect(angleDiffDeg(initialBearingDeg(lat, lon, p.lat, p.lon), brg)).toBeLessThan(1e-6);
        },
      ),
    );
  });
  it('local frame: fromLocal inverts toLocal and distances match haversine within 1 mm over 5 km (property)', () => {
    fc.assert(
      fc.property(fc.double({ min: -60, max: 60, noNaN: true }), fc.double({ min: 0, max: 359, noNaN: true }), fc.double({ min: 0, max: 5000, noNaN: true }), (lat, brg, d) => {
        const f = new LocalFrame(lat, 77);
        const p = destinationPoint(lat, 77, brg, d);
        const xy = f.toLocal(p.lat, p.lon);
        const back = f.fromLocal(xy.x, xy.y);
        expect(back.lat).toBeCloseTo(p.lat, 10);
        expect(back.lon).toBeCloseTo(p.lon, 10);
        expect(Math.abs(Math.hypot(xy.x, xy.y) - d)).toBeLessThan(1e-3 + d * 1e-6);
      }),
    );
  });
});

/** An L-shaped line: 1 km north then 1 km east from (28, 77). */
function lShape(): { coords: LonLatTuple[]; cumM: number[] } {
  const a = { lat: 28, lon: 77 };
  const b = destinationPoint(a.lat, a.lon, 0, 1000);
  const c = destinationPoint(b.lat, b.lon, 90, 1000);
  const coords: LonLatTuple[] = [
    [a.lon, a.lat],
    [b.lon, b.lat],
    [c.lon, c.lat],
  ];
  return { coords, cumM: buildCumulative(coords) };
}

describe('polyline linear referencing', () => {
  const line = lShape();
  it('cumulative chainage starts at 0 and sums the segments', () => {
    expect(line.cumM[0]).toBe(0);
    expect(line.cumM[1]).toBeCloseTo(1000, 6);
    expect(line.cumM[2]).toBeCloseTo(2000, 3);
  });
  it('projection gives chainage, signed lateral offset (+ right) and segment bearing (golden)', () => {
    const p0 = destinationPoint(28, 77, 0, 400);
    const right = destinationPoint(p0.lat, p0.lon, 90, 12); // east of a northbound line = right
    const pr = projectToPolyline(line, right.lat, right.lon);
    expect(pr.segIndex).toBe(0);
    expect(pr.chainageM).toBeCloseTo(400, 1);
    expect(pr.lateralOffsetM).toBeCloseTo(12, 2);
    expect(pr.distanceM).toBeCloseTo(12, 2);
    expect(pr.segBearingDeg).toBeCloseTo(0, 6);
    const left = destinationPoint(p0.lat, p0.lon, 270, 7);
    expect(projectToPolyline(line, left.lat, left.lon).lateralOffsetM).toBeCloseTo(-7, 2);
    // beyond the end: clamps to the last vertex
    const far = projectToPolyline(line, line.coords[2]![1], line.coords[2]![0] + 0.01);
    expect(far.t).toBe(1);
    expect(far.chainageM).toBeCloseTo(2000, 3);
  });
  it('pointAtChainage inverts projection along the line (property) and clamps at the ends', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 2000, noNaN: true }), fc.double({ min: -20, max: 20, noNaN: true }), (m, off) => {
        const p = pointAtChainage(line, m);
        const q = destinationPoint(p.lat, p.lon, p.bearingDeg + 90, off);
        const pr = projectToPolyline(line, q.lat, q.lon);
        if (Math.abs(m - 1000) > 25) {
          expect(pr.chainageM).toBeCloseTo(m, 1);
          expect(pr.lateralOffsetM).toBeCloseTo(off, 1);
        }
      }),
    );
    expect(pointAtChainage(line, -5)).toMatchObject({ lat: 28, lon: 77 });
    expect(pointAtChainage(line, 1e9).lat).toBeCloseTo(line.coords[2]![1], 12);
    expect(pointAtChainage(line, 1500).bearingDeg).toBeCloseTo(90, 1);
    expect(() => pointAtChainage(line, Number.NaN)).toThrow(RangeError);
  });
  it('projectionsWithin returns only nearby segments, nearest first', () => {
    const corner = line.coords[1]!;
    const ps = projectionsWithin(line, corner[1] - 0.0001, corner[0] + 0.0001, 35);
    expect(ps.length).toBe(2);
    expect(ps[0]!.distanceM).toBeLessThanOrEqual(ps[1]!.distanceM);
    expect(projectionsWithin(line, 29, 78, 35)).toEqual([]);
  });
  it('slicePolyline re-bases chainage and interpolates its ends', () => {
    const s = slicePolyline(line, 500, 1500);
    expect(s.cumM[0]).toBe(0);
    expect(s.cumM.at(-1)).toBeCloseTo(1000, 6);
    expect(s.sourceIndex).toEqual([-1, 1, -1]);
    expect(() => slicePolyline(line, 800, 800)).toThrow();
  });
});

describe('Douglas-Peucker', () => {
  it('drops collinear points, keeps corners, and every dropped point stays within tolerance (property)', () => {
    const line = lShape();
    const pts: LonLatTuple[] = [];
    for (let m = 0; m <= 2000; m += 50) {
      const p = pointAtChainage(line, m);
      pts.push([p.lon, p.lat]);
    }
    const kept = douglasPeucker(pts, 3);
    expect(kept).toEqual([0, 20, 40]);
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.double({ min: -30, max: 30, noNaN: true }), fc.double({ min: 5, max: 80, noNaN: true })), { minLength: 3, maxLength: 60 }), (steps) => {
        let lat = 28;
        let lon = 77;
        let brg = 45;
        const c: LonLatTuple[] = [[lon, lat]];
        for (const [turn, d] of steps) {
          brg += turn;
          const p = destinationPoint(lat, lon, brg, d);
          lat = p.lat;
          lon = p.lon;
          c.push([lon, lat]);
        }
        const k = douglasPeucker(c, 3);
        expect(k[0]).toBe(0);
        expect(k.at(-1)).toBe(c.length - 1);
        const simp = { coords: k.map((i) => c[i]!), cumM: buildCumulative(k.map((i) => c[i]!)) };
        for (const p of c) expect(projectToPolyline(simp, p[1], p[0]).distanceM).toBeLessThanOrEqual(3 + 1e-6);
      }),
    );
    expect(() => douglasPeucker(pts, -1)).toThrow(RangeError);
  });
});

// ---- divided test corridor: 'sb' along 150° for 10 km, 'nb' 25 m to its right, reversed ----
function divided(): Corridor {
  const sb: LonLatTuple[] = [];
  for (let m = 0; m <= 10_000; m += 250) {
    const p = destinationPoint(28.3, 77.55, 150, m);
    sb.push([p.lon, p.lat]);
  }
  const nb = sb.map(([lon, lat]) => {
    const p = destinationPoint(lat, lon, 240, 25);
    return [p.lon, p.lat] as LonLatTuple;
  }).reverse();
  const cw = (id: string, coords: LonLatTuple[]) => {
    const cumM = buildCumulative(coords);
    return { id, name: id, towards: id, lengthM: cumM.at(-1)!, coords: coords.map((c) => [c[0], c[1]] as [number, number]), cumM };
  };
  const all = [...sb, ...nb];
  return loadCorridor({
    v: 1, id: 'test-exp', name: 'Test', kind: 'DIVIDED', bandLengthM: 2000,
    carriageways: [cw('sb', sb), cw('nb', nb)],
    exclusions: [{ cw: 'sb', fromM: 4000, toM: 4600, kind: 'TOLL', name: 'Toll' }],
    speedLimits: [],
    bbox: [Math.min(...all.map((c) => c[0])) - 1e-5, Math.min(...all.map((c) => c[1])) - 1e-5, Math.max(...all.map((c) => c[0])) + 1e-5, Math.max(...all.map((c) => c[1])) + 1e-5],
    source: { osmRelationIds: [], builtMs: 1_797_500_000_000, attribution: 'synthetic' },
  });
}

describe('corridor helpers', () => {
  const c = divided();
  it('exclusions, last band and validation', () => {
    expect(inExclusion(c, 'sb', 4300)).toBe(true);
    expect(inExclusion(c, 'sb', 4600)).toBe(true);
    expect(inExclusion(c, 'sb', 4601)).toBe(false);
    expect(inExclusion(c, 'nb', 4300)).toBe(false);
    expect(exclusionAt(c, 'sb', 4100)?.name).toBe('Toll');
    expect(lastBand({ lengthM: 165_222 })).toBe(82);
    expect(lastBand({ lengthM: 4000 })).toBe(2);
    expect(() => loadCorridor({ ...c, exclusions: [{ cw: 'xx', fromM: 0, toM: 1, kind: 'TOLL' }] })).toThrow(/unknown carriageway/);
    expect(() => loadCorridor({ ...c, carriageways: [c.carriageways[0]!, c.carriageways[0]!] })).toThrow(/duplicate/);
    const bad = { ...c.carriageways[0]!, lengthM: 5 };
    expect(() => loadCorridor({ ...c, carriageways: [bad] })).toThrow(/differs/);
    expect(() => loadCorridor(JSON.stringify({ ...c, bbox: [78, 28, 77, 29] }))).toThrow();
  });
  it('lineFromGeoJson accepts LineString, Feature and single-line FeatureCollection', () => {
    const ls = { type: 'LineString', coordinates: [[77, 28], [77.01, 28.01, 200]] };
    expect(lineFromGeoJson(ls)).toEqual([[77, 28], [77.01, 28.01]]);
    expect(lineFromGeoJson({ type: 'Feature', geometry: ls })).toHaveLength(2);
    expect(lineFromGeoJson({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: ls }] })).toHaveLength(2);
    expect(lineFromGeoJson({ type: 'MultiLineString', coordinates: [[[77, 28], [77.01, 28]], [[77.01, 28], [77.02, 28]]] })).toHaveLength(4);
    expect(() => lineFromGeoJson({ type: 'FeatureCollection', features: [] })).toThrow();
    expect(() => lineFromGeoJson({ type: 'Point', coordinates: [77, 28] })).toThrow();
  });
});

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Drive along a carriageway with GPS noise; returns the matcher outputs. */
function drive(c: Corridor, cwId: string, opts: { seed: number; noiseM: number; heading: boolean; lateralM?: number; speed?: number; n?: number; start?: number }) {
  const rng = mulberry32(opts.seed);
  const cw = c.carriageways.find((x) => x.id === cwId)!;
  const m = new MapMatcher(c);
  const out = [];
  const v = opts.speed ?? 22;
  for (let k = 0; k < (opts.n ?? 60); k++) {
    const s = (opts.start ?? 500) + v * k;
    const p = pointAtChainage(cw, s);
    const off = destinationPoint(p.lat, p.lon, p.bearingDeg + 90, opts.lateralM ?? 0);
    const q = destinationPoint(off.lat, off.lon, rng() * 360, opts.noiseM * Math.sqrt(-2 * Math.log(Math.max(rng(), 1e-12))));
    out.push({ s, r: m.update({ tMs: 1_797_500_000_000 + k * 1000, lat: q.lat, lon: q.lon, speedMps: v, headingDeg: opts.heading ? (p.bearingDeg + (rng() - 0.5) * 20 + 360) % 360 : null, accuracyM: 8 }), m });
  }
  return out;
}

describe('MapMatcher', () => {
  const c = divided();
  it('matches the correct carriageway and chainage with high confidence', () => {
    const res = drive(c, 'sb', { seed: 1, noiseM: 4, heading: true });
    for (const { s, r } of res) {
      expect(r?.cw).toBe('sb');
      expect(Math.abs(r!.chainageM - s)).toBeLessThan(15);
    }
    expect(res.at(-1)!.r!.matchConf).toBeGreaterThan(0.8);
    expect(res.at(-1)!.m.smoothed()?.cw).toBe('sb');
  });
  it('PROPERTY: a vehicle whose heading opposes a carriageway is never matched to it, even when its fixes sit nearer that carriageway', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1e6 }), fc.constantFrom('sb', 'nb'), fc.double({ min: 0, max: 30, noNaN: true }), fc.double({ min: 1, max: 12, noNaN: true }), (seed, cwId, lateral, noise) => {
        // lateral > 0 pushes the fixes towards (and past) the opposite carriageway, 25 m to the right
        for (const { r } of drive(c, cwId, { seed, noiseM: noise, heading: true, lateralM: lateral, n: 30 })) {
          if (r) expect(r.cw).toBe(cwId);
        }
      }),
      { numRuns: 60 },
    );
  });
  it('without heading, the route term still locks onto the travel direction within a few fixes', () => {
    const res = drive(c, 'nb', { seed: 7, noiseM: 4, heading: false });
    for (const { r } of res.slice(3)) expect(r?.cw).toBe('nb');
  });
  it('a crossing road or a far-away fix is off-corridor (null); invalid and out-of-order fixes are ignored', () => {
    const m = new MapMatcher(c);
    const p = pointAtChainage(c.carriageways[0]!, 3000);
    expect(m.update({ tMs: 1000, lat: p.lat, lon: p.lon, headingDeg: (p.bearingDeg + 90) % 360, speedMps: 15 })).toBeNull();
    expect(m.update({ tMs: 2000, lat: p.lat + 0.01, lon: p.lon })).toBeNull();
    expect(m.update({ tMs: 3000, lat: Number.NaN, lon: p.lon })).toBeNull();
    expect(m.update({ tMs: 4000, lat: p.lat, lon: p.lon, headingDeg: p.bearingDeg, speedMps: 15 })?.cw).toBe('sb');
    expect(m.update({ tMs: 3500, lat: p.lat, lon: p.lon })).toBeNull();
    m.reset();
    expect(m.smoothed()).toBeNull();
  });
  it('REGRESSION (field walk 18 Dec): a phone that stops on the median side never flips to the opposite carriageway', () => {
    // Walk nb with a reliable heading, then stand still for 60 s with the fixes sitting next to sb
    // (pedestrian on the far shoulder) with random standstill headings at 0.1-0.35 m/s, as recorded.
    const rng = mulberry32(3);
    const nb = c.carriageways.find((x) => x.id === 'nb')!;
    const m = new MapMatcher(c);
    let t = 1_797_500_000_000;
    for (let k = 0; k < 20; k++) {
      const p = pointAtChainage(nb, 3000 + k * 1.2);
      const q = destinationPoint(p.lat, p.lon, p.bearingDeg + 90, 18);
      const r = m.update({ tMs: (t += 1000), lat: q.lat, lon: q.lon, speedMps: 1.2, headingDeg: (p.bearingDeg + (rng() - 0.5) * 30 + 360) % 360, accuracyM: 5 });
      if (k >= 2) expect(r?.cw).toBe('nb');
    }
    const stop = pointAtChainage(nb, 3024);
    const q = destinationPoint(stop.lat, stop.lon, stop.bearingDeg + 90, 22);
    for (let k = 0; k < 60; k++) {
      const j = destinationPoint(q.lat, q.lon, rng() * 360, rng() * 2);
      const r = m.update({ tMs: (t += 1000), lat: j.lat, lon: j.lon, speedMps: 0.1 + rng() * 0.25, headingDeg: rng() * 360, accuracyM: 4 });
      expect(r?.cw).toBe('nb');
    }
  });
  it('stopped (no heading) keeps the carriageway; a roadside fix 30 m off gets low confidence', () => {
    const m = new MapMatcher(c);
    const cw = c.carriageways[0]!;
    let r = null;
    for (let k = 0; k < 10; k++) {
      const p = pointAtChainage(cw, 2000 + 22 * k);
      r = m.update({ tMs: k * 1000, lat: p.lat, lon: p.lon, headingDeg: p.bearingDeg, speedMps: 22 });
    }
    const p = pointAtChainage(cw, 2200);
    for (let k = 10; k < 40; k++) r = m.update({ tMs: k * 1000, lat: p.lat, lon: p.lon, headingDeg: null, speedMps: 0 });
    expect(r?.cw).toBe('sb');
    expect(r!.matchConf).toBeGreaterThan(0.8);
    const off = destinationPoint(p.lat, p.lon, p.bearingDeg - 90, 30); // 30 m to the left (away from nb)
    const r2 = m.update({ tMs: 41_000, lat: off.lat, lon: off.lon, headingDeg: null, speedMps: 0, accuracyM: 5 });
    expect(r2!.matchConf).toBeLessThan(0.3);
    expect(geoParams({ sigmaZM: 8 }).sigmaZM).toBe(8);
  });
});
