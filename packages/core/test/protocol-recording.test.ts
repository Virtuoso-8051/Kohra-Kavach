import { describe, expect, it } from 'vitest';
import { RecordingChunkRequest, RecordingLine, RuntimeConfig } from '../src/protocol/index.js';

const T = 1_797_500_000_000;

describe('flight recorder lines', () => {
  it('round-trips every line type through the discriminated union', () => {
    const lines = [
      { type: 'header', v: 1, recordingId: 'rec_20261219_a', sid: 'sess_abc12345', role: 'LEAD', appVersion: '0.1.0', userAgent: 'Chrome', startedMs: T, demo: true },
      { type: 'gps', tMs: T, fixMs: T - 120, lat: 27.6, lon: 77.7, accuracyM: 4.5, altitudeM: null, speedMps: 8.3, headingDeg: 172 },
      { type: 'motion', t0Ms: T, intervalMs: 16.7, rows: [[0, 0.1, -0.2, 0.05, 0.3, 9.7, 0.4], [16.7, null, null, null, 0.3, 9.8, 0.4]] },
      { type: 'mqtt', dir: 'OUT', tMs: T, topic: 'kk/v1/rep/test-road/fwd/0', payload: { any: 'thing' } },
      { type: 'detect', tMs: T, event: { kind: 'STOPPED' } },
      { type: 'alert', tMs: T, level: 'WARNING', hazardId: 'hz_000001', distanceM: 300 },
      { type: 'cue', tMs: T, cueId: 'warn_300', lang: 'hi', played: true },
      { type: 'clock', tMs: T, offsetMs: -42, rttMs: 85 },
      { type: 'conn', tMs: T, state: 'CONNECTED' },
      { type: 'sync', tMs: T, serverMs: T - 42, label: 'start' },
      { type: 'note', tMs: T, text: 'take 1' },
    ];
    for (const l of lines) expect(RecordingLine.parse(l)).toEqual(l);
  });

  it('rejects malformed lines', () => {
    expect(RecordingLine.safeParse({ type: 'gps', tMs: T, fixMs: T, lat: 200, lon: 0, accuracyM: 1, altitudeM: null, speedMps: null, headingDeg: null }).success).toBe(false);
    expect(RecordingLine.safeParse({ type: 'unknown', tMs: T }).success).toBe(false);
    expect(RecordingChunkRequest.safeParse({ seq: 0, bytes: 6_000_000, sha256: 'a'.repeat(64) }).success).toBe(false);
  });

  it('runtime config accepts an optional satellite style', () => {
    const base = {
      stage: 'kk',
      region: 'ap-south-1',
      iotEndpoint: 'abc123-ats.iot.ap-south-1.amazonaws.com',
      identityPoolId: 'ap-south-1:0b6b6a3e-5f0e-4b1a-9d7e-3c2f1a0b9e11',
      apiBaseUrl: 'https://api.example.com/',
      mapStyleUrl: 'https://maps.geo.ap-south-1.amazonaws.com/v2/styles/Standard/descriptor?key=k',
    };
    expect(RuntimeConfig.safeParse(base).success).toBe(true);
    expect(
      RuntimeConfig.safeParse({ ...base, satelliteStyleUrl: 'https://maps.geo.ap-south-1.amazonaws.com/v2/styles/Hybrid/descriptor?key=k' }).success,
    ).toBe(true);
  });
});
