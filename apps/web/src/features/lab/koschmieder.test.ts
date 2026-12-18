import { describe, expect, it } from 'vitest';
import {
  CONTRAST_THRESHOLD,
  KOSCHMIEDER_K,
  extinctionPerM,
  fogDensityFor,
  gaussianFogDensityFor,
  transmittance,
  visibilityFromExtinction,
} from './koschmieder';

describe('Koschmieder fog mapping', () => {
  it('uses sigma = 3.912 / V', () => {
    expect(KOSCHMIEDER_K).toBeCloseTo(Math.log(1 / CONTRAST_THRESHOLD), 3);
    expect(extinctionPerM(30)).toBeCloseTo(0.1304, 4);
    expect(extinctionPerM(300)).toBeCloseTo(0.01304, 5);
  });

  it('leaves 2% contrast exactly at the visibility distance', () => {
    for (const v of [20, 30, 50, 120, 300]) {
      expect(transmittance(v, v)).toBeCloseTo(CONTRAST_THRESHOLD, 3);
    }
    expect(transmittance(0, 30)).toBe(1);
  });

  it('round-trips visibility and extinction', () => {
    for (const v of [20, 75, 300])
      expect(visibilityFromExtinction(extinctionPerM(v))).toBeCloseTo(v, 9);
  });

  it('the three.js density is sigma, and the reveal aid draws thinner fog', () => {
    expect(fogDensityFor(50)).toBeCloseTo(extinctionPerM(50), 12);
    expect(fogDensityFor(50, 3)).toBeCloseTo(extinctionPerM(50) / 3, 12);
    expect(fogDensityFor(50, 0.2)).toBeCloseTo(extinctionPerM(50), 12);
  });

  it('the stock Gaussian fog would need sqrt(K)/V to hit 2% at V', () => {
    const rho = gaussianFogDensityFor(40);
    expect(Math.exp(-((rho * 40) ** 2))).toBeCloseTo(CONTRAST_THRESHOLD, 3);
  });

  it('rejects a non-positive visibility', () => {
    expect(() => extinctionPerM(0)).toThrow(RangeError);
    expect(() => extinctionPerM(-5)).toThrow(RangeError);
  });
});
