import { describe, expect, it } from 'vitest';
import { clockOffset, formatReport, rateHz, summarizeRtt } from '../src/features/diag/sensors';

describe('rateHz', () => {
  it('needs two samples', () => {
    expect(rateHz([])).toBeNull();
    expect(rateHz([5])).toBeNull();
  });
  it('measures events per second', () => {
    expect(rateHz([0, 1000, 2000, 3000])).toBeCloseTo(1, 6);
    expect(rateHz([0, 20, 40, 60, 80])).toBeCloseTo(50, 6);
  });
  it('uses only the most recent window', () => {
    const ts = [0, 10_000, 10_100, 10_200, 10_300];
    expect(rateHz(ts, 3)).toBeCloseTo(10, 6);
  });
});

describe('summarizeRtt', () => {
  it('reports loss and the median', () => {
    const s = summarizeRtt(10, [100, 300, 200]);
    expect(s).toEqual({ sent: 10, received: 3, lost: 7, minMs: 100, medianMs: 200, maxMs: 300 });
  });
  it('averages the middle pair for an even count', () => {
    expect(summarizeRtt(4, [10, 20, 30, 40]).medianMs).toBe(25);
  });
  it('handles no echo', () => {
    expect(summarizeRtt(10, [])).toMatchObject({ received: 0, lost: 10, medianMs: null });
  });
});

describe('clockOffset', () => {
  it('assumes the server stamped the midpoint of the round trip', () => {
    expect(clockOffset(1000, 1200, 5100)).toEqual({ offsetMs: 4000, rttMs: 200 });
  });
});

describe('formatReport', () => {
  it('lists every check with a state marker', () => {
    const text = formatReport([{ id: 'a', label: 'GPS', value: '1 Hz', state: 'ok', hint: 'x' }], {
      when: 'now',
      userAgent: 'UA',
      build: 'b1',
    });
    expect(text).toContain('[OK  ] GPS: 1 Hz (x)');
    expect(text).toContain('Build: b1');
  });
});
