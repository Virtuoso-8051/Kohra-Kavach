import { describe, expect, it } from 'vitest';
import { cuesForTransition } from '../src/lib/audio/voiceCues';
import { parseVoiceManifest } from '../src/lib/audio/AudioQueue';
import { createEventBus, type BusEvent } from '../src/lib/events/bus';
import { backoffDelayMs, RECONNECT_BACKOFF } from '../src/lib/realtime/backoff';
import { topicMatchesFilter } from '../src/lib/realtime/topicMatch';

describe('backoffDelayMs', () => {
  it('grows exponentially, is capped, and keeps a floor of half the step', () => {
    expect(backoffDelayMs(0, RECONNECT_BACKOFF, () => 0)).toBe(500);
    expect(backoffDelayMs(0, RECONNECT_BACKOFF, () => 1)).toBe(1000);
    expect(backoffDelayMs(3, RECONNECT_BACKOFF, () => 1)).toBe(8000);
    expect(backoffDelayMs(20, RECONNECT_BACKOFF, () => 1)).toBe(30_000);
    expect(backoffDelayMs(20, RECONNECT_BACKOFF, () => 0)).toBe(15_000);
  });
});

describe('topicMatchesFilter', () => {
  it('matches exact topics and MQTT wildcards', () => {
    expect(topicMatchesFilter('kk/v1/rep/diag-test/fwd/0', 'kk/v1/rep/diag-test/fwd/0')).toBe(true);
    expect(topicMatchesFilter('kk/v1/rep/+/fwd/0', 'kk/v1/rep/diag-test/fwd/0')).toBe(true);
    expect(topicMatchesFilter('kk/v1/haz/#', 'kk/v1/haz/yamuna-exp/sb/42')).toBe(true);
    expect(topicMatchesFilter('kk/v1/haz/#', 'kk/v1/haz')).toBe(true);
    expect(topicMatchesFilter('kk/v1/haz/+', 'kk/v1/haz/a/b')).toBe(false);
    expect(topicMatchesFilter('kk/v1/rep/#', 'kk/v1/haz/a')).toBe(false);
    expect(topicMatchesFilter('#', '$aws/things/x')).toBe(false);
  });
});

describe('cuesForTransition', () => {
  const marks = [500, 300, 150];
  it('keeps ADVISORY silent and speaks once on WARNING', () => {
    expect(
      cuesForTransition({ level: 'NONE', gapM: null }, { level: 'ADVISORY', gapM: 4000 }, marks),
    ).toBeNull();
    expect(
      cuesForTransition({ level: 'ADVISORY', gapM: 1100 }, { level: 'WARNING', gapM: 1080 }, marks)
        ?.ids,
    ).toEqual(['warn_stopped_ahead']);
  });
  it('counts down at the marks, only the smallest crossed', () => {
    expect(
      cuesForTransition({ level: 'WARNING', gapM: 505 }, { level: 'WARNING', gapM: 498 }, marks)
        ?.ids,
    ).toEqual(['dist_500']);
    expect(
      cuesForTransition({ level: 'WARNING', gapM: 520 }, { level: 'WARNING', gapM: 290 }, marks)
        ?.ids,
    ).toEqual(['dist_300']);
    expect(
      cuesForTransition({ level: 'WARNING', gapM: 450 }, { level: 'WARNING', gapM: 440 }, marks),
    ).toBeNull();
  });
  it('interrupts with BRAKE on CRITICAL and says road clear at the end', () => {
    const c = cuesForTransition(
      { level: 'WARNING', gapM: 140 },
      { level: 'CRITICAL', gapM: 128 },
      marks,
    );
    expect(c).toEqual({ ids: ['brake'], priority: 3 });
    expect(
      cuesForTransition({ level: 'CRITICAL', gapM: 60 }, { level: 'CRITICAL', gapM: 58 }, marks),
    ).toBeNull();
    expect(
      cuesForTransition({ level: 'ADVISORY', gapM: 50 }, { level: 'NONE', gapM: null }, marks),
    ).toBeNull();
    expect(
      cuesForTransition({ level: 'WARNING', gapM: 50 }, { level: 'NONE', gapM: null }, marks)?.ids,
    ).toEqual(['road_clear']);
  });
});

describe('parseVoiceManifest', () => {
  it('accepts a valid manifest and filters bad clip ids', () => {
    const m = parseVoiceManifest(
      { v: 1, lang: 'hi', voice: 'Kajal', clips: [{ id: 'brake', text: 'x' }, { id: 'BAD ID' }] },
      'hi',
    );
    expect(m?.clips.map((c) => c.id)).toEqual(['brake']);
    expect(parseVoiceManifest({ v: 1, lang: 'en', clips: [] }, 'hi')).toBeNull();
    expect(parseVoiceManifest('nope', 'hi')).toBeNull();
  });
});

describe('event bus', () => {
  it('delivers typed events in order and isolates failing subscribers', () => {
    const errors: unknown[] = [];
    const bus = createEventBus((err) => errors.push(err));
    const seen: string[] = [];
    bus.onAny((e: BusEvent) => seen.push(`any:${e.type}`));
    bus.on('conn', (e) => seen.push(`conn:${e.state}`));
    bus.on('conn', () => {
      throw new Error('recorder crashed');
    });
    const off = bus.on('note', (e) => seen.push(`note:${e.text}`));
    bus.emit({ type: 'conn', tMs: 1_765_000_000_000, state: 'CONNECTED' });
    off();
    bus.emit({ type: 'note', tMs: 1_765_000_000_001, text: 'hi' });
    expect(seen).toEqual(['conn:CONNECTED', 'any:conn', 'any:note']);
    expect(errors).toHaveLength(1);
  });
});
