/**
 * Incident workflow check against the DEPLOYED backend: waits for incidents opened after this script
 * started (run tools/rehearsal/e2e.ts alongside it), acknowledges the first one as an operator and
 * leaves the rest to escalate, then prints the final status of each. Exit 1 on failure.
 *
 *   KK_OPERATOR_EMAIL=... KK_OPERATOR_PASSWORD=... AWS_PROFILE=andaaz \
 *     npx tsx tools/rehearsal/incident-ack.ts [--wait 90] [--ack 1] [--follow 150]
 *
 * The operator signs in with USER_PASSWORD_AUTH (the same call the Control Room makes); the account
 * must already have a permanent password and be in the "operators" group.
 */
import { parseArgs } from 'node:util';
import { IncidentEvent, IncidentList } from '@kk/core/protocol';
import { REGION, STACKS, requireOutput, stackOutputs } from '../web-config/aws.js';

const { values } = parseArgs({
  options: {
    wait: { type: 'string', default: '90' },
    ack: { type: 'string', default: '1' },
    follow: { type: 'string', default: '150' },
  },
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signIn(clientId: string, email: string, password: string): Promise<string> {
  const res = await fetch(`https://cognito-idp.${REGION}.amazonaws.com/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth' },
    body: JSON.stringify({ AuthFlow: 'USER_PASSWORD_AUTH', ClientId: clientId, AuthParameters: { USERNAME: email, PASSWORD: password } }),
  });
  const json = (await res.json()) as { AuthenticationResult?: { IdToken?: string }; ChallengeName?: string; message?: string };
  if (!res.ok) throw new Error(`sign-in failed: ${json.message ?? res.status}`);
  if (!json.AuthenticationResult?.IdToken) throw new Error(`sign-in needs ${json.ChallengeName ?? 'another step'} (set a permanent password first)`);
  return json.AuthenticationResult.IdToken;
}

async function listIncidents(api: string): Promise<IncidentEvent[]> {
  const res = await fetch(`${api}/v1/incidents`, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`GET /v1/incidents: HTTP ${res.status}`);
  return IncidentList.parse(await res.json()).incidents;
}

async function main(): Promise<void> {
  const email = process.env.KK_OPERATOR_EMAIL;
  const password = process.env.KK_OPERATOR_PASSWORD;
  if (!email || !password) throw new Error('set KK_OPERATOR_EMAIL and KK_OPERATOR_PASSWORD');
  const [apiOut, incOut] = await Promise.all([stackOutputs(STACKS.api), stackOutputs(STACKS.incidents)]);
  const api = requireOutput(apiOut, STACKS.api, 'ApiBaseUrl').replace(/\/$/, '');
  const token = await signIn(requireOutput(incOut, STACKS.incidents, 'UserPoolClientId'), email, password);
  console.log('operator signed in');

  const start = Date.now();
  const wantAcks = Number(values.ack);
  const acked = new Set<string>();
  const seen = new Map<string, IncidentEvent>();
  while (Date.now() - start < Number(values.wait) * 1000 && acked.size < wantAcks) {
    for (const inc of await listIncidents(api)) {
      if (inc.openedMs < start - 5_000) continue;
      if (!seen.has(inc.incidentId)) console.log(`incident ${inc.incidentId} ${inc.status} on ${inc.corridor}/${inc.cw} km ${(inc.chainageM / 1000).toFixed(1)}, ${inc.vehicles} vehicles, demo=${inc.demo}`);
      seen.set(inc.incidentId, inc);
      if (inc.status === 'OPEN' && acked.size < wantAcks && !acked.has(inc.incidentId)) {
        const t0 = Date.now();
        const res = await fetch(`${api}/v1/incidents/${inc.incidentId}/ack`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ note: 'rehearsal check' }),
        });
        const body = (await res.json()) as unknown;
        if (!res.ok) throw new Error(`ack ${inc.incidentId}: HTTP ${res.status} ${JSON.stringify(body)}`);
        const ev = IncidentEvent.parse(body);
        console.log(`ACK ${inc.incidentId}: HTTP ${res.status} -> ${ev.status} by ${ev.ackBy ?? '?'} in ${Date.now() - t0} ms`);
        acked.add(inc.incidentId);
      }
    }
    await sleep(2000);
  }
  if (seen.size === 0) throw new Error(`no incident opened within ${values.wait} s`);
  if (acked.size < Math.min(wantAcks, seen.size)) throw new Error('could not acknowledge an OPEN incident in time');

  // Let unacknowledged incidents reach ESCALATED (120 s) and cleared hazards close.
  const followUntil = Date.now() + Number(values.follow) * 1000;
  while (Date.now() < followUntil) {
    await sleep(10_000);
    const now = new Map((await listIncidents(api)).map((i) => [i.incidentId, i]));
    for (const [id, prev] of seen) {
      const cur = now.get(id);
      if (cur && cur.status !== prev.status) {
        console.log(`incident ${id}: ${prev.status} -> ${cur.status}${cur.reportKey ? ` (report ${cur.reportKey})` : ''}`);
        seen.set(id, cur);
      }
    }
    if ([...seen.values()].every((i) => i.status === 'CLOSED')) break;
  }
  console.log('final:', [...seen.values()].map((i) => `${i.incidentId}=${i.status}${i.ackBy ? `(${i.ackBy})` : ''}`).join(', '));
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
