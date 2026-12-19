/**
 * Nodal Zone 1: every street is a corridor. Street choice at junctions (heading-aware, spatial
 * index), the switcher following a vehicle from street to street, alerts only on the same street and
 * direction (never from a crossing street or the opposite direction), and the cost of the per-fix
 * street lookup over the whole zone.
 */
import { readFileSync } from 'node:fs';
import { angleDiffDeg, carriagewayOf, loadCorridor, pointAtChainage, projectToPolyline } from '@kk/core/geo';
import { loadZoneManifest, zoneStreetCorridors } from '@kk/core/geo';
import type { Carriageway, Corridor } from '@kk/core/protocol';
import { HazardReport } from '@kk/core/protocol';
import { describe, expect, it } from 'vitest';
import {
  fogCorridorOf,
  registerZone,
  zoneOfCorridor,
} from '../src/lib/corridors';
import { createEventBus } from '../src/lib/events/bus';
import { CorridorSwitcher, SWITCH_AFTER, corridorAt } from '../src/live/corridorAuto';
import { LivePipeline } from '../src/live/pipeline';
import type { RecGpsLine } from '../src/live/samples';
import { LoopbackBroker, LoopbackTransport } from '../src/live/transport';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const zone = loadZoneManifest(read('../../../data/zones/nodal-zone-1.json'));
const streets = zoneStreetCorridors(zone);
const highways = ['test-highway-a', 'test-highway-b'].map((id) => loadCorridor(read(`../../../data/corridors/${id}.json`)));
const yamuna = loadCorridor(read('../../../data/corridors/yamuna-exp.json'));
const zoneAll: Corridor[] = [...highways, ...streets];
const everything: Corridor[] = [...zoneAll, yamuna];

const bearingAt = (cw: Carriageway, m: number) => pointAtChainage(cw, m).bearingDeg;

/** A carriageway of a street and the chainage of the junction on it. */
interface At {
  cw: Carriageway;
  m: number;
}

/**
 * A long two-way street A and a two-way street B meeting it at a large angle (a crossing or a T),
 * far enough from A's start to drive up to the junction; on B one direction approaches the junction
 * over at least 150 m and one leaves it for at least 80 m.
 */
function findCrossing(): { a: Corridor; b: Corridor; atA: number; approachB: At; departB: At } {
  const twoWay = streets.filter((c) => c.kind === 'TWO_WAY').sort((x, y) => y.carriageways[0]!.lengthM - x.carriageways[0]!.lengthM);
  for (const a of twoWay) {
    const fa = a.carriageways[0]!;
    if (fa.lengthM < 700) continue;
    for (const b of twoWay) {
      if (b === a) continue;
      const [fb, rb] = [b.carriageways[0]!, b.carriageways[1]!];
      const len = fb.lengthM;
      for (let i = 0; i < fb.coords.length; i++) {
        const [lon, lat] = fb.coords[i]!;
        const pa = projectToPolyline(fa, lat, lon);
        if (pa.distanceM > 4 || pa.chainageM < 450 || pa.chainageM > fa.lengthM - 150) continue;
        const atB = fb.cumM[i]!;
        const angle = angleDiffDeg(bearingAt(fa, pa.chainageM), bearingAt(fb, Math.min(len - 1, Math.max(1, atB))));
        if (angle < 60 || angle > 120) continue;
        const approachB = atB >= 150 ? { cw: fb, m: atB } : len - atB >= 150 ? { cw: rb, m: len - atB } : null;
        const departB = len - atB >= 80 ? { cw: fb, m: atB } : atB >= 80 ? { cw: rb, m: len - atB } : null;
        if (approachB && departB) return { a, b, atA: pa.chainageM, approachB, departB };
      }
    }
  }
  throw new Error('no junction found in the zone');
}

const crossing = findCrossing();

function fixOn(cw: Carriageway, chainageM: number, speedMps: number, tMs: number): RecGpsLine {
  const p = pointAtChainage(cw, Math.max(0, Math.min(cw.lengthM, chainageM)));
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

describe('Nodal Zone 1 in Drive', () => {
  it('registers the zone: streets resolve to the zone, fog comes from the zone fog corridor', () => {
    const loaded = registerZone(zone);
    expect(loaded.streets.length).toBe(streets.length);
    expect(zoneOfCorridor(crossing.a.id)?.manifest.id).toBe('nodal-zone-1');
    expect(zoneOfCorridor('test-highway-b')?.manifest.id).toBe('nodal-zone-1');
    expect(zoneOfCorridor('yamuna-exp')).toBeNull();
    expect(fogCorridorOf(crossing.a.id)).toBe('test-highway-b');
    expect(fogCorridorOf('yamuna-exp')).toBe('yamuna-exp');
  });

  it('at a crossing the street matching the course wins; without a course the nearest', () => {
    const { a, b, atA, departB } = crossing;
    const fa = carriagewayOf(a, 'fwd')!;
    const j = pointAtChainage(fa, atA);
    const along = (cw: Carriageway, m: number) => ({ lat: j.lat, lon: j.lon, accuracyM: 5, speedMps: 8, headingDeg: bearingAt(cw, m) });
    expect(corridorAt(zoneAll, along(fa, atA))?.corridor.id).toBe(a.id);
    expect(corridorAt(zoneAll, along(departB.cw, departB.m + 5))?.corridor.id).toBe(b.id);
    // 20 m along A past the junction, no course: A (B is 20 m away).
    const p = pointAtChainage(fa, atA + 20);
    expect(corridorAt(zoneAll, { lat: p.lat, lon: p.lon, accuracyM: 5 })?.corridor.id).toBe(a.id);
  });

  it('the switcher keeps A through the crossing and follows a turn onto B', () => {
    const { a, b, atA, departB } = crossing;
    const fa = carriagewayOf(a, 'fwd')!;
    const s = new CorridorSwitcher();
    let current = a.id;
    let t = 0;
    // Straight through the junction on A: never a switch.
    for (let m = atA - 200; m <= atA + 120; m += 8) {
      const f = fixOn(fa, m, 8, (t += 1000));
      const next = s.update(zoneAll, current, f);
      expect(next?.id ?? current, `at ${m.toFixed(0)} m`).toBe(a.id);
    }
    // Back at the junction, turn onto B: switch within a few checks.
    let switchedAfterM: number | null = null;
    for (let m = departB.m; m <= departB.m + 80; m += 8) {
      const next = s.update(zoneAll, current, fixOn(departB.cw, m, 8, (t += 1000)));
      if (next) {
        current = next.id;
        switchedAfterM ??= m - departB.m;
      }
    }
    expect(current).toBe(b.id);
    expect(switchedAfterM).not.toBeNull();
    expect(switchedAfterM!).toBeLessThanOrEqual(8 * (SWITCH_AFTER + 2));
  });

  it('a stop on a street warns the vehicle behind on the same street and direction only', async () => {
    const { a, b, atA, approachB } = crossing;
    const fa = carriagewayOf(a, 'fwd')!;
    const ra = carriagewayOf(a, 'rev')!;
    const fb = approachB.cw;
    const atB = approachB.m;
    const broker = new LoopbackBroker();
    const T0 = 1_766_000_000_000;
    let t = T0;
    let n = 0;
    const clock = { serverNow: () => t + 120, estimate: { offsetMs: 120, rttMs: 60 } };
    const make = (sid: string, corridor: Corridor) => {
      const bus = createEventBus();
      return new LivePipeline({
        corridor,
        mode: 'FIELD',
        role: 'SOLO',
        sid,
        transport: new LoopbackTransport(broker, bus),
        clock,
        bus,
        newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
        now: () => t,
        fogCorridor: 'test-highway-b',
      });
    };
    const lead = make('s-zone-lead-01', a);
    const behind = make('s-zone-behind1', a);
    const crossingCar = make('s-zone-cross-1', b);
    const opposite = make('s-zone-oppo-01', a);
    const sStop = atA + 25; // just past the crossing
    let sLead = sStop - 330;
    let vLead = 8;
    let sBehind = sLead - 280;
    let sCross = atB - 260;
    let sOpp = a.carriageways[0]!.lengthM - sStop - 260; // on rev, driving towards the lead
    const levels = { behind: [] as string[], cross: [] as string[], opp: [] as string[] };
    for (let i = 0; i < 75; i++) {
      t += 1000;
      if (sLead >= sStop - 30) vLead = Math.max(0, vLead - 3);
      sLead = Math.min(sStop, sLead + vLead);
      sBehind = Math.min(sBehind + 7, sLead - 70);
      sCross = Math.min(sCross + 7, atB - 40);
      sOpp = Math.min(sOpp + 7, a.carriageways[0]!.lengthM - sStop - 40);
      lead.onGps(fixOn(fa, sLead, vLead, t));
      behind.onGps(fixOn(fa, sBehind, 7, t));
      crossingCar.onGps(fixOn(fb, sCross, sCross >= atB - 40 ? 0 : 7, t));
      opposite.onGps(fixOn(ra, sOpp, sOpp >= a.carriageways[0]!.lengthM - sStop - 40 ? 0 : 7, t));
      lead.tick();
      levels.behind.push(behind.tick().alert.level);
      levels.cross.push(crossingCar.tick().alert.level);
      levels.opp.push(opposite.tick().alert.level);
      await new Promise((r) => setTimeout(r, 0));
    }
    const reports = broker.log.filter((m) => m.topic.startsWith('kk/v1/rep/'));
    const leadReport = reports.map((m) => HazardReport.parse(m.payload)).find((r) => r.sid === 's-zone-lead-01');
    expect(leadReport?.corridor).toBe(a.id);
    expect(leadReport?.cw).toBe('fwd');
    expect(levels.behind.some((l) => l === 'WARNING' || l === 'CRITICAL')).toBe(true);
    expect(levels.cross.every((l) => l === 'NONE')).toBe(true);
    expect(levels.opp.every((l) => l === 'NONE')).toBe(true);
    expect(crossingCar.stats().repsReceived).toBe(0);
    expect(opposite.stats().repsReceived).toBe(0);
  });

  it('the street lookup over the whole zone (and the demo road) is cheap enough for every fix', () => {
    const [w, s, e, n] = zone.bbox;
    corridorAt(everything, { lat: s, lon: w }); // builds the spatial index once
    const N = 3000;
    const t0 = performance.now();
    let on = 0;
    for (let i = 0; i < N; i++) {
      const lon = w + (((i * 7919) % 997) / 997) * (e - w);
      const lat = s + (((i * 104_729) % 991) / 991) * (n - s);
      if (corridorAt(everything, { lat, lon, accuracyM: 10, speedMps: 8, headingDeg: (i * 37) % 360 })) on++;
    }
    const perFixMs = (performance.now() - t0) / N;
    expect(on).toBeGreaterThan(0);
    expect(perFixMs).toBeLessThan(1);
  });
});
