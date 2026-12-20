import { readFileSync } from 'node:fs';
import { carriagewayOf, loadCorridor, pointAtChainage } from '@kk/core/geo';
import { HazardReport, LatencySample, Telemetry, topics, type Corridor } from '@kk/core/protocol';
import { describe, expect, it } from 'vitest';
import { createEventBus, type BusEvent } from '../src/lib/events/bus';
import { LivePipeline, type LiveMode } from '../src/live/pipeline';
import type { RecGpsLine } from '../src/live/samples';
import { LoopbackBroker, LoopbackTransport } from '../src/live/transport';

const corridor: Corridor = loadCorridor(
  JSON.parse(
    readFileSync(new URL('../../../data/corridors/test-highway-b.json', import.meta.url), 'utf8'),
  ),
);
const CW = 'sb';
const cw = carriagewayOf(corridor, CW)!;
const T0 = 1_766_000_000_000;

let uuidN = 0;
const newId = () => `00000000-0000-4000-8000-${String(++uuidN).padStart(12, '0')}`;

function fixAt(chainageM: number, speedMps: number, tMs: number): RecGpsLine {
  const p = pointAtChainage(cw, chainageM);
  return {
    type: 'gps',
    tMs,
    fixMs: tMs,
    lat: p.lat,
    lon: p.lon,
    accuracyM: 4,
    altitudeM: null,
    speedMps,
    headingDeg: Math.round(p.bearingDeg * 10) / 10,
  };
}

function setup(mode: LiveMode = 'FIELD') {
  const broker = new LoopbackBroker();
  let t = T0;
  const clock = { serverNow: () => t + 120, estimate: { offsetMs: 120, rttMs: 60 } };
  const make = (sid: string) => {
    const events: BusEvent[] = [];
    const bus = createEventBus();
    bus.onAny((e) => events.push(e));
    const transport = new LoopbackTransport(broker, bus);
    const pipeline = new LivePipeline({
      corridor,
      mode,
      role: sid.includes('lead') ? 'LEAD' : 'FOLLOWER',
      sid,
      transport,
      clock,
      bus,
      newId,
      now: () => t,
    });
    return { pipeline, events, transport };
  };
  return {
    broker,
    lead: make('s-lead-0001'),
    follower: make('s-follow-001'),
    advance: (ms: number) => {
      t += ms;
    },
    now: () => t,
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('live pipeline (synthetic two-vehicle trace on test-highway-b sb)', () => {
  it('lead stops -> HazardReport on the exact rep topic -> follower gets a WARNING or higher', async () => {
    const { broker, lead, follower, advance } = setup('FIELD');
    // Lead drives 40 s at 8 m/s (29 km/h), brakes at ~3 m/s², then stands still.
    let sLead = 1500;
    let vLead = 8;
    let sFol = 1150;
    const vFol = 7;
    let report: HazardReport | null = null;
    const levels: string[] = [];
    for (let i = 0; i < 70; i++) {
      advance(1000);
      if (i >= 40) vLead = Math.max(0, vLead - 3);
      sLead += vLead;
      if (i >= 40) sFol = Math.min(sFol + vFol, sLead - 60);
      else sFol += vLead;
      lead.pipeline.onGps(fixAt(sLead, vLead, T0 + (i + 1) * 1000));
      follower.pipeline.onGps(fixAt(sFol, i >= 40 ? vFol : vLead, T0 + (i + 1) * 1000));
      lead.pipeline.tick();
      const frame = follower.pipeline.tick();
      levels.push(frame.alert.level);
      await settle();
      report ??=
        (broker.log.find((m) => m.topic.startsWith('kk/v1/rep/'))?.payload as HazardReport) ?? null;
    }
    expect(report).not.toBeNull();
    const r = HazardReport.parse(report);
    expect(r.sid).toBe('s-lead-0001');
    expect(r.cw).toBe(CW);
    expect(r.demo).toBe(true);
    expect(broker.log.find((m) => m.payload === report)!.topic).toBe(
      topics.rep('test-highway-b', CW, r.band),
    );
    expect(Math.abs(r.chainageM - sLead)).toBeLessThan(40);

    // The follower heard it (FAST path) and escalated.
    expect(follower.pipeline.stats().repsReceived).toBeGreaterThanOrEqual(1);
    expect(levels.some((l) => l === 'WARNING' || l === 'CRITICAL')).toBe(true);
    expect(follower.events.some((e) => e.type === 'alert' && e.level !== 'NONE')).toBe(true);

    // The lead never alerts on its own report.
    expect(lead.pipeline.stats().repsReceived).toBe(0);
    expect(lead.pipeline.level).toBe('NONE');

    // Latency sample from the follower, on its own lat topic.
    const lat = broker.log.find((m) => m.topic === topics.lat('s-follow-001'));
    expect(lat).toBeDefined();
    const sample = LatencySample.parse(lat!.payload);
    expect(sample.path).toBe('FAST');
    expect(sample.eventId).toBe(r.eventId);
    expect(sample.clockOffsetMs).toBe(120);

    // A detect line was recorded on the lead's bus.
    expect(lead.events.some((e) => e.type === 'detect')).toBe(true);
  });

  it('publishes valid 1 Hz telemetry once matched', async () => {
    const { broker, follower, advance, now } = setup('NORMAL');
    for (let i = 0; i < 6; i++) {
      advance(1000);
      follower.pipeline.onGps(fixAt(800 + i * 20, 20, now()));
      for (let k = 0; k < 4; k++) {
        follower.pipeline.tick();
        advance(0);
      }
      await settle();
    }
    const tel = broker.log.filter((m) => m.topic.startsWith('kk/v1/tel/test-highway-b/sb/'));
    expect(tel.length).toBeGreaterThanOrEqual(3);
    expect(tel.length).toBeLessThanOrEqual(6);
    const t = Telemetry.parse(tel[tel.length - 1]!.payload);
    expect(t.demo).toBe(false);
    expect(t.sid).toBe('s-follow-001');
  });

  it('dedupes redelivered reports and ignores reports from other corridors', async () => {
    const { broker, follower, advance, now } = setup();
    for (let i = 0; i < 4; i++) {
      advance(1000);
      follower.pipeline.onGps(fixAt(300 + i * 8, 8, now()));
    }
    const rep: HazardReport = {
      v: 1,
      type: 'rep',
      eventId: '11111111-2222-4333-8444-555555555555',
      sid: 's-other-0001',
      src: 'phone',
      kind: 'STOPPED',
      corridor: 'test-highway-b',
      cw: CW,
      band: 0,
      chainageM: 900,
      lat: 25.57,
      lon: 85.12,
      speedBeforeMps: 8,
      peakDecelMps2: 3,
      matchConf: 0.95,
      eventConf: 0.9,
      fogMode: false,
      demo: true,
      tDetectMs: now(),
      seq: 0,
    };
    broker.publish(topics.rep('test-highway-b', CW, 0), rep, false, null);
    broker.publish(topics.rep('test-highway-b', CW, 0), rep, false, null);
    broker.publish(
      topics.rep('test-highway-b', CW, 0),
      { ...rep, eventId: '11111111-2222-4333-8444-555555555556', corridor: 'yamuna-exp' },
      false,
      null,
    );
    await settle();
    expect(follower.pipeline.stats().repsReceived).toBe(1);
    expect(follower.pipeline.tick().alert.hazard?.path).toBe('FAST');
  });

  it('a fused hazard band replaces the raw report (CONFIRM path) and an empty band clears it', async () => {
    const { broker, follower, advance, now } = setup();
    for (let i = 0; i < 4; i++) {
      advance(1000);
      follower.pipeline.onGps(fixAt(300 + i * 8, 8, now()));
    }
    const band = {
      v: 1 as const,
      type: 'hazband' as const,
      corridor: 'test-highway-b',
      cw: CW,
      band: 0,
      publishedMs: now(),
      hazards: [
        {
          hazardId: 'hz-000001',
          corridor: 'test-highway-b',
          cw: CW,
          band: 0,
          status: 'CONFIRMED' as const,
          headChainageM: 1000,
          tailChainageM: 950,
          tailSpeedMps: 0,
          confidence: 0.9,
          vehicles: 2,
          kinds: ['STOPPED' as const],
          lat: 25.57,
          lon: 85.12,
          firstSeenMs: now() - 2000,
          updatedMs: now(),
          expiresMs: now() + 600_000,
          lastReportTDetectMs: now() - 800,
          lastEventId: '11111111-2222-4333-8444-555555555557',
          demo: true,
        },
      ],
    };
    broker.publish(topics.haz('test-highway-b', CW, 0), band, true, null);
    await settle();
    let frame = follower.pipeline.tick();
    expect(frame.alert.hazard?.path).toBe('CONFIRM');
    expect(frame.alert.hazard?.hazardId).toBe('hz-000001');
    const lat = broker.log.filter((m) => m.topic === topics.lat('s-follow-001'));
    expect(LatencySample.parse(lat[0]!.payload).path).toBe('CONFIRM');
    expect(LatencySample.parse(lat[0]!.payload).latencyMs).toBe(800 + 120);

    broker.publish(topics.haz('test-highway-b', CW, 0), { ...band, hazards: [] }, true, null);
    await settle();
    frame = follower.pipeline.tick();
    expect(frame.alert.hazard).toBeNull();
  });
});

describe('live pipeline: fused hazards this phone reported (reporterSids)', () => {
  // A fused hazard 950-1000 m, as the fusion Lambda publishes it.
  const band = (nowMs: number, reporterSids: string[]) => ({
    v: 1 as const,
    type: 'hazband' as const,
    corridor: 'test-highway-b',
    cw: CW,
    band: 0,
    publishedMs: nowMs,
    hazards: [
      {
        hazardId: 'hz-000002',
        corridor: 'test-highway-b',
        cw: CW,
        band: 0,
        status: 'CONFIRMED' as const,
        headChainageM: 1000,
        tailChainageM: 950,
        tailSpeedMps: 0,
        confidence: 0.9,
        vehicles: 2,
        kinds: ['STOPPED' as const],
        lat: 25.57,
        lon: 85.12,
        firstSeenMs: nowMs - 2000,
        updatedMs: nowMs,
        expiresMs: nowMs + 600_000,
        lastReportTDetectMs: nowMs - 800,
        lastEventId: '11111111-2222-4333-8444-555555555558',
        demo: true,
        reporterSids,
      },
    ],
  });

  it('standing at a hazard that lists my sid: ignored (I am in that queue); alerts when only others reported it', async () => {
    const { broker, follower, advance, now } = setup();
    // Creep up to 925 m (25 m before the tail) below the stop-arming speed, so this phone makes no
    // stop report of its own, and stand there.
    for (let i = 0; i < 4; i++) {
      advance(1000);
      follower.pipeline.onGps(fixAt(913 + i * 3, 3, now()));
    }
    for (let i = 0; i < 8; i++) {
      advance(1000);
      follower.pipeline.onGps(fixAt(925, 0, now()));
    }
    await settle();
    expect(broker.log.some((m) => m.topic.startsWith('kk/v1/rep/'))).toBe(false);
    broker.publish(
      topics.haz('test-highway-b', CW, 0),
      band(now(), ['s-lead-0001', 's-follow-001']),
      true,
      null,
    );
    await settle();
    expect(follower.pipeline.tick().speedMps).toBeLessThan(1);
    expect(follower.pipeline.tick().alert.hazard).toBeNull();

    broker.publish(topics.haz('test-highway-b', CW, 0), band(now(), ['s-lead-0001']), true, null);
    await settle();
    expect(follower.pipeline.tick().alert.hazard?.hazardId).toBe('hz-000002');
  });

  it('standing where I reported my own stop: a hazard around that spot is mine even if it does not list me', async () => {
    const { broker, follower, advance, now } = setup();
    // Drive at 8 m/s (arms the stop detector), stop at 925 m: this phone reports STOPPED there.
    for (let i = 0; i < 4; i++) {
      advance(1000);
      follower.pipeline.onGps(fixAt(901 + i * 8, 8, now()));
    }
    for (let i = 0; i < 8; i++) {
      advance(1000);
      follower.pipeline.onGps(fixAt(925, 0, now()));
      follower.pipeline.tick();
      await settle();
    }
    const own = broker.log.filter((m) => m.topic.startsWith('kk/v1/rep/'));
    // (The instant 8 -> 0 m/s of this synthetic trace is also a hard brake.)
    expect(own.map((m) => (m.payload as HazardReport).kind)).toContain('STOPPED');
    broker.publish(topics.haz('test-highway-b', CW, 0), band(now(), ['s-lead-0001']), true, null);
    await settle();
    expect(follower.pipeline.tick().alert.hazard).toBeNull();

    // Driving on from it (more than 30 m away at 2 m/s or more): the stop is forgotten, so a hazard
    // further ahead that was built around it warns like any other.
    for (let i = 1; i <= 6; i++) {
      advance(1000);
      follower.pipeline.onGps(fixAt(925 + i * 8, 8, now()));
      follower.pipeline.tick();
    }
    const ahead = band(now(), ['s-lead-0001']);
    ahead.hazards[0]!.tailChainageM = 1150;
    ahead.hazards[0]!.headChainageM = 1160;
    broker.publish(topics.haz('test-highway-b', CW, 0), ahead, true, null);
    await settle();
    const frame = follower.pipeline.tick();
    expect(frame.alert.hazard?.hazardId).toBe('hz-000002');
    expect(['WARNING', 'CRITICAL']).toContain(frame.alert.level);
  });

  it('driving towards a hazard that lists my sid (I braked hard on the way, or stopped in it earlier): still warned', async () => {
    const { broker, follower, advance, now } = setup();
    for (let i = 0; i < 4; i++) {
      advance(1000);
      follower.pipeline.onGps(fixAt(300 + i * 8, 8, now()));
    }
    broker.publish(
      topics.haz('test-highway-b', CW, 0),
      band(now(), ['s-lead-0001', 's-follow-001']),
      true,
      null,
    );
    await settle();
    const frame = follower.pipeline.tick();
    expect(frame.alert.hazard?.hazardId).toBe('hz-000002');
    expect(frame.alert.gapM).toBeGreaterThan(600);
  });
});

describe('live pipeline: stale fused hazards in test modes (19 Dec road test)', () => {
  /** A fused hazard ahead (tail 950 m) whose last report is `ageMs` old, in the given status. */
  const staleBand = (nowMs: number, ageMs: number, status: 'CONFIRMED' | 'CLEARING') => ({
    v: 1 as const,
    type: 'hazband' as const,
    corridor: 'test-highway-b',
    cw: CW,
    band: 0,
    publishedMs: nowMs,
    hazards: [
      {
        hazardId: 'hz-000003',
        corridor: 'test-highway-b',
        cw: CW,
        band: 0,
        status,
        headChainageM: 960,
        tailChainageM: 950,
        tailSpeedMps: 0,
        confidence: 0.7,
        vehicles: 2,
        kinds: ['STOPPED' as const],
        lat: 25.57,
        lon: 85.12,
        firstSeenMs: nowMs - ageMs - 5_000,
        updatedMs: nowMs - 30_000,
        expiresMs: nowMs + 900_000,
        lastReportTDetectMs: nowMs - ageMs,
        lastEventId: '11111111-2222-4333-8444-555555555559',
        demo: true,
        reporterSids: ['s-old-take-01', 's-old-take-02'],
      },
    ],
  });

  // Field: the previous take's stop (CONFIRMED 314 s, CLEARING 284 s after its last report, its
  // phones long gone) warned the next take. Normal journeys keep the fusion's verdict.
  for (const [mode, status, ageMs, warned] of [
    ['FIELD', 'CONFIRMED', 314_000, false],
    ['FIELD', 'CLEARING', 284_000, false],
    ['WALKING', 'CONFIRMED', 200_000, false],
    ['FIELD', 'CONFIRMED', 60_000, true],
    ['NORMAL', 'CONFIRMED', 314_000, true],
  ] as const) {
    it(`${mode}: a ${status} hazard last reported ${ageMs / 1000} s ago ${warned ? 'still warns' : 'is ignored'}`, async () => {
      const { broker, follower, advance, now } = setup(mode);
      for (let i = 0; i < 4; i++) {
        advance(1000);
        follower.pipeline.onGps(fixAt(300 + i * 8, 8, now()));
      }
      broker.publish(topics.haz('test-highway-b', CW, 0), staleBand(now(), ageMs, status), true, null);
      await settle();
      const frame = follower.pipeline.tick();
      expect(frame.alert.hazard?.hazardId ?? null).toBe(warned ? 'hz-000003' : null);
      if (!warned) expect(frame.alert.level).toBe('NONE');
    });
  }
});
