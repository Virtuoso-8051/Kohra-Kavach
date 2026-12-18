/**
 * Presigned S3 POST (browser-based upload, Signature Version 4), implemented with node:crypto so
 * the Lambda needs no extra SDK package. The browser sends `fields` as multipart form fields
 * followed by the file; S3 checks the signed policy (bucket, exact key, content type, size range,
 * expiry) and authorises the upload as the signing role, so that role needs s3:PutObject on the key.
 *
 * Reference: Amazon S3 API Reference, "Authenticating Requests in Browser-Based Uploads Using
 * POST (AWS Signature Version 4)" and "Creating a POST Policy".
 */
import { createHmac } from 'node:crypto';

export interface SigningCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export interface PresignPostInput {
  bucket: string;
  region: string;
  key: string;
  contentType: string;
  minBytes: number;
  maxBytes: number;
  expiresInS: number;
  nowMs: number;
  credentials: SigningCredentials;
  /** Stored as x-amz-meta-* object metadata; part of the signed policy. */
  metadata?: Readonly<Record<string, string>>;
}

export interface PresignedPost {
  url: string;
  fields: Record<string, string>;
  expiresMs: number;
}

const ALGORITHM = 'AWS4-HMAC-SHA256';

export function presignPost(input: PresignPostInput): PresignedPost {
  if (!(input.minBytes >= 0 && input.maxBytes >= input.minBytes)) throw new RangeError('invalid size range');
  if (!(input.expiresInS > 0)) throw new RangeError('expiresInS must be > 0');

  const amzDate = toAmzDate(input.nowMs);
  const dateStamp = amzDate.slice(0, 8);
  const credential = `${input.credentials.accessKeyId}/${dateStamp}/${input.region}/s3/aws4_request`;
  const expiresMs = input.nowMs + input.expiresInS * 1000;

  const fields: Record<string, string> = { key: input.key, 'Content-Type': input.contentType };
  for (const [name, value] of Object.entries(input.metadata ?? {})) {
    if (!/^[a-z0-9-]+$/.test(name)) throw new RangeError(`invalid metadata name: ${name}`);
    fields[`x-amz-meta-${name}`] = value;
  }
  fields['x-amz-algorithm'] = ALGORITHM;
  fields['x-amz-credential'] = credential;
  fields['x-amz-date'] = amzDate;
  if (input.credentials.sessionToken) fields['x-amz-security-token'] = input.credentials.sessionToken;

  const policy = {
    expiration: new Date(expiresMs).toISOString(),
    conditions: [
      { bucket: input.bucket },
      ...Object.entries(fields).map(([name, value]) => ({ [name]: value })),
      ['content-length-range', input.minBytes, input.maxBytes],
    ],
  };
  const policyBase64 = Buffer.from(JSON.stringify(policy), 'utf8').toString('base64');
  const signature = hmac(signingKey(input.credentials.secretAccessKey, dateStamp, input.region, 's3'), policyBase64).toString('hex');

  return {
    url: `https://${input.bucket}.s3.${input.region}.amazonaws.com/`,
    fields: { ...fields, Policy: policyBase64, 'X-Amz-Signature': signature },
    expiresMs,
  };
}

/** SigV4 signing key: HMAC chain over date, region, service and "aws4_request". */
export function signingKey(secretAccessKey: string, dateStamp: string, region: string, service: string): Buffer {
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

/** 20261218T093000Z */
export function toAmzDate(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}
