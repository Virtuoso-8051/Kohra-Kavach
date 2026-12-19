import { describe, expect, it } from 'vitest';
import { App } from 'aws-cdk-lib';
import { topics } from '@kk/core/protocol';
import { assertTargetAccount, readConfig, type KkConfig } from '../lib/config.js';
import { guestIotArns, guestWildcardArns } from '../lib/iot-policy.js';
import { STATIC_EXTENSIONS, customHeadersYaml, spaRewriteRule } from '../lib/web-hosting.js';
import { CONTEXT } from './helpers.js';

const PREFIX = 'arn:aws:iot:ap-south-1:111122223333';

/** IAM-style match: '*' matches any characters (including '/'), everything else is literal. */
function iamMatch(pattern: string, value: string): boolean {
  const re = new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return re.test(value);
}

describe('guest IoT permissions', () => {
  const arns = guestIotArns(PREFIX);
  const can = (list: string[], resource: string) => list.some((p) => iamMatch(p, resource));

  it('allow drivers to publish reports, telemetry and latency on real protocol topics', () => {
    for (const topic of [topics.rep('yamuna-exp', 'nb', 42), topics.tel('yamuna-exp', 'nb', 42), topics.lat('abcdefgh12')]) {
      expect(can(arns.publish, `${PREFIX}:topic/${topic}`), topic).toBe(true);
    }
  });

  it('never allow publishing fused state or ops topics', () => {
    for (const topic of [topics.haz('yamuna-exp', 'nb', 42), topics.flow('yamuna-exp', 'nb'), topics.fog('yamuna-exp'), topics.ops()]) {
      expect(can(arns.publish, `${PREFIX}:topic/${topic}`), topic).toBe(false);
    }
  });

  it('allow exact and wildcard subscriptions to live topics, but not latency samples', () => {
    for (const filter of [topics.haz('yamuna-exp', 'nb', 42), 'kk/v1/haz/#', topics.fog('yamuna-exp'), 'kk/v1/tel/#', topics.ops()]) {
      expect(can(arns.subscribe, `${PREFIX}:topicfilter/${filter}`), filter).toBe(true);
      if (!filter.includes('#')) expect(can(arns.receive, `${PREFIX}:topic/${filter}`), filter).toBe(true);
    }
    expect(can(arns.subscribe, `${PREFIX}:topicfilter/kk/v1/lat/#`)).toBe(false);
    expect(can(arns.subscribe, `${PREFIX}:topicfilter/#`)).toBe(false);
  });

  it('lock the MQTT client id to the caller identity', () => {
    expect(arns.connect).toEqual([`${PREFIX}:client/\${cognito-identity.amazonaws.com:sub}`]);
  });

  it('lists every wildcard ARN for the nag review and nothing else', () => {
    expect(guestWildcardArns(PREFIX)).toHaveLength(arns.publish.length + arns.subscribe.length + arns.receive.length - 2);
  });
});

describe('Amplify hosting rules', () => {
  const source = spaRewriteRule().source;
  const regex = new RegExp(source.slice(2, -2)); // strip the Amplify </ ... /> wrapper

  it('rewrites app routes to index.html and serves real files', () => {
    for (const route of ['/drive', '/control', '/lab', '/', '/lab/run-42']) expect(regex.test(route), route).toBe(true);
    for (const file of ['/assets/index-abc.js', '/voice/hi/level-warning.mp3', '/config.json', '/manifest.webmanifest', '/models/truck.glb', '/fonts/a.woff2']) {
      expect(regex.test(file), file).toBe(false);
    }
  });

  it('covers every listed extension and rejects unsafe ones', () => {
    for (const ext of STATIC_EXTENSIONS) expect(regex.test(`/f.${ext}`), ext).toBe(false);
    expect(() => spaRewriteRule(['js|.*'])).toThrow();
  });

  it('renders valid, quoted custom header YAML', () => {
    const yaml = customHeadersYaml([{ key: 'X-A', value: "it's" }]);
    expect(yaml.startsWith("customHeaders:\n  - pattern: '**'\n    headers:\n      - key: 'X-A'\n        value: 'it''s'\n")).toBe(true);
    // The app shell must always revalidate so a reload picks up new deploys.
    expect(yaml).toContain("pattern: '/index.html'");
    expect(yaml).toContain("pattern: '/sw.js'");
    expect(yaml).toContain("value: 'no-cache, no-store, must-revalidate'");
  });
});

describe('deployment config', () => {
  it('reads account, region and origins from cdk.json context', () => {
    const cfg = readConfig(new App({ context: CONTEXT }));
    expect(cfg).toEqual({
      account: '264659373857',
      region: 'ap-south-1',
      devOrigins: ['http://localhost:5173', 'http://localhost:4173'],
      mapReferers: ['https://*.amplifyapp.com/*', 'http://localhost:*/*'],
      lambdaConcurrencyQuota: 400,
      alertEmails: [], // recipients live in the git-ignored infra/private/alert-emails.json
    });
  });

  it('rejects invalid context', () => {
    expect(() => readConfig(new App({ context: { ...CONTEXT, 'kk:account': '12' } }))).toThrow(/kk:account/);
    expect(() => readConfig(new App({ context: { ...CONTEXT, 'kk:devOrigins': ['ftp://x'] } }))).toThrow(/kk:devOrigins/);
    expect(() => readConfig(new App({ context: { ...CONTEXT, 'kk:demoKeySha256': 'secret' } }))).toThrow(/kk:demoKeySha256/);
    expect(() => readConfig(new App({ context: { ...CONTEXT, 'kk:lambdaConcurrencyQuota': 0 } }))).toThrow(/kk:lambdaConcurrencyQuota/);
    expect(() => readConfig(new App({ context: { ...CONTEXT, 'kk:alertEmails': ['not-an-email'] } }))).toThrow(/kk:alertEmails/);
    expect(readConfig(new App({ context: { ...CONTEXT, 'kk:alertEmails': undefined } })).alertEmails).toEqual([]);
  });

  it('reads the optional workflow settings', () => {
    const cfg = readConfig(new App({ context: { ...CONTEXT, 'kk:demoKeySha256': 'a'.repeat(64) } }));
    expect(cfg.demoKeySha256).toBe('a'.repeat(64));
    expect(cfg.lambdaConcurrencyQuota).toBe(400);
  });

  it('refuses credentials from another account', () => {
    const cfg: KkConfig = { account: '264659373857', region: 'ap-south-1', devOrigins: [], mapReferers: [], lambdaConcurrencyQuota: 10, alertEmails: [] };
    expect(() => assertTargetAccount(cfg, { CDK_DEFAULT_ACCOUNT: '999999999999' })).toThrow(/AWS_PROFILE=andaaz/);
    expect(() => assertTargetAccount(cfg, { CDK_DEFAULT_ACCOUNT: '264659373857' })).not.toThrow();
    expect(() => assertTargetAccount(cfg, {})).not.toThrow();
  });
});
