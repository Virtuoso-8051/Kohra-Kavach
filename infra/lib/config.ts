/**
 * Deployment configuration. Account, region and allowed browser origins live in cdk.json context
 * (kk:*), never in stack code. Stack ids and output keys are read by tools/ (web-config, smoke,
 * deploy-web), so they are part of the contract: change them in both places.
 */
import { fileURLToPath } from 'node:url';
import type { App } from 'aws-cdk-lib';

export const PROJECT_TAG = { key: 'project', value: 'kohra-kavach' } as const;

/** Repository root (this file is infra/lib/config.ts). */
export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export const STACK_IDS = {
  data: 'KkData',
  realtime: 'KkRealtime',
  maps: 'KkMaps',
  web: 'KkWeb',
  api: 'KkApi',
  pipeline: 'KkPipeline',
} as const;

/** S3 key prefix of flight-recorder chunks (plan §6.11); the Lambda receives it as RECORDINGS_PREFIX. */
export const RECORDINGS_PREFIX = 'recordings/';

/** Amplify branch the PWA is deployed to (tools/deploy-web reads it from the KkWeb outputs). */
export const WEB_BRANCH = 'main';

export interface KkConfig {
  account: string;
  region: string;
  /** Local dev servers allowed by CORS (API and recordings bucket). */
  devOrigins: string[];
  /** HTTP referrers allowed to use the Amazon Location API key. */
  mapReferers: string[];
}

export function readConfig(app: App): KkConfig {
  return {
    account: contextString(app, 'kk:account', /^\d{12}$/),
    region: contextString(app, 'kk:region', /^[a-z]{2}(-[a-z]+)+-\d$/),
    devOrigins: contextList(app, 'kk:devOrigins', /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/),
    mapReferers: contextList(app, 'kk:mapReferers', /^[\w!$&()*+,./:;=?@`-]{1,253}$/),
  };
}

/** Refuse to synthesise for one account with credentials of another (wrong AWS_PROFILE). */
export function assertTargetAccount(cfg: KkConfig, env: NodeJS.ProcessEnv = process.env): void {
  const current = env.CDK_DEFAULT_ACCOUNT;
  if (current && current !== cfg.account) {
    throw new Error(
      `AWS credentials belong to account ${current}, but cdk.json targets ${cfg.account}. Run with AWS_PROFILE=andaaz.`,
    );
  }
}

function contextString(app: App, key: string, pattern: RegExp): string {
  const value: unknown = app.node.tryGetContext(key);
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new Error(`cdk.json context "${key}" is missing or invalid (expected ${pattern})`);
  }
  return value;
}

function contextList(app: App, key: string, pattern: RegExp): string[] {
  let value: unknown = app.node.tryGetContext(key);
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown; // `-c key='["a","b"]'` on the command line
    } catch {
      value = [value];
    }
  }
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && pattern.test(v))) {
    throw new Error(`cdk.json context "${key}" must be a non-empty list of strings matching ${pattern}`);
  }
  return value as string[];
}
