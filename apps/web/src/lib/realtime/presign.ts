/**
 * SigV4-presigned WebSocket URL for AWS IoT Core (MQTT over WSS).
 * AWS IoT expects the session token to be appended AFTER signing, outside the canonical request,
 * so the signer is given the access key and secret only.
 */
import { Sha256 } from '@aws-crypto/sha256-js';
import { SignatureV4 } from '@smithy/signature-v4';

export const IOT_SIGNING_SERVICE = 'iotdevicegateway';
export const IOT_WSS_PATH = '/mqtt';
/** URL lifetime. Only checked at connect time; every reconnect presigns a fresh URL anyway. */
export const PRESIGN_EXPIRES_S = 300;

export interface AwsCredentialsLike {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string | undefined;
}

export interface PresignIotOptions {
  /** IoT data endpoint host, e.g. xxxx-ats.iot.ap-south-1.amazonaws.com */
  host: string;
  region: string;
  credentials: AwsCredentialsLike;
  signingDate?: Date;
  expiresInS?: number;
}

/** RFC 3986 percent-encoding: the escaping SigV4 uses for the canonical query string. */
export function rfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export async function presignIotWssUrl(opts: PresignIotOptions): Promise<string> {
  const host = opts.host.replace(/^wss?:\/\//, '').replace(/\/.*$/, '');
  const signer = new SignatureV4({
    service: IOT_SIGNING_SERVICE,
    region: opts.region,
    sha256: Sha256,
    credentials: {
      accessKeyId: opts.credentials.accessKeyId,
      secretAccessKey: opts.credentials.secretAccessKey,
    },
  });
  const signed = await signer.presign(
    {
      method: 'GET',
      protocol: 'wss:',
      hostname: host,
      path: IOT_WSS_PATH,
      headers: { host },
      query: {},
    },
    {
      signingDate: opts.signingDate ?? new Date(),
      expiresIn: opts.expiresInS ?? PRESIGN_EXPIRES_S,
    },
  );
  const params: string[] = [];
  for (const [key, value] of Object.entries(signed.query ?? {})) {
    if (value === null || value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value])
      params.push(`${rfc3986(key)}=${rfc3986(v)}`);
  }
  const token = opts.credentials.sessionToken;
  if (token) params.push(`X-Amz-Security-Token=${rfc3986(token)}`);
  return `wss://${host}${IOT_WSS_PATH}?${params.join('&')}`;
}
