/**
 * M2 software rehearsal against the DEPLOYED backend (plan §6.11 item 6, §13 M2). Exit 1 on failure.
 *   AWS_PROFILE=andaaz npx tsx tools/rehearsal/e2e.ts [--corridor test-highway-b] [--runs 4] [--strict]
 *
 * Three anonymous guests, exactly like phones: LEAD (stops), FOLLOWER (behind it, same carriageway)
 * and OPPOSITE (other carriageway). Per run, at a fresh chainage 600 m from the previous one:
 *   LEAD HARD_BRAKE -> LEAD STOPPED -> FOLLOWER STOPPED 60 m behind (all QoS 1, demo:true).
 * Asserts
 *   FAST     every rep reaches the follower over MQTT, p95 < 800 ms (publish -> receive, one clock)
 *   CONFIRM  every run yields a retained-topic CONFIRMED/GROWING HazardBand naming one of the run's
 *            reports, p95 < 1500 ms from that report's publish (run 0 is a reported warm-up unless --strict)
 *   ISOLATION the opposite-carriageway client receives nothing from this rehearsal
 *   FLOW     after the vehicles drive off, a FlowState for the carriageway with vehicles in it arrives
 *            live, and a fresh subscriber afterwards gets it as a RETAINED message
 * Info: hazard with 2 vehicles (incident) and clearing after the vehicles drive off; LatencySample
 * messages are published so the CloudWatch latency metrics see the rehearsal.
 * Nothing is retained by guests; the rehearsal hazards clear themselves (moving members + decay).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { CognitoIdentityClient } from '@aws-sdk/client-cognito-identity';
import { lastBand, loadCorridor, pointAtChainage } from '@kk/core/geo';
import { FlowState, HazardBand, HazardReport, LatencySample, Telemetry, bandOf, topics } from '@kk/core/protocol';
import type { HazardKind, LatencyPath } from '@kk/core/protocol';
import type { MqttClient } from 'mqtt';
import { percentile } from '../smoke/presign.js';
import { REGION, REPO_ROOT, STACKS, requireOutput, stackOutputs } from '../web-config/aws.js';
import { newGuest, openMqtt, subscribeAll } from './mqtt-guest.js';

const { values } = parseArgs({
  options: {
    corridor: { type: 'string', default: 'test-highway-b' },
    runs: { type: 'string', default: '4' },
    strict: { type: 'boolean', default: false },
  },
});
const RUN = randomUUID().slice(0, 8);
const FAST_P95_MS = 800;
const CONFIRM_P95_MS = 1500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Rx {
  topic: string;
  text: string;
  retain: boolean;
  at: number;
}
function collect(client: MqttClient): Rx[] {
  const got: Rx[] = [];
  client.on('message', (topic, payload, packet) => got.push({ topic, text: payload.toString('utf8'), retain: packet.retain, at: performance.now() }));
  return got;
}

async function main(): Promise<void> {
  const corridor = loadCorridor(readFileSync(join(REPO_ROOT, 'data', 'corridors', `${values.corridor}.json`), 'utf8'));
  const [cw, opposite] = corridor.carriageways;
  if (!cw || !opposite) throw new Error(`${corridor.id} needs two carriageways`);
  const runs = Math.max(1, Number(values.runs));
  const chainages = Array.from({ length: runs }, (_, i) => 300 + i * 600).filter((c) => c < cw.lengthM - 150);
  if (chainages.length < runs) console.log(`note: ${cw.id} is ${Math.round(cw.lengthM)} m long; running ${chainages.length} runs`);

  const rt = await stackOutputs(STACKS.realtime);
  const poolId = requireOutput(rt, STACKS.realtime, 'IdentityPoolId');
  const endpoint = requireOutput(rt, STACKS.realtime, 'IotEndpoint');
  console.log(`rehearsal ${RUN} on ${corridor.id}/${cw.id} (opposite ${opposite.id}), ${REGION}, ${chainages.length} runs`);

  const cognito = new CognitoIdentityClient({ region: REGION });
  const [gLead, gFollow, gOpp] = await Promise.all([newGuest(cognito, poolId), newGuest(cognito, poolId), newGuest(cognito, poolId)]);
  const [lead, follower, opp] = await Promise.all([openMqtt(endpoint, gLead), openMqtt(endpoint, gFollow), openMqtt(endpoint, gOpp)]);
  const clients = [lead, follower, opp];
  try {
    const gotF = collect(follower);
    const gotO = collect(opp);
    // Only the bands the runs use (+1): IoT Core allows 50 subscriptions per connection, so a long
    // corridor (e.g. 165 km = 83 bands x rep+haz) cannot be subscribed whole.
    const usedBands = bandOf(Math.max(...chainages)) + 1;
    const bandTopics = (c: typeof cw) =>
      Array.from({ length: Math.min(lastBand(c), usedBands, 20) + 1 }, (_, b) => [topics.rep(corridor.id, c.id, b), topics.haz(corridor.id, c.id, b)]).flat();
    await subscribeAll(follower, [...bandTopics(cw), topics.flow(corridor.id, cw.id)]);
    await subscribeAll(opp, bandTopics(opposite));

    const sent = new Map<string, number>(); // eventId -> publish time
    const report = (sid: string, kind: HazardKind, chainageM: number, seq: number) => {
      const p = pointAtChainage(cw, chainageM);
      return HazardReport.parse({
        v: 1, type: 'rep', eventId: randomUUID(), sid, src: 'phone', kind, corridor: corridor.id, cw: cw.id, band: bandOf(chainageM),
        chainageM, lat: p.lat, lon: p.lon, speedBeforeMps: kind === 'HARD_BRAKE' ? 20 : 3, peakDecelMps2: kind === 'HARD_BRAKE' ? 6 : 1,
        matchConf: 0.95, eventConf: 0.9, fogMode: true, demo: true, tDetectMs: Date.now(), seq,
      });
    };
    const publish = async (client: MqttClient, r: HazardReport) => {
      sent.set(r.eventId, performance.now());
      await client.publishAsync(topics.rep(r.corridor, r.cw, r.band), JSON.stringify(r), { qos: 1 });
    };
    const latency = async (client: MqttClient, sid: string, path: LatencyPath, eventId: string, ms: number) => {
      const s = LatencySample.parse({ v: 1, type: 'lat', sid, path, eventId, latencyMs: Math.round(ms), clockOffsetMs: 0, rttMs: 0, demo: true, tMs: Date.now() });
      await client.publishAsync(topics.lat(sid), JSON.stringify(s), { qos: 1 });
    };

    const fast: number[] = [];
    const confirm: Array<{ run: number; ms: number | null }> = [];
    let lost = 0;
    let incidents = 0;
    const runSids: string[] = [];
    for (const [i, c] of chainages.entries()) {
      const L = `e2e-${RUN}-L${i}`;
      const F = `e2e-${RUN}-F${i}`;
      runSids.push(L, F);
      const reps = [report(L, 'HARD_BRAKE', c, 0)];
      await publish(lead, reps[0] as HazardReport);
      await sleep(1200);
      reps.push(report(L, 'STOPPED', c + 5, 1));
      await publish(lead, reps[1] as HazardReport);
      await sleep(1200);
      reps.push(report(F, 'STOPPED', c - 60, 0));
      await publish(follower, reps[2] as HazardReport);
      const ids = new Set(reps.map((r) => r.eventId));

      let confirmed: number | null = null;
      let two = false;
      const until = performance.now() + 6000;
      while (performance.now() < until && (confirmed === null || !two)) {
        await sleep(100);
        for (const m of gotF) {
          if (!m.topic.includes('/haz/') || m.text.length === 0) continue;
          const band = HazardBand.safeParse(JSON.parse(m.text));
          if (!band.success) continue;
          for (const h of band.data.hazards) {
            if (!ids.has(h.lastEventId) || (h.status !== 'CONFIRMED' && h.status !== 'GROWING')) continue;
            const ms = m.at - (sent.get(h.lastEventId) ?? m.at);
            if (confirmed === null) {
              confirmed = ms;
              await latency(follower, F, 'CONFIRM', h.lastEventId, ms);
            }
            if (h.vehicles >= 2) two = true;
          }
        }
      }
      for (const r of reps) {
        const rx = gotF.find((m) => m.topic.includes('/rep/') && m.text.includes(r.eventId));
        if (!rx) {
          lost++;
          continue;
        }
        const ms = rx.at - (sent.get(r.eventId) ?? rx.at);
        fast.push(ms);
        await latency(follower, F, 'FAST', r.eventId, ms);
      }
      if (two) incidents++;
      confirm.push({ run: i, ms: confirmed });
      console.log(`run ${i} @${c} m: confirm ${confirmed === null ? 'MISSING' : `${Math.round(confirmed)} ms`}, 2 vehicles ${two ? 'yes' : 'no'}`);
    }

    // Drive off: members move again and a passer crosses the heads (flow + clearing path).
    for (let k = 0; k < 3; k++) {
      for (const [i, c] of chainages.entries()) {
        for (const [sid, client, base] of [[`e2e-${RUN}-L${i}`, lead, c + 5], [`e2e-${RUN}-F${i}`, follower, c - 60], [`e2e-${RUN}-P${i}`, lead, c - 40]] as const) {
          const chainageM = base + 15 * (k + 1);
          const p = pointAtChainage(cw, chainageM);
          const t = Telemetry.parse({ v: 1, type: 'tel', sid, src: 'phone', corridor: corridor.id, cw: cw.id, band: bandOf(chainageM), chainageM, lat: p.lat, lon: p.lon, speedMps: 15, accelMps2: 0.5, headingDeg: 0, matchConf: 0.95, fogMode: true, demo: true, tMs: Date.now() });
          await client.publishAsync(topics.tel(corridor.id, cw.id, t.band), JSON.stringify(t), { qos: 1 });
        }
      }
      await sleep(1000);
    }
    await sleep(6000);
    const flowTopic = topics.flow(corridor.id, cw.id);
    const isFlow = (m: Rx) => {
      if (m.topic !== flowTopic || m.text.length === 0) return false;
      let f;
      try {
        f = FlowState.safeParse(JSON.parse(m.text));
      } catch {
        return false;
      }
      return f.success && f.data.corridor === corridor.id && f.data.cw === cw.id && f.data.bands.some((b) => b.n > 0);
    };
    const flowLive = gotF.filter((m) => !m.retain && isFlow(m)).length;
    const clearing = gotF.some((m) => m.topic.includes('/haz/') && /"status":"CLEAR(ING|ED)"/.test(m.text) && [...sent.keys()].some((id) => m.text.includes(id)));

    const leak = gotO.filter((m) => m.text.includes(RUN) || [...sent.keys()].some((id) => m.text.includes(id)));
    const otherLive = gotO.filter((m) => !m.retain).length;
    // A fresh subscription after the run must get the FlowState as a retained message.
    const before = gotO.length;
    await subscribeAll(opp, [flowTopic]);
    const retainedUntil = performance.now() + 3000;
    let flowRetained = false;
    while (!flowRetained && performance.now() < retainedUntil) {
      await sleep(100);
      flowRetained = gotO.slice(before).some((m) => m.retain && isFlow(m));
    }
    const counted = values.strict ? confirm : confirm.filter((c) => c.run > 0 || confirm.length === 1);
    const confirmMs = counted.flatMap((c) => (c.ms === null ? [] : [c.ms]));
    const rows: Array<[string, boolean, string]> = [
      ['FAST     reps delivered', lost === 0, `${fast.length}/${fast.length + lost}`],
      ['FAST     p95 < 800 ms', fast.length > 0 && percentile(fast, 95) < FAST_P95_MS, `p50 ${Math.round(percentile(fast, 50))} ms, p95 ${Math.round(percentile(fast, 95))} ms`],
      ['CONFIRM  every run confirmed', confirm.every((c) => c.ms !== null), confirm.map((c) => (c.ms === null ? 'x' : Math.round(c.ms))).join(', ') + ' ms'],
      ['CONFIRM  p95 < 1500 ms', confirmMs.length > 0 && percentile(confirmMs, 95) < CONFIRM_P95_MS, `p50 ${Math.round(percentile(confirmMs, 50))} ms, p95 ${Math.round(percentile(confirmMs, 95))} ms${values.strict ? '' : ' (warm-up run 0 excluded)'}`],
      ['ISOLATION opposite carriageway silent', leak.length === 0, `${leak.length} leaked, ${otherLive} other live msgs`],
      ['FLOW     state published live', flowLive > 0, `${flowLive} FlowState msgs on ${flowTopic}`],
      ['FLOW     state retained after the run', flowRetained, flowRetained ? 'retained copy received by a new subscriber' : 'no retained FlowState within 3 s'],
    ];
    const info: Array<[string, string]> = [
      ['incident (2 vehicles)', `${incidents}/${chainages.length} runs`],
      ['clearing seen', clearing ? 'yes' : 'not yet (decay clears within minutes)'],
    ];
    console.log('\nResult');
    for (const [name, ok, detail] of rows) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(40)} ${detail}`);
    for (const [name, detail] of info) console.log(`INFO  ${name.padEnd(40)} ${detail}`);
    process.exitCode = rows.every((r) => r[1]) ? 0 : 1;
  } finally {
    for (const c of clients) c.end(true);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
