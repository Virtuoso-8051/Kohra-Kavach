import { describe, expect, it } from 'vitest';
import { HazardBand, StateSnapshot } from '@kk/core/protocol';
import { MAX_HAZARDS_PER_BAND, buildSnapshot } from '../src/lib/state.js';
import { NOW, NOW_S, flowItem, fogBandItem, fogStationsItem, hazardItem, hazardState } from './fixtures.js';

const empty = { hazards: [], flow: [], fog: [] };

describe('buildSnapshot', () => {
  it('returns an empty, valid snapshot for empty tables', () => {
    const { snapshot, skipped } = buildSnapshot(empty, NOW);
    expect(snapshot).toEqual({ tMs: NOW, hazardBands: [], flows: [], fog: [] });
    expect(skipped).toEqual([]);
    expect(StateSnapshot.safeParse(snapshot).success).toBe(true);
  });

  it('groups active hazards into HazardBands and drops cleared, expired and invalid ones', () => {
    const a = hazardState({ hazardId: 'hz-aaa', tailChainageM: 84_300, headChainageM: 84_350, updatedMs: NOW - 5_000 });
    const b = hazardState({ hazardId: 'hz-bbb', tailChainageM: 84_100, headChainageM: 84_200, updatedMs: NOW - 2_000 });
    const otherBand = hazardState({ hazardId: 'hz-ccc', band: 43, tailChainageM: 86_100, headChainageM: 86_150 });
    const otherCw = hazardState({ hazardId: 'hz-ddd', cw: 'sb' });
    const cleared = hazardState({ hazardId: 'hz-cleared', status: 'CLEARED' });
    const expiredByState = hazardState({ hazardId: 'hz-old1', expiresMs: NOW - 1 });
    const { snapshot, skipped } = buildSnapshot(
      {
        ...empty,
        hazards: [
          hazardItem(a),
          hazardItem(b),
          hazardItem(otherBand),
          hazardItem(otherCw),
          hazardItem(cleared),
          hazardItem(expiredByState),
          hazardItem(hazardState({ hazardId: 'hz-old2' }), NOW_S - 1),
          { pk: 'yamuna-exp#nb', sk: 'broken', state: { nope: true }, expiresAt: NOW_S + 10 },
          { ...hazardItem(hazardState({ hazardId: 'hz-wrongkey' })), pk: 'yamuna-exp#sb' },
          'not an object',
        ],
      },
      NOW,
    );

    expect(snapshot.hazardBands.map((hb) => [hb.cw, hb.band, hb.hazards.map((h) => h.hazardId)])).toEqual([
      ['nb', 42, ['hz-bbb', 'hz-aaa']], // sorted by tail chainage
      ['nb', 43, ['hz-ccc']],
      ['sb', 42, ['hz-ddd']],
    ]);
    expect(snapshot.hazardBands[0]?.publishedMs).toBe(NOW - 2_000);
    expect(skipped.map((s) => s.reason)).toEqual(['invalid item', 'invalid item', 'invalid item']);
    expect(StateSnapshot.safeParse(snapshot).success).toBe(true);
  });

  it(`keeps the ${MAX_HAZARDS_PER_BAND} most recent hazards when a band overflows`, () => {
    const many = Array.from({ length: MAX_HAZARDS_PER_BAND + 3 }, (_, i) =>
      hazardItem(hazardState({ hazardId: `hz-${String(i).padStart(3, '0')}`, updatedMs: NOW - 100_000 + i })),
    );
    const { snapshot, skipped } = buildSnapshot({ ...empty, hazards: many }, NOW);
    const ids = snapshot.hazardBands[0]?.hazards.map((h) => h.hazardId) ?? [];
    expect(ids).toHaveLength(MAX_HAZARDS_PER_BAND);
    expect(ids).not.toContain('hz-000');
    expect(skipped.filter((s) => s.reason === 'band over capacity').map((s) => s.key)).toEqual(['hz-002', 'hz-001', 'hz-000']);
    expect(StateSnapshot.safeParse(snapshot).success).toBe(true);
  });

  it('matches the HazardBand contract limit', () => {
    const band = (n: number) => ({
      v: 1,
      type: 'hazband',
      corridor: 'yamuna-exp',
      cw: 'nb',
      band: 42,
      hazards: Array.from({ length: n }, (_, i) => hazardState({ hazardId: `hz-${String(i).padStart(3, '0')}` })),
      publishedMs: NOW,
    });
    expect(HazardBand.safeParse(band(MAX_HAZARDS_PER_BAND)).success).toBe(true);
    expect(HazardBand.safeParse(band(MAX_HAZARDS_PER_BAND + 1)).success).toBe(false);
  });

  it('assembles FlowState per carriageway with shockwaves, dropping expired bands', () => {
    const { snapshot, skipped } = buildSnapshot(
      {
        ...empty,
        flow: [
          flowItem({ band: 43, condition: 'FREE', meanSpeedMps: 22, shockwaveSpeedMps: undefined, tMs: NOW - 1_000 }),
          flowItem({ band: 42 }),
          flowItem({ band: 44, expiresAt: NOW_S - 5 }),
          flowItem({ cw: 'sb', band: 10, condition: 'SLOW', meanSpeedMps: 12, windowS: 60 }),
          { ...flowItem(), sk: 99 }, // sort key disagrees with band
        ],
      },
      NOW,
    );
    expect(snapshot.flows).toEqual([
      {
        v: 1,
        type: 'flow',
        corridor: 'yamuna-exp',
        cw: 'nb',
        windowS: 30,
        tMs: NOW - 1_000,
        bands: [
          { band: 42, meanSpeedMps: 5.2, n: 12, condition: 'JAM' },
          { band: 43, meanSpeedMps: 22, n: 12, condition: 'FREE' },
        ],
        shockwaves: [{ band: 42, speedMps: -4.5 }],
      },
      {
        v: 1,
        type: 'flow',
        corridor: 'yamuna-exp',
        cw: 'sb',
        windowS: 60,
        tMs: NOW - 2_000,
        bands: [{ band: 10, meanSpeedMps: 12, n: 12, condition: 'SLOW' }],
        shockwaves: [{ band: 10, speedMps: -4.5 }],
      },
    ]);
    expect(skipped).toEqual([{ table: 'flow', reason: 'invalid item', key: 'yamuna-exp#nb|99' }]);
    expect(StateSnapshot.safeParse(snapshot).success).toBe(true);
  });

  it('assembles FogState per corridor with bands and METAR stations', () => {
    const { snapshot } = buildSnapshot(
      {
        ...empty,
        fog: [
          fogBandItem({ cw: 'sb', band: 3, visibilityM: 150, category: 'DENSE' }),
          fogBandItem(),
          fogBandItem({ band: 41, expiresAt: NOW_S }),
          fogStationsItem(),
        ],
      },
      NOW,
    );
    expect(snapshot.fog).toHaveLength(1);
    const fog = snapshot.fog[0];
    expect(fog?.tMs).toBe(NOW - 30_000);
    expect(fog?.bands.map((b) => [b.cw, b.band, b.category])).toEqual([
      ['nb', 42, 'VERY_DENSE'],
      ['sb', 3, 'DENSE'],
    ]);
    expect(fog?.stations.map((s) => s.icao)).toEqual(['VIAG']);
    expect(StateSnapshot.safeParse(snapshot).success).toBe(true);
  });

  it('emits a FogState for stations alone and skips invalid fog items', () => {
    const { snapshot, skipped } = buildSnapshot(
      { ...empty, fog: [fogStationsItem(), fogBandItem({ category: 'PEA_SOUP' }), fogStationsItem({ pk: 'other' })] },
      NOW,
    );
    expect(snapshot.fog).toHaveLength(1);
    expect(snapshot.fog[0]?.bands).toEqual([]);
    expect(skipped.map((s) => s.reason)).toEqual(['invalid item', 'invalid stations item']);
  });
});
