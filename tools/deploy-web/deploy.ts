/**
 * Deploys apps/web/dist to the Amplify branch (manual zip deploy, no Git):
 * zip dist contents -> CreateDeployment -> PUT zip -> StartDeployment -> poll GetJob.
 *   npm run build -w @kk/web && npx tsx tools/deploy-web/deploy.ts [--dist path] [--skip-config-check]
 */
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { AmplifyClient, CreateDeploymentCommand, GetJobCommand, StartDeploymentCommand } from '@aws-sdk/client-amplify';
import { zipSync, type Zippable } from 'fflate';
import { REGION, REPO_ROOT, STACKS, adminCredentials, requireOutput, stackOutputs } from '../web-config/aws.js';

const { values } = parseArgs({
  options: {
    dist: { type: 'string', default: path.join(REPO_ROOT, 'apps/web/dist') },
    'skip-config-check': { type: 'boolean', default: false },
  },
});

/** Already-compressed formats are stored, not deflated. */
const STORED = /\.(mp3|mp4|png|jpe?g|webp|avif|gif|woff2?|glb|ktx2|zip|gz|br)$/i;

async function collect(dir: string, base = dir, out: Zippable = {}): Promise<Zippable> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await collect(full, base, out);
    else if (e.isFile()) {
      const rel = path.relative(base, full).split(path.sep).join('/');
      out[rel] = [new Uint8Array(await readFile(full)), { level: STORED.test(rel) ? 0 : 6 }];
    }
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const dist = values.dist ?? '';
  if (!existsSync(path.join(dist, 'index.html'))) throw new Error(`${dist}/index.html not found: build the web app first`);
  if (!values['skip-config-check'] && !existsSync(path.join(dist, 'config.json'))) {
    throw new Error('dist/config.json missing: run tools/web-config/build.ts before building (or pass --skip-config-check)');
  }
  const web = await stackOutputs(STACKS.web);
  const appId = requireOutput(web, STACKS.web, 'AppId');
  const branchName = requireOutput(web, STACKS.web, 'BranchName');
  const url = requireOutput(web, STACKS.web, 'BranchUrl');

  const files = await collect(dist);
  const zip = zipSync(files); // contents of dist at the zip root, as Amplify requires
  console.log(`zipped ${Object.keys(files).length} files, ${(zip.byteLength / 1e6).toFixed(2)} MB`);

  const amplify = new AmplifyClient({ region: REGION, credentials: adminCredentials() });
  const dep = await amplify.send(new CreateDeploymentCommand({ appId, branchName }));
  if (!dep.jobId || !dep.zipUploadUrl) throw new Error('CreateDeployment returned no jobId/zipUploadUrl');

  const put = await fetch(dep.zipUploadUrl, { method: 'PUT', body: Buffer.from(zip), headers: { 'content-type': 'application/zip' } });
  if (!put.ok) throw new Error(`zip upload failed: HTTP ${put.status} ${await put.text()}`);
  await amplify.send(new StartDeploymentCommand({ appId, branchName, jobId: dep.jobId }));
  console.log(`deployment job ${dep.jobId} started`);

  const deadline = Date.now() + 10 * 60_000;
  for (;;) {
    const job = await amplify.send(new GetJobCommand({ appId, branchName, jobId: dep.jobId }));
    const status = job.job?.summary?.status;
    if (status === 'SUCCEED') break;
    if (status === 'FAILED' || status === 'CANCELLED') {
      const logs = (job.job?.steps ?? []).map((s) => `${s.stepName}: ${s.status} ${s.logUrl ?? ''}`).join('\n');
      throw new Error(`deployment ${status}\n${logs}`);
    }
    if (Date.now() > deadline) throw new Error(`deployment still ${status} after 10 minutes`);
    await sleep(4000);
  }
  console.log(`deployed: ${url}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
