import { afterEach, describe, expect, it, vi } from 'vitest';
import { CarriagewayId, CorridorId, TimeResponse, parseTopic, topics } from '@kk/core/protocol';
import { handler as timeHandler } from '../src/api/time.js';
import { handler as corridorsHandler } from '../src/api/corridors.js';
import { CORRIDORS, CorridorList } from '../src/lib/corridors.js';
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
