/**
 * What the live pipeline needs from MQTT. In the app this is the one app-wide RealtimeManager
 * (AWS IoT Core); unit tests and the in-browser loopback mode (?transport=loopback: one phone,
 * no network, used by the e2e tests) use LoopbackTransport, a tiny in-memory broker that applies
 * the same schema validation and records the same `mqtt` lines on the bus.
 */
import type { EventBus } from '../lib/events/bus';
import {
  realtime,
  topicMatchesFilter,
  useRealtimeStore,
  type MessageSchema,
  type PublishOptions,
} from '../lib/realtime';

export interface LiveTransport {
  readonly kind: 'mqtt' | 'loopback';
  connected(): boolean;
  publish<T>(
    topic: string,
    schema: MessageSchema<T>,
    message: T,
    opts?: PublishOptions,
  ): Promise<void>;
  subscribe<T>(
    filter: string,
    schema: MessageSchema<T>,
    handler: (message: T, topic: string) => void,
  ): () => void;
}

export const mqttTransport: LiveTransport = {
  kind: 'mqtt',
  connected: () => useRealtimeStore.getState().status === 'connected',
  publish: (topic, schema, message, opts) => realtime.publish(topic, schema, message, opts),
  subscribe: (filter, schema, handler) => realtime.subscribe(filter, schema, handler),
};

interface LoopSub {
  filter: string;
  schema: MessageSchema<unknown>;
  handler: (message: unknown, topic: string) => void;
}

/** In-memory broker. Several transports can share one broker (two "phones" in a unit test). */
export class LoopbackBroker {
  private readonly subs = new Set<LoopSub>();
  private readonly retained = new Map<string, unknown>();
  /** Every published message, for assertions. */
  readonly log: Array<{ topic: string; payload: unknown }> = [];

  add(sub: LoopSub): () => void {
    this.subs.add(sub);
    for (const [topic, payload] of this.retained) {
      if (topicMatchesFilter(sub.filter, topic)) this.deliver(sub, topic, payload);
    }
    return () => this.subs.delete(sub);
  }

  publish(topic: string, payload: unknown, retain: boolean, bus: EventBus | null): void {
    this.log.push({ topic, payload });
    if (retain) this.retained.set(topic, payload);
    for (const sub of [...this.subs]) {
      if (topicMatchesFilter(sub.filter, topic)) {
        bus?.emit({ type: 'mqtt', dir: 'IN', tMs: Date.now(), topic, payload });
        this.deliver(sub, topic, payload);
      }
    }
  }

  private deliver(sub: LoopSub, topic: string, payload: unknown): void {
    const r = sub.schema.safeParse(structuredClone(payload));
    if (!r.success) return;
    try {
      sub.handler(r.data, topic);
    } catch (err) {
      console.error('[loopback] handler failed', err);
    }
  }
}

export class LoopbackTransport implements LiveTransport {
  readonly kind = 'loopback' as const;
  online = true;

  constructor(
    private readonly broker: LoopbackBroker,
    private readonly bus: EventBus | null = null,
  ) {}

  connected(): boolean {
    return this.online;
  }

  async publish<T>(topic: string, schema: MessageSchema<T>, message: T, opts: PublishOptions = {}) {
    const valid = schema.parse(message);
    if (!this.online) throw new Error('loopback offline');
    this.bus?.emit({ type: 'mqtt', dir: 'OUT', tMs: Date.now(), topic, payload: valid });
    // Deliver asynchronously, like a real broker.
    await Promise.resolve();
    this.broker.publish(topic, valid, opts.retain ?? false, this.bus);
  }

  subscribe<T>(
    filter: string,
    schema: MessageSchema<T>,
    handler: (message: T, topic: string) => void,
  ) {
    return this.broker.add({
      filter,
      schema,
      handler: handler as (message: unknown, topic: string) => void,
    });
  }
}
