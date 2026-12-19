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
  workflows: 'KkWorkflows',
  incidents: 'KkIncidents',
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
  /**
   * Optional hex SHA-256 of the demo key for POST /v1/montecarlo and /v1/scenarios (header
   * x-kk-demo-key). Only the hash is configured, never the key. Unset = routes open (throttled).
   */
  demoKeySha256?: string;
  /** Account Lambda concurrency quota (Service Quotas L-B99A9384); sizes the Distributed Map. */
  lambdaConcurrencyQuota: number;
  /** Email addresses subscribed to the incident alert topic (each confirms its SNS subscription). */
  alertEmails: string[];
}

export function readConfig(app: App): KkConfig {
  return {
    account: contextString(app, 'kk:account', /^\d{12}$/),
    region: contextString(app, 'kk:region', /^[a-z]{2}(-[a-z]+)+-\d$/),
    devOrigins: contextList(app, 'kk:devOrigins', /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/),
    mapReferers: contextList(app, 'kk:mapReferers', /^[\w!$&()*+,./:;=?@`-]{1,253}$/),
    ...optionalDemoKey(app),
    lambdaConcurrencyQuota: optionalPositiveInt(app, 'kk:lambdaConcurrencyQuota', 10),
    alertEmails: optionalList(app, 'kk:alertEmails', /^[^\s@]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}$/i),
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

function optionalList(app: App, key: string, pattern: RegExp): string[] {
  const value: unknown = app.node.tryGetContext(key);
  if (value === undefined || value === null || value === '') return [];
  if (Array.isArray(value) && value.length === 0) return []; // empty on purpose: recipients come from infra/private
  return contextList(app, key, pattern);
}

function optionalDemoKey(app: App): { demoKeySha256?: string } {
  const value: unknown = app.node.tryGetContext('kk:demoKeySha256');
  if (value === undefined || value === null || value === '') return {};
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    throw new Error('cdk.json context "kk:demoKeySha256" must be 64 lowercase hex characters (SHA-256 of the demo key)');
  }
  return { demoKeySha256: value };
}

function optionalPositiveInt(app: App, key: string, fallback: number): number {
  const value: unknown = app.node.tryGetContext(key);
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new Error(`cdk.json context "${key}" must be a positive integer`);
  return n;
}
