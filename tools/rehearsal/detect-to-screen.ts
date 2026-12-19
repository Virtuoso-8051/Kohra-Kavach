/**
 * Detect-to-screen latency as the Control Room measures it, from a guest MQTT connection (the same
 * path as the browser): subscribe kk/v1/haz/#, and for every band message take a sample only when
 * a hazard's lastEventId is new (a new report was fused) — never for republishes after decay,
 * sightings or refresh — as (receive time on the server clock) - lastReportTDetectMs. The server
 * clock offset comes from GET /v1/time (best of 5 by round trip).
 *
 *   npx tsx tools/rehearsal/detect-to-screen.ts [--seconds 120]
 * Run it while a Ghost Fleet (or real phones) produces reports.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { CognitoIdentityClient } from '@aws-sdk/client-cognito-identity';
import { HazardBand, RuntimeConfig, topicFilters } from '@kk/core/protocol';
import { REGION, REPO_ROOT } from '../web-config/aws.js';
import { newGuest, openMqtt, subscribeAll } from './mqtt-guest.js';

const { values } = parseArgs({ options: { seconds: { type: 'string', default: '120' } } });
const cfg = RuntimeConfig.parse(JSON.parse(readFileSync(path.join(REPO_ROOT, 'apps/web/public/config.json'), 'utf8')));

async function clockOffsetMs(): Promise<{ offsetMs: number; rttMs: number }> {
  let best = { offsetMs: 0, rttMs: Infinity };
  for (let i = 0; i < 5; i++) {
    const t0 = Date.now();
    const { serverMs } = (await (await fetch(`${cfg.apiBaseUrl}/v1/time`)).json()) as { serverMs: number };
    const t1 = Date.now();
    if (t1 - t0 < best.rttMs) best = { offsetMs: serverMs - (t0 + t1) / 2, rttMs: t1 - t0 };
  }
  return best;
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))] ?? NaN;
};

const clock = await clockOffsetMs();
console.log(`server clock offset ${Math.round(clock.offsetMs)} ms (rtt ${clock.rttMs} ms)`);
const guest = await newGuest(new CognitoIdentityClient({ region: REGION }), cfg.identityPoolId);
const client = await openMqtt(cfg.iotEndpoint, guest);
await subscribeAll(client, [topicFilters.allHaz]);
const seen = new Map<string, string>();
const fresh: number[] = [];
const naive: number[] = [];
client.on('message', (_topic, payload) => {
  const nowServer = Date.now() + clock.offsetMs;
  const p = HazardBand.safeParse(JSON.parse(payload.toString()));
  if (!p.success) return;
  for (const h of p.data.hazards) {
    const ms = nowServer - h.lastReportTDetectMs;
    naive.push(ms); // the old rule: every band update
    const prev = seen.get(h.hazardId);
    seen.set(h.hazardId, h.lastEventId);
    if (prev === h.lastEventId) continue;
    if (prev === undefined && nowServer - h.firstSeenMs > 5000) continue;
    fresh.push(ms);
  }
});
await new Promise((r) => setTimeout(r, Number(values.seconds) * 1000));
client.end(true);
const fmt = (xs: number[]) => (xs.length ? `p50 ${Math.round(pct(xs, 0.5))} ms, p95 ${Math.round(pct(xs, 0.95))} ms, max ${Math.round(Math.max(...xs))} ms, n ${xs.length}` : 'no samples');
console.log(`new reports only (Control Room rule): ${fmt(fresh)}`);
console.log(`every band update (old rule):         ${fmt(naive)}`);
