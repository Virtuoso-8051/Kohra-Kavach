import { readFileSync } from 'node:fs';
import { App } from 'aws-cdk-lib';
import { buildKohraKavach, type KkStacks } from '../lib/app.js';

interface CdkJson {
  context: Record<string, unknown>;
}
const cdkJson = JSON.parse(readFileSync(new URL('../cdk.json', import.meta.url), 'utf8')) as CdkJson;

export const CONTEXT = cdkJson.context;

/** The real app with cdk.json context (feature flags, kk:*), bundling skipped for speed. */
export function buildTestApp(extraContext: Record<string, unknown> = {}): { app: App; stacks: KkStacks } {
  const app = new App({ context: { ...CONTEXT, 'aws:cdk:bundling-stacks': [], ...extraContext } });
  return { app, stacks: buildKohraKavach(app) };
}

export type Resources = Record<string, { Type: string; Properties?: Record<string, unknown> }>;
