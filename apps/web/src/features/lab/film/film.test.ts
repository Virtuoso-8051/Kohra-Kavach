import { describe, expect, it } from 'vitest';
import { filmPose, filmVisibility } from './filmCamera';
import {
  FILM_END_S,
  FILM_VEHICLES,
  YOU,
  gapOf,
  riskOf,
  runFilm,
  sampleFilm,
  ttcOf,
} from './filmSim';

describe('story film traffic', () => {
  const run = runFilm();
  it('never overlaps vehicles and everything is at rest at the end', () => {
    for (let t = 0; t <= FILM_END_S; t += 0.25) {
      const s = sampleFilm(run, t);
      for (let i = 0; i < run.n; i++) {
        const g = gapOf(run, s, i);
        if (g !== null) expect(g).toBeGreaterThan(0.5);
      }
    }
    const end = sampleFilm(run, FILM_END_S);
    for (let i = 0; i < run.n; i++) expect(end.v[i]!).toBeLessThan(0.05);
  });
  it('the truck brakes at 8 s and the "You" car is still closing in the aerial shot', () => {
    expect(sampleFilm(run, 7).v[0]!).toBeGreaterThan(15);
    expect(sampleFilm(run, 13).v[0]!).toBeLessThan(0.05);
    const s = sampleFilm(run, 21.5);
    expect(s.v[YOU]! * 3.6).toBeGreaterThan(30);
    expect(riskOf(ttcOf(run, s, YOU))).toBe('high');
  });
  it('shows all three risk levels in the aerial shot', () => {
    const seen = new Set<string>();
    for (let t = 20; t <= 38; t += 0.5) {
      const s = sampleFilm(run, t);
      for (let i = 0; i < run.n; i++) seen.add(riskOf(ttcOf(run, s, i)));
    }
    expect([...seen].sort()).toEqual(['high', 'low', 'medium']);
  });
  it('risk thresholds: red under 6 s, amber 6 to 12 s, green above', () => {
    expect(riskOf(5.9)).toBe('high');
    expect(riskOf(6)).toBe('medium');
    expect(riskOf(12)).toBe('low');
    expect(riskOf(Infinity)).toBe('low');
  });
  it('has the vehicles the film refers to', () => {
    expect(FILM_VEHICLES[YOU]!.label).toBe('V-104');
  });
});

describe('story film camera', () => {
  it('starts low behind the first follower and ends high above the queue', () => {
    const a = filmPose(0, 528);
    const b = filmPose(46, 725);
    expect(a.py).toBeLessThan(3);
    expect(b.py).toBeGreaterThan(35);
    expect(filmVisibility(30)).toBeGreaterThan(filmVisibility(2) * 3);
  });
});
