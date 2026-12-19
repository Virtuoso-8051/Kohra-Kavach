/**
 * Scripted test feed for ?mock=1 (Playwright, screenshots, offline rehearsal). It drives the same
 * ingest path as live MQTT, so the map, waves, KPIs and the incidents timeline are exercised end to
 * end. The connection chip says "Test feed" throughout. Deterministic: no randomness.
 *
 *  - Nodal zone: three phones drive along zone streets; one stops for a while, which raises a
 *    hazard and a normal incident (Open -> Acknowledged -> Cleared).
 *  - Yamuna Expressway: a Ghost-Fleet-like fleet of virtual vehicles in three lanes plus one phone;
 *    the carriageway is blocked at km 20, the queue grows, the warning wave runs upstream, and the
 *    incident walks through the accident chain (Suspected accident -> Officer notified ->
 *    Acknowledged -> Emergency services notified). "Stop Ghost Fleet" stops it; the hazard clears.
 */
import { destinationPoint, pointAtChainage } from '@kk/core/geo';
import type {
  Carriageway,
  Corridor,
  FlowState,
  FogState,
  HazardState,
  TelemetryBatch,
} from '@kk/core/protocol';
import { bandOf } from '@kk/core/protocol';
import { loadCorridorIndex } from '../../lib/corridors';
import { loadControlCorridor } from './corridorSource';
import { GHOST_CW } from './ghostFleet';
import type { IncidentEventX } from './incidentSchema';
import { ingestMessage, useControlStore } from './store';
import { YAMUNA_ID, fallbackZone, fetchZone } from './zone';

const TICK_MS = 1000;
const STEP_S = 0.25;
const LANES = 3;
const PER_LANE = 70;
const SPACING_M = 70;
const START_M = 15_200;
const BLOCK_M = 20_000;
const BLOCK_AT_S = 6;
const WRAP_M = 22_000;
const FREE_MPS = 17;
const LANE_W_M = 3.6;

interface Car {
  sid: string;
  lane: number;
  x: number;
  v: number;
  a: number;
  phone: boolean;
  crashed: boolean;
  vclass: 'CAR' | 'TRUCK' | 'BUS';
}

const kindOf = (i: number): Car['vclass'] => (i % 6 === 3 ? 'TRUCK' : i % 11 === 5 ? 'BUS' : 'CAR');

export function startMockFeed(): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  // The scripted fleet starts running; with ?fleetApi the toggle (and so the fleet) follows the API.
  const fleetApi =
    typeof location !== 'undefined' && new URLSearchParams(location.search).has('fleetApi');
  if (!fleetApi)
    useControlStore
      .getState()
      .setRun({ state: 'running', runId: 'mock-run', startedMs: Date.now(), progress: 0.05 });
  void (async () => {
    const yamuna = await loadControlCorridor(YAMUNA_ID).catch(() => null);
    const zone = (await fetchZone()) ?? fallbackZone(await loadCorridorIndex().catch(() => []));
    const zoneRoads: Corridor[] = [];
    for (const id of zone?.corridorIds.slice(0, 6) ?? []) {
      const c = await loadControlCorridor(id).catch(() => null);
      if (c && (c.carriageways[0]?.lengthM ?? 0) > 300) zoneRoads.push(c);
      if (zoneRoads.length >= 3) break;
    }
    if (cancelled) return;
    const tick = scenario(yamuna, zoneRoads);
    tick();
    timer = setInterval(tick, TICK_MS);
  })();
  return () => {
    cancelled = true;
    if (timer) clearInterval(timer);
  };
}

function scenario(yamuna: Corridor | null, zoneRoads: Corridor[]): () => void {
  const t0 = Date.now();
  const cw = yamuna
    ? (yamuna.carriageways.find((c) => c.id === GHOST_CW) ?? yamuna.carriageways[0]!)
    : null;
  const cars: Car[] = [];
  const initFleet = () => {
    cars.length = 0;
    for (let lane = 0; lane < LANES; lane++) {
      for (let i = 0; i < PER_LANE; i++) {
        const n = lane * PER_LANE + i;
        cars.push({
          sid: n === 40 ? 'mock-phone-y1' : `ghmockv${n}`,
          lane,
          x: START_M + i * SPACING_M + lane * 23,
          v: FREE_MPS - lane * 1.5,
          a: 0,
          phone: n === 40,
          crashed: false,
          vclass: kindOf(n),
        });
      }
    }
  };
  initFleet();
  let fleetT0 = t0;
  let runN = 1;
  let fleetCleared = false;
  let incidentOpenedMs = 0;
  let firstSeenMs = 0;
  let lastEventN = 0;
  let lastStoppedCount = 0;
  let zoneIncidentMs = 0;
  let zoneHazardSince = 0;
  let zoneBand: number | null = null;
  let lastFogMs = 0;

  const fleetRunning = () => useControlStore.getState().run.state === 'running';

  const stepFleet = (tS: number) => {
    const blocked = tS >= BLOCK_AT_S;
    for (let lane = 0; lane < LANES; lane++) {
      const list = cars.filter((c) => c.lane === lane).sort((a, b) => b.x - a.x);
      for (let k = 0; k < list.length; k++) {
        const c = list[k]!;
        const leader = list[k - 1];
        let gap = Infinity;
        if (leader && leader.x > c.x) gap = leader.x - c.x - 6;
        if (blocked && c.x < BLOCK_M) gap = Math.min(gap, BLOCK_M - c.x - 2);
        const free = FREE_MPS - lane * 1.5;
        let target = free;
        if (gap < 7) target = 0;
        else if (gap < 140) target = Math.min(free, Math.max(0, (gap - 7) / 1.6));
        const before = c.v;
        const acc = target > c.v ? 1.6 : -6.5;
        c.v = acc > 0 ? Math.min(target, c.v + acc * STEP_S) : Math.max(target, c.v + acc * STEP_S);
        c.a = (c.v - before) / STEP_S;
        c.x += c.v * STEP_S;
        if (blocked && !c.crashed && c.v === 0 && BLOCK_M - c.x < 10) c.crashed = true;
      }
      // Vehicles that passed downstream re-enter upstream: a steady inflow towards the queue.
      for (const c of list) {
        if (c.x > WRAP_M) {
          const tail = Math.min(...list.map((o) => o.x));
          c.x = tail - SPACING_M;
          c.v = FREE_MPS - lane * 1.5;
          c.crashed = false;
        }
      }
    }
  };

  const place = (c: Corridor, w: Carriageway, x: number, lane: number) => {
    const p = pointAtChainage(w, Math.max(0, Math.min(w.lengthM, x)));
    const off = (lane - (LANES - 1) / 2) * LANE_W_M;
    const q = off === 0 ? p : destinationPoint(p.lat, p.lon, p.bearingDeg + 90, off);
    return { lat: q.lat, lon: q.lon, bearingDeg: p.bearingDeg, corridor: c.id };
  };

  const publishFleet = (now: number) => {
    if (!yamuna || !cw) return;
    const byBand = new Map<number, TelemetryBatch['vehicles']>();
    for (const c of cars) {
      const p = place(yamuna, cw, c.x, c.lane);
      if (c.phone) {
        ingestMessage(
          {
            v: 1,
            type: 'tel',
            sid: c.sid,
            src: 'phone',
            corridor: yamuna.id,
            cw: cw.id,
            band: bandOf(c.x),
            chainageM: c.x,
            lat: p.lat,
            lon: p.lon,
            speedMps: c.v,
            accelMps2: Math.max(-20, Math.min(20, c.a)),
            headingDeg: ((p.bearingDeg % 360) + 360) % 360,
            matchConf: 0.97,
            fogMode: true,
            demo: false,
            tMs: now,
          },
          now,
        );
        continue;
      }
      const b = bandOf(c.x);
      const list = byBand.get(b) ?? [];
      list.push({
        sid: c.sid,
        chainageM: c.x,
        lat: p.lat,
        lon: p.lon,
        speedMps: c.v,
        accelMps2: Math.max(-20, Math.min(20, c.a)),
        vclass: c.vclass,
        equipped: true,
        ...(c.crashed ? { crashed: true } : {}),
      });
      byBand.set(b, list);
    }
    for (const [band, vehicles] of byBand) {
      for (let k = 0; k < vehicles.length; k += 250) {
        ingestMessage(
          {
            v: 1,
            type: 'telb',
            src: 'ghost',
            corridor: yamuna.id,
            cw: cw.id,
            band,
            demo: true,
            tMs: now,
            vehicles: vehicles.slice(k, k + 250),
          },
          now,
        );
      }
    }
    // Flow strip.
    const speeds = new Map<number, number[]>();
    for (const c of cars) speeds.set(bandOf(c.x), [...(speeds.get(bandOf(c.x)) ?? []), c.v]);
    const flow: FlowState = {
      v: 1,
      type: 'flow',
      corridor: yamuna.id,
      cw: cw.id,
      windowS: 30,
      tMs: now,
      bands: [...speeds].map(([band, vs]) => {
        const mean = vs.reduce((a, b) => a + b, 0) / vs.length;
        return {
          band,
          meanSpeedMps: mean,
          n: vs.length,
          condition:
            mean < 5 ? ('JAM' as const) : mean < 12 ? ('SLOW' as const) : ('FREE' as const),
        };
      }),
      shockwaves: [],
    };
    ingestMessage(flow, now);
  };

  const publishFleetHazard = (now: number) => {
    if (!yamuna || !cw) return;
    const stopped = cars.filter((c) => c.v < 0.8 && c.x < BLOCK_M + 5);
    const band = bandOf(BLOCK_M - 1);
    if (stopped.length === 0) return;
    const tail = Math.min(...stopped.map((c) => c.x));
    if (stopped.length !== lastStoppedCount) {
      lastStoppedCount = stopped.length;
      lastEventN++;
    }
    firstSeenMs ||= now;
    const p = place(yamuna, cw, tail, 1);
    const hz: HazardState = {
      hazardId: `mock-hazard-yamuna-${runN}`,
      corridor: yamuna.id,
      cw: cw.id,
      band: bandOf(tail),
      status: stopped.length >= 4 ? 'GROWING' : stopped.length >= 2 ? 'CONFIRMED' : 'CANDIDATE',
      headChainageM: BLOCK_M,
      tailChainageM: tail,
      tailSpeedMps: -1.5,
      confidence: Math.min(0.99, 0.6 + stopped.length * 0.03),
      vehicles: stopped.length,
      kinds: ['STOPPED', 'HARD_BRAKE'],
      lat: p.lat,
      lon: p.lon,
      firstSeenMs,
      updatedMs: now,
      expiresMs: now + 120_000,
      lastReportTDetectMs: now - 240 - (lastEventN % 5) * 35,
      lastEventId: `00000000-0000-4000-8000-${String(lastEventN).padStart(12, '0')}`,
      demo: true,
      reporterSids: stopped.slice(0, 20).map((c) => c.sid),
    };
    ingestMessage(
      {
        v: 1,
        type: 'hazband',
        corridor: yamuna.id,
        cw: cw.id,
        band,
        hazards: [hz],
        publishedMs: now,
      },
      now,
    );
    if (stopped.length >= 2) {
      incidentOpenedMs ||= now;
      const t = (now - incidentOpenedMs) / 1000;
      const accident =
        t < 6
          ? undefined
          : {
              stage:
                t < 8
                  ? ('SUSPECTED' as const)
                  : t < 18
                    ? ('NOTIFIED' as const)
                    : ('DISPATCHED' as const),
              suspectedMs: incidentOpenedMs + 6000,
              ...(t >= 8 ? { notifiedMs: incidentOpenedMs + 8000 } : {}),
              ...(t >= 18 ? { ackedMs: incidentOpenedMs + 17_000, ackBy: 'Duty officer' } : {}),
              ...(t >= 18
                ? { dispatchedMs: incidentOpenedMs + 18_000, dispatchBy: 'officer' as const }
                : {}),
              vehicles: stopped.length,
              rule: '3 or more vehicles stopped at one spot for 60 s or more',
            };
      const inc: IncidentEventX = {
        v: 1,
        type: 'inc',
        incidentId: `mock-incident-yamuna-${runN}`,
        hazardId: hz.hazardId,
        corridor: yamuna.id,
        cw: cw.id,
        status: t >= 17 ? 'ACKED' : 'OPEN',
        chainageM: tail,
        lat: p.lat,
        lon: p.lon,
        vehicles: stopped.length,
        openedMs: incidentOpenedMs,
        updatedMs: now,
        demo: true,
        ...(t >= 17 ? { ackBy: 'Duty officer' } : {}),
        ...(accident ? { accident } : {}),
      };
      useControlStore.getState().applyIncident(inc);
    }
  };

  const clearFleet = (now: number) => {
    if (fleetCleared || !yamuna || !cw) return;
    fleetCleared = true;
    useControlStore.setState((s) => {
      const waves = s.waves.filter((w) => w.corridor !== yamuna.id);
      return { waves };
    });
    ingestMessage(
      {
        v: 1,
        type: 'hazband',
        corridor: yamuna.id,
        cw: cw.id,
        band: bandOf(BLOCK_M - 1),
        hazards: [],
        publishedMs: now,
      },
      now,
    );
    const prev = useControlStore.getState().incidents[`mock-incident-yamuna-${runN}`];
    if (prev)
      useControlStore.getState().applyIncident({ ...prev, status: 'CLOSED', updatedMs: now });
  };

  // Nodal zone: phones on zone streets; phone 0 stops between 18 s and 48 s of every 70 s.
  const phones = zoneRoads.map((c, i) => ({
    c,
    w: c.carriageways[0]!,
    x: 40 + i * 90,
    v: 8 + i,
    a: 0,
    sid: `mock-phone-z${i + 1}`,
  }));
  const stepZone = (tS: number) => {
    phones.forEach((p, i) => {
      const cyc = tS % 70;
      const stopNow = i === 0 && cyc >= 18 && cyc < 48;
      const target = stopNow ? 0 : 8 + i;
      const before = p.v;
      p.v =
        target < p.v
          ? Math.max(target, p.v - 5 * (TICK_MS / 1000))
          : Math.min(target, p.v + 1.5 * (TICK_MS / 1000));
      p.a = (p.v - before) / (TICK_MS / 1000);
      p.x += p.v * (TICK_MS / 1000);
      if (p.x > p.w.lengthM - 5) p.x = 5;
    });
  };
  const publishZone = (now: number) => {
    for (const p of phones) {
      const q = pointAtChainage(p.w, p.x);
      ingestMessage(
        {
          v: 1,
          type: 'tel',
          sid: p.sid,
          src: 'phone',
          corridor: p.c.id,
          cw: p.w.id,
          band: bandOf(p.x),
          chainageM: p.x,
          lat: q.lat,
          lon: q.lon,
          speedMps: p.v,
          accelMps2: Math.max(-20, Math.min(20, p.a)),
          headingDeg: ((q.bearingDeg % 360) + 360) % 360,
          matchConf: 0.95,
          fogMode: true,
          demo: false,
          tMs: now,
        },
        now,
      );
    }
    const p = phones[0];
    if (!p) return;
    const band = bandOf(p.x);
    if (p.v < 0.8) {
      zoneHazardSince ||= now;
      zoneBand = band;
      const q = pointAtChainage(p.w, p.x);
      const hz: HazardState = {
        hazardId: 'mock-hazard-zone',
        corridor: p.c.id,
        cw: p.w.id,
        band,
        status: 'CONFIRMED',
        headChainageM: p.x,
        tailChainageM: p.x,
        tailSpeedMps: 0,
        confidence: 0.86,
        vehicles: 1,
        kinds: ['STOPPED'],
        lat: q.lat,
        lon: q.lon,
        firstSeenMs: zoneHazardSince,
        updatedMs: zoneHazardSince,
        expiresMs: now + 120_000,
        lastReportTDetectMs: zoneHazardSince - 310,
        lastEventId: '00000000-0000-4000-8000-00000000aaaa',
        demo: false,
        reporterSids: [p.sid],
      };
      ingestMessage(
        {
          v: 1,
          type: 'hazband',
          corridor: p.c.id,
          cw: p.w.id,
          band,
          hazards: [hz],
          publishedMs: now,
        },
        now,
      );
      if (now - zoneHazardSince > 3000) {
        zoneIncidentMs ||= now;
        const acked = now - zoneIncidentMs > 9000;
        useControlStore.getState().applyIncident({
          v: 1,
          type: 'inc',
          incidentId: 'mock-incident-zone',
          hazardId: hz.hazardId,
          corridor: p.c.id,
          cw: p.w.id,
          status: acked ? 'ACKED' : 'OPEN',
          chainageM: p.x,
          lat: q.lat,
          lon: q.lon,
          vehicles: 1,
          openedMs: zoneIncidentMs,
          updatedMs: now,
          demo: false,
          ...(acked ? { ackBy: 'Duty officer' } : {}),
        });
      }
    } else if (zoneHazardSince) {
      zoneHazardSince = 0;
      if (zoneBand !== null) {
        ingestMessage(
          {
            v: 1,
            type: 'hazband',
            corridor: p.c.id,
            cw: p.w.id,
            band: zoneBand,
            hazards: [],
            publishedMs: now,
          },
          now,
        );
      }
      const prev = useControlStore.getState().incidents['mock-incident-zone'];
      if (prev && prev.status !== 'CLOSED')
        useControlStore.getState().applyIncident({ ...prev, status: 'CLOSED', updatedMs: now });
      zoneIncidentMs = 0;
    }
  };

  const publishFog = (now: number) => {
    if (now - lastFogMs < 10_000) return;
    lastFogMs = now;
    const fogFor = (c: Corridor, first: number, last: number): FogState => {
      const bands: FogState['bands'] = [];
      for (const w of c.carriageways) {
        for (let b = first; b <= last; b++) {
          const dense = b % 3 !== 2;
          bands.push({
            cw: w.id,
            band: b,
            visibilityM: dense ? 60 : 240,
            uncertaintyM: 40,
            category: dense ? 'DENSE' : 'MODERATE',
            confidence: 0.7,
            sources: ['MODEL', 'CROWD'],
          });
        }
      }
      return { v: 1, type: 'fog', corridor: c.id, tMs: now, bands, stations: [] };
    };
    if (yamuna) ingestMessage(fogFor(yamuna, bandOf(START_M - 2000), bandOf(WRAP_M + 2000)), now);
    for (const c of zoneRoads) ingestMessage(fogFor(c, 0, bandOf(c.carriageways[0]!.lengthM)), now);
  };

  return () => {
    const now = Date.now();
    const tS = (now - t0) / 1000;
    if (fleetRunning()) {
      if (fleetCleared) {
        // Restarted after a stop: a fresh fleet.
        fleetCleared = false;
        initFleet();
        fleetT0 = now;
        incidentOpenedMs = 0;
        firstSeenMs = 0;
        lastStoppedCount = 0;
        runN++;
      }
      const fS = (now - fleetT0) / 1000;
      for (let k = 0; k < TICK_MS / 1000 / STEP_S; k++) stepFleet(fS);
      publishFleet(now);
      publishFleetHazard(now);
      const st = useControlStore.getState();
      if (st.run.runId === 'mock-run') st.setRun({ ...st.run, progress: Math.min(0.97, fS / 300) });
    } else {
      clearFleet(now);
    }
    stepZone(tS);
    publishZone(now);
    publishFog(now);
    useControlStore.getState().pruneWaves(now);
  };
}
