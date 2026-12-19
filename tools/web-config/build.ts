/**
 * Writes apps/web/public/config.json from the deployed stack outputs and the Location API key.
 *   npx tsx tools/web-config/build.ts [--out path] [--stage prod]
 */
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { DescribeKeyCommand, LocationClient } from '@aws-sdk/client-location';
import { RuntimeConfig } from '@kk/core/protocol';
import { REGION, REPO_ROOT, STACKS, adminCredentials, mapStyleUrl, requireOutput, stackOutputs } from './aws.js';

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: path.join(REPO_ROOT, 'apps/web/public/config.json') },
    stage: { type: 'string', default: process.env.KK_STAGE ?? 'prod' },
  },
});

function buildId(): string {
  const ts = new Date().toISOString();
  try {
    const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return `${ts}-${sha}`.slice(0, 64);
  } catch {
    return ts;
  }
}

/**
 * Optional real display name of the nodal zone. Real place names never live in the repository: they
 * come from the git-ignored infra/private/zone-names.json ({ zoneDisplayName, zoneDisplayNameHi }).
 * The Control Room reads them from /config.json and falls back to the zone file's generic name.
 */
async function zoneDisplayNames(): Promise<{ zoneDisplayName?: string; zoneDisplayNameHi?: string }> {
  const file = path.join(REPO_ROOT, 'infra/private/zone-names.json');
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return {};
  }
  const pick = (k: string): string | undefined => {
    const v = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)[k] : undefined;
    return typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, 80) : undefined;
  };
  const name = pick('zoneDisplayName');
  const nameHi = pick('zoneDisplayNameHi');
  return { ...(name ? { zoneDisplayName: name } : {}), ...(nameHi ? { zoneDisplayNameHi: nameHi } : {}) };
}

async function main(): Promise<void> {
  const [realtime, maps, api] = await Promise.all([stackOutputs(STACKS.realtime), stackOutputs(STACKS.maps), stackOutputs(STACKS.api)]);
  // Operator sign-in is optional: without KkIncidents the Control Room simply hides it.
  const incidents = await stackOutputs(STACKS.incidents).catch(() => ({}) as Record<string, string>);
  const keyName = requireOutput(maps, STACKS.maps, 'MapsApiKeyName');
  const loc = new LocationClient({ region: REGION, credentials: adminCredentials() });
  const key = (await loc.send(new DescribeKeyCommand({ KeyName: keyName }))).Key;
  if (!key) throw new Error(`Location key ${keyName} has no value`);

  const config = RuntimeConfig.parse({
    stage: values.stage,
    region: requireOutput(realtime, STACKS.realtime, 'Region'),
    iotEndpoint: requireOutput(realtime, STACKS.realtime, 'IotEndpoint'),
    identityPoolId: requireOutput(realtime, STACKS.realtime, 'IdentityPoolId'),
    apiBaseUrl: requireOutput(api, STACKS.api, 'ApiBaseUrl'),
    mapStyleUrl: mapStyleUrl(REGION, 'Standard', key, 'Light'),
    satelliteStyleUrl: mapStyleUrl(REGION, 'Hybrid', key),
    ...(incidents.UserPoolId && incidents.UserPoolClientId ? { userPoolId: incidents.UserPoolId, userPoolClientId: incidents.UserPoolClientId } : {}),
    buildId: buildId(),
  });

  // RuntimeConfig strips unknown keys, so the optional zone names are merged after validation.
  const names = await zoneDisplayNames();
  const out = values.out ?? '';
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify({ ...config, ...names }, null, 2)}\n`);
  console.log(`wrote ${out}`);
  console.log(
    JSON.stringify(
      {
        ...config,
        mapStyleUrl: '<redacted key>',
        satelliteStyleUrl: '<redacted key>',
        ...(names.zoneDisplayName ? { zoneDisplayName: '<private>' } : {}),
        ...(names.zoneDisplayNameHi ? { zoneDisplayNameHi: '<private>' } : {}),
      },
      null,
      2,
    ),
  );
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
