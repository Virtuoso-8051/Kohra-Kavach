/**
 * M0 acceptance test against the deployed stacks. Prints a PASS/FAIL table; exits 1 on any FAIL.
 *   AWS_PROFILE=andaaz npx tsx tools/smoke/iot-smoke.ts [--only iot|maps]
 *
 *  a  guest connects over WSS (MQTT 5) with clientId = Cognito identity id
 *  b  the same guest with a different clientId is rejected (clientId lock)
 *  c  guest publish -> guest subscribe round trip on kk/v1/rep/smoke-test/fwd/0 (20 msgs, p50/p95)
 *  d  guest publish to kk/v1/haz/... is denied and not delivered
 *  d2 guest retained publish to rep is denied (no iot:RetainPublish)
 *  e  admin retained HazardBand (expiry 8 s) reaches a NEW exact subscriber ...
 *  e2 ... but not a wildcard (kk/v1/haz/#) subscriber
 *  f  after 10 s a new exact subscriber gets nothing (MQTT 5 expiry); then the topic is cleared
 *  m1 Standard (light) style descriptor returns 200 with the web app's Referer
 *  m2 Hybrid (satellite) style descriptor returns 200 with the web app's Referer
 */
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { CognitoIdentityClient, GetCredentialsForIdentityCommand, GetIdCommand } from '@aws-sdk/client-cognito-identity';
import { DescribeKeyCommand, LocationClient } from '@aws-sdk/client-location';
import { IoTDataPlaneClient, PublishCommand } from '@aws-sdk/client-iot-data-plane';
import { HazardBand, HazardReport, topicFilters, topics } from '@kk/core/protocol';
import { connect, type IClientOptions, type MqttClient } from 'mqtt';
import { REGION, STACKS, adminCredentials, mapStyleUrl, requireOutput, stackOutputs } from '../web-config/aws.js';
import { percentile, presignIotWssUrl, type AwsCreds } from './presign.js';

const { values } = parseArgs({ options: { only: { type: 'string' } } });
const RUN = randomUUID().slice(0, 8);
const CORRIDOR = 'smoke-test';
const REP_TOPIC = topics.rep(CORRIDOR, 'fwd', 0);
const HAZ_TOPIC = topics.haz(CORRIDOR, 'fwd', 0);
const RETAIN_EXPIRY_S = 8;

interface Row { id: string; name: string; ok: boolean; detail: string }
const rows: Row[] = [];
const clients: MqttClient[] = [];

async function check(id: string, name: string, fn: () => Promise<string>): Promise<void> {
  try {
    rows.push({ id, name, ok: true, detail: await fn() });
  } catch (err) {
    rows.push({ id, name, ok: false, detail: err instanceof Error ? err.message : String(err) });
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Guest { identityId: string; creds: AwsCreds }

async function newGuest(cognito: CognitoIdentityClient, poolId: string): Promise<Guest> {
  const { IdentityId } = await cognito.send(new GetIdCommand({ IdentityPoolId: poolId }));
  if (!IdentityId) throw new Error('GetId returned no IdentityId');
  const { Credentials: c } = await cognito.send(new GetCredentialsForIdentityCommand({ IdentityId }));
  if (!c?.AccessKeyId || !c.SecretKey || !c.SessionToken) throw new Error('GetCredentialsForIdentity returned no credentials');
  return { identityId: IdentityId, creds: { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretKey, sessionToken: c.SessionToken } };
}

/** Resolves on CONNACK; rejects on error, close or timeout. */
async function openMqtt(endpoint: string, guest: Guest, clientId: string, timeoutMs = 10_000): Promise<MqttClient> {
  const url = await presignIotWssUrl({ endpoint, region: REGION, credentials: guest.creds });
  const opts: IClientOptions = { protocolVersion: 5, clientId, clean: true, keepalive: 30, reconnectPeriod: 0, connectTimeout: timeoutMs };
  return new Promise((resolve, reject) => {
    const client = connect(url, opts);
    clients.push(client);
    const timer = setTimeout(() => fail(new Error(`no CONNACK within ${timeoutMs} ms`)), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      client.off('connect', onConnect);
      client.off('error', fail);
      client.off('close', onClose);
    };
    function fail(err: Error) {
      cleanup();
      client.end(true);
      reject(err);
    }
    function onConnect() {
      cleanup();
      client.on('error', () => undefined); // later errors are observed through publish/subscribe results
      resolve(client);
    }
    function onClose() {
      fail(new Error('connection closed before CONNACK'));
    }
    client.once('connect', onConnect);
    client.once('error', fail);
    client.once('close', onClose);
  });
}

interface Received { topic: string; text: string; retain: boolean; at: number }
function collect(client: MqttClient): Received[] {
  const got: Received[] = [];
  client.on('message', (topic, payload, packet) => got.push({ topic, text: payload.toString('utf8'), retain: packet.retain, at: performance.now() }));
  return got;
}

async function subscribe(client: MqttClient, filter: string): Promise<void> {
  const granted = await client.subscribeAsync(filter, { qos: 1 });
  if (granted.some((g) => g.qos >= 128)) throw new Error(`SUBACK refused ${filter}`);
}

/** True if the broker refused the publish (error, disconnect or no PUBACK within timeoutMs). */
async function publishRefused(client: MqttClient, topic: string, payload: string, retain: boolean, timeoutMs = 4000): Promise<string> {
  try {
    const r = await Promise.race([
      client.publishAsync(topic, payload, { qos: 1, retain }).then(() => 'acked'),
      new Promise<string>((res) => setTimeout(() => res('no PUBACK (connection dropped)'), timeoutMs)),
    ]);
    return r === 'acked' ? '' : r;
  } catch (err) {
    return `refused: ${err instanceof Error ? err.message : String(err)}`;
  }
}

function report(seq: number, marker: string): string {
  const now = Date.now();
  return JSON.stringify(
    HazardReport.parse({
      v: 1, type: 'rep', eventId: randomUUID(), sid: `smoke-${RUN}`, src: 'phone', kind: 'HARD_BRAKE',
      corridor: CORRIDOR, cw: 'fwd', band: 0, chainageM: 100 + seq, lat: 25.6, lon: 85.1,
      speedBeforeMps: 20, peakDecelMps2: 5, matchConf: 0.9, eventConf: 0.9, fogMode: false, demo: true,
      tDetectMs: now, seq,
    }),
  ).replace('"type":"rep"', `"type":"rep","marker":"${marker}"`);
}

function hazardBand(hazardId: string): string {
  const now = Date.now();
  return JSON.stringify(
    HazardBand.parse({
      v: 1, type: 'hazband', corridor: CORRIDOR, cw: 'fwd', band: 0, publishedMs: now,
      hazards: [{
        hazardId, corridor: CORRIDOR, cw: 'fwd', band: 0, status: 'CONFIRMED', headChainageM: 150, tailChainageM: 100,
        tailSpeedMps: 0, confidence: 0.9, vehicles: 2, kinds: ['STOPPED'], lat: 25.6, lon: 85.1,
        firstSeenMs: now, updatedMs: now, expiresMs: now + RETAIN_EXPIRY_S * 1000, lastReportTDetectMs: now,
        lastEventId: randomUUID(), demo: true,
      }],
    }),
  );
}

async function adminPublish(iot: IoTDataPlaneClient, topic: string, payload: string, messageExpiry?: number): Promise<void> {
  await iot.send(new PublishCommand({ topic, qos: 1, retain: true, payload: new TextEncoder().encode(payload), ...(messageExpiry ? { messageExpiry } : {}) }));
}

async function iotChecks(): Promise<void> {
  const rt = await stackOutputs(STACKS.realtime);
  const poolId = requireOutput(rt, STACKS.realtime, 'IdentityPoolId');
  const endpoint = requireOutput(rt, STACKS.realtime, 'IotEndpoint');
  console.log(`IoT endpoint ${endpoint}, run ${RUN}`);
  const cognito = new CognitoIdentityClient({ region: REGION }); // GetId/GetCredentialsForIdentity are unsigned
  const iot = new IoTDataPlaneClient({ region: REGION, endpoint: `https://${endpoint}`, credentials: adminCredentials() });
  await adminPublish(iot, HAZ_TOPIC, ''); // start clean (empty retained payload deletes)

  const g1 = await newGuest(cognito, poolId);
  let c1: MqttClient | undefined;
  await check('a', 'guest connects, clientId = identity id', async () => {
    const t0 = performance.now();
    c1 = await openMqtt(endpoint, g1, g1.identityId);
    return `${Math.round(performance.now() - t0)} ms`;
  });

  await check('b', 'foreign clientId is rejected', async () => {
    try {
      const c = await openMqtt(endpoint, g1, `kk-${randomUUID()}`, 8000);
      c.end(true);
    } catch (err) {
      return `rejected (${err instanceof Error ? err.message : String(err)})`;
    }
    throw new Error('connected with a foreign clientId: lock NOT enforced (fallback: rely on clientid() + rate limits)');
  });

  const g2 = await newGuest(cognito, poolId);
  const c2 = await openMqtt(endpoint, g2, g2.identityId);
  const got2 = collect(c2);
  await subscribe(c2, REP_TOPIC);
  await subscribe(c2, HAZ_TOPIC);

  await check('c', `rep round trip x20 (${REP_TOPIC})`, async () => {
    if (!c1) throw new Error('needs (a)');
    const sent = new Map<string, number>();
    for (let i = 0; i < 20; i++) {
      const marker = `${RUN}-c-${i}`;
      sent.set(marker, performance.now());
      await c1.publishAsync(REP_TOPIC, report(i, marker), { qos: 1 });
      await sleep(100);
    }
    await sleep(3000);
    const rtt = [...sent].flatMap(([m, t]) => {
      const r = got2.find((g) => g.text.includes(m));
      return r ? [r.at - t] : [];
    });
    if (rtt.length < 20) throw new Error(`${20 - rtt.length}/20 messages lost`);
    return `20/20, p50 ${percentile(rtt, 50).toFixed(0)} ms, p95 ${percentile(rtt, 95).toFixed(0)} ms (plan: <300/<800)`;
  });

  await check('d', 'guest publish to haz is denied', async () => {
    if (!c1) throw new Error('needs (a)');
    const marker = `${RUN}-d`;
    const refused = await publishRefused(c1, HAZ_TOPIC, hazardBand(`smoke-${RUN}-d`).replace('"v":1', `"v":1,"marker":"${marker}"`), false);
    await sleep(2000);
    if (got2.some((g) => g.text.includes(marker))) throw new Error('message was DELIVERED to a subscriber');
    if (!refused) throw new Error('broker acknowledged the publish');
    return refused;
  });

  await check('d2', 'guest retained publish is denied', async () => {
    const g = await newGuest(cognito, poolId);
    const c = await openMqtt(endpoint, g, g.identityId);
    const marker = `${RUN}-d2`;
    const refused = await publishRefused(c, REP_TOPIC, report(99, marker), true);
    await sleep(2000);
    if (got2.some((x) => x.text.includes(marker))) throw new Error('retained publish was DELIVERED');
    if (!refused) throw new Error('broker acknowledged the retained publish');
    return refused;
  });

  const g4 = await newGuest(cognito, poolId);
  const g5 = await newGuest(cognito, poolId);
  const c4 = await openMqtt(endpoint, g4, g4.identityId);
  const c5 = await openMqtt(endpoint, g5, g5.identityId);
  const got4 = collect(c4);
  const got5 = collect(c5);
  const hazardId = `smoke-${RUN}-e`;
  const t0 = Date.now();
  await adminPublish(iot, HAZ_TOPIC, hazardBand(hazardId), RETAIN_EXPIRY_S);
  await Promise.all([subscribe(c4, HAZ_TOPIC), subscribe(c5, topicFilters.allHaz)]);
  await sleep(3000);

  await check('e', 'retained hazard reaches new exact subscriber', async () => {
    const r = got4.find((g) => g.topic === HAZ_TOPIC && g.text.includes(hazardId));
    if (!r) throw new Error('retained message not received');
    HazardBand.parse(JSON.parse(r.text));
    return `received (retain flag ${r.retain}), valid HazardBand`;
  });
  await check('e2', 'wildcard subscriber gets no retained copy', async () => {
    if (got5.some((g) => g.text.includes(hazardId))) throw new Error('wildcard subscriber received the retained message');
    return 'none received';
  });

  await sleep(Math.max(0, t0 + 10_000 - Date.now()));
  await check('f', 'retained hazard expires after 8 s', async () => {
    const g = await newGuest(cognito, poolId);
    const c = await openMqtt(endpoint, g, g.identityId);
    const got = collect(c);
    await subscribe(c, HAZ_TOPIC);
    await sleep(3000);
    if (got.some((x) => x.text.includes(hazardId))) throw new Error('expired retained message was still delivered');
    return 'nothing delivered';
  });

  await adminPublish(iot, HAZ_TOPIC, '');
  await adminPublish(iot, REP_TOPIC, '');
}

async function mapChecks(): Promise<void> {
  const [maps, web] = await Promise.all([stackOutputs(STACKS.maps), stackOutputs(STACKS.web)]);
  const keyName = requireOutput(maps, STACKS.maps, 'MapsApiKeyName');
  const referer = `${requireOutput(web, STACKS.web, 'BranchUrl')}/`;
  const loc = new LocationClient({ region: REGION, credentials: adminCredentials() });
  const key = (await loc.send(new DescribeKeyCommand({ KeyName: keyName }))).Key ?? '';
  const styles: Array<[string, string, string]> = [
    ['m1', 'Standard light style descriptor 200', mapStyleUrl(REGION, 'Standard', key, 'Light')],
    ['m2', 'Hybrid satellite style descriptor 200', mapStyleUrl(REGION, 'Hybrid', key)],
  ];
  for (const [id, name, url] of styles) {
    await check(id, name, async () => {
      const res = await fetch(url, { headers: { referer } });
      const body = await res.text();
      if (res.status !== 200) throw new Error(`HTTP ${res.status}: ${body.slice(0, 160)}`);
      const style = JSON.parse(body) as { sources?: object; layers?: unknown[] };
      if (!style.sources || !Array.isArray(style.layers)) throw new Error('not a MapLibre style document');
      return `200, ${style.layers.length} layers, ${Object.keys(style.sources).length} sources`;
    });
  }
}

async function main(): Promise<void> {
  const hardStop = setTimeout(() => {
    console.error('smoke test timed out after 180 s');
    process.exit(1);
  }, 180_000);
  try {
    if (values.only !== 'maps') await iotChecks();
    if (values.only !== 'iot') await mapChecks();
  } catch (err) {
    rows.push({ id: '!', name: 'setup', ok: false, detail: err instanceof Error ? err.message : String(err) });
  } finally {
    for (const c of clients) c.end(true);
    clearTimeout(hardStop);
  }
  console.log(`\n${'ID'.padEnd(4)}${'CHECK'.padEnd(46)}${'RESULT'.padEnd(8)}DETAIL`);
  for (const r of rows) console.log(`${r.id.padEnd(4)}${r.name.padEnd(46)}${(r.ok ? 'PASS' : 'FAIL').padEnd(8)}${r.detail}`);
  process.exitCode = rows.every((r) => r.ok) ? 0 : 1;
}

void main();
