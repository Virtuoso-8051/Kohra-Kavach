import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignatureV4 } from '@smithy/signature-v4';
import { Sha256 } from '@aws-crypto/sha256-js';
import { ApiError, RecordingChunkResponse } from '@kk/core/protocol';
import { handler } from '../src/api/recordings.js';
import { CHUNK_BYTES, PRESIGN_EXPIRES_S, SEQ_DIGITS, chunkKey } from '../src/lib/recordings.js';
import { presignPost, signingKey, toAmzDate } from '../src/lib/s3-post.js';
import { NOW, context, httpEvent, parseBody } from './fixtures.js';

const ENV = {
  RECORDINGS_BUCKET: 'kk-recordings-test',
  RECORDINGS_PREFIX: 'recordings/',
  AWS_REGION: 'ap-south-1',
  AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE',
  AWS_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  AWS_SESSION_TOKEN: 'session-token-example',
};
const SHA = 'a'.repeat(64);

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function post(recordingId: string | undefined, body: unknown, raw?: string) {
  return httpEvent({
    routeKey: 'POST /v1/recordings/{recordingId}/chunks',
    pathParameters: recordingId === undefined ? undefined : { recordingId },
    body: raw ?? JSON.stringify(body),
  });
}

function decodePolicy(fields: Record<string, string>): { expiration: string; conditions: unknown[] } {
  return JSON.parse(Buffer.from(fields.Policy ?? '', 'base64').toString('utf8')) as { expiration: string; conditions: unknown[] };
}

describe('SigV4 POST policy signing', () => {
  it('derives the published SigV4 example signing key', () => {
    // AWS General Reference, "Examples of how to derive a signing key for Signature Version 4".
    expect(signingKey('wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', '20120215', 'us-east-1', 'iam').toString('hex')).toBe(
      'f4780e2d9f65fa895f9c67b32ce1baf0b0d8a43505a000a1a9e090d414db404d',
    );
  });

  it('formats x-amz-date', () => {
    expect(toAmzDate(Date.UTC(2026, 11, 18, 9, 30, 5, 123))).toBe('20261218T093005Z');
  });

  it('produces the same signature as the AWS SDK signer for the policy', async () => {
    const p = presignPost({
      bucket: 'b',
      region: 'ap-south-1',
      key: 'recordings/x/000001.ndjson',
      contentType: 'application/x-ndjson',
      minBytes: 1,
      maxBytes: 10,
      expiresInS: 300,
      nowMs: NOW,
      credentials: { accessKeyId: ENV.AWS_ACCESS_KEY_ID, secretAccessKey: ENV.AWS_SECRET_ACCESS_KEY },
    });
    const sdk = new SignatureV4({
      service: 's3',
      region: 'ap-south-1',
      credentials: { accessKeyId: ENV.AWS_ACCESS_KEY_ID, secretAccessKey: ENV.AWS_SECRET_ACCESS_KEY },
      sha256: Sha256,
    });
    const expected = await sdk.sign(p.fields.Policy ?? '', { signingDate: new Date(NOW) });
    expect(p.fields['X-Amz-Signature']).toBe(expected);
    expect(p.fields['x-amz-security-token']).toBeUndefined();
  });

  it('rejects invalid input', () => {
    const base = {
      bucket: 'b',
      region: 'ap-south-1',
      key: 'k',
      contentType: 't',
      minBytes: 1,
      maxBytes: 10,
      expiresInS: 300,
      nowMs: NOW,
      credentials: { accessKeyId: 'a', secretAccessKey: 's' },
    };
    expect(() => presignPost({ ...base, minBytes: 11 })).toThrow(RangeError);
    expect(() => presignPost({ ...base, expiresInS: 0 })).toThrow(RangeError);
    expect(() => presignPost({ ...base, metadata: { 'Bad Name': 'x' } })).toThrow(RangeError);
  });
});

describe('POST /v1/recordings/{recordingId}/chunks', () => {
  it('returns a presigned POST locked to one key, content type, size range and 5 minutes', async () => {
    const res = await handler(post('rec-20261218-a1', { seq: 7, bytes: 12345, sha256: SHA }), context);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = RecordingChunkResponse.parse(parseBody(res));

    const key = `recordings/rec-20261218-a1/${'7'.padStart(SEQ_DIGITS, '0')}.ndjson`;
    expect(body.key).toBe(key);
    expect(body.url).toBe('https://kk-recordings-test.s3.ap-south-1.amazonaws.com/');
    expect(body.expiresMs).toBe(NOW + PRESIGN_EXPIRES_S * 1000);
    expect(body.fields).toMatchObject({
      key,
      'Content-Type': 'application/x-ndjson',
      'x-amz-meta-sha256': SHA,
      'x-amz-algorithm': 'AWS4-HMAC-SHA256',
      'x-amz-credential': `AKIDEXAMPLE/${toAmzDate(NOW).slice(0, 8)}/ap-south-1/s3/aws4_request`,
      'x-amz-date': toAmzDate(NOW),
      'x-amz-security-token': 'session-token-example',
    });
    expect(body.fields['X-Amz-Signature']).toMatch(/^[0-9a-f]{64}$/);

    const policy = decodePolicy(body.fields);
    expect(policy.expiration).toBe(new Date(NOW + PRESIGN_EXPIRES_S * 1000).toISOString());
    expect(policy.conditions).toEqual(
      expect.arrayContaining([
        { bucket: 'kk-recordings-test' },
        { key },
        { 'Content-Type': 'application/x-ndjson' },
        { 'x-amz-meta-sha256': SHA },
        { 'x-amz-security-token': 'session-token-example' },
        ['content-length-range', CHUNK_BYTES.min, CHUNK_BYTES.max],
      ]),
    );
    expect(CHUNK_BYTES).toEqual({ min: 1, max: 5_000_000 });
  });

  it('pads sequence numbers so chunk keys sort in order', () => {
    expect(chunkKey('recordings/', 'rec-abcdefgh', 0)).toBe('recordings/rec-abcdefgh/000000.ndjson');
    expect(chunkKey('recordings/', 'rec-abcdefgh', 100_000)).toBe('recordings/rec-abcdefgh/100000.ndjson');
  });

  it('accepts a base64-encoded body', async () => {
    const raw = Buffer.from(JSON.stringify({ seq: 0, bytes: 1, sha256: SHA })).toString('base64');
    const res = await handler({ ...post('rec-abcdefgh', null, raw), isBase64Encoded: true }, context);
    expect(res.statusCode).toBe(200);
  });

  it.each([
    ['too short', 'abc'],
    ['bad characters', 'rec id with spaces'],
    ['missing', undefined],
  ])('rejects a recordingId that is %s', async (_label, id) => {
    const res = await handler(post(id, { seq: 0, bytes: 1, sha256: SHA }), context);
    expect(res.statusCode).toBe(400);
    expect(ApiError.parse(parseBody(res)).error).toBe('invalid_recording_id');
  });

  it.each([
    ['negative seq', { seq: -1, bytes: 10, sha256: SHA }],
    ['seq too large', { seq: 100_001, bytes: 10, sha256: SHA }],
    ['empty chunk', { seq: 0, bytes: 0, sha256: SHA }],
    ['chunk over 5 MB', { seq: 0, bytes: 5_000_001, sha256: SHA }],
    ['bad hash', { seq: 0, bytes: 10, sha256: 'XYZ' }],
    ['array body', [1, 2, 3]],
  ])('rejects a body with %s', async (_label, body) => {
    const res = await handler(post('rec-abcdefgh', body), context);
    expect(res.statusCode).toBe(400);
    expect(ApiError.parse(parseBody(res)).error).toBe('invalid_request');
  });

  it('rejects missing, malformed and oversized bodies', async () => {
    expect((await handler(post('rec-abcdefgh', null, ''), context)).statusCode).toBe(400);
    const bad = await handler(post('rec-abcdefgh', null, '{not json'), context);
    expect(ApiError.parse(parseBody(bad)).error).toBe('invalid_json');
    const big = await handler(post('rec-abcdefgh', null, JSON.stringify({ pad: 'x'.repeat(3000) })), context);
    expect(big.statusCode).toBe(413);
  });

  it('returns 500 when its configuration is missing', async () => {
    vi.stubEnv('RECORDINGS_BUCKET', '');
    const res = await handler(post('rec-abcdefgh', { seq: 0, bytes: 1, sha256: SHA }), context);
    expect(res.statusCode).toBe(500);
  });
});
