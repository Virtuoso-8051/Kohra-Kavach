import { describe, expect, it } from 'vitest';
import type { CollisionEvent } from '@kk/core/sim';
import awsResult from './data/aws-monte-carlo.json';
import { buildChart, headlineStat } from './chartData';
import { parseResult } from './mcApi';
import {
  BURST_SECONDS,
  MAX_DUST,
  MAX_SPARKS,
  SPARKS_PER_EVENT,
  createParticleBuffers,
  fillBursts,
} from './scene/effects';
import { chasePose, flyInPose, overheadPose } from './scene/camera';
import {
  STORY_CAPTIONS,
  STORY_END_S,
  STORY_START_S,
  STORY_WALL_S,
  captionAt,
  storyCameraAt,
  storyFogFactor,
} from './story';

const event = (tS: number, xM = 2300): CollisionEvent => ({
  tS,
  followerId: 1,
  leaderId: 2,
  lane: 1,
  deltaVMps: 9,
  xM,
  followerClass: 'CAR',
  leaderClass: 'TRUCK',
});

describe('bundled AWS Monte Carlo result', () => {
  const doc = parseResult(awsResult);
  it('is the 16,800-run result and parses with the core schema', () => {
    expect(doc).not.toBeNull();
    expect(doc!.totalRuns).toBe(16800);
    expect((awsResult as { runId: string }).runId).toBe('mc-202612181039-3effa0ce');
  });
  it('shows 17.4 to 1.46 collisions at V = 30 m, 0% to 100% adoption', () => {
    const s = headlineStat(doc!.aggregate, 20)!;
    expect(s.visibilityM).toBe(30);
    expect(s.from).toBeCloseTo(17.4, 1);
    expect(s.to).toBeCloseTo(1.46, 2);
    expect(s.relativeChange!).toBeLessThan(-0.9);
  });
  it('charts four visibilities over seven adoption levels', () => {
    const c = buildChart(doc!.aggregate);
    expect(c.visibilities).toEqual([30, 40, 50, 100]);
    expect(c.rows).toHaveLength(7);
    expect(c.densities).toEqual([12, 20, 28]);
  });
});

describe('crash particles', () => {
  const lane = () => 0;
  const fade = { r: 0.8, g: 0.8, b: 0.8 };
  it('are a pure function of time and live for BURST_SECONDS', () => {
    const buf = createParticleBuffers();
    const events = [event(10)];
    expect(fillBursts(events, 9.9, lane, fade, buf)).toEqual({ sparks: 0, dust: 0 });
    const mid = fillBursts(events, 10.5, lane, fade, buf);
    expect(mid.sparks).toBe(SPARKS_PER_EVENT);
    const snapshot = Array.from(buf.sparkPos.slice(0, 9));
    fillBursts(events, 10.5, lane, fade, buf);
    expect(Array.from(buf.sparkPos.slice(0, 9))).toEqual(snapshot);
    expect(fillBursts(events, 10 + BURST_SECONDS + 0.01, lane, fade, buf).sparks).toBe(0);
  });
  it('never exceed the buffers and stay above the ground', () => {
    const buf = createParticleBuffers();
    const many = Array.from({ length: 40 }, (_, i) => event(10 + i * 0.01, 2000 + i));
    const r = fillBursts(many, 10.6, lane, fade, buf);
    expect(r.sparks).toBeLessThanOrEqual(MAX_SPARKS);
    expect(r.dust).toBeLessThanOrEqual(MAX_DUST);
    for (let i = 0; i < r.sparks; i++)
      expect(buf.sparkPos[i * 3 + 1]!).toBeGreaterThanOrEqual(0.05);
  });
});

describe('camera and story', () => {
  it('fly-in starts high and far and ends at the chase pose', () => {
    const start = flyInPose(2000, 30, 0);
    const end = flyInPose(2000, 30, 1);
    const chase = chasePose(2000, 30);
    expect(start.py).toBeGreaterThan(40);
    expect(start.px).toBeLessThan(end.px - 100);
    expect(end.px).toBeCloseTo(chase.px, 6);
    expect(end.py).toBeCloseTo(chase.py, 6);
    expect(overheadPose(2000).topDown).toBe(true);
  });
  it('story runs about 45 s of wall time with a caption at every moment', () => {
    expect(STORY_WALL_S).toBeGreaterThan(42);
    expect(STORY_WALL_S).toBeLessThan(50);
    for (let t = STORY_START_S; t <= STORY_END_S; t += 0.5) expect(captionAt(t)).not.toBeNull();
    expect(captionAt(STORY_START_S - 1)).toBeNull();
    expect(STORY_CAPTIONS.map((c) => c.id)).toEqual(['fog', 'truck', 'v2v', 'aerial', 'compare']);
  });
  it('fog thickens to its physical value by the time the truck stops', () => {
    expect(storyFogFactor(STORY_START_S)).toBeGreaterThan(4);
    expect(storyFogFactor(20)).toBeCloseTo(1, 6);
    expect(storyCameraAt(10).preset).toBe('flyin');
    expect(storyCameraAt(30).preset).toBe('chase');
    expect(storyCameraAt(60).preset).toBe('cinematic');
  });
});
