import { describe, expect, it } from 'vitest';
import { eventsFromLines, restamp } from './replay.js';

const T0 = 1_797_552_000_000;
const rep = (eventId: string, tDetectMs: number) => ({ v: 1, type: 'rep', eventId, tDetectMs, corridor: 'test-highway-b', cw: 'sb', band: 1 });

describe('replay', () => {
  it('reads OUT mqtt lines from a flight recording and lake/generic lines', () => {
    const recording = [
      { type: 'header', v: 1, recordingId: 'rec-0000001', sid: 'lead-vehicle-01', role: 'LEAD', appVersion: 't', userAgent: 'u', startedMs: T0, corridor: 'test-highway-b', demo: true },
      { type: 'mqtt', dir: 'OUT', tMs: T0 + 1000, topic: 'kk/v1/rep/test-highway-b/sb/1', payload: rep('a', T0 + 900) },
      { type: 'mqtt', dir: 'IN', tMs: T0 + 1100, topic: 'kk/v1/haz/test-highway-b/sb/1', payload: { type: 'hazband' } },
    ];
    expect(eventsFromLines(recording, 'r', { detect: false, profile: 'default' }).map((e) => e.topic)).toEqual(['kk/v1/rep/test-highway-b/sb/1']);
    const lake = [{ ...rep('b', T0), kkTopic: 'kk/v1/rep/test-highway-b/sb/1', kkRxMs: T0 + 50 }, { topic: 'kk/v1/tel/x/y/0', payload: { type: 'tel' }, tMs: T0 }];
    const ev = eventsFromLines(lake, 'l', { detect: false, profile: 'default' });
    expect(ev[0]).toMatchObject({ tMs: T0 + 50, topic: 'kk/v1/rep/test-highway-b/sb/1' });
    expect(ev[0]?.payload).not.toHaveProperty('kkTopic');
    expect(ev).toHaveLength(2);
  });

  it('shifts times with the speed factor and remaps eventIds consistently', () => {
    const events = [
      { tMs: T0, topic: 't', payload: rep('a', T0 - 100), source: 's' },
      { tMs: T0 + 2000, topic: 't', payload: rep('a', T0 + 1900), source: 's' },
    ];
    const out = restamp(events, 5_000_000_000_000, 2);
    expect(out.map((e) => e.tMs)).toEqual([5_000_000_000_000, 5_000_000_001_000]);
    expect(out[0]?.payload.tDetectMs).toBe(5_000_000_000_000 - 50);
    expect(out[0]?.payload.eventId).toBe(out[1]?.payload.eventId);
    expect(out[0]?.payload.eventId).not.toBe('a');
  });
});
