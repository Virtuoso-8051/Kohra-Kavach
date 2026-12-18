import { describe, expect, it } from 'vitest';
import { approximateLocationFromTimeZone, isNightAt, sunTimes } from '../src/lib/solar';

const MIN = 60_000;

/** Minutes after local midnight for an epoch time in a fixed UTC offset (hours). */
function localMinutes(ms: number, offsetHours: number): number {
  const d = new Date(ms + offsetHours * 3_600_000);
  return d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
}

describe('sunTimes', () => {
  it('New Delhi, 17 Dec 2026: sunrise about 07:07, sunset about 17:27 IST', () => {
    const noonIst = Date.parse('2026-12-17T12:00:00+05:30');
    const sun = sunTimes(noonIst, 28.6139, 77.209);
    expect(sun.polar).toBeNull();
    expect(Math.abs(localMinutes(sun.sunriseMs!, 5.5) - (7 * 60 + 7))).toBeLessThan(6);
    expect(Math.abs(localMinutes(sun.sunsetMs!, 5.5) - (17 * 60 + 27))).toBeLessThan(6);
  });

  it('London, 21 Jun 2026: sunrise about 03:43, sunset about 20:21 UTC', () => {
    const sun = sunTimes(Date.parse('2026-06-21T12:00:00Z'), 51.5074, -0.1278);
    expect(Math.abs(localMinutes(sun.sunriseMs!, 0) - (3 * 60 + 43))).toBeLessThan(6);
    expect(Math.abs(localMinutes(sun.sunsetMs!, 0) - (20 * 60 + 21))).toBeLessThan(6);
  });

  it('handles polar night and midnight sun', () => {
    expect(sunTimes(Date.parse('2026-12-21T12:00:00Z'), 78.2, 15.6).polar).toBe('night');
    expect(sunTimes(Date.parse('2026-06-21T12:00:00Z'), 78.2, 15.6).polar).toBe('day');
  });

  it('picks the solar noon nearest to the query time', () => {
    const t = Date.parse('2026-12-17T23:30:00+05:30');
    const sun = sunTimes(t, 27.6, 77.6);
    expect(Math.abs(sun.solarNoonMs - t)).toBeLessThanOrEqual(12.5 * 60 * MIN);
  });
});

describe('isNightAt (Mathura)', () => {
  const lat = 27.6;
  const lon = 77.6;
  it('is day at noon and night late evening and before dawn', () => {
    expect(isNightAt(Date.parse('2026-12-17T12:00:00+05:30'), lat, lon)).toBe(false);
    expect(isNightAt(Date.parse('2026-12-17T19:00:00+05:30'), lat, lon)).toBe(true);
    expect(isNightAt(Date.parse('2026-12-18T04:30:00+05:30'), lat, lon)).toBe(true);
    expect(isNightAt(Date.parse('2026-12-18T08:00:00+05:30'), lat, lon)).toBe(false);
  });
});

describe('approximateLocationFromTimeZone', () => {
  it('maps IST to the demo corridor and other zones to a longitude', () => {
    expect(approximateLocationFromTimeZone('Asia/Kolkata', 330)).toEqual({ lat: 27.6, lon: 77.6 });
    expect(approximateLocationFromTimeZone('Europe/Berlin', 60).lon).toBe(15);
  });
});
