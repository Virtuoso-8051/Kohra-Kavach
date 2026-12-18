/**
 * SigV4-presigned WebSocket URL for AWS IoT Core MQTT (service "iotdevicegateway", path /mqtt).
 * AWS IoT requires X-Amz-Security-Token to be appended AFTER signing (it is not part of the
 * canonical request), unlike most AWS services.
 */
import { Sha256 } from '@aws-crypto/sha256-js';
import { SignatureV4 } from '@smithy/signature-v4';

export interface AwsCreds {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export async function presignIotWssUrl(opts: {
  endpoint: string;
  region: string;
  credentials: AwsCreds;
  expiresInS?: number;
  now?: Date;
}): Promise<string> {
  const signer = new SignatureV4({
    service: 'iotdevicegateway',
    region: opts.region,
    credentials: { accessKeyId: opts.credentials.accessKeyId, secretAccessKey: opts.credentials.secretAccessKey },
    sha256: Sha256,
  });
  const signed = await signer.presign(
    { method: 'GET', protocol: 'wss:', hostname: opts.endpoint, path: '/mqtt', headers: { host: opts.endpoint }, query: {} },
    { expiresIn: opts.expiresInS ?? 900, ...(opts.now ? { signingDate: opts.now } : {}) },
  );
  const query = Object.entries(signed.query ?? {})
    .flatMap(([k, v]) => [v ?? ''].flat().map((x) => `${encodeURIComponent(k)}=${encodeURIComponent(x)}`))
    .join('&');
  let url = `wss://${opts.endpoint}/mqtt?${query}`;
  if (opts.credentials.sessionToken) url += `&X-Amz-Security-Token=${encodeURIComponent(opts.credentials.sessionToken)}`;
  return url;
}

/** Nearest-rank percentile of a non-empty sample. */
export function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i] ?? Number.NaN;
}
