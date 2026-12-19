import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CarriagewayId, CorridorId, TimeResponse, parseTopic, topics } from '@kk/core/protocol';
import { handler as timeHandler } from '../src/api/time.js';
import { handler as corridorsHandler } from '../src/api/corridors.js';
import { CORRIDORS, CORRIDOR_GEOMETRY, CorridorList, ZONES, carriagewayPairs, corridorById, isZoneStreet, loadCorridorDir } from '../src/lib/corridors.js';
import { loadCorridor } from '@kk/core/geo';
import { NOW, context, httpEvent, parseBody } from './fixtures.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /v1/time', () => {
  it('returns the server clock, never cached', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const res = await timeHandler(httpEvent(), context);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(TimeResponse.parse(parseBody(res))).toEqual({ serverMs: NOW });
  });
});

describe('GET /v1/corridors', () => {
  it('returns the catalogue, valid against the contract and cacheable', async () => {
    const res = await corridorsHandler(httpEvent(), context);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    const body = CorridorList.parse(parseBody(res));
    expect(body.corridors.map((c) => c.id)).toEqual(CORRIDORS.map((c) => c.id));
  });

  it('catalogue ids are valid protocol ids and build parseable topics', () => {
    const ids = new Set<string>();
    for (const c of CORRIDORS) {
      expect(CorridorId.safeParse(c.id).success).toBe(true);
      expect(ids.has(c.id)).toBe(false);
      ids.add(c.id);
      const cwIds = c.carriageways.map((cw) => cw.id);
      expect(new Set(cwIds).size).toBe(cwIds.length);
      for (const cw of cwIds) {
        expect(CarriagewayId.safeParse(cw).success).toBe(true);
        expect(parseTopic(topics.haz(c.id, cw, 0))).toEqual({ kind: 'haz', corridor: c.id, cw, band: 0 });
      }
    }
  });
});

describe('corridor catalogue', () => {
  const repoFiles = readdirSync(new URL('../../data/corridors/', import.meta.url)).filter((f) => f.endsWith('.json'));

  it('contains every committed data/corridors/*.json file, none hard-coded', () => {
    expect(CORRIDOR_GEOMETRY.map((c) => `${c.id}.json`).sort()).toEqual([...repoFiles].sort());
    for (const id of ['yamuna-exp', 'test-highway-a', 'test-highway-b']) expect(corridorById(id)?.id).toBe(id);
  });

  it('serves nodal-zone streets lazily, outside the swept catalogue', () => {
    const zone = ZONES.find((z) => z.id === 'nodal-zone-1')!;
    expect(zone.corridorIds).toEqual(expect.arrayContaining(['test-highway-a', 'test-highway-b', 'z1-s0001']));
    expect(zone.corridorIds.length).toBeGreaterThan(200);
    // Not in the catalogue: no per-street fog run, tick sweep or state query.
    expect(CORRIDORS.some((c) => c.id.startsWith('z1-'))).toBe(false);
    expect(carriagewayPairs().some((p) => p.corridor.startsWith('z1-'))).toBe(false);
    expect(isZoneStreet('z1-s0001')).toBe(true);
    expect(isZoneStreet('test-highway-b')).toBe(false);
    expect(isZoneStreet('z1-s9999')).toBe(false);
    const street = corridorById('z1-s0001')!;
    expect(street.id).toBe('z1-s0001');
    expect(street.carriageways.length).toBeGreaterThanOrEqual(1);
    expect(loadCorridor(street).id).toBe('z1-s0001');
    expect(corridorById('z1-s9999')).toBeUndefined();
    // Every listed street resolves.
    for (const id of zone.corridorIds) expect(corridorById(id)?.id).toBe(id);
  });

  it('loads only *.json files from a directory and names a bad file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kk-corridors-'));
    try {
      const url = pathToFileURL(`${dir}/`);
      const one = CORRIDOR_GEOMETRY[0]!;
      writeFileSync(join(dir, 'a.json'), JSON.stringify(one));
      writeFileSync(join(dir, 'README.md'), '# not a corridor');
      writeFileSync(join(dir, 'index.json'), '{"corridors":[]}');
      expect(loadCorridorDir(url).map((c) => c.id)).toEqual([one.id]);
      writeFileSync(join(dir, 'b.json'), '{"id":"broken"}');
      expect(() => loadCorridorDir(url)).toThrow(/b\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
