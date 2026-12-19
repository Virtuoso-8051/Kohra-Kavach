import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { IoTDataPlaneClient, PublishCommand } from '@aws-sdk/client-iot-data-plane';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { applyReport, emptyFusionState, rateLimitKey, sequentialIdFactory } from '@kk/core/fusion';
import { FlowState, FogState, HazardBand, StateSnapshot, topics } from '@kk/core/protocol';
import { handler as fusionHandler } from '../src/fusion/handler.js';
import { decodeRecord, handler as flowHandler, resetFlowWindows } from '../src/flow/handler.js';
import { handler as fogHandler, resetFogCache } from '../src/fog/handler.js';
import { handler as stateHandler } from '../src/api/state.js';
import {
  FUSION_SORT_KEY,
  decodeFusionItem,
  decodeState,
  encodeState,
  loadFusion,
  mutateFusion,
  planPublishes,
} from '../src/lib/fusion-store.js';
import { resetIotClient } from '../src/lib/iot.js';
import { corridorById } from '../src/lib/corridors.js';
import { ACTIVE_ZONE_PK } from '../src/lib/zone-active.js';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { CW, CORRIDOR, fakeDynamo, report, ruleEvent, telemetry } from './pipeline-fixtures.js';
import { context, httpEvent, parseBody } from './fixtures.js';

const ENV = {
  HAZARDS_TABLE: 'hz',
  REPORTS_TABLE: 'rep',
  RATE_LIMIT_TABLE: 'rl',
  FLOW_TABLE: 'flow',
  FOG_TABLE: 'fog',
  EVENT_BUS_NAME: 'kavach-events',
  IOT_ENDPOINT: 'test-ats.iot.ap-south-1.amazonaws.com',
};
const iot = mockClient(IoTDataPlaneClient);
const eb = mockClient(EventBridgeClient);

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  iot.reset();
  iot.on(PublishCommand).resolves({});
  eb.reset();
  eb.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [] });
  resetIotClient();
  resetFlowWindows();
  resetFogCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const repTopic = (band: number, cw = CW) => topics.rep(CORRIDOR, cw, band);
const published = () =>
  iot.commandCalls(PublishCommand).map((c) => {
    const i = c.args[0].input;
    return { topic: i.topic as string, retain: i.retain, qos: i.qos, expiry: i.messageExpiry, body: JSON.parse(new TextDecoder().decode(i.payload as Uint8Array)) as unknown };
  });

describe('fusion store', () => {
  it('round-trips the state through gzip', () => {
    const s = applyReport(emptyFusionState(), report(), Date.now(), undefined, sequentialIdFactory()).state;
    expect(decodeState(encodeState(s))).toEqual(s);
  });

  it('plans at most one retained publish per second per band, piggybacking on pending ones', () => {
    const now = 1_797_552_000_000;
    const msg = HazardBand.parse({ v: 1, type: 'hazband', corridor: CORRIDOR, cw: CW, band: 1, hazards: [], publishedMs: now });
    // new band: now
    expect(planPublishes([msg], {}, now).scheduled[0]?.atMs).toBe(now);
    // published 300 ms ago with another signature: wait for the window
    expect(planPublishes([msg], { '1': { s: 'old', t: now - 300 } }, now).scheduled[0]?.atMs).toBe(now + 700);
    // a publish is already pending 600 ms ahead: ride on it
    const ride = planPublishes([msg], { '1': { s: 'old', t: now + 600 } }, now);
    expect(ride.scheduled).toEqual([]);
    expect(ride.pub['1']).toEqual({ s: '', t: now + 600 });
    // unchanged: nothing
    expect(planPublishes([msg], { '1': { s: '', t: now - 5000 } }, now).scheduled).toEqual([]);
  });

  it('serialises concurrent writers with optimistic concurrency (no lost update)', async () => {
    const db = fakeDynamo({ getDelayMs: 5 });
    const a = report({ sid: 'vehicle-aaaa', chainageM: 2500 });
    const b = report({ sid: 'vehicle-bbbb', chainageM: 2450 });
    const run = (r: typeof a) =>
      mutateFusion('hz', CORRIDOR, CW, (state, now) => {
        const res = applyReport(state, r, now, undefined, () => `hz_${r.sid}`);
        return { state: res.state, extra: res.outcome };
      });
    const [ra, rb] = await Promise.all([run(a), run(b)]);
    expect(db.conflicts()).toBeGreaterThan(0);
    expect([ra.extra, rb.extra].sort()).toEqual(['JOINED', 'NEW']);
    const final = await loadFusion('hz', CORRIDOR, CW);
    expect(final.version).toBe(2);
    expect(Object.keys(final.state.seen).sort()).toEqual([a.eventId, b.eventId].sort());
    const h = Object.values(final.state.hazards);
    expect(h).toHaveLength(1);
    expect(Object.keys(h[0]?.members ?? {}).sort()).toEqual(['vehicle-aaaa', 'vehicle-bbbb']);
  });
});

describe('fusion handler', () => {
  it('fuses a report, persists it and publishes a retained HazardBand with MQTT 5 expiry and QoS 1', async () => {
    const db = fakeDynamo();
    const r = report();
    const res = await fusionHandler(ruleEvent(r, repTopic(r.band)), context);
    expect(res).toMatchObject({ kind: 'report', outcome: 'NEW', published: 1 });
    const [p] = published();
    expect(p).toMatchObject({ topic: topics.haz(CORRIDOR, CW, r.band), retain: true, qos: 1 });
    expect(p?.expiry).toBeGreaterThan(60);
    const band = HazardBand.parse(p?.body);
    expect(band.hazards[0]).toMatchObject({ status: 'CANDIDATE', lastEventId: r.eventId, vehicles: 1 });
    const item = db.table('hz').get(`${CORRIDOR}#${CW}|${FUSION_SORT_KEY}`);
    expect(decodeFusionItem(item).version).toBe(1);
    expect(db.table('rep').get(`${r.eventId}|`)).toMatchObject({ outcome: 'NEW' });
  });

  it('confirms with two stopped vehicles and emits IncidentOpened once', async () => {
    fakeDynamo();
    const a = report({ sid: 'vehicle-aaaa' });
    await fusionHandler(ruleEvent(a, repTopic(a.band), 'client-a'), context);
    await new Promise((r) => setTimeout(r, 1050)); // respect the 1 s retained window
    const b = report({ sid: 'vehicle-bbbb', chainageM: 2440 });
    const res = await fusionHandler(ruleEvent(b, repTopic(b.band), 'client-b'), context);
    expect(res).toMatchObject({ outcome: 'JOINED', opened: 1 });
    const last = HazardBand.parse(published().at(-1)?.body);
    expect(last.hazards[0]).toMatchObject({ status: 'CONFIRMED', vehicles: 2 });
    const entry = eb.commandCalls(PutEventsCommand)[0]?.args[0].input.Entries?.[0];
    expect(entry).toMatchObject({ EventBusName: 'kavach-events', DetailType: 'IncidentOpened', Source: 'kohra-kavach.fusion' });
    // a duplicate delivery changes nothing and emits nothing
    await fusionHandler(ruleEvent(b, repTopic(b.band), 'client-b'), context);
    expect(eb.commandCalls(PutEventsCommand)).toHaveLength(1);
  });

  it('rejects invalid, mismatched, privileged and test-corridor reports without throwing', async () => {
    fakeDynamo();
    const r = report();
    expect((await fusionHandler(ruleEvent({ ...r, chainageM: -5 }, repTopic(r.band)))).outcome).toBe('INVALID');
    expect((await fusionHandler(ruleEvent(r, repTopic(r.band + 1)))).outcome).toBe('MISMATCH');
    expect((await fusionHandler(ruleEvent({ ...r, src: 'ops' }, repTopic(r.band)))).outcome).toBe('PRIVILEGED');
    expect((await fusionHandler(ruleEvent({ ...r, corridor: 'smoke-test' }, topics.rep('smoke-test', 'fwd', 1)))).outcome).toBe('IGNORED_CORRIDOR');
    expect((await fusionHandler(ruleEvent({ ...r, corridor: 'nowhere' }, topics.rep('nowhere', CW, r.band)))).outcome).toBe('UNKNOWN_CORRIDOR');
    expect(iot.commandCalls(PublishCommand)).toHaveLength(0);
  });

  it('rate-limits a flooding client', async () => {
    const db = fakeDynamo();
    db.table('rl').set(`${rateLimitKey('flooder', Date.now())}|`, { pk: rateLimitKey('flooder', Date.now()), count: 30 });
    const r = report();
    expect((await fusionHandler(ruleEvent(r, repTopic(r.band), 'flooder'))).outcome).toBe('RATE_LIMITED');
    expect(iot.commandCalls(PublishCommand)).toHaveLength(0);
  });

  it('tick decays hazards on every catalogued carriageway without failing', async () => {
    fakeDynamo();
    const res = await fusionHandler({ kind: 'tick' }, context);
    expect(res.kind).toBe('tick');
  });
});

describe('nodal-zone streets', () => {
  it('a report on a zone street is fused, registered as active, swept by the tick and served by GET /v1/state', async () => {
    const db = fakeDynamo();
    const street = corridorById('z1-s0001')!;
    const cw = street.carriageways[0]!;
    const r = report({ corridor: street.id, cw: cw.id, chainageM: Math.min(150, cw.lengthM / 2), band: 0 });
    const res = await fusionHandler(ruleEvent(r, topics.rep(street.id, cw.id, 0)));
    expect(res.kind).toBe('report');
    expect(published().some((p) => p.topic === topics.haz(street.id, cw.id, 0))).toBe(true);
    expect(db.table('hz').get(`${ACTIVE_ZONE_PK}|${street.id}#${cw.id}`)).toMatchObject({ corridor: street.id, cw: cw.id });

    const gets = () => db.ddb.commandCalls(GetCommand).filter((c) => c.args[0].input.Key?.pk === `${street.id}#${cw.id}`).length;
    const before = gets();
    await fusionHandler({ kind: 'tick' }, context);
    expect(gets()).toBeGreaterThan(before);
    // Streets without a report are never swept.
    expect(db.ddb.commandCalls(GetCommand).some((c) => String(c.args[0].input.Key?.pk).startsWith('z1-s0002#'))).toBe(false);

    const body = StateSnapshot.parse(parseBody(await stateHandler(httpEvent(), context)));
    expect(body.hazardBands.some((b) => b.corridor === street.id && b.hazards.length > 0)).toBe(true);
  });
});

describe('GET /v1/state reads the fusion state', () => {
  it('returns the fused hazard band', async () => {
    fakeDynamo();
    const r = report();
    await fusionHandler(ruleEvent(r, repTopic(r.band)));
    const res = await stateHandler(httpEvent(), context);
    const body = StateSnapshot.parse(parseBody(res));
    expect(body.hazardBands).toHaveLength(1);
    expect(body.hazardBands[0]?.hazards[0]?.lastEventId).toBe(r.eventId);
  });
});

const kinesisEvent = (msgs: Array<{ msg: object; topic: string }>) => ({
  Records: msgs.map(({ msg, topic }, i) => ({
    kinesis: { data: Buffer.from(JSON.stringify({ ...msg, kkTopic: topic, kkRxMs: Date.now() })).toString('base64'), sequenceNumber: String(i), partitionKey: 'k' },
  })),
}) as never;

describe('flow handler', () => {
  it('decodes telemetry records only and stamps them with the receive time', () => {
    const t = telemetry({ tMs: 1_797_552_000_000 });
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64');
    const d = decodeRecord(enc({ ...t, kkTopic: topics.tel(CORRIDOR, CW, t.band), kkRxMs: 1_797_552_123_000 }));
    expect(d?.tMs).toBe(1_797_552_123_000);
    expect(decodeRecord(enc({ ...report(), kkTopic: repTopic(1), kkRxMs: 1 }))).toBeNull();
    expect(decodeRecord('not-base64-json')).toBeNull();
  });

  it('publishes a retained FlowState, writes the Flow table and clears a hazard passed by moving members', async () => {
    const db = fakeDynamo();
    const a = report({ sid: 'vehicle-aaaa', chainageM: 2500 });
    await fusionHandler(ruleEvent(a, repTopic(a.band)));
    iot.resetHistory();
    // the reporter drives off and another car passes the head at speed
    const msgs = [
      { msg: telemetry({ sid: 'vehicle-aaaa', chainageM: 2520, speedMps: 14 }), topic: topics.tel(CORRIDOR, CW, 1) },
      { msg: telemetry({ sid: 'passer-00001', chainageM: 2450, speedMps: 20 }), topic: topics.tel(CORRIDOR, CW, 1) },
      { msg: telemetry({ sid: 'passer-00001', chainageM: 2560, speedMps: 20 }), topic: topics.tel(CORRIDOR, CW, 1) },
    ];
    const res = await flowHandler(kinesisEvent(msgs));
    expect(res).toMatchObject({ accepted: 3, rejected: 0, flowPublished: 1 });
    const flow = published().find((p) => p.topic === topics.flow(CORRIDOR, CW));
    expect(flow).toMatchObject({ retain: true, qos: 1 });
    expect(FlowState.parse(flow?.body).bands[0]?.n).toBe(2);
    expect([...db.table('flow').values()]).toHaveLength(1);
    const state = (await loadFusion('hz', CORRIDOR, CW)).state;
    const h = Object.values(state.hazards)[0];
    expect(Object.keys(h?.evidence ?? {})).toEqual(expect.arrayContaining(['pass|passer-00001', 'moving|vehicle-aaaa']));
  });
});

describe('fog handler', () => {
  it('never throws when the network is down and publishes nothing without a source', async () => {
    fakeDynamo();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const res = await fogHandler();
    expect(res.corridors.every((c) => !c.published)).toBe(true);
    expect(iot.commandCalls(PublishCommand)).toHaveLength(0);
  }, 20_000);

  it('estimates fog from METAR and the model and publishes FogState retained per corridor', async () => {
    const db = fakeDynamo();
    const obsTime = Math.floor(Date.now() / 1000) - 600;
    const metar = [
      { icaoId: 'VEPT', lat: 25.591, lon: 85.088, obsTime, visib: 0.25, temp: 12, dewp: 12, wspd: 2, rawOb: 'VEPT 180500Z 00002KT 0400 FG' },
      { icaoId: 'VIAG', lat: 27.156, lon: 77.961, obsTime, visib: 1.06, temp: 17, dewp: 10, wspd: 6 },
    ];
    const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString().slice(0, 16);
    const model = (lat: number, lon: number) => ({ latitude: lat, longitude: lon, utc_offset_seconds: 0, hourly: { time: [hour], visibility: [3000], temperature_2m: [12], dew_point_2m: [11.5], wind_speed_10m: [3] } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body = url.includes('aviationweather') ? metar : url.includes('latitude=25') || url.includes('latitude=25.') ? model(25.55, 85.12) : [model(27.5, 77.7), model(28, 77.6)];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    const res = await fogHandler();
    const hwyB = res.corridors.find((c) => c.corridor === CORRIDOR);
    expect(hwyB).toMatchObject({ published: true, metarFallback: false });
    const msg = published().find((p) => p.topic === topics.fog(CORRIDOR));
    const fog = FogState.parse(msg?.body);
    expect(fog.bands.length).toBeGreaterThan(0);
    expect(fog.stations.map((s) => s.icao)).toContain('VEPT');
    expect(msg?.retain).toBe(true);
    expect([...db.table('fog').keys()].some((k) => k.endsWith('#stations'))).toBe(true);
  });
});
