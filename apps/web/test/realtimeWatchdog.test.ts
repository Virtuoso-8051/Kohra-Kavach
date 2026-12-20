/**
 * Stall watchdog of the app-wide MQTT manager (19 Dec road test: a tablet on a Wi-Fi hotspot in the
 * vehicle ahead received nothing for 13-23 s before the browser noticed, and showed "connected").
 * mqtt.js, the Cognito credentials and the URL presigner are replaced by fakes.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeClient extends EventEmitter {
  connected = false;
  ended = false;
  /** Every SUBSCRIBE sent (the filters of each packet). */
  subscribes: string[][] = [];
  /** The next this-many SUBSCRIBE packets are refused (as IoT Core does when it throttles). */
  refuseNext = 0;
  subscribe(t: string[], _o: unknown, cb?: (err: Error | null, granted: unknown[]) => void) {
    this.subscribes.push([...t]);
    if (this.refuseNext > 0) {
      this.refuseNext--;
      cb?.(new Error('Subscribe error: Quota exceeded'), []);
      return;
    }
    cb?.(
      null,
      t.map((topic) => ({ topic, qos: 1 })),
    );
  }
  unsubscribe() {}
  publish(_t: string, _p: string, _o: unknown, cb?: (err?: Error) => void) {
    cb?.();
  }
  end(_force?: boolean) {
    if (this.ended) return;
    this.ended = true;
    this.connected = false;
    this.emit('close');
  }
}

const clients: FakeClient[] = [];
vi.mock('mqtt', () => ({
  connect: () => {
    const c = new FakeClient();
    clients.push(c);
    return c;
  },
}));
vi.mock('../src/lib/realtime/credentials', () => ({
  createGuestCredentialProvider: () => async () => ({
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'secret',
    identityId: 'ap-south-1:00000000-0000-0000-0000-000000000000',
  }),
}));
vi.mock('../src/lib/realtime/presign', () => ({
  presignIotWssUrl: async () => 'wss://example.invalid/mqtt',
}));

import { createEventBus, type BusEvent } from '../src/lib/events/bus';
import {
  RealtimeManager,
  STALL_AFTER_MS,
  SUBSCRIBE_RETRIES,
  SUBSCRIBE_RETRY_MS,
  useRealtimeStore,
} from '../src/lib/realtime/manager';

const config = {
  stage: 'test',
  region: 'ap-south-1',
  iotEndpoint: 'example-ats.iot.ap-south-1.amazonaws.com',
  identityPoolId: 'ap-south-1:pool',
  apiBaseUrl: 'https://api.example.invalid',
} as unknown as Parameters<RealtimeManager['connect']>[0];

const schema = {
  parse: (x: unknown) => x,
  safeParse: (x: unknown) => ({ success: true as const, data: x }),
};

async function connected(): Promise<FakeClient> {
  await vi.advanceTimersByTimeAsync(0);
  const c = clients.at(-1)!;
  c.connected = true;
  c.emit('connect');
  expect(useRealtimeStore.getState().status).toBe('connected');
  return c;
}

describe('MQTT stall watchdog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clients.length = 0;
    useRealtimeStore.setState({ status: 'idle', attempt: 0, lastError: null, lastRxMs: null });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('drops a connection that stays silent while we keep publishing, and reconnects', async () => {
    const events: BusEvent[] = [];
    const bus = createEventBus();
    bus.onAny((e) => events.push(e));
    const m = new RealtimeManager(bus);
    m.connect(config);
    const first = await connected();
    m.subscribe('kk/v1/tel/c/sb/0', schema, () => undefined);
    first.emit('message', 'kk/v1/tel/c/sb/0', new TextEncoder().encode('{"x":1}'));
    // Our own telemetry keeps going out once a second, nothing comes back.
    // (Publishing fails once the dead connection is dropped, as in the pipeline.)
    for (let s = 0; s < STALL_AFTER_MS / 1000 + 3; s++) {
      await m.publish('kk/v1/tel/c/sb/0', schema, { s }, { qos: 0 }).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(first.ended).toBe(true);
    expect(useRealtimeStore.getState().lastError).toMatch(/stalled/);
    expect(events.some((e) => e.type === 'note' && /mqtt stalled/.test(e.text))).toBe(true);
    // Backoff then a fresh connection.
    await vi.advanceTimersByTimeAsync(2000);
    expect(clients.length).toBe(2);
    m.disconnect();
  });

  it('keeps a quiet connection that is not publishing, and one that never received anything', async () => {
    const m = new RealtimeManager(createEventBus());
    m.connect(config);
    const c = await connected();
    // Only retained snapshots delivered on subscribe, no live message yet: no echo is expected, so
    // a phone that never hears itself is never dropped (no reconnect loop).
    c.emit('message', 'kk/v1/fog/c', new TextEncoder().encode('{"x":1}'), { retain: true });
    for (let s = 0; s < 20; s++) {
      await m.publish('kk/v1/rep/diag-test/fwd/0', schema, { s }, { qos: 0 });
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(c.ended).toBe(false);
    // Received once, then silent but also not publishing (e.g. Control Room): kept.
    c.emit('message', 'kk/v1/tel/c/sb/0', new TextEncoder().encode('{"x":1}'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(c.ended).toBe(false);
    expect(useRealtimeStore.getState().status).toBe('connected');
    m.disconnect();
  });
});

describe('a refused SUBSCRIBE is sent again (a throttled band subscription must not leave the phone deaf)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clients.length = 0;
    useRealtimeStore.setState({ status: 'idle', attempt: 0, lastError: null, lastRxMs: null });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries the refused filter, then stays quiet once it is granted', async () => {
    const m = new RealtimeManager(createEventBus());
    m.connect(config);
    const c = await connected();
    c.refuseNext = 1;
    m.subscribe('kk/v1/haz/c/sb/3', schema, () => undefined);
    expect(c.subscribes).toEqual([['kk/v1/haz/c/sb/3']]);
    expect(useRealtimeStore.getState().lastError).toMatch(/Quota exceeded/);
    await vi.advanceTimersByTimeAsync(SUBSCRIBE_RETRY_MS);
    expect(c.subscribes).toEqual([['kk/v1/haz/c/sb/3'], ['kk/v1/haz/c/sb/3']]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(c.subscribes).toHaveLength(2);
    expect(useRealtimeStore.getState().status).toBe('connected');
    m.disconnect();
  });

  it('does not retry a filter that is no longer wanted, and gives up after the last retry with a note', async () => {
    const events: BusEvent[] = [];
    const bus = createEventBus();
    bus.onAny((e) => events.push(e));
    const m = new RealtimeManager(bus);
    m.connect(config);
    const c = await connected();
    // Band changed before the retry: the old topic is dropped, nothing is sent again.
    c.refuseNext = 1;
    const off = m.subscribe('kk/v1/rep/c/sb/1', schema, () => undefined);
    off();
    await vi.advanceTimersByTimeAsync(SUBSCRIBE_RETRY_MS * 4);
    expect(c.subscribes).toEqual([['kk/v1/rep/c/sb/1']]);

    // Always refused (e.g. not authorised): 1 + SUBSCRIBE_RETRIES attempts, then a note, no loop.
    c.subscribes = [];
    c.refuseNext = 100;
    m.subscribe('kk/v1/rep/c/sb/2', schema, () => undefined);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(c.subscribes).toHaveLength(1 + SUBSCRIBE_RETRIES);
    expect(events.some((e) => e.type === 'note' && /subscribe failed/.test(e.text))).toBe(true);
    expect(c.ended).toBe(false);
    m.disconnect();
  });
});
