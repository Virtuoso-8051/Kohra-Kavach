import { describe, expect, it } from 'vitest';
import {
  BAND_LENGTH_M,
  HazardBand,
  HazardReport,
  KkMessage,
  bandOf,
  driverHazardTopics,
  parseTopic,
  topics,
} from '../src/protocol/index.js';

const NOW = 1_797_500_000_000; // a fixed instant in Dec 2026

const report = {
  v: 1,
  type: 'rep',
  eventId: '0b6b6a3e-5f0e-4b1a-9d7e-3c2f1a0b9e11',
  sid: 'sess_abc12345',
  src: 'phone',
  kind: 'STOPPED',
  corridor: 'yamuna-exp',
  cw: 'sb',
  band: 42,
  chainageM: 84_320,
  lat: 27.6,
  lon: 77.7,
  speedBeforeMps: 22.2,
  peakDecelMps2: 6.1,
  matchConf: 0.93,
  eventConf: 0.88,
  fogMode: true,
  demo: false,
  tDetectMs: NOW,
  seq: 7,
} as const;

describe('protocol messages', () => {
  it('accepts a valid hazard report and routes it through the discriminated union', () => {
    expect(HazardReport.parse(report)).toEqual(report);
    expect(KkMessage.parse(report).type).toBe('rep');
  });

  it('rejects unit and identity mistakes', () => {
    expect(HazardReport.safeParse({ ...report, speedBeforeMps: 300 }).success).toBe(false); // km/h passed as m/s
    expect(HazardReport.safeParse({ ...report, corridor: 'Yamuna Exp' }).success).toBe(false);
    expect(HazardReport.safeParse({ ...report, eventId: 'not-a-uuid' }).success).toBe(false);
    expect(HazardReport.safeParse({ ...report, v: 2 }).success).toBe(false);
  });

  it('enforces tail <= head inside a hazard band snapshot', () => {
    const hazard = {
      hazardId: 'hz_000001',
      corridor: 'yamuna-exp',
      cw: 'sb',
      band: 42,
      status: 'CONFIRMED',
      headChainageM: 84_400,
      tailChainageM: 84_260,
      tailSpeedMps: -3,
      confidence: 0.9,
      vehicles: 4,
      kinds: ['STOPPED', 'HARD_BRAKE'],
      lat: 27.6,
      lon: 77.7,
      firstSeenMs: NOW,
      updatedMs: NOW + 1000,
      expiresMs: NOW + 600_000,
      lastReportTDetectMs: NOW,
      lastEventId: report.eventId,
      demo: false,
    };
    const band = { v: 1, type: 'hazband', corridor: 'yamuna-exp', cw: 'sb', band: 42, hazards: [hazard], publishedMs: NOW };
    expect(HazardBand.safeParse(band).success).toBe(true);
    const bad = { ...band, hazards: [{ ...hazard, tailChainageM: 90_000 }] };
    expect(HazardBand.safeParse(bad).success).toBe(false);
  });
});

describe('topics', () => {
  it('builds and parses every topic kind symmetrically', () => {
    expect(parseTopic(topics.rep('yamuna-exp', 'sb', 42))).toEqual({ kind: 'rep', corridor: 'yamuna-exp', cw: 'sb', band: 42 });
    expect(parseTopic(topics.haz('yamuna-exp', 'nb', 0))).toEqual({ kind: 'haz', corridor: 'yamuna-exp', cw: 'nb', band: 0 });
    expect(parseTopic(topics.flow('yamuna-exp', 'nb'))).toEqual({ kind: 'flow', corridor: 'yamuna-exp', cw: 'nb' });
    expect(parseTopic(topics.fog('yamuna-exp'))).toEqual({ kind: 'fog', corridor: 'yamuna-exp' });
    expect(parseTopic(topics.ops())).toEqual({ kind: 'ops' });
    expect(parseTopic(topics.lat('sess_abc12345'))).toEqual({ kind: 'lat', sid: 'sess_abc12345' });
  });

  it('rejects malformed topics', () => {
    expect(parseTopic('kk/v1/rep/yamuna-exp/sb')).toBeNull();
    expect(parseTopic('kk/v1/rep/yamuna-exp/sb/04')).toBeNull();
    expect(parseTopic('kk/v2/rep/yamuna-exp/sb/4')).toBeNull();
    expect(parseTopic('kk/v1/unknown/x')).toBeNull();
  });

  it('maps chainage to bands', () => {
    expect(bandOf(0)).toBe(0);
    expect(bandOf(BAND_LENGTH_M - 0.001)).toBe(0);
    expect(bandOf(BAND_LENGTH_M)).toBe(1);
    expect(bandOf(-5)).toBe(0);
    expect(bandOf(Number.NaN)).toBe(0);
  });

  it('lists exact driver topics for the current band and the bands ahead, clipped at the end', () => {
    expect(driverHazardTopics('yamuna-exp', 'sb', 10, 82)).toEqual([
      'kk/v1/rep/yamuna-exp/sb/10',
      'kk/v1/haz/yamuna-exp/sb/10',
      'kk/v1/rep/yamuna-exp/sb/11',
      'kk/v1/haz/yamuna-exp/sb/11',
      'kk/v1/rep/yamuna-exp/sb/12',
      'kk/v1/haz/yamuna-exp/sb/12',
    ]);
    expect(driverHazardTopics('yamuna-exp', 'sb', 82, 82)).toHaveLength(2);
  });
});
