/**
 * IncidentOpened events on the custom EventBridge bus `kavach-events` (plan §4, §8). The IoT rules
 * engine has no EventBridge action, so the fusion and flow Lambdas call PutEvents themselves. The
 * incident workflow (M6) subscribes with a rule on source/detail-type.
 */
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import type { HazardState } from '@kk/core/protocol';
import { requireEnv } from './env.js';
import { logger } from './log.js';
import { tracer } from './trace.js';

export const EVENT_SOURCE = 'kohra-kavach.fusion';
export const INCIDENT_OPENED = 'IncidentOpened';

let client: EventBridgeClient | undefined;
const eventBridge = () => (client ??= tracer.captureAWSv3Client(new EventBridgeClient({})));

/** Emit one IncidentOpened per hazard. Failures are logged, never thrown (state is already saved). */
export async function emitIncidents(opened: readonly HazardState[]): Promise<void> {
  if (opened.length === 0) return;
  const bus = requireEnv('EVENT_BUS_NAME');
  try {
    const res = await eventBridge().send(
      new PutEventsCommand({
        Entries: opened.map((h) => ({
          EventBusName: bus,
          Source: EVENT_SOURCE,
          DetailType: INCIDENT_OPENED,
          Detail: JSON.stringify({ hazard: h, corridor: h.corridor, cw: h.cw, openedMs: Date.now() }),
        })),
      }),
    );
    if (res.FailedEntryCount) logger.error('some IncidentOpened events failed', { failed: res.FailedEntryCount });
    else logger.info('IncidentOpened emitted', { hazardIds: opened.map((h) => h.hazardId) });
  } catch (err) {
    logger.error('PutEvents failed', { error: err instanceof Error ? err.message : String(err), hazardIds: opened.map((h) => h.hazardId) });
  }
}
