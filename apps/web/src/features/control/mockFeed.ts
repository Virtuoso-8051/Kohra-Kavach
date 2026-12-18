/**
 * Scripted scenario for ?mock=1: a queue forms behind a stopped lead car on the selected corridor.
 * It feeds the same ingest path as live MQTT (so the map, wave, KPIs and feed are exercised end to
 * end) and everything it produces is flagged demo:true, which the UI shows as SIMULATED. Used for
 * Playwright tests and as an offline fallback for the demo video. Deterministic: no randomness.
 */
import { pointAtChainage } from '@kk/core/geo';
import type {
  Carriageway,
  Corridor,
  FlowState,
  FogState,
  HazardState,
  HazardStatus,
  IncidentEvent,
  TelemetryBatch,
} from '@kk/core/protocol';
import { bandOf } from '@kk/core/protocol';
import { loadControlCorridor } from './corridorSource';
import { ingestMessage, useControlStore } from './store';

/** Deterministic mix of vehicle classes from the id: mostly cars, some trucks and buses. */
function kindOf(sid: string): 'CAR' | 'TRUCK' | 'BUS' {
  const n = Number(sid.slice(-2));
  return n % 5 === 3 ? 'TRUCK' : n % 7 === 5 ? 'BUS' : 'CAR';
}

const FREE_MPS = 22;
const CAR_GAP_M = 8;
const STEP_S = 0.25;
const TICK_MS = 1000;
const LEAD_STOPS_AT_S = 6;
const LEAD_RESUMES_AT_S = 70;
const HAZARD_TTL_MS = 90_000;

interface SimCar {
  sid: string;
  x: number;
  v: number;
}

export function startMockFeed(): () => void {
  let stop: (() => void) | null = null;
  let current = '';
  const begin = (id: string) => {
    stop?.();
    current = id;
    useControlStore.getState().reset();
    stop = runScenario(id);
  };
  begin(useControlStore.getState().corridorId);
  const unsub = useControlStore.subscribe((s) => {
    if (s.corridorId !== current) begin(s.corridorId);
  });
  return () => {
    unsub();
    stop?.();
  };
}

function runScenario(corridorId: string): () => void {
  let timer: ReturnType<typeof setInterval> | null = null;
  let cancelled = false;
  void loadControlCorridor(corridorId)
    .then((corridor) => {
      if (!cancelled) timer = startTicking(corridor);
    })
    .catch(() => undefined);
  return () => {
    cancelled = true;
    if (timer) clearInterval(timer);
  };
}

function startTicking(corridor: Corridor): ReturnType<typeof setInterval> {
  const cw0 = corridor.carriageways[0]!;
  const cw1 = corridor.carriageways[1];
  const len = cw0.lengthM;
  const long = len > 20_000;
  const base = long ? 80_000 : 250;
  const span = long ? 4200 : Math.min(len - 600, 4200);
  const N = 14;
  const cars: SimCar[] = Array.from({ length: N }, (_, i) => ({
    sid: `mock-a-${String(i).padStart(2, '0')}`,
    x: base + (i * span * 0.62) / (N - 1),
    v: FREE_MPS,
  }));
  const oncoming: SimCar[] = cw1
    ? Array.from({ length: 8 }, (_, i) => ({
        sid: `mock-b-${String(i).padStart(2, '0')}`,
        x: base + (i * span * 1.5) / 8,
        v: 20 + (i % 3) * 2,
      }))
    : [];
  const start = Date.now();
  let hazardStatus: HazardStatus | null = null;
  let firstSeenMs = 0;
  let lastBand: number | null = null;
  let incidentOpenedMs = 0;
  let lastFogMs = 0;
  let cleared = false;

  const step = (tS: number) => {
    // Lead car (index N-1) stops, then resumes; followers brake behind it.
    for (let i = N - 1; i >= 0; i--) {
      const c = cars[i]!;
      const lead = i === N - 1;
      let target = FREE_MPS;
      if (lead) {
        if (tS >= LEAD_STOPS_AT_S && tS < LEAD_RESUMES_AT_S) target = 0;
      } else {
        const ahead = cars[i + 1]!;
        const gap = ahead.x - c.x - 4.6;
        target = Math.min(FREE_MPS, Math.max(0, (gap - CAR_GAP_M) / 1.4));
        if (gap < CAR_GAP_M) target = 0;
      }
      const a = target > c.v ? 2 : -6;
      c.v = a > 0 ? Math.min(target, c.v + a * STEP_S) : Math.max(target, c.v + a * STEP_S);
      c.x = Math.min(len - 1, c.x + c.v * STEP_S);
    }
    for (const o of oncoming) {
      o.x += o.v * STEP_S;
      if (o.x > base + span * 1.6) o.x = base;
    }
  };

  const batchOf = (cw: Carriageway, list: SimCar[], now: number): TelemetryBatch => ({
    v: 1,
    type: 'telb',
    src: 'ghost',
    corridor: corridor.id,
    cw: cw.id,
    band: bandOf(list[0]?.x ?? 0),
    demo: true,
    tMs: now,
    vehicles: list.map((c) => {
      const p = pointAtChainage(cw, c.x);
      return {
        sid: c.sid,
        chainageM: c.x,
        lat: p.lat,
        lon: p.lon,
        speedMps: c.v,
        accelMps2: 0,
        equipped: true,
        vclass: kindOf(c.sid),
      };
    }),
  });

  const publish = (tS: number, now: number) => {
    const lead = cars[N - 1]!;
    // The lead car is a phone; the rest are Ghost Fleet.
    const leadPoint = pointAtChainage(cw0, lead.x);
    ingestMessage(
      {
        v: 1,
        type: 'tel',
        sid: lead.sid,
        src: 'phone',
        corridor: corridor.id,
        cw: cw0.id,
        band: bandOf(lead.x),
        chainageM: lead.x,
        lat: leadPoint.lat,
        lon: leadPoint.lon,
        speedMps: lead.v,
        accelMps2: 0,
        headingDeg: leadPoint.bearingDeg,
        matchConf: 0.98,
        fogMode: true,
        demo: true,
        tMs: now,
      },
      now,
    );
    ingestMessage(batchOf(cw0, cars.slice(0, N - 1), now), now);
    if (cw1) ingestMessage(batchOf(cw1, oncoming, now), now);

    // Hazard from the stopped cars.
    const stopped = cars.filter((c) => c.v < 0.8);
    const flowBands = (cw: Carriageway, list: SimCar[]): FlowState => {
      const byBand = new Map<number, number[]>();
      for (const c of list) {
        const b = bandOf(c.x);
        byBand.set(b, [...(byBand.get(b) ?? []), c.v]);
      }
      return {
        v: 1,
        type: 'flow',
        corridor: corridor.id,
        cw: cw.id,
        windowS: 30,
        tMs: now,
        bands: [...byBand].map(([band, vs]) => {
          const mean = vs.reduce((a, b) => a + b, 0) / vs.length;
          return {
            band,
            meanSpeedMps: mean,
            n: vs.length,
            condition:
              mean < 5 ? ('JAM' as const) : mean < 15 ? ('SLOW' as const) : ('FREE' as const),
          };
        }),
        shockwaves: [],
      };
    };
    ingestMessage(flowBands(cw0, cars), now);
    if (cw1) ingestMessage(flowBands(cw1, oncoming), now);

    if (stopped.length > 0 && tS < LEAD_RESUMES_AT_S + 4) {
      const tail = Math.min(...stopped.map((c) => c.x));
      const head = Math.max(...stopped.map((c) => c.x));
      const status: HazardStatus =
        stopped.length >= 4 ? 'GROWING' : stopped.length >= 2 ? 'CONFIRMED' : 'CANDIDATE';
      if (!hazardStatus) firstSeenMs = now;
      hazardStatus = status;
      const p = pointAtChainage(cw0, tail);
      const band = bandOf(tail);
      const hz: HazardState = {
        hazardId: 'mock-hazard-01',
        corridor: corridor.id,
        cw: cw0.id,
        band,
        status,
        headChainageM: head,
        tailChainageM: tail,
        tailSpeedMps: -2,
        confidence: Math.min(0.99, 0.5 + stopped.length * 0.1),
        vehicles: stopped.length,
        kinds: ['STOPPED'],
        lat: p.lat,
        lon: p.lon,
        firstSeenMs,
        updatedMs: now,
        expiresMs: now + HAZARD_TTL_MS,
        lastReportTDetectMs: now - 380,
        lastEventId: '00000000-0000-4000-8000-000000000001',
        demo: true,
      };
      if (lastBand !== null && lastBand !== band) {
        ingestMessage(
          {
            v: 1,
            type: 'hazband',
            corridor: corridor.id,
            cw: cw0.id,
            band: lastBand,
            hazards: [],
            publishedMs: now,
          },
          now,
        );
      }
      lastBand = band;
      ingestMessage(
        {
          v: 1,
          type: 'hazband',
          corridor: corridor.id,
          cw: cw0.id,
          band,
          hazards: [hz],
          publishedMs: now,
        },
        now,
      );
      if (status !== 'CANDIDATE') {
        incidentOpenedMs ||= now;
        const inc: IncidentEvent = {
          v: 1,
          type: 'inc',
          incidentId: 'mock-incident-01',
          hazardId: hz.hazardId,
          corridor: corridor.id,
          cw: cw0.id,
          status: now - incidentOpenedMs > 12_000 ? 'ACKED' : 'OPEN',
          chainageM: tail,
          lat: p.lat,
          lon: p.lon,
          vehicles: stopped.length,
          openedMs: incidentOpenedMs,
          updatedMs: now,
          demo: true,
          ...(now - incidentOpenedMs > 12_000 ? { ackBy: 'control-room' } : {}),
        };
        ingestMessage(inc, now);
      }
    } else if (hazardStatus && !cleared) {
      cleared = true;
      if (lastBand !== null) {
        ingestMessage(
          {
            v: 1,
            type: 'hazband',
            corridor: corridor.id,
            cw: cw0.id,
            band: lastBand,
            hazards: [],
            publishedMs: now,
          },
          now,
        );
      }
    }

    if (now - lastFogMs > 10_000) {
      lastFogMs = now;
      const first = bandOf(base);
      const last = bandOf(Math.min(len, base + span * 1.6));
      const bands: FogState['bands'] = [];
      for (const cw of corridor.carriageways) {
        for (let b = first; b <= last; b++) {
          const dense = b % 3 !== 2;
          bands.push({
            cw: cw.id,
            band: b,
            visibilityM: dense ? 90 : 320,
            uncertaintyM: 40,
            category: dense ? 'DENSE' : 'MODERATE',
            confidence: 0.7,
            sources: ['MODEL', 'CROWD'],
          });
        }
      }
      ingestMessage(
        { v: 1, type: 'fog', corridor: corridor.id, tMs: now, bands, stations: [] },
        now,
      );
    }
  };

  const tick = () => {
    const now = Date.now();
    const tS = (now - start) / 1000;
    for (let k = 0; k < TICK_MS / 1000 / STEP_S; k++) step(tS);
    publish(tS, now);
    useControlStore.getState().pruneWaves(now);
  };
  tick();
  return setInterval(tick, TICK_MS);
}
