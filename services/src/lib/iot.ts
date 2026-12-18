/**
 * Server-side publishing to AWS IoT Core through the IoT Data Plane HTTPS API. Only the server
 * publishes RETAINED messages (haz, flow, fog); guests have no iot:RetainPublish (plan §10).
 *
 * IoT Core allows at most 1 retained publish per second per topic (research/07), so a throttled
 * publish is retried after the 1 s window. MQTT 5 message expiry (seconds) makes stale state vanish
 * even if a later clean-up publish fails (plan §5.1).
 */
import { IoTDataPlaneClient, PublishCommand } from '@aws-sdk/client-iot-data-plane';
import { requireEnv } from './env.js';
import { logger } from './log.js';
import { tracer } from './trace.js';

let client: IoTDataPlaneClient | undefined;

/** Lazily created so tests can set IOT_ENDPOINT first; reused across invocations. */
export function iotData(): IoTDataPlaneClient {
  client ??= tracer.captureAWSv3Client(new IoTDataPlaneClient({ endpoint: `https://${requireEnv('IOT_ENDPOINT')}` }));
  return client;
}

/** Test hook: drop the cached client. */
export function resetIotClient(): void {
  client = undefined;
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, Math.max(0, ms)));

export interface RetainedPublish {
  topic: string;
  payload: unknown;
  /** MQTT 5 message expiry, seconds. */
  expiryS: number;
}

const encoder = new TextEncoder();
const MAX_ATTEMPTS = 3;
const RETAIN_WINDOW_MS = 1100;

function isThrottle(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name ?? '';
  return name === 'ThrottlingException' || name === 'TooManyRequestsException' || name === 'RequestLimitExceeded';
}

/**
 * Publish a retained JSON message (QoS 1). Throttling is retried after the per-topic window; other
 * errors are retried once quickly. Returns false (logged, never thrown) if every attempt failed, so a
 * broken publish can never lose the state write that preceded it.
 */
export async function publishRetained(msg: RetainedPublish): Promise<boolean> {
  const payload = encoder.encode(JSON.stringify(msg.payload));
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await iotData().send(
        new PublishCommand({
          topic: msg.topic,
          qos: 1,
          retain: true,
          payload,
          messageExpiry: Math.max(1, Math.round(msg.expiryS)),
          contentType: 'application/json',
        }),
      );
      return true;
    } catch (err) {
      const throttled = isThrottle(err);
      logger.warn('retained publish failed', {
        topic: msg.topic,
        attempt,
        throttled,
        error: err instanceof Error ? err.name : String(err),
      });
      if (attempt < MAX_ATTEMPTS) await sleep(throttled ? RETAIN_WINDOW_MS : 150 * attempt);
    }
  }
  logger.error('retained publish gave up', { topic: msg.topic });
  return false;
}
