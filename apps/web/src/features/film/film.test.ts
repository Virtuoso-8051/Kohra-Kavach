import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SHOTS, filmPose } from './filmCamera';
import {
  ALERT_S,
  DELIVERY_S,
  FILM_VEHICLES,
  HERO,
  N,
  TRUCK,
  TRUCK_STOP_S,
  gapOf,
  runFilm,
  sampleFilm,
} from './filmSim';
import { computeFrame, newFrame } from './frame';
import {
  CAPTIONS,
  CHAPTER_NAMES,
  LABELS,
  NARRATION,
  TRANSCRIPT,
  fill,
  filmResult,
} from './strings';
import {
  BEATS,
  CUES,
  CUTS,
  FILM_END_S,
  OUTRO_VOICE_S,
  FX,
  SWAP_S,
  beatAt,
  cueAt,
  filmTimeOfWithSim,
  filmTimeOfWithoutSim,
  presence,
  simClock,
} from './timeline';

describe('film traffic without Kohra Kavach', () => {
  const run = runFilm('without');
  it('piles up: several impacts on screen before the scene changes, the first into the truck', () => {
    // Counted until the fog has closed in completely.
    const onScreen = run.impacts.filter((m) => filmTimeOfWithoutSim(m.t) < FX.whiteout[1]);
    expect(onScreen.length).toBeGreaterThanOrEqual(8);
    expect(onScreen[0]!.hit).toBe(TRUCK);
    // The first impact lands in the driver's-eye shot.
    const first = filmTimeOfWithoutSim(onScreen[0]!.t);
    expect(first).toBeGreaterThan(CUTS.impact + 1);
    expect(first).toBeLessThan(CUTS.pileup - 0.5);
  });
  it('nobody gets an alert and every follower in the first two rows crashes', () => {
    for (let i = 0; i < N; i++) expect(run.alertT[i]).toBe(Infinity);
    for (const id of ['a1', 'a2', 'b1', 'c1']) {
      const i = FILM_VEHICLES.findIndex((v) => v.id === id);
      expect(run.crashT[i]).toBeLessThan(Infinity);
    }
  });
});

describe('film traffic with Kohra Kavach', () => {
  const run = runFilm('with');
  it('has no collision, keeps a visible gap and brakes like a person would', () => {
    expect(run.impacts).toEqual([]);
    let minGap = Infinity;
    let maxDecel = 0;
    for (let t = 0; t <= 33; t += 0.05) {
      const s = sampleFilm(run, t);
      for (let i = 0; i < N; i++) {
        const g = gapOf(run, s, i);
        if (g !== null) minGap = Math.min(minGap, g);
        maxDecel = Math.max(maxDecel, -s.a[i]!);
      }
    }
    expect(minGap).toBeGreaterThan(4);
    expect(maxDecel).toBeLessThan(6);
  });
  it('alerts every follower a quarter of a second after the stop is detected', () => {
    expect(DELIVERY_S).toBeGreaterThanOrEqual(0.19);
    expect(DELIVERY_S).toBeLessThanOrEqual(0.29);
    for (let i = 0; i < N; i++) {
      if (FILM_VEHICLES[i]!.brake) continue;
      expect(run.alertT[i]).toBeCloseTo(ALERT_S, 5);
    }
    expect(ALERT_S).toBeGreaterThan(TRUCK_STOP_S);
  });
  it('the blue car is about 300 m back when its phone speaks', () => {
    expect(Math.round(run.alertDistM[HERO]! / 50) * 50).toBe(300);
    expect(fill(CAPTIONS.spoken.en, { d: 300 })).toBe(
      'आगे गाड़ियाँ रुकी हैं · Stopped vehicles ahead. 300 metres.',
    );
  });
  it('everything is at rest by the end of the film', () => {
    const end = sampleFilm(run, simClock(FILM_END_S).simT);
    for (let i = 0; i < N; i++) expect(end.v[i]!).toBeLessThan(0.3);
  });
  it('is identical on every run (deterministic)', () => {
    const a = sampleFilm(runFilm('with'), 12.34);
    const b = sampleFilm(runFilm('with'), 12.34);
    expect([...a.s]).toEqual([...b.s]);
  });
});

describe('film timeline', () => {
  it('runs about 45 seconds in six beats that tile the film', () => {
    expect(FILM_END_S).toBeGreaterThanOrEqual(44);
    expect(FILM_END_S).toBeLessThanOrEqual(47);
    expect(BEATS.map((b) => b.id)).toEqual([
      'fog',
      'without',
      'reset',
      'how',
      'operator',
      'result',
    ]);
    expect(BEATS[0]!.t0).toBe(0);
    for (let i = 1; i < BEATS.length; i++) expect(BEATS[i]!.t0).toBe(BEATS[i - 1]!.t1);
    expect(BEATS[BEATS.length - 1]!.t1).toBe(FILM_END_S);
    expect(beatAt(25).id).toBe('how');
  });
  it('shows one subtitle at a time, in order, each with English and Hindi text', () => {
    for (let i = 0; i < CUES.length; i++) {
      const c = CUES[i]!;
      expect(c.t1).toBeGreaterThan(c.t0 + 2.5);
      // Readable: no line asks for more than about 15 characters a second.
      if (c.style === 'line') {
        const shown = fill(CAPTIONS[c.id].en, { runs: '16,800', pct: 92 });
        expect(shown.length / (c.t1 - c.t0)).toBeLessThanOrEqual(15);
      }
      if (i > 0) expect(c.t0).toBeGreaterThanOrEqual(CUES[i - 1]!.t1);
      expect(CAPTIONS[c.id].en.length).toBeGreaterThan(10);
      expect(CAPTIONS[c.id].hi.length).toBeGreaterThan(10);
      // Subtitles are one line: short.
      expect(CAPTIONS[c.id].en.length).toBeLessThanOrEqual(90);
    }
    expect(cueAt(3)?.id).toBe('fog');
    expect(cueAt(14)?.id).toBe('reset');
    expect(cueAt(31)?.id).toBe('spoken');
    expect(cueAt(FILM_END_S - 1)).toBeNull();
  });
  it('maps film time to simulation time monotonically, slow during the explanation', () => {
    let last = -1;
    for (let t = SWAP_S; t <= FILM_END_S; t += 0.1) {
      const c = simClock(t);
      expect(c.run).toBe('with');
      expect(c.simT).toBeGreaterThanOrEqual(last);
      last = c.simT;
    }
    expect(simClock(5).run).toBe('without');
    expect(simClock(26).rate).toBeLessThan(0.2);
    expect(simClock(40).rate).toBeGreaterThan(1);
    // The alert is delivered while the fan-out is on screen.
    const alertFilmT = filmTimeOfWithSim(ALERT_S);
    expect(alertFilmT).toBeGreaterThan(FX.downlinks[0]);
    expect(alertFilmT).toBeLessThan(FX.downlinks[2]);
    expect(filmTimeOfWithSim(TRUCK_STOP_S)).toBeCloseTo(16.9, 5);
  });
  it('visual cues fade in and out', () => {
    expect(presence(FX.iotNode, 15)).toBe(0);
    expect(presence(FX.iotNode, 25)).toBe(1);
    expect(presence(FX.iotNode, 40)).toBe(0);
    expect(presence(FX.whiteout, SWAP_S)).toBe(1);
  });
  it('every label and chapter has both languages', () => {
    for (const pair of [...Object.values(LABELS), ...Object.values(CHAPTER_NAMES), ...TRANSCRIPT]) {
      expect(pair.en.trim().length).toBeGreaterThan(0);
      expect(pair.hi.trim().length).toBeGreaterThan(0);
    }
  });
});

describe('film facts', () => {
  it('quotes the real AWS Monte Carlo run: 16,800 runs, 17.4 to 1.46 collisions, 92% fewer', () => {
    const r = filmResult();
    expect(r.runs).toBe(16800);
    expect(r.without).toBeCloseTo(17.4, 2);
    expect(r.with).toBeCloseTo(1.46, 2);
    expect(r.fewerPct).toBe(92);
    expect(r.visibilityM).toBe(30);
  });
  it('names only the services the product really uses', () => {
    const text = [
      ...Object.values(CAPTIONS).map((p) => p.en),
      ...Object.values(LABELS).map((p) => p.en),
      ...TRANSCRIPT.map((p) => p.en),
    ].join(' ');
    for (const name of [
      'AWS IoT Core',
      'MQTT',
      'Amazon Cognito',
      'AWS Lambda',
      'Amazon EventBridge',
      'AWS Step Functions',
      'Amazon SNS',
    ])
      expect(text).toContain(name);
    expect(LABELS.latencySub.en).toContain('190–290 ms');
  });
});

describe('film camera', () => {
  it('shots tile the film without gaps', () => {
    expect(SHOTS[0]!.t0).toBe(0);
    for (let i = 1; i < SHOTS.length; i++) expect(SHOTS[i]!.t0).toBe(SHOTS[i - 1]!.t1);
    expect(SHOTS[SHOTS.length - 1]!.t1).toBeGreaterThanOrEqual(FILM_END_S);
  });
  it('stays above the road, low on the ground shots and high for the overview', () => {
    const f = newFrame();
    for (let t = 0; t <= FILM_END_S; t += 0.25) {
      computeFrame(f, t);
      expect(f.pose.py).toBeGreaterThan(1);
      expect(Number.isFinite(f.pose.pz)).toBe(true);
      expect(f.fogDensity).toBeGreaterThan(0);
    }
    expect(computeFrame(f, 5).pose.py).toBeLessThan(3);
    expect(computeFrame(f, 26).pose.py).toBeGreaterThan(60);
    expect(computeFrame(f, 36).pose.py).toBeGreaterThan(40);
  });
  it('is a pure function of film time', () => {
    const a = computeFrame(newFrame(), 13.37);
    const b = computeFrame(newFrame(), 13.37);
    expect(a.pose).toEqual(b.pose);
    expect([...a.z]).toEqual([...b.z]);
    const p = filmPose(1, () => 0);
    expect(p.shot).toBe('approach');
  });
  it('the fog closes in completely while the scene swaps runs', () => {
    const f = newFrame();
    const thick = computeFrame(f, SWAP_S).fogDensity;
    const normal = computeFrame(f, 5).fogDensity;
    expect(thick).toBeGreaterThan(normal * 4);
  });
});

describe('film sound track', () => {
  interface Manifest {
    endS: number;
    tracks: Record<'en' | 'hi', { file: string; durationS: number; lufs: number; bytes: number }>;
    cues: Array<{
      id: string;
      at: number;
      slotS: number;
      durS: Record<'en' | 'hi', number>;
      tempo: Record<'en' | 'hi', number>;
    }>;
    phoneVoiceAt: number;
  }
  const manifest = JSON.parse(
    readFileSync(new URL('../../../public/film/audio/manifest.json', import.meta.url), 'utf8'),
  ) as Manifest;

  it('was built for this timeline: same length, every line on its subtitle', () => {
    // If this fails, the timeline or the narration changed: run scripts/build-film-audio.ts again.
    expect(manifest.endS).toBe(FILM_END_S);
    for (const lang of ['en', 'hi'] as const) {
      expect(manifest.tracks[lang].durationS).toBeCloseTo(FILM_END_S, 1);
      expect(manifest.tracks[lang].lufs).toBeGreaterThan(-20);
      expect(manifest.tracks[lang].lufs).toBeLessThan(-14);
      expect(manifest.tracks[lang].bytes).toBeLessThan(700_000);
    }
    const narrated = CUES.filter((c) => c.id !== 'spoken');
    expect(manifest.cues.map((c) => c.id)).toEqual([...narrated.map((c) => c.id), 'outro']);
    narrated.forEach((c, i) => {
      const m = manifest.cues[i]!;
      expect(m.at).toBeCloseTo(c.t0 + 0.1, 2);
      for (const lang of ['en', 'hi'] as const) {
        // The line ends before its subtitle leaves, and is never sped up by more than 12%.
        expect(m.at + m.durS[lang] / m.tempo[lang]).toBeLessThanOrEqual(c.t1 + 0.01);
        expect(m.tempo[lang]).toBeLessThanOrEqual(1.12);
      }
    });
    expect(manifest.cues[manifest.cues.length - 1]!.at).toBeCloseTo(OUTRO_VOICE_S, 2);
    const spoken = CUES.find((c) => c.id === 'spoken')!;
    expect(manifest.phoneVoiceAt).toBeGreaterThan(spoken.t0);
    expect(manifest.phoneVoiceAt).toBeLessThan(spoken.t0 + 1);
  });

  it('narrates every subtitle in both languages, with the real result', () => {
    for (const c of CUES) {
      if (c.id === 'spoken') continue;
      expect(NARRATION[c.id].en.length).toBeGreaterThan(10);
      expect(NARRATION[c.id].hi.length).toBeGreaterThan(10);
    }
    const r = filmResult();
    expect(r.runs).toBe(16800);
    expect(NARRATION.result.en).toContain('Sixteen thousand eight hundred');
    expect(r.fewerPct).toBe(92);
    expect(NARRATION.result.en).toContain('ninety-two percent');
    expect(fill(CAPTIONS.result.en, { runs: '16,800', pct: r.fewerPct })).toBe(
      '16,800 simulated fog pile-ups on AWS: 92% fewer collisions.',
    );
  });
});
