/**
 * "Which hazards are mine?" with the real server fusion in the loop: two live pipelines on one
 * in-memory broker, and the core reducer (applyReport / applyPassing / tick / toHazardBands) playing
 * the fusion and flow Lambdas, publishing retained hazard bands exactly as they do.
 *
 * The replay tests run the FAST path only, so they cannot see what the fused hazard does to the
 * follower. Found by the audit of 20 Dec: a hazard that lists my trip id as a reporter was ignored
 * wherever I was, so
 *  1. a follower that braked firmly 120 m short of the stopped vehicle (its HARD_BRAKE report joins
 *     that hazard) lost the alert, and 5 s later heard "Road clear", while still rolling towards it;
 *  2. in one journey, a follower that had stopped behind the lead once was never warned about the
 *     lead's next stop 160 m further on (same fused hazard, association radius 200 m).
 * A hazard is mine only while I stand in it (pipeline.ts, LIVE_TUNING.ownSpotM).
 */
import { readFileSync } from 'node:fs';
import { detectPasses } from '@kk/core/flow';
import {
  applyPassing,
  applyReport,
  emptyFusionState,
  tick as fusionTick,
  toHazardBands,
  type FusionState,
} from '@kk/core/fusion';
import { carriagewayOf, loadCorridor, pointAtChainage } from '@kk/core/geo';
import { HazardReport, Telemetry, topics, type Corridor } from '@kk/core/protocol';
import { describe, expect, it } from 'vitest';
import { createEventBus } from '../src/lib/events/bus';
import { LivePipeline } from '../src/live/pipeline';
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
const OFFSET = 120;
const LEAD = 's-lead-0001';
const FOLLOWER = 's-follow-001';
const rank = { NONE: 0, ADVISORY: 1, WARNING: 2, CRITICAL: 3 } as const;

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
const settle = () => new Promise((r) => setTimeout(r, 0));

interface Row {
  tS: number;
  level: keyof typeof rank;
  gapM: number | null;
  speedMps: number;
  /** True position of the vehicle (m along the carriageway). */
  sM: number;
}
interface Motion {
  sLead: number;
  sFol: number;
  vLead: number;
  vFol: number;
}

/** Two phones in Field mode, 1 Hz GPS, 4 Hz ticks, and the fusion "server" after every tick. */
async function drive(
  seconds: number,
  start: { sLead: number; sFol: number },
  plan: (i: number, m: Motion) => { vLead: number; vFol: number },
) {
  const broker = new LoopbackBroker();
  let t = T0;
  let n = 0;
  const clock = { serverNow: () => t + OFFSET, estimate: { offsetMs: OFFSET, rttMs: 60 } };
  const make = (sid: string) =>
    new LivePipeline({
      corridor,
      mode: 'FIELD',
      role: 'SOLO',
      sid,
      transport: new LoopbackTransport(broker, createEventBus()),
      clock,
      bus: createEventBus(),
      newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      now: () => t,
    });
  const lead = make(LEAD);
  const fol = make(FOLLOWER);

  let state: FusionState = emptyFusionState();
  let logAt = 0;
  let hz = 0;
  const tel: Telemetry[] = [];
  const reports: Array<{
    tS: number;
    sid: string;
    kind: string;
    chainageM: number;
    outcome: string;
  }> = [];
  const server = () => {
    const now = t + OFFSET;
    state = fusionTick(state, now).state;
    for (; logAt < broker.log.length; logAt++) {
      const m = broker.log[logAt]!;
      if (m.topic.startsWith('kk/v1/rep/')) {
        const rep = HazardReport.parse(m.payload);
        const r = applyReport(
          state,
          rep,
          now,
          undefined,
          () => `hz_${String(++hz).padStart(6, '0')}`,
        );
        state = r.state;
        reports.push({
          tS: (t - T0) / 1000,
          sid: rep.sid,
          kind: rep.kind,
          chainageM: rep.chainageM,
          outcome: r.outcome,
        });
      } else if (m.topic.startsWith('kk/v1/tel/'))
        tel.push({ ...Telemetry.parse(m.payload), tMs: now });
    }
    const open = Object.values(state.hazards).filter((h) => h.status !== 'CLEARED');
    if (open.length > 0) {
      const members = new Set(open.flatMap((h) => Object.keys(h.members)));
      const obs = detectPasses(
        tel.filter((x) => x.tMs > now - 60_000),
        open,
        now,
      ).filter((o) => o.type === 'pass' || members.has(o.sid));
      state = applyPassing(state, obs, now).state;
    }
    for (const b of toHazardBands(state, corridor.id, CW, now))
      broker.publish(topics.haz(corridor.id, CW, b.band), b, true, null);
  };

  const m: Motion = { ...start, vLead: 0, vFol: 0 };
  const rows = { lead: [] as Row[], fol: [] as Row[] };
  for (let i = 0; i < seconds; i++) {
    const p = plan(i, m);
    m.vLead = p.vLead;
    m.vFol = p.vFol;
    m.sLead += m.vLead;
    m.sFol += m.vFol;
    for (let k = 0; k < 4; k++) {
      t += 250;
      if (k === 3) {
        lead.onGps(fixAt(m.sLead, m.vLead, t));
        fol.onGps(fixAt(m.sFol, m.vFol, t));
      }
      const fl = lead.tick();
      const ff = fol.tick();
      await settle();
      server();
      await settle();
      const tS = (t - T0) / 1000;
      rows.lead.push({
        tS,
        level: fl.alert.level,
        gapM: fl.alert.gapM,
        speedMps: fl.speedMps,
        sM: m.sLead,
      });
      rows.fol.push({
        tS,
        level: ff.alert.level,
        gapM: ff.alert.gapM,
        speedMps: ff.speedMps,
        sM: m.sFol,
      });
    }
  }
  return { rows, reports, fusion: () => state };
}

describe('own hazards with the server fusion in the loop', () => {
  it(
    'a follower that brakes firmly short of the stopped vehicle keeps its warning until it gets there',
    { timeout: 120_000 },
    async () => {
      // Lead: 10 m/s, stops at 1320 m. Follower: 10 m/s; 150 m short it brakes at 3 m/s² down to
      // 3 m/s and rolls on.
      const { rows, reports } = await drive(80, { sLead: 1000, sFol: 600 }, (i, m) => {
        const vLead = i < 30 ? 10 : Math.max(0, m.vLead - 2);
        const gap = m.sLead - m.sFol;
        const vFol = gap <= 12 ? 0 : gap < 150 && m.vLead === 0 ? Math.max(3, m.vFol - 3) : 10;
        return { vLead, vFol };
      });
      const stop = reports.find((r) => r.sid === LEAD && r.kind === 'STOPPED')!;
      const brake = reports.find((r) => r.sid === FOLLOWER && r.kind === 'HARD_BRAKE')!;
      expect(stop.outcome).toBe('NEW');
      // The follower's hard brake joins the lead's hazard (fusion association), well short of it.
      expect(brake.outcome).toBe('JOINED');
      expect(stop.chainageM - brake.chainageM).toBeGreaterThan(100);
      // From then on: still rolling, still more than 30 m short, still warned on every frame.
      const after = rows.fol.filter(
        (r) => r.tS > brake.tS && r.speedMps >= 2 && r.sM < stop.chainageM - 30,
      );
      expect(after.length).toBeGreaterThan(40);
      expect(after.filter((r) => rank[r.level] < rank.WARNING)).toEqual([]);
      // The lead never hears about its own stop.
      expect(Math.max(...rows.lead.map((r) => rank[r.level]))).toBeLessThan(rank.WARNING);
    },
  );

  it(
    'one journey, two stops: the follower that stopped behind the lead is warned again at the next stop',
    { timeout: 120_000 },
    async () => {
      // Lead stops near 1220 m, waits, drives on at 8 m/s and stops again about 160 m further.
      // Follower stops 12 m behind the first stop, stays there until the lead has stopped again,
      // then drives up at 8 m/s.
      const { rows, reports, fusion } = await drive(125, { sLead: 1000, sFol: 800 }, (i, m) => {
        let vLead: number;
        if (i < 20) vLead = 10;
        else if (i < 50) vLead = Math.max(0, m.vLead - 2);
        else if (i < 69) vLead = 8;
        else vLead = Math.max(0, m.vLead - 2);
        const gap = m.sLead - m.sFol;
        let vFol: number;
        if (i < 50) vFol = gap <= 12 ? 0 : gap < 60 ? 4 : 10;
        else if (i < 85) vFol = 0;
        else vFol = gap <= 12 ? 0 : 8;
        return { vLead, vFol };
      });
      const leadStops = reports.filter((r) => r.sid === LEAD && r.kind === 'STOPPED');
      const folStops = reports.filter((r) => r.sid === FOLLOWER && r.kind === 'STOPPED');
      expect(leadStops).toHaveLength(2);
      expect(folStops.length).toBeGreaterThanOrEqual(1);
      const [first, second] = leadStops as [(typeof leadStops)[0], (typeof leadStops)[0]];
      expect(second.chainageM - first.chainageM).toBeGreaterThan(120);
      // Both stops are one fused hazard, and it lists the follower as a reporter.
      expect(second.outcome).toBe('JOINED');
      expect(Object.keys(Object.values(fusion().hazards)[0]!.members).sort()).toEqual(
        [LEAD, FOLLOWER].sort(),
      );

      // Standing in the first queue (after its own stop report): quiet.
      const standing = rows.fol.filter((r) => r.tS > folStops[0]!.tS + 6 && r.tS < 84);
      expect(standing.length).toBeGreaterThan(50);
      expect(standing.filter((r) => rank[r.level] >= rank.WARNING)).toEqual([]);

      // Second approach: once it has driven on from its own stop (30 m, plus a second for the
      // fusion to see it move) and until 30 m before the lead, every moving frame is a warning.
      const approach = rows.fol.filter(
        (r) =>
          r.tS > 85 &&
          r.speedMps >= 2 &&
          r.sM > folStops[0]!.chainageM + 45 &&
          r.sM < second.chainageM - 30,
      );
      expect(approach.length).toBeGreaterThan(20);
      expect(approach.filter((r) => rank[r.level] < rank.WARNING)).toEqual([]);
      // The lead is never warned about either of its own stops, standing or driving on.
      expect(Math.max(...rows.lead.map((r) => rank[r.level]))).toBeLessThan(rank.WARNING);
    },
  );
});
