/**
 * Nodal-zone builder: every drivable street inside the zone boundary becomes a corridor.
 *
 *   npx tsx tools/corridor/zone.ts [--refresh] [--dry-run] [--margin-m 50]
 *
 * Writes data/zones/nodal-zone-1.json (manifest with every street centreline as GeoJSON, generic
 * names only), then regenerates data/corridors/README.md. The OSM data comes
 * from ONE Overpass API query, cached in tools/corridor/.cache/ (git-ignored). See data/corridors/README.md.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  OSM_ATTRIBUTION,
  buildCumulative,
  douglasPeucker,
  geoParams,
  loadCorridor,
  loadZoneManifest,
  RoadGrid,
  ZoneStreets,
  projectToPolyline,
  slicePolyline,
  zoneStreetCorridors,
} from '@kk/core';
import type { Corridor, ZoneManifest, ZoneStreetFeature } from '@kk/core';
import { writeReadme } from './readme.js';
import { bboxOf, bufferRing, buildStrokes, shareNear, simplifyRing, zoneEdges } from './zone-lib.js';
import type { LonLatT, OverpassWay } from './zone-lib.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = join(HERE, '.cache');
const CORRIDORS_DIR = resolve(HERE, '../../data/corridors');
const ZONES_DIR = resolve(HERE, '../../data/zones');
const USER_AGENT = 'KohraKavach-zone-builder/0.1';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

/** Nodal Zone 1: generic names only (no real place names in the repository). */
const ZONE = {
  id: 'nodal-zone-1',
  name: 'Nodal Zone 1',
  nameHi: 'नोडल ज़ोन 1',
  streetPrefix: 'z1-s',
  streetName: (n: string) => `Zone 1 street ${n}`,
  streetNameHi: (n: string) => `ज़ोन 1 सड़क ${n}`,
  /** Member highways: their corridor files stay as they are; the boundary is drawn from them. */
  west: { corridor: 'test-highway-a', cw: 'sb' },
  east: { corridor: 'test-highway-b', cw: 'nb' },
  /** Corridor whose fog estimate stands for the zone. */
  fogCorridor: 'test-highway-b',
  /**
   * OSM ways closing the zone at its far end: from the end of the east highway up to the elevated
   * bypass, then along the bypass back to the start of the west highway (in this order).
   */
  closingWays: [1499804567, 1499804570, 1011484256, 1316072627, 1020206684, 1391749708],
  /** Overpass query box (south, west, north, east): the zone plus about 1 km. */
  queryBox: [25.512, 85.098, 25.597, 85.142] as const,
  cache: 'overpass-zone-1.json',
};

/** OSM ways of the member highways (from their build commands in README): not streets of their own. */
const HIGHWAY_WAY_IDS = [
  // test-highway-b
  1499802985, 1499802967, 1499802987, 1499802961, 1499802962, 1499802988, 315478895, 1499802986,
  // test-highway-a
  1391749709, 1391749704, 1391749711, 1391749710, 1391749700, 1391749701, 1391749712, 1391749713, 1181496780, 1181496739,
  1289272075, 1272897501, 1289272086, 1289272087, 1289272080, 1289272079, 1351816658, 1351816659, 1289308655, 1292044452,
  1292044451, 1289308664, 1289308665, 1289308659, 1289308660, 1295601540, 1355609255, 1355609256, 1289324974, 1289324973,
  1355609257, 1355609254, 1289308661, 1289308663, 1289308662, 1305503859, 1289308658, 238955035, 238955031, 1289308657,
  238955034, 238955048, 1351816660, 1351816661, 1272897502, 1289272077, 1181496796, 1181496710, 1391749715, 1391749714,
  1391749703, 1391749702, 1391749706,
];

/** Streets shorter than this are dropped (stubs at the boundary, slivers between junctions). */
const MIN_STREET_M = 20;
/** A street with at least this share of its length within ALONG_HIGHWAY_M of a member highway is part of it. */
const ALONG_HIGHWAY_SHARE = 0.6;
const ALONG_HIGHWAY_M = 20;

const { values: args } = parseArgs({
  options: {
    refresh: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'margin-m': { type: 'string', default: '50' },
  },
  strict: true,
});

async function overpass(): Promise<OverpassWay[]> {
  const file = join(CACHE_DIR, ZONE.cache);
  if (!args.refresh && existsSync(file)) {
    return (JSON.parse(readFileSync(file, 'utf8')) as { elements: OverpassWay[] }).elements.filter((e) => e.type === 'way');
  }
  const [s, w, n, e] = ZONE.queryBox;
  const query = `[out:json][timeout:120];way["highway"](${s},${w},${n},${e});out body geom;`;
  let lastErr = '';
  for (const url of OVERPASS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ data: query }).toString(),
      });
      const text = await res.text();
      if (res.ok && text.trimStart().startsWith('{')) {
        mkdirSync(CACHE_DIR, { recursive: true });
        writeFileSync(file, text);
        return (JSON.parse(text) as { elements: OverpassWay[] }).elements.filter((x) => x.type === 'way');
      }
      lastErr = `${url} -> HTTP ${res.status}`;
      await new Promise((r) => setTimeout(r, 15_000 * (attempt + 1)));
    }
  }
  throw new Error(`Overpass query failed: ${lastErr}`);
}

function readCorridor(id: string): Corridor {
  return loadCorridor(readFileSync(join(CORRIDORS_DIR, `${id}.json`), 'utf8'));
}

/** Boundary ring before the margin: west highway down to the meeting point, east highway up, closing ways back. */
function boundaryRing(ways: readonly OverpassWay[]): LonLatT[] {
  const west = readCorridor(ZONE.west.corridor).carriageways.find((c) => c.id === ZONE.west.cw)!;
  const east = readCorridor(ZONE.east.corridor).carriageways.find((c) => c.id === ZONE.east.cw)!;
  // The east line starts where the two highways meet: cut the west line at that point.
  const [eLon, eLat] = east.coords[0]!;
  const meet = projectToPolyline(west, eLat, eLon).chainageM;
  const westPart = slicePolyline(west, 0, meet).coords.map(([x, y]) => [x, y] as LonLatT);
  const ring: LonLatT[] = [...westPart, ...east.coords.map(([x, y]) => [x, y] as LonLatT)];
  const byId = new Map(ways.map((w) => [w.id, w]));
  for (const id of ZONE.closingWays) {
    const w = byId.get(id);
    if (!w) throw new Error(`closing way ${id} is not in the Overpass response`);
    let pts = w.geometry.filter((g): g is { lat: number; lon: number } => g !== null).map((g) => [g.lon, g.lat] as LonLatT);
    const last = ring.at(-1)!;
    const d = (p: LonLatT) => Math.hypot(p[0] - last[0], p[1] - last[1]);
    if (d(pts.at(-1)!) < d(pts[0]!)) pts = pts.reverse();
    ring.push(...pts);
  }
  // The closing ways may run past the start of the west highway: end them at the point nearest to it
  // (a back-and-forth there would give the buffered ring a spike).
  const closingFrom = westPart.length + east.coords.length;
  const [sLon, sLat] = ring[0]!;
  let cut = ring.length - 1;
  for (let k = closingFrom; k < ring.length; k++) {
    const dk = Math.hypot(ring[k]![0] - sLon, ring[k]![1] - sLat);
    if (dk < Math.hypot(ring[cut]![0] - sLon, ring[cut]![1] - sLat)) cut = k;
  }
  ring.length = cut + 1;
  ring.push(ring[0]!);
  return ring;
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

/** Write a file atomically (temp file + rename), so a reader never sees half a file. */
function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/** Zone file: pretty head, one corridor id per 10 per line, one street feature per line (diff-friendly). */
function formatZone(zone: ZoneManifest): string {
  const { streets, corridorIds, polygon, ...head } = zone;
  const { features, ...streetsHead } = streets;
  const ind = (text: string, n: number) => text.replace(/\n/g, `\n${' '.repeat(n)}`);
  const ids: string[] = [];
  for (let i = 0; i < corridorIds.length; i += 10) ids.push(`    ${corridorIds.slice(i, i + 10).map((x) => JSON.stringify(x)).join(', ')}`);
  const parts = [
    ...Object.entries(head).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`),
    `  "polygon": [\n${polygon.map((p) => `    ${JSON.stringify(p)}`).join(',\n')}\n  ]`,
    `  "corridorIds": [\n${ids.join(',\n')}\n  ]`,
    `  "streets": {\n${Object.entries(streetsHead)
      .map(([k, v]) => `    ${JSON.stringify(k)}: ${ind(JSON.stringify(v), 4)}`)
      .join(',\n')},\n    "features": [\n${features.map((f) => `      ${JSON.stringify(f)}`).join(',\n')}\n    ]\n  }`,
  ];
  return `{\n${parts.join(',\n')}\n}\n`;
}

async function main(): Promise<void> {
  const p = geoParams();
  const marginM = Number(args['margin-m']);
  if (!(marginM >= 0)) throw new Error('--margin-m must be >= 0');
  const ways = await overpass();
  console.log(`Overpass: ${ways.length} highway ways in the query box`);

  const raw = boundaryRing(ways);
  // Smooth the raw ring first (junction zig-zags would give miter spikes), then push it out.
  const polygon = simplifyRing(bufferRing(simplifyRing(raw, 8, 7), marginM), 5, p.coordDecimals);
  const bbox = bboxOf(polygon);
  const centre: LonLatT = [Number(((bbox[0] + bbox[2]) / 2).toFixed(6)), Number(((bbox[1] + bbox[3]) / 2).toFixed(6))];

  const edges = zoneEdges(ways, polygon, new Set(HIGHWAY_WAY_IDS));
  const strokes = buildStrokes(edges);
  const memberGrid = new RoadGrid([readCorridor(ZONE.west.corridor), readCorridor(ZONE.east.corridor)]);
  const alongHighway: Array<{ lengthM: number; wayIds: number[] }> = [];
  const f = 10 ** p.coordDecimals;
  const streets = strokes
    .map((s) => {
      const keep = douglasPeucker(s.coords, p.simplifyToleranceM, p.earthRadiusM);
      const coords: LonLatT[] = [];
      for (const k of keep) {
        const c: LonLatT = [Math.round(s.coords[k]![0] * f) / f, Math.round(s.coords[k]![1] * f) / f];
        const last = coords.at(-1);
        if (!last || last[0] !== c[0] || last[1] !== c[1]) coords.push(c);
      }
      const lengthM = coords.length >= 2 ? buildCumulative(coords, p.earthRadiusM).at(-1)! : 0;
      return { ...s, coords, lengthM };
    })
    .filter((s) => s.lengthM >= MIN_STREET_M)
    .filter((s) => {
      const share = shareNear(s.coords, memberGrid, ALONG_HIGHWAY_M);
      if (share >= ALONG_HIGHWAY_SHARE) alongHighway.push({ lengthM: s.lengthM, wayIds: s.wayIds });
      return share < ALONG_HIGHWAY_SHARE;
    })
    .sort((a, b) => b.lengthM - a.lengthM || a.coords[0]![1] - b.coords[0]![1] || a.coords[0]![0] - b.coords[0]![0]);

  const builtMs = Date.now();
  const streetFeatures: ZoneStreetFeature[] = streets.map((s, i) => {
    const n = pad4(i + 1);
    return {
      type: 'Feature',
      properties: {
        corridor: `${ZONE.streetPrefix}${n}`,
        kind: 'street',
        oneway: s.oneway,
        cls: s.cls,
        name: ZONE.streetName(n),
        nameHi: ZONE.streetNameHi(n),
        lengthM: Math.round(s.lengthM * 10) / 10,
      },
      geometry: { type: 'LineString', coordinates: s.coords },
    };
  });
  const highwayFeatures: ZoneStreetFeature[] = [ZONE.west.corridor, ZONE.east.corridor].flatMap((id) => {
    const c = readCorridor(id);
    return c.carriageways.map((cw) => ({
      type: 'Feature' as const,
      properties: { corridor: id, cw: cw.id, kind: 'highway' as const, oneway: true, cls: 'trunk', name: c.name, ...(c.nameHi ? { nameHi: c.nameHi } : {}), lengthM: cw.lengthM },
      geometry: { type: 'LineString' as const, coordinates: cw.coords.map(([x, y]) => [x, y] as [number, number]) },
    }));
  });
  const doc: ZoneStreets = ZoneStreets.parse({
    type: 'FeatureCollection',
    attribution: OSM_ATTRIBUTION,
    builtMs,
    fogCorridor: ZONE.fogCorridor,
    features: [...highwayFeatures, ...streetFeatures],
  });
  // Every street must expand into a valid corridor.
  const corridors = zoneStreetCorridors(doc).map((c) => loadCorridor(c));
  const manifest: ZoneManifest = loadZoneManifest({
    id: ZONE.id,
    name: ZONE.name,
    nameHi: ZONE.nameHi,
    polygon,
    corridorIds: [ZONE.west.corridor, ZONE.east.corridor, ...corridors.map((c) => c.id)],
    bbox,
    centre,
    streets: doc,
  });

  const total = streets.reduce((s, x) => s + x.lengthM, 0);
  const byCls = new Map<string, number>();
  for (const s of streets) byCls.set(s.cls, (byCls.get(s.cls) ?? 0) + 1);
  console.log(`Zone ${ZONE.id}: polygon ${polygon.length} points (margin ${marginM} m), bbox ${bbox.join(', ')}`);
  console.log(`  ${edges.length} pieces -> ${strokes.length} strokes -> ${streets.length} streets >= ${MIN_STREET_M} m, ${(total / 1000).toFixed(2)} km`);
  console.log(`  one-way ${streets.filter((s) => s.oneway).length}; classes ${[...byCls].map(([k, v]) => `${k} ${v}`).join(', ')}`);
  console.log(`  vertices ${streets.reduce((s, x) => s + x.coords.length, 0)}`);
  console.log(`  left to the member highways (run along them): ${alongHighway.length} pieces, ${(alongHighway.reduce((s, x) => s + x.lengthM, 0) / 1000).toFixed(2)} km, OSM ways ${alongHighway.flatMap((x) => x.wayIds).join(', ')}`);
  if (args['dry-run']) return;

  mkdirSync(ZONES_DIR, { recursive: true });
  const text = formatZone(manifest);
  // Round trip: the written text must parse back to exactly the same zone.
  if (JSON.stringify(loadZoneManifest(text)) !== JSON.stringify(manifest)) throw new Error('zone file does not round-trip');
  writeAtomic(join(ZONES_DIR, `${ZONE.id}.json`), text);
  writeReadme();
  console.log(`wrote ${join(ZONES_DIR, `${ZONE.id}.json`)} (${text.length} B)`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.stack ?? err.message : err);
  process.exitCode = 1;
});
