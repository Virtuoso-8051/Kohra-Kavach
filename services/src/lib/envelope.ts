/**
 * Fields the IoT Rules add to every message they forward (infra/lib/pipeline-rules.ts builds the
 * SQL from these names). Identity and receive time come from the broker, never from the payload
 * (plan §5.2, §10):
 *   kkTopic     topic()      the topic the message was published on
 *   kkRxMs      timestamp()  receive time observed by the rules engine (epoch ms)
 *   kkClientId  clientid()   MQTT client id (Cognito identity id for guests); fusion rule only
 *   kkPrincipal principal()  authenticated principal; for IAM callers "{roleId}:{session}" (an
 *                            IoT Data Plane publish from a Lambda carries its execution role id);
 *                            fusion rule only, used to trust the Ghost Fleet
 * The original message fields stay untouched next to them, so the lake keeps the raw message.
 */
import { z } from 'zod';

export const ENVELOPE_FIELDS = { topic: 'kkTopic', rxMs: 'kkRxMs', clientId: 'kkClientId', principal: 'kkPrincipal' } as const;

export const RuleEnvelope = z.looseObject({
  kkTopic: z.string().min(1).max(256),
  kkRxMs: z.number().int().positive(),
  kkClientId: z.string().max(128).optional(),
  kkPrincipal: z.string().max(256).optional(),
});
export type RuleEnvelope = z.infer<typeof RuleEnvelope>;

/** The message without the envelope fields (what the publisher sent). */
export function stripEnvelope(record: Record<string, unknown>): Record<string, unknown> {
  const { kkTopic: _t, kkRxMs: _r, kkClientId: _c, kkPrincipal: _p, ...message } = record;
  return message;
}
