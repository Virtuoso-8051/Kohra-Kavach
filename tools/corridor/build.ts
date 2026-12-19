/**
 * Corridor builder CLI: OpenStreetMap -> data/corridors/<id>.json (ODbL).
 *
 *   npx tsx tools/corridor/build.ts                      Yamuna Expressway (relations 2258068 + 2258069)
 *   npx tsx tools/corridor/build.ts --two-way --id test-road --name "Test road" --ways 123,456
 *   npx tsx tools/corridor/build.ts --two-way --id test-road --name "Test road" --coords road.geojson
 *
 *   npx tsx tools/corridor/build.ts --divided-ways a,b,c/d,e,f --id x --name "X" --towards-south "towards S" --towards-north "towards N"
 *                                  Divided road that is not covered by two directional route relations: the two
 *                                  carriageways are given as lists of OSM way ids ("/" separates them);
 *                                  --source-relation <id> records the NH route relation the ways belong to.
 *                                  A way id prefixed with r (r123) is a two-way OSM way driven against its drawn direction.
 *
 *                                  --clip-around lon,lat --clip-radius-m 1500 keeps only the part of each carriageway within that
 *                                  chainage distance of the point (for a short test stretch of a longer road).
 *
 * Options: --relations a,b  --id  --name  --name-hi  --towards-south  --towards-north
 *          --refresh (ignore the download cache)  --dry-run (print the summary only)
 *
 * Downloads go through the OSM API 0.6 (one-off, cached in tools/corridor/.cache/). Gaps in a route
 * relation's membership are bridged by walking the real OSM ways from one end of the gap to the
 * other; a straight line is used only for short gaps and is reported.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  DEFAULT_HIGHWAYS,
  OSM_ATTRIBUTION,
  OsmDocument,
  analyseDivided,
  buildDividedCorridor,
  buildTwoWayCorridor,
  buildTwoWayFromOsm,
  geoParams,
  lineFromGeoJson,
  loadCorridor,
  projectToPolyline,
  slicePolyline,
  wayDirection,
} from '@kk/core';
import type { BuildResult, Corridor, OsmElement, OsmWay, StitchGap } from '@kk/core';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = join(HERE, '.cache');
const OUT_DIR = resolve(HERE, '../../data/corridors');
const OSM_API = 'https://api.openstreetmap.org/api/0.6';
const USER_AGENT = 'KohraKavach-corridor-builder/0.1';
/** Pause between uncached API requests, to stay well inside the OSM API usage policy. */
const REQUEST_SPACING_MS = 400;
/** A gap walk gives up after this many ways, or when the walked route is this many times the gap. */
const WALK_MAX_WAYS = 80;
const WALK_MAX_DETOUR = 3;
/** Node ids per nodes.json request (keeps the URL short). */
const NODES_PER_REQUEST = 100;
/** Gap-bridging passes before giving up (each pass may reveal nothing new). */
const MAX_PASSES = 3;

const YAMUNA = {
  id: 'yamuna-exp',
  relations: [2258068, 2258069] as const,
  towardsSouth: 'towards Agra',
  towardsNorth: 'towards Greater Noida',
};

const { values: args } = parseArgs({
  options: {
    'two-way': { type: 'boolean', default: false },
    id: { type: 'string' },
    name: { type: 'string' },
    'name-hi': { type: 'string' },
    relations: { type: 'string' },
    'towards-south': { type: 'string' },
    'towards-north': { type: 'string' },
    ways: { type: 'string' },
    'divided-ways': { type: 'string' },
    'source-relation': { type: 'string' },
    'clip-around': { type: 'string' },
    'clip-radius-m': { type: 'string' },
    coords: { type: 'string' },
    attribution: { type: 'string' },
    refresh: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
  },
  strict: true,
});

let lastRequestMs = 0;

async function fetchJson(path: string, cacheName: string): Promise<unknown> {
  const file = join(CACHE_DIR, cacheName);
  if (!args.refresh && existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  const wait = lastRequestMs + REQUEST_SPACING_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const url = `${OSM_API}/${path}`;
  lastRequestMs = Date.now();
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  const text = await res.text();
  const json = JSON.parse(text) as unknown;
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(file, text);
  return json;
}

async function osm(path: string, cacheName: string): Promise<OsmElement[]> {
  return OsmDocument.parse(await fetchJson(path, cacheName)).elements;
}

function startsAt(w: OsmWay, node: number): boolean {
  const dir = wayDirection(w);
  return dir === 'forward' ? w.nodes[0] === node : dir === 'backward' ? w.nodes.at(-1) === node : false;
}

function endOf(w: OsmWay): number {
  return (wayDirection(w) === 'backward' ? w.nodes[0] : w.nodes.at(-1))!;
}

/** Follow one-way OSM ways from the gap's start node until its end node. Null if the walk fails. */
async function walkGap(gap: StitchGap, preferName: string | undefined): Promise<{ wayIds: number[]; elements: OsmElement[] } | null> {
  const ways: OsmWay[] = [];
  const visited = new Set<number>();
  let node = gap.fromNodeId;
  for (let step = 0; step < WALK_MAX_WAYS && node !== gap.toNodeId; step++) {
    const found = (await osm(`node/${node}/ways.json`, `node-${node}-ways.json`)).filter(
      (e): e is OsmWay => e.type === 'way',
    );
    const cands = found
      .filter((w) => !visited.has(w.id) && DEFAULT_HIGHWAYS.includes(w.tags?.['highway'] ?? '') && startsAt(w, node))
      .sort((a, b) => Number(b.tags?.['name'] === preferName) - Number(a.tags?.['name'] === preferName) || a.id - b.id);
    const next = cands[0];
    if (!next) return null;
    if (cands.length > 1) console.warn(`  walk: ${cands.length} ways leave node ${node}; took ${next.id}`);
    visited.add(next.id);
    ways.push(next);
    node = endOf(next);
  }
  if (node !== gap.toNodeId) return null;
  const nodeIds = [...new Set(ways.flatMap((w) => w.nodes))];
  const nodes: OsmElement[] = [];
  for (let i = 0; i < nodeIds.length; i += NODES_PER_REQUEST) {
    const batch = nodeIds.slice(i, i + NODES_PER_REQUEST);
    nodes.push(...(await osm(`nodes.json?nodes=${batch.join(',')}`, `gap-${gap.fromNodeId}-${gap.toNodeId}-nodes-${i}.json`)));
  }
  return { wayIds: ways.map((w) => w.id), elements: [...ways, ...nodes] };
}

function km(m: number): string {
  return `${(m / 1000).toFixed(3)} km`;
}

function printSummary(result: BuildResult, bridged: string[]): void {
  const { corridor, report } = result;
  console.log(`\nCorridor ${corridor.id}: ${corridor.name}${corridor.nameHi ? ` (${corridor.nameHi})` : ''}, ${corridor.kind}`);
  for (const r of report.carriageways) {
    const cw = corridor.carriageways.find((c) => c.id === r.id)!;
    console.log(`  ${r.id} ${cw.towards}${r.relationId ? ` (relation ${r.relationId})` : ''}`);
    console.log(`    length ${km(cw.lengthM)}${cw.lengthM < r.lengthM - 1 ? ` (clipped from ${km(r.lengthM)})` : ''}, vertices ${r.rawVertices} -> ${cw.coords.length} after simplification`);
    console.log(`    max simplification deviation ${r.maxSimplifyDeviationM.toFixed(2)} m, max chainage error ${r.maxChainageErrorM.toFixed(3)} m`);
    console.log(`    ways used ${r.waysUsed}, dropped ${r.droppedWays.length}${r.droppedWays.length ? ` (${r.droppedWays.map((d) => `${d.wayId}: ${d.reason}`).join(', ')})` : ''}`);
    for (const f of r.droppedFragments) console.log(`    dropped fragment of ${f.ways.length} ways, ${km(f.lengthM)}: no opposite carriageway alongside`);
    for (const g of r.gaps) console.log(`    gap ${g.lengthM.toFixed(1)} m between nodes ${g.fromNodeId} -> ${g.toNodeId} (straight line)`);
    if (r.trimmedStartM > 0 || r.trimmedEndM > 0) console.log(`    trimmed ${km(r.trimmedStartM)} at the start, ${km(r.trimmedEndM)} at the end`);
    console.log(`    toll booths on the line: ${r.tollBooths}`);
  }
  for (const b of bridged) console.log(`  ${b}`);
  console.log(`  exclusion zones: ${corridor.exclusions.length}`);
  for (const z of corridor.exclusions) console.log(`    ${z.cw} ${z.kind} ${km(z.fromM)} .. ${km(z.toM)}${z.name ? ` ${z.name}` : ''}`);
  console.log(`  speed limits: ${corridor.speedLimits.map((s) => `${s.vclass} ${s.limitKmh} km/h (${s.note ?? ''})`).join('; ') || 'none tagged'}`);
  console.log(`  bbox: ${corridor.bbox.join(', ')}`);
  for (const w of report.warnings) console.log(`  warning: ${w}`);
}

/** Pretty JSON, but numeric arrays and coordinate lists stay on one line each. */
function formatCorridor(c: Corridor): string {
  const RAW = '\u0000raw:';
  const isNums = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'number');
  const isPairs = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every(isNums);
  const text = JSON.stringify(c, (_k, v: unknown) => (isNums(v) || isPairs(v) ? `${RAW}${JSON.stringify(v)}` : v), 2);
  return `${text.replace(/"\\u0000raw:(.*?)"(,?)$/gm, (_m, raw: string, comma: string) => raw + comma)}\n`;
}

function writeReadme(): void {
  const rows = readdirSync(OUT_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      const c = loadCorridor(readFileSync(join(OUT_DIR, f), 'utf8'));
      const cws = c.carriageways.map((cw) => `\`${cw.id}\` ${cw.towards}, ${km(cw.lengthM)}`).join('; ');
      const src = c.source.osmRelationIds.length ? `OSM relations ${c.source.osmRelationIds.join(', ')}` : c.source.attribution;
      return `| \`${f}\` | ${c.name} | ${c.kind} | ${cws} | ${c.exclusions.length} | ${src} | ${new Date(c.source.builtMs).toISOString().slice(0, 10)} |`;
    });
  const text = `# Corridors

Road geometry used by Kohra Kavach (Drive mode, Control Room, Ghost Fleet, map matching).
Generated by \`tools/corridor/build.ts\`; do not edit by hand.

| File | Road | Kind | Carriageways (travel direction, length) | Exclusion zones | Source | Built |
|---|---|---|---|---|---|---|
${rows.join('\n')}

## Licence and attribution

Map data © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0:
https://www.openstreetmap.org/copyright

The corridor files are a derived database of OpenStreetMap data and are therefore licensed under
the **ODbL 1.0** (see \`LICENSE-ODbL\`), separately from the MIT-licensed source code of this
repository. Any map or product that shows this data must credit "© OpenStreetMap contributors".

## How a corridor is built

1. Download each directional route relation once with the OSM API (\`relation/{id}/full.json\`),
   cached in \`tools/corridor/.cache/\` (not committed).
2. Keep \`highway=motorway\`/\`trunk\` member ways (ramps such as \`motorway_link\` are dropped) and
   orient them in travel direction using the OSM one-way rules.
3. Stitch ways on shared end nodes into one polyline per direction. Stretches that have no opposite
   carriageway alongside are dropped; gaps in the relation membership are bridged by walking the
   real OSM ways between the two ends (only short gaps may be bridged with a straight line, and are
   reported). Both carriageways are trimmed to the stretch they share.
4. The direction is decided from geometry: the line that ends south of where it starts is
   southbound (\`sb\`), the other northbound (\`nb\`). Two-way roads become \`fwd\` and \`rev\`.
5. Douglas-Peucker simplification (tolerance from the parameter registry, \`geo.simplifyToleranceM\`);
   chainage (\`cumM\`) keeps the original, unsimplified along-road distance.
6. Exclusion zones: \`barrier=toll_booth\` (and \`highway=services|rest_area\`) nodes on the line,
   ± \`geo.exclusionHalfWidthM\`. Speed limits come only from OSM \`maxspeed\` tags.
7. The result is validated against the \`Corridor\` schema in \`packages/core/src/protocol\`.

Rebuild: \`npx tsx tools/corridor/build.ts\` (add \`--refresh\` to download again).

## test-highway-b road (\`test-highway-b.json\`)

Real-world filming corridor, Locality (City) towards Locality Bazar on Highway A (OSM route relation 5775997).
It is mapped as two one-way carriageways (not covered by two directional relations), so the builder
takes explicit way lists:

- \`sb\` (towards Locality / Town): OSM ways 1499802985, 1499802967, 1499802987, 1499802961
- \`nb\` (towards City): OSM ways 1499802962, 1499802988, 315478895, 1499802986

Two 14-17 m gaps at the Dhanaut-side junction (nodes 13733944010 -> 13733944024 and 13733944014 ->
13733944019) are bridged with straight lines. Rebuild:

\`\`\`
npx tsx tools/corridor/build.ts --divided-ways 1499802985,1499802967,1499802987,1499802961/1499802962,1499802988,315478895,1499802986 --id test-highway-b --name "Test Highway B (divided)" --name-hi "टेस्ट हाईवे B" --towards-south "towards Locality / Town" --towards-north "towards City" --source-relation 5775997
\`\`\`

Data © OpenStreetMap contributors (ODbL), as above.

## Locality Road, Locality (\`zone-street.json\`)

Test stretch for the Locality (City) field tests: the Locality A-Locality B road along the test-highway-b railway,
past Locality Hospital (OSM node 7525917716), which Google Maps labels "Locality Rd". OSM maps it as the
same Highway A carriageways as \`test-highway-b\` (OSM has a one-way tertiary service-road pair, ways 1499802989
and 1499802991, directly beneath the flyover, within about 10 m of it). It is the same ways clipped to
1.5 km (along the road) either side of the hospital; the divided road ends 0.3 km north of the
hospital at the Locality junction, so the stretch is 1.83 km long. \`sb\` is towards Locality / Locality,
\`nb\` towards City. Rebuild:

\`\`\`
npx tsx tools/corridor/build.ts --divided-ways 1499802985,1499802967,1499802987,1499802961/1499802962,1499802988,315478895,1499802986 --id zone-street --name "Locality Road (Locality)" --name-hi "इलाका रोड (इलाका)" --towards-south "towards Locality / Locality" --towards-north "towards City" --source-relation 5775997 --clip-around 85.1271969,25.5766307 --clip-radius-m 1500
\`\`\`

Data © OpenStreetMap contributors (ODbL), as above.

## Highway A, Locality to Locality (\`test-highway-a.json\`)

The other Highway A alignment through City: the divided carriageway pair mapped as Highway A from the NH139
(Locality) junction, past Locality and Locality, to Locality, about 14.9 km. It is separate from
\`test-highway-b\` and \`zone-street\` (which are the carriageways beside the railway). \`sb\` is towards
Locality, \`nb\` towards City. The road is a single two-way carriageway for about 1.9 km north of Locality
(OSM ways 1391749704, 1391749710, 1391749711), so both directions share that line there: in the
way lists below an \`r\` prefix means "drive this two-way way against its drawn direction". Three
carriageway ways near the Locality end carry no \`ref\`/\`name\` tag in OSM (1289272079, 1351816658,
1351816659). Rebuild:

\`\`\`
npx tsx tools/corridor/build.ts --divided-ways 1391749709,1391749704,1391749711,1391749710,1391749700,1391749701,1391749712,1391749713,1181496780,1181496739,1289272075,1272897501,1289272086,1289272087,1289272080,1289272079,1351816658,1351816659,1289308655,1292044452,1292044451,1289308664,1289308665,1289308659,1289308660,1295601540,1355609255,1355609256,1289324974/1289324973,1355609257,1355609254,1289308661,1289308663,1289308662,1305503859,1289308658,238955035,238955031,1289308657,238955034,238955048,1351816660,1351816661,r1289272080,r1289272087,r1289272086,1272897502,1289272077,1181496796,1181496710,1391749715,1391749714,1391749703,1391749702,r1391749710,r1391749711,r1391749704,1391749706 --id test-highway-a --name "Highway A (Locality–Locality)" --name-hi "एनएच-22 (इलाका–इलाका)" --towards-south "towards Locality" --towards-north "towards City"
\`\`\`

Data © OpenStreetMap contributors (ODbL), as above.
`;
  writeFileSync(join(OUT_DIR, 'README.md'), text);
  writeFileSync(
    join(OUT_DIR, 'LICENSE-ODbL'),
    `The corridor data files in this directory (*.json) are a derived database of OpenStreetMap data.

Map data © OpenStreetMap contributors.

This database is made available under the Open Database License (ODbL) v1.0:
https://opendatacommons.org/licenses/odbl/1-0/
Any rights in individual contents of the database are licensed under the Database Contents License:
https://opendatacommons.org/licenses/dbcl/1-0/

OpenStreetMap copyright and attribution: https://www.openstreetmap.org/copyright
`,
  );
}

async function buildYamunaLike(): Promise<{ result: BuildResult; bridged: string[] }> {
  const relations = (args.relations ? args.relations.split(',').map(Number) : [...YAMUNA.relations]) as [number, number];
  if (relations.length !== 2 || relations.some((r) => !Number.isInteger(r) || r <= 0)) throw new Error('--relations needs two relation ids');
  const id = args.id ?? YAMUNA.id;
  const elements: OsmElement[] = [];
  for (const rid of relations) elements.push(...(await osm(`relation/${rid}/full.json`, `relation-${rid}-full.json`)));
  const extraWayIds: Record<number, number[]> = {};
  const bridged: string[] = [];
  const p = geoParams();
  const southLabel = args['towards-south'] ?? YAMUNA.towardsSouth;
  const northLabel = args['towards-north'] ?? YAMUNA.towardsNorth;
  const input = () => ({
    id,
    ...(args.name ? { name: args.name } : {}),
    ...(args['name-hi'] ? { nameHi: args['name-hi'] } : {}),
    elements,
    relations,
    extraWayIds,
    southbound: { id: 'sb', name: `${args.name ?? 'Expressway'} southbound`, towards: southLabel },
    northbound: { id: 'nb', name: `${args.name ?? 'Expressway'} northbound`, towards: northLabel },
    builtMs: Date.now(),
  });
  const tried = new Set<string>();
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const open = analyseDivided(input()).flatMap((a) =>
      a.gaps.filter((g) => g.lengthM > p.stitchGapReportM && !tried.has(`${g.fromNodeId}-${g.toNodeId}`)).map((g) => ({ a, g })),
    );
    if (open.length === 0) break;
    for (const { a, g } of open) {
      tried.add(`${g.fromNodeId}-${g.toNodeId}`);
      console.log(`relation ${a.relationId}: walking OSM ways across a ${g.lengthM.toFixed(0)} m gap (node ${g.fromNodeId} -> ${g.toNodeId})`);
      const names = elements.filter((e): e is OsmWay => e.type === 'way').map((w) => w.tags?.['name']);
      const walk = await walkGap(g, names.find((n) => n !== undefined));
      if (!walk) {
        console.warn('  walk failed; the builder will use a straight line if the gap is short enough');
        continue;
      }
      elements.push(...walk.elements);
      extraWayIds[a.relationId] = [...(extraWayIds[a.relationId] ?? []), ...walk.wayIds];
      bridged.push(`relation ${a.relationId}: gap ${g.lengthM.toFixed(0)} m (node ${g.fromNodeId} -> ${g.toNodeId}) bridged with ${walk.wayIds.length} OSM ways not in the relation: ${walk.wayIds.join(', ')}`);
    }
  }
  const named = input();
  if (!args.name) {
    const base = buildDividedCorridor(named);
    const roadName = base.corridor.name;
    return {
      result: buildDividedCorridor({
        ...named,
        southbound: { ...named.southbound, name: `${roadName} southbound` },
        northbound: { ...named.northbound, name: `${roadName} northbound` },
      }),
      bridged,
    };
  }
  return { result: buildDividedCorridor(named), bridged };
}

/** Keeps the part of each carriageway within radiusM (along the road) of the projection of a point. */
function clipCorridor(c: Corridor, lon: number, lat: number, radiusM: number): Corridor {
  if (!(radiusM > 0)) throw new Error('--clip-radius-m must be positive');
  const p = geoParams();
  const round = (v: number) => Math.round(v * 10 ** p.coordDecimals) / 10 ** p.coordDecimals;
  const shifts = new Map<string, number>();
  const carriageways = c.carriageways.map((cw) => {
    const at = projectToPolyline(cw, lat, lon).chainageM;
    const from = Math.max(0, at - radiusM);
    const slice = slicePolyline(cw, from, at + radiusM);
    shifts.set(cw.id, from);
    const cumM = slice.cumM.map((m) => Math.round(m * 100) / 100);
    return { ...cw, lengthM: cumM.at(-1)!, coords: slice.coords.map(([x, y]) => [round(x), round(y)] as [number, number]), cumM };
  });
  const exclusions = c.exclusions.flatMap((z) => {
    const cw = carriageways.find((w) => w.id === z.cw)!;
    const off = shifts.get(z.cw)!;
    const fromM = Math.max(0, z.fromM - off);
    const toM = Math.min(cw.lengthM, z.toM - off);
    return toM > fromM ? [{ ...z, fromM, toM }] : [];
  });
  const xs = carriageways.flatMap((w) => w.coords.map((q) => q[0]));
  const ys = carriageways.flatMap((w) => w.coords.map((q) => q[1]));
  const bbox: Corridor['bbox'] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  return loadCorridor({ ...c, carriageways, exclusions, bbox });
}

/** Divided road given as two lists of OSM ways (one per carriageway), wrapped in two synthetic relations. */
async function buildDividedFromWays(): Promise<{ result: BuildResult; bridged: string[] }> {
  if (!args.id || !args.name) throw new Error('--divided-ways needs --id and --name');
  // A leading "r" (e.g. r123) drives a two-way OSM way against its drawn direction, for a stretch where
  // the road is a single carriageway and both directions of the divided pair share the same line.
  const tokens = args['divided-ways']!.split('/').map((l) => l.split(',').map((t) => ({ osmId: Number(t.replace(/^r/, '')), reversed: t.startsWith('r') })));
  if (tokens.length !== 2 || tokens.flat().some((t) => !Number.isInteger(t.osmId) || t.osmId <= 0)) {
    throw new Error('--divided-ways needs two comma-separated lists of way ids separated by "/"');
  }
  const REVERSED_ID_OFFSET = 1e12; // synthetic id of the reversed copy of a two-way OSM way
  const lists = tokens.map((l) => l.map((t) => (t.reversed ? t.osmId + REVERSED_ID_OFFSET : t.osmId)));
  const relations = [1, 2] as const; // synthetic ids, replaced in the source block below
  const elements: OsmElement[] = [];
  lists.forEach((ids, i) => elements.push({ type: 'relation', id: relations[i]!, members: ids.map((ref) => ({ type: 'way' as const, ref, role: '' })) }));
  for (const w of new Set(tokens.flat().map((t) => t.osmId))) elements.push(...(await osm(`way/${w}/full.json`, `way-${w}-full.json`)));
  for (const t of new Set(tokens.flat().filter((t) => t.reversed).map((t) => t.osmId))) {
    const orig = elements.find((e): e is OsmWay => e.type === 'way' && e.id === t)!;
    elements.push({ ...orig, id: t + REVERSED_ID_OFFSET, nodes: [...orig.nodes].reverse(), tags: { ...orig.tags, oneway: 'yes' } });
  }
  const result = buildDividedCorridor({
    id: args.id,
    name: args.name,
    ...(args['name-hi'] ? { nameHi: args['name-hi'] } : {}),
    elements,
    relations,
    southbound: { id: 'sb', name: `${args.name} southbound`, towards: args['towards-south'] ?? 'southbound' },
    northbound: { id: 'nb', name: `${args.name} northbound`, towards: args['towards-north'] ?? 'northbound' },
    builtMs: Date.now(),
  });
  const real = args['source-relation'] ? [Number(args['source-relation'])] : [];
  let corridor = loadCorridor({ ...result.corridor, source: { ...result.corridor.source, osmRelationIds: real } });
  if (args['clip-around']) {
    const [lon, lat] = args['clip-around'].split(',').map(Number);
    if (lon === undefined || lat === undefined || !Number.isFinite(lon) || !Number.isFinite(lat)) throw new Error('--clip-around needs lon,lat');
    corridor = clipCorridor(corridor, lon, lat, Number(args['clip-radius-m'] ?? 1500));
  }
  return {
    result: { ...result, corridor },
    bridged: [`source: OSM ways ${args['divided-ways']!.split('/')[0]!.split(',').join(', ')} (carriageway 1) and ${args['divided-ways']!.split('/')[1]!.split(',').join(', ')} (carriageway 2) (${OSM_ATTRIBUTION})`],
  };
}

async function buildTwoWay(): Promise<{ result: BuildResult; bridged: string[] }> {
  if (!args.id || !args.name) throw new Error('--two-way needs --id and --name');
  if (!!args.ways === !!args.coords) throw new Error('--two-way needs exactly one of --ways or --coords');
  if (args.coords) {
    return {
      result: buildTwoWayCorridor({
        id: args.id,
        name: args.name,
        ...(args['name-hi'] ? { nameHi: args['name-hi'] } : {}),
        coords: lineFromGeoJson(JSON.parse(readFileSync(resolve(args.coords), 'utf8'))),
        attribution: args.attribution ?? 'Kohra Kavach test geometry (GeoJSON supplied by the team)',
        builtMs: Date.now(),
      }),
      bridged: [],
    };
  }
  const wayIds = args.ways!.split(',').map(Number);
  if (wayIds.some((w) => !Number.isInteger(w) || w <= 0)) throw new Error('--ways must be comma-separated OSM way ids');
  const elements: OsmElement[] = [];
  for (const w of wayIds) elements.push(...(await osm(`way/${w}/full.json`, `way-${w}-full.json`)));
  return {
    result: buildTwoWayFromOsm({
      id: args.id,
      name: args.name,
      ...(args['name-hi'] ? { nameHi: args['name-hi'] } : {}),
      elements,
      wayIds,
      builtMs: Date.now(),
    }),
    bridged: [`source: OSM ways ${wayIds.join(', ')} (${OSM_ATTRIBUTION})`],
  };
}

async function main(): Promise<void> {
  const { result, bridged } = args['two-way'] ? await buildTwoWay() : args['divided-ways'] ? await buildDividedFromWays() : await buildYamunaLike();
  printSummary(result, bridged);
  if (args['dry-run']) return;
  mkdirSync(OUT_DIR, { recursive: true });
  const out = join(OUT_DIR, `${result.corridor.id}.json`);
  writeFileSync(out, formatCorridor(result.corridor));
  loadCorridor(readFileSync(out, 'utf8'));
  writeReadme();
  console.log(`\nwrote ${out} (validated) and ${join(OUT_DIR, 'README.md')}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
