import { describe, expect, it } from 'vitest';
import { presignIotWssUrl, rfc3986 } from '../src/lib/realtime/presign';

const HOST = 'a1b2c3d4e5f6g7-ats.iot.ap-south-1.amazonaws.com';
const REGION = 'ap-south-1';
const CREDS = {
  accessKeyId: 'ASIAEXAMPLEKEY123456',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  sessionToken: 'IQoJb3JpZ2luX2VjEJr//////////wEaCmFwLXNvdXRoLTEiRz+/token=',
};
const FIXED = new Date('2026-12-18T04:05:06Z');

const enc = new TextEncoder();

async function hmac(
  key: ArrayBuffer | Uint8Array<ArrayBuffer>,
  data: string,
): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return crypto.subtle.sign('HMAC', k, enc.encode(data));
}
async function sha256Hex(data: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(data)));
}
function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Independent SigV4 computation (no SDK) for the query-string presign of GET /mqtt. */
async function expectedSignature(params: URLSearchParams): Promise<string> {
  const amzDate = params.get('X-Amz-Date')!;
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${REGION}/iotdevicegateway/aws4_request`;
  const canonicalQuery = [...params.entries()]
    .filter(([k]) => k !== 'X-Amz-Signature' && k !== 'X-Amz-Security-Token')
    .map(([k, v]) => [rfc3986(k), rfc3986(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonicalRequest = [
    'GET',
    '/mqtt',
    canonicalQuery,
    `host:${HOST}`,
    '',
    'host',
    await sha256Hex(''),
  ].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonicalRequest)].join(
    '\n',
  );
  let key = await hmac(enc.encode(`AWS4${CREDS.secretAccessKey}`), day);
  key = await hmac(key, REGION);
  key = await hmac(key, 'iotdevicegateway');
  key = await hmac(key, 'aws4_request');
  return hex(await hmac(key, stringToSign));
}

describe('presignIotWssUrl', () => {
  it('builds a SigV4 WSS URL with a fixed clock, token appended after signing', async () => {
    const url = await presignIotWssUrl({
      host: HOST,
      region: REGION,
      credentials: CREDS,
      signingDate: FIXED,
      expiresInS: 300,
    });
    expect(url.startsWith(`wss://${HOST}/mqtt?`)).toBe(true);
    const params = new URL(url.replace('wss://', 'https://')).searchParams;
    expect(params.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(params.get('X-Amz-Date')).toBe('20261218T040506Z');
    expect(params.get('X-Amz-Credential')).toBe(
      `${CREDS.accessKeyId}/20261218/ap-south-1/iotdevicegateway/aws4_request`,
    );
    expect(params.get('X-Amz-Expires')).toBe('300');
    expect(params.get('X-Amz-SignedHeaders')).toBe('host');
    expect(params.get('X-Amz-Security-Token')).toBe(CREDS.sessionToken);
    // The token is the last parameter: it is not part of the signed canonical query.
    expect([...params.keys()].at(-1)).toBe('X-Amz-Security-Token');
    expect(params.get('X-Amz-Signature')).toBe(await expectedSignature(params));
  });

  it('is deterministic for the same clock and omits the token without one', async () => {
    const { sessionToken: _unused, ...noToken } = CREDS;
    const a = await presignIotWssUrl({
      host: HOST,
      region: REGION,
      credentials: noToken,
      signingDate: FIXED,
    });
    const b = await presignIotWssUrl({
      host: `wss://${HOST}/`,
      region: REGION,
      credentials: noToken,
      signingDate: FIXED,
    });
    expect(a).toBe(b);
    expect(a).not.toContain('X-Amz-Security-Token');
  });

  it('percent-encodes like SigV4 (RFC 3986)', () => {
    expect(rfc3986("a/b+c=d!'()*")).toBe('a%2Fb%2Bc%3Dd%21%27%28%29%2A');
  });
});
