import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  METRES_PER_STATUTE_MILE,
  bandCentreM,
  estimateFog,
  fogCategory,
  fogLikely,
  fogParams,
  fuseVisibility,
  idwVisibility,
  knotsToMps,
  metarVisibToM,
  openMeteoTimeToMs,
  parseMetarJson,
  parseOpenMeteoHourly,
  rawMetarVisibilityM,
  sourceEstimatesAt,
  statuteMilesToM,
} from '../src/fog/index.js';
import type { ModelPoint } from '../src/fog/index.js';
import { buildCumulative } from '../src/geo/index.js';
import { Corridor, FogState } from '../src/protocol/index.js';
import type { FogStation } from '../src/protocol/index.js';

const metarJson: unknown = JSON.parse(readFileSync(new URL('./fixtures/metar-sample.json', import.meta.url), 'utf8'));
const OBS_MS = 1_797_517_800_000; // 2026-12-17 14:30 UTC (20:00 IST)
const NOW = OBS_MS + 10 * 60_000;

describe('fog: unit conversions', () => {
  it('statute miles and knots', () => {
    expect(METRES_PER_STATUTE_MILE).toBe(1609.344);
    expect(statuteMilesToM(0.43)).toBeCloseTo(692.018, 3);
    expect(knotsToMps(10)).toBeCloseTo(5.144444, 6);
  });

  it('METAR visib: numbers, "10+", "6+", fractions; garbage -> null', () => {
    expect(metarVisibToM(1.24)).toBeCloseTo(1995.587, 3);
    expect(metarVisibToM('10+')).toBeCloseTo(16093.44, 6);
    expect(metarVisibToM('6+')).toBeCloseTo(9656.064, 6);
    expect(metarVisibToM('1/2')).toBeCloseTo(804.672, 6);
    expect(metarVisibToM('1 1/2')).toBeCloseTo(2414.016, 6);
    expect(metarVisibToM('P6SM')).toBeCloseTo(9656.064, 6);
    expect(metarVisibToM('abc')).toBeNull();
    expect(metarVisibToM(null)).toBeNull();
    expect(metarVisibToM(-1)).toBeNull();
  });

  it('raw METAR visibility group in metres (after the wind group)', () => {
    expect(rawMetarVisibilityM('METAR VIAG 171430Z 00000KT 0700 R05/0900 FG NSC 13/13 Q1018 NOSIG')).toBe(700);
    expect(rawMetarVisibilityM('VIDP 171430Z 27004KT 2700 HZ NSC 16/11 Q1017')).toBe(2700);
    expect(rawMetarVisibilityM('VILK 171430Z 24008KT 200V280 1500 BR')).toBe(1500);
    expect(rawMetarVisibilityM('VIJP 171430Z 36005KT 9999 NSC 15/04 Q1018')).toBe(9999);
    expect(rawMetarVisibilityM('VEBN 171430Z 32003KT CAVOK 11/09 Q1019')).toBe(10000);
    expect(rawMetarVisibilityM('VIDX 171430Z 05010G20KT 0050NDV FG')).toBe(50);
    expect(rawMetarVisibilityM('KJFK 171451Z 31012KT 10SM FEW250 03/M08 A3012')).toBeNull();
    expect(rawMetarVisibilityM('garbage')).toBeNull();
  });
});

describe('fog: METAR fixture (aviationweather.gov data API JSON)', () => {
  const res = parseMetarJson(metarJson);

  it('keeps the latest observation per station, prefers rawOb metres, converts wind', () => {
    expect(res.stations.map((s) => s.icao)).toEqual(['VEBN', 'VIAG', 'VIDP', 'VILK']);
    const viag = res.stations.find((s) => s.icao === 'VIAG')!;
    expect(viag).toEqual({ icao: 'VIAG', lat: 27.1558, lon: 77.9608, visibilityM: 700, tempC: 13, dewpointC: 13, windMps: 0, obsMs: OBS_MS });
    const vidp = res.stations.find((s) => s.icao === 'VIDP')!;
    expect(vidp.visibilityM).toBe(2700);
    expect(vidp.windMps).toBeCloseTo(4 * 1852 / 3600, 9);
    expect(res.stations.find((s) => s.icao === 'VEBN')?.visibilityM).toBe(10000);
  });

  it('lists rejected records without throwing', () => {
    expect(res.rejected).toEqual([
      { id: 'VIDD', reason: 'no temperature/dew point' },
      { id: '#6', reason: 'malformed record' },
    ]);
    expect(parseMetarJson({ not: 'array' }).rejected[0]?.reason).toBe('not an array');
    expect(parseMetarJson(JSON.stringify(metarJson)).stations).toHaveLength(4);
  });

  it('falls back to visib in statute miles when rawOb has no metres group', () => {
    const r = parseMetarJson([{ icaoId: 'KJFK', lat: 40.64, lon: -73.78, obsTime: 1797517800, visib: '10+', temp: 3, dewp: -8, wspd: 12, rawOb: 'KJFK 171451Z 31012KT 10SM FEW250 03/M08 A3012' }]);
    expect(r.stations[0]?.visibilityM).toBeCloseTo(16093.44, 6);
  });
});

describe('fog: dew-point spread test and IMD categories', () => {
  it('fog likely when T - Td <= 1 °C and wind < 3 m/s', () => {
    expect(fogLikely(13, 13, 0)).toBe(true);
    expect(fogLikely(13, 12, 2.9)).toBe(true);
    expect(fogLikely(13, 11.9, 0)).toBe(false);
    expect(fogLikely(13, 13, 3)).toBe(false);
  });

  it('category boundaries: <50 VERY_DENSE, 50-200 DENSE, 200-500 MODERATE, 500-1000 SHALLOW, >=1000 CLEAR', () => {
    const cases: Array<[number, string]> = [
      [0, 'VERY_DENSE'], [49.9, 'VERY_DENSE'], [50, 'DENSE'], [199.9, 'DENSE'], [200, 'MODERATE'],
      [499.9, 'MODERATE'], [500, 'SHALLOW'], [999.9, 'SHALLOW'], [1000, 'CLEAR'], [20000, 'CLEAR'],
    ];
    for (const [v, c] of cases) expect(fogCategory(v)).toBe(c);
  });

  it('property: category severity is monotone in visibility', () => {
    const rank = { VERY_DENSE: 4, DENSE: 3, MODERATE: 2, SHALLOW: 1, CLEAR: 0 } as const;
    fc.assert(
      fc.property(fc.double({ min: 0, max: 5000, noNaN: true }), fc.double({ min: 0, max: 5000, noNaN: true }), (a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        expect(rank[fogCategory(lo)]).toBeGreaterThanOrEqual(rank[fogCategory(hi)]);
      }),
    );
  });
});

describe('fog: IDW (1/d²) and inverse-variance fusion', () => {
  it('equal weights inside the 1 km floor: log-space gives the geometric mean, linear the arithmetic', () => {
    const pts = [
      { lat: 27.0, lon: 77.0, visibilityM: 700 },
      { lat: 27.001, lon: 77.0, visibilityM: 2800 },
    ];
    expect(idwVisibility(pts, 27.0005, 77.0)?.visibilityM).toBeCloseTo(1400, 6);
    expect(idwVisibility(pts, 27.0005, 77.0, fogParams({ idwLogSpace: false }))?.visibilityM).toBeCloseTo(1750, 6);
  });

  it('golden: stations at d and 2d weigh 4:1 -> 700 x 4^(1/5)... exp((4 ln 700 + ln 2800) / 5) = 923.66 m', () => {
    // Both on the same meridian north of the query point: distances 0.1° and 0.2° of latitude.
    const pts = [
      { lat: 27.1, lon: 77.0, visibilityM: 700 },
      { lat: 27.2, lon: 77.0, visibilityM: 2800 },
    ];
    expect(idwVisibility(pts, 27.0, 77.0)?.visibilityM).toBeCloseTo(923.6555, 3);
  });

  it('ignores stations beyond 150 km; none in range -> null', () => {
    expect(idwVisibility([{ lat: 30, lon: 77, visibilityM: 100 }], 27, 77)).toBeNull();
  });

  it('golden fusion: METAR 700 m (u 0.2) + CROWD 100 m (u 1.5) -> 650.0 m, +-127.3 m, confidence 0.836', () => {
    // s1 = ln 1.2, s2 = ln 2.5; ln V = (ln700/s1² + ln100/s2²) / (1/s1² + 1/s2²); s = 1/sqrt(sum)
    const f = fuseVisibility([
      { source: 'CROWD', visibilityM: 100, relUncertainty: 1.5 },
      { source: 'METAR', visibilityM: 700, relUncertainty: 0.2 },
    ])!;
    expect(f.visibilityM).toBeCloseTo(649.9995, 3);
    expect(f.uncertaintyM).toBeCloseTo(127.2704, 3);
    expect(f.confidence).toBeCloseTo(0.83626, 4);
    expect(f.sources).toEqual(['METAR', 'CROWD']);
    expect(fuseVisibility([])).toBeNull();
  });

  it('property: fused visibility lies between the smallest and largest source', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ v: fc.double({ min: 10, max: 20000, noNaN: true }), u: fc.double({ min: 0.01, max: 5, noNaN: true }) }), { minLength: 1, maxLength: 6 }),
        (xs) => {
          const f = fuseVisibility(xs.map((x) => ({ source: 'MODEL' as const, visibilityM: x.v, relUncertainty: x.u })))!;
          const vs = xs.map((x) => x.v);
          expect(f.visibilityM).toBeGreaterThanOrEqual(Math.min(...vs) * (1 - 1e-9));
          expect(f.visibilityM).toBeLessThanOrEqual(Math.max(...vs) * (1 + 1e-9));
          expect(f.confidence).toBeGreaterThan(0);
          expect(f.confidence).toBeLessThanOrEqual(1);
        },
      ),
    );
  });

  it('the dew-point test distrusts a high model visibility and adds a weak fog hint', () => {
    const model: ModelPoint[] = [{ lat: 27.6, lon: 77.6, visibilityM: 6600, tempC: 13.5, dewpointC: 12.8, windMps: 1, tMs: NOW }];
    const est = sourceEstimatesAt(27.6, 77.6, [], model, 0);
    expect(est).toEqual([
      { source: 'MODEL', visibilityM: 6600, relUncertainty: 10 },
      { source: 'MODEL', visibilityM: 800, relUncertainty: 2 },
    ]);
    const dry = sourceEstimatesAt(27.6, 77.6, [], [{ ...model[0]!, dewpointC: 5 }], 0);
    expect(dry).toEqual([{ source: 'MODEL', visibilityM: 6600, relUncertainty: 0.8 }]);
  });
});

describe('fog: Open-Meteo hourly parsing', () => {
  const doc = {
    latitude: 27.6,
    longitude: 77.6,
    utc_offset_seconds: 19800,
    timezone: 'Asia/Kolkata',
    hourly_units: { time: 'iso8601', visibility: 'm', temperature_2m: '°C', dew_point_2m: '°C', wind_speed_10m: 'km/h' },
    hourly: {
      time: ['2026-12-17T19:00', '2026-12-17T20:00', '2026-12-17T21:00'],
      visibility: [7200, 6600, 5800],
      temperature_2m: [14.1, 13.5, 13.0],
      dew_point_2m: [12.9, 12.8, 12.6],
      wind_speed_10m: [5.4, 3.6, 3.6],
    },
  };

  it('local ISO time minus the UTC offset; picks the hour nearest now; wind km/h -> m/s', () => {
    expect(openMeteoTimeToMs('2026-12-17T20:00', 19800)).toBe(OBS_MS);
    expect(openMeteoTimeToMs(1797517800, 0)).toBe(OBS_MS);
    expect(openMeteoTimeToMs('bad', 0)).toBeNull();
    const m = parseOpenMeteoHourly(doc, NOW)!;
    expect(m).toEqual({ lat: 27.6, lon: 77.6, visibilityM: 6600, tempC: 13.5, dewpointC: 12.8, windMps: 1, tMs: OBS_MS });
    expect(parseOpenMeteoHourly({ ...doc, hourly_units: { wind_speed_10m: 'm/s' } }, NOW)?.windMps).toBe(3.6);
    expect(parseOpenMeteoHourly({ nope: 1 }, NOW)).toBeNull();
  });
});

describe('fog: estimateFog over a corridor', () => {
  // A 5 km two-carriageway road due north from 27.30 N, 77.70 E (about 21-26 km north-west of Agra airport).
  const north: Array<[number, number]> = [[77.7, 27.3], [77.7, 27.345]];
  const cum = buildCumulative(north);
  const len = cum[cum.length - 1]!;
  const corridor = Corridor.parse({
    v: 1,
    id: 'test-road',
    name: 'Test road',
    kind: 'TWO_WAY',
    bandLengthM: 2000,
    carriageways: [
      { id: 'fwd', name: 'Test road', towards: 'north', lengthM: len, coords: north, cumM: cum },
      { id: 'rev', name: 'Test road', towards: 'south', lengthM: len, coords: [...north].reverse(), cumM: cum },
    ],
    exclusions: [],
    bbox: [77.69, 27.29, 77.71, 27.35],
    source: { osmRelationIds: [], builtMs: 1_766_000_000_000, attribution: 'test' },
  });
  const stations: FogStation[] = parseMetarJson(metarJson).stations;
  const model: ModelPoint[] = [{ lat: 27.6, lon: 77.6, visibilityM: 6600, tempC: 13.5, dewpointC: 12.8, windMps: 1, tMs: OBS_MS }];
  const P100 = fogParams({ idwMaxDistanceM: 100_000 });

  it('band centres are clipped to the carriageway', () => {
    expect(bandCentreM(0, 5004)).toBe(1000);
    expect(bandCentreM(2, 5004)).toBe(4502);
  });

  it('METAR (Agra 700 m FG) dominates a high model value: SHALLOW fog on every band, schema-valid', () => {
    const fs = estimateFog({ corridor, stations, model, nowMs: NOW }, P100);
    expect(FogState.safeParse(fs).success).toBe(true);
    expect(fs.bands).toHaveLength(6);
    expect(fs.stations.map((s) => s.icao)).toEqual(['VIAG']);
    for (const b of fs.bands) {
      expect(b.sources).toEqual(['METAR', 'MODEL']);
      expect(b.category).toBe('SHALLOW');
      expect(b.visibilityM).toBeGreaterThan(650);
      expect(b.visibilityM).toBeLessThan(800);
      expect(b.uncertaintyM).toBeGreaterThan(0);
    }
  });

  it('stale METARs are dropped: model + fog hint only, with lower confidence', () => {
    const fresh = estimateFog({ corridor, stations, model, nowMs: NOW }, P100);
    const stale = estimateFog({ corridor, stations, model, nowMs: OBS_MS + 7_200_001 }, P100);
    expect(stale.stations).toEqual([]);
    expect(stale.bands[0]?.sources).toEqual(['MODEL']);
    expect(stale.bands[0]!.confidence).toBeLessThan(fresh.bands[0]!.confidence);
  });

  it('crowd taps pull their band down and add CROWD', () => {
    const fs = estimateFog({ corridor, stations, model, crowd: [{ cw: 'fwd', band: 1, fogTaps: 4 }], nowMs: NOW }, P100);
    const b1 = fs.bands.find((b) => b.cw === 'fwd' && b.band === 1)!;
    const b0 = fs.bands.find((b) => b.cw === 'fwd' && b.band === 0)!;
    expect(b1.sources).toEqual(['METAR', 'MODEL', 'CROWD']);
    expect(b1.visibilityM).toBeLessThan(b0.visibilityM);
  });

  it('no sources -> no bands', () => {
    expect(estimateFog({ corridor, stations: [], nowMs: NOW }).bands).toEqual([]);
  });
});
