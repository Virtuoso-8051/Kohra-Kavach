/**
 * The app-wide MQTT connection manager (one connection per app).
 *
 * - Guest credentials from the Cognito Identity Pool, a SigV4-presigned WSS URL for AWS IoT Core.
 * - mqtt.js v5, MQTT 5, clientId = Cognito identity id, keepalive 30 s.
 * - Own reconnect loop with exponential backoff and a FRESH presigned URL on every attempt
 *   (presigned URLs expire, so mqtt.js's built-in reconnect, which reuses the URL, is disabled).
 * - Stall watchdog: a connection that still "looks" open but has delivered nothing for STALL_AFTER_MS
 *   while we keep publishing (a Drive session hears its own telemetry echo every second) is dead:
 *   it is dropped and reconnected, so the status (and the Drive screen) stop claiming a live link.
 * - subscribe(topic, schema): incoming messages are validated with the shared @kk/core schemas;
 *   invalid ones are dropped and counted. publish(topic, schema, message) validates before sending.
 * - Connection changes and every message in/out are emitted on the event bus (flight recorder).
 * Heavy modules (mqtt, AWS SDK) are imported only when a connection is first requested.
 */
import type { RuntimeConfig } from '@kk/core/protocol';
import type { IClientOptions, MqttClient } from 'mqtt';
import { create } from 'zustand';
import { bus, type EventBus } from '../events/bus';
import { backoffDelayMs } from './backoff';
import type { GuestCredentialProvider } from './credentials';
import { topicMatchesFilter } from './topicMatch';

/** Structural subset of a zod schema, so callers pass @kk/core schemas directly. */
export interface MessageSchema<T> {
  parse(input: unknown): T;
  safeParse(input: unknown): { success: true; data: T } | { success: false };
}

export type RealtimeStatus =
  'idle' | 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'error';

export interface RealtimeState {
  status: RealtimeStatus;
  /** Device time of the last message received (null before the first). */
  lastRxMs: number | null;
  identityId: string | null;
  /** Consecutive failed attempts since the last successful connect. */
  attempt: number;
  lastError: string | null;
  connectedAtMs: number | null;
  nextRetryAtMs: number | null;
  received: number;
  droppedInvalid: number;
  published: number;
}

const INITIAL_STATE: RealtimeState = {
  status: 'idle',
  lastRxMs: null,
  identityId: null,
  attempt: 0,
  lastError: null,
  connectedAtMs: null,
  nextRetryAtMs: null,
  received: 0,
  droppedInvalid: 0,
  published: 0,
};

export const useRealtimeStore = create<RealtimeState>(() => ({ ...INITIAL_STATE }));

/** MQTT keepalive (s): well under the IoT Core idle limit, cheap on mobile data. */
export const MQTT_KEEPALIVE_S = 30;
const CONNECT_TIMEOUT_MS = 15_000;
/** AWS IoT Core accepts at most 8 topic filters per SUBSCRIBE packet. */
const MAX_FILTERS_PER_SUBSCRIBE = 8;
/** MQTT 5 reason code 0x8E "Session taken over": another connection used our client id. */
const REASON_SESSION_TAKEN_OVER = 0x8e;
/** SUBACK reason codes from this value up are refusals (MQTT 5: 128 unspecified, 135, 151 quota...). */
const SUBACK_FAILURE = 128;
/**
 * A refused or failed SUBSCRIBE is sent again (AWS IoT Core throttles subscribe requests; CloudWatch
 * showed one Subscribe.Throttle on 19 Dec). Without the retry the phone would stay "connected" but
 * deaf on that topic (no reports or hazards for that band) until its band or road changed.
 */
export const SUBSCRIBE_RETRIES = 3;
export const SUBSCRIBE_RETRY_MS = 1_500;
/**
 * Silence that marks a stalled connection, while we published within STALL_TX_RECENT_MS. A Drive
 * session receives its own 1 Hz telemetry echo, so 8 s of nothing means the link is gone (MEASURED,
 * 19 Dec road test: a tablet on a Wi-Fi hotspot in another vehicle received nothing for 13-23 s
 * before the browser noticed, and showed "connected" all along).
 */
export const STALL_AFTER_MS = 8_000;
const STALL_TX_RECENT_MS = 3_000;
const STALL_CHECK_MS = 2_000;
/**
 * While the browser says it is offline, look again this often: the 'online' event can be missed
 * (a backgrounded tab, a Wi-Fi to mobile-data switch), and then the link would never come back.
 */
export const OFFLINE_POLL_MS = 5_000;

export interface PublishOptions {
  qos?: 0 | 1;
  retain?: boolean;
  /** MQTT 5 message expiry (s), e.g. for retained hazard snapshots. */
  messageExpiryS?: number;
}

interface Subscription {
  filter: string;
  schema: MessageSchema<unknown>;
  handler: (message: unknown, topic: string) => void;
}

const decoder = new TextDecoder();

export class RealtimeManager {
  private config: RuntimeConfig | null = null;
  private provider: GuestCredentialProvider | null = null;
  private client: MqttClient | null = null;
  private readonly subs = new Map<number, Subscription>();
  private nextSubId = 1;
  private wanted = false;
  private generation = 0;
  private takenOver = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private lastRxMs = 0;
  private lastTxMs = 0;
  /**
   * A live (not retained-on-subscribe) message arrived on the current connection: the stall
   * watchdog arms only then, so a phone that never hears its own echo is never dropped in a loop.
   */
  private rxOnConnection = false;
  private listening = false;
  private readonly events: EventBus;

  constructor(events: EventBus) {
    this.events = events;
  }

  /** Connect (or keep connected) with this config. Safe to call repeatedly. */
  connect(config: RuntimeConfig): void {
    const sameIdentity =
      this.config?.identityPoolId === config.identityPoolId && this.config.region === config.region;
    if (!sameIdentity) this.provider = null;
    const endpointChanged = this.config?.iotEndpoint !== config.iotEndpoint;
    this.config = config;
    if (this.wanted && !endpointChanged && (this.client || this.retryTimer)) return;
    this.wanted = true;
    this.takenOver = false;
    this.listenToNetwork();
    useRealtimeStore.setState({ attempt: 0, lastError: null });
    this.closeClient();
    void this.open();
  }

  /**
   * The page is visible again or the network came back: reconnect now instead of waiting for a
   * backoff timer that the browser may have throttled while the screen was off.
   */
  resume(): void {
    if (!this.wanted || this.client) return;
    useRealtimeStore.setState({ attempt: 0 });
    void this.open();
  }

  disconnect(): void {
    this.wanted = false;
    this.generation++;
    this.clearRetry();
    this.closeClient();
    useRealtimeStore.setState({ status: 'idle', connectedAtMs: null, nextRetryAtMs: null });
  }

  /** Subscribe to an exact topic or a filter. Returns an unsubscribe function. */
  subscribe<T>(
    filter: string,
    schema: MessageSchema<T>,
    handler: (message: T, topic: string) => void,
  ): () => void {
    const id = this.nextSubId++;
    const isNewFilter = !this.hasFilter(filter);
    this.subs.set(id, {
      filter,
      schema,
      handler: handler as (message: unknown, topic: string) => void,
    });
    if (isNewFilter && this.client?.connected) this.wireSubscribe([filter]);
    return () => {
      if (!this.subs.delete(id)) return;
      if (!this.hasFilter(filter) && this.client?.connected) this.client.unsubscribe(filter);
    };
  }

  /** Validate, then publish. Throws on an invalid message or when not connected. */
  async publish<T>(
    topic: string,
    schema: MessageSchema<T>,
    message: T,
    opts: PublishOptions = {},
  ): Promise<void> {
    const valid = schema.parse(message);
    const client = this.client;
    if (!client?.connected) throw new Error('Not connected to AWS IoT Core');
    const payload = JSON.stringify(valid);
    this.lastTxMs = Date.now();
    await new Promise<void>((resolve, reject) => {
      client.publish(
        topic,
        payload,
        {
          qos: opts.qos ?? 1,
          retain: opts.retain ?? false,
          ...(opts.messageExpiryS
            ? { properties: { messageExpiryInterval: opts.messageExpiryS } }
            : {}),
        },
        (err) => (err ? reject(err) : resolve()),
      );
    });
    this.events.emit({ type: 'mqtt', dir: 'OUT', tMs: Date.now(), topic, payload: valid });
    useRealtimeStore.setState((s) => ({ published: s.published + 1 }));
  }

  private async open(): Promise<void> {
    const gen = ++this.generation;
    const config = this.config;
    if (!config || !this.wanted) return;
    this.clearRetry();
    const { attempt } = useRealtimeStore.getState();
    this.setStatus(attempt === 0 ? 'connecting' : 'reconnecting');
    try {
      const [{ connect }, credentials, presign] = await Promise.all([
        import('mqtt'),
        import('./credentials'),
        import('./presign'),
      ]);
      this.provider ??= credentials.createGuestCredentialProvider(
        config.region,
        config.identityPoolId,
      );
      const creds = await this.provider();
      if (gen !== this.generation || !this.wanted) return;
      useRealtimeStore.setState({ identityId: creds.identityId });
      const url = await presign.presignIotWssUrl({
        host: config.iotEndpoint,
        region: config.region,
        credentials: creds,
      });
      if (gen !== this.generation || !this.wanted) return;
      const options: IClientOptions = {
        protocolVersion: 5,
        clientId: creds.identityId,
        keepalive: MQTT_KEEPALIVE_S,
        clean: true,
        reconnectPeriod: 0,
        connectTimeout: CONNECT_TIMEOUT_MS,
        resubscribe: false,
      };
      const client = connect(url, options);
      this.client = client;

      client.on('connect', () => {
        if (this.client !== client) return;
        useRealtimeStore.setState({
          attempt: 0,
          lastError: null,
          connectedAtMs: Date.now(),
          nextRetryAtMs: null,
        });
        this.lastRxMs = Date.now();
        this.rxOnConnection = false;
        this.startWatchdog(client);
        this.setStatus('connected');
        const filters = this.allFilters();
        if (filters.length > 0) this.wireSubscribe(filters);
      });
      client.on('message', (topic, payload, packet) => {
        if (this.client === client) this.dispatch(topic, payload, packet?.retain === true);
      });
      client.on('disconnect', (packet) => {
        if (packet.reasonCode === REASON_SESSION_TAKEN_OVER) this.takenOver = true;
      });
      client.on('error', (err) => {
        if (this.client === client) useRealtimeStore.setState({ lastError: err.message });
      });
      client.on('close', () => {
        if (this.client !== client) return;
        this.client = null;
        this.stopWatchdog();
        client.end(true);
        this.scheduleReconnect();
      });
    } catch (err) {
      if (gen !== this.generation) return;
      useRealtimeStore.setState({ lastError: err instanceof Error ? err.message : String(err) });
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    useRealtimeStore.setState({ connectedAtMs: null });
    if (!this.wanted) {
      this.setStatus('idle');
      return;
    }
    if (this.takenOver) {
      this.wanted = false;
      useRealtimeStore.setState({
        lastError:
          'Another tab or device connected with this identity. Connect again here to take over.',
      });
      this.setStatus('error');
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setStatus('offline');
      this.clearRetry();
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (typeof navigator !== 'undefined' && navigator.onLine === false)
          this.scheduleReconnect();
        else this.resume();
      }, OFFLINE_POLL_MS);
      return;
    }
    const { attempt } = useRealtimeStore.getState();
    const delay = backoffDelayMs(attempt);
    useRealtimeStore.setState({ attempt: attempt + 1, nextRetryAtMs: Date.now() + delay });
    this.setStatus('reconnecting');
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.open();
    }, delay);
  }

  /** Drop a connection that went silent while we kept publishing (see STALL_AFTER_MS). */
  private startWatchdog(client: MqttClient): void {
    this.stopWatchdog();
    this.watchdog = setInterval(() => {
      if (this.client !== client || !client.connected || !this.rxOnConnection) return;
      const now = Date.now();
      if (now - this.lastRxMs <= STALL_AFTER_MS || now - this.lastTxMs > STALL_TX_RECENT_MS) return;
      const silentS = Math.round((now - this.lastRxMs) / 1000);
      useRealtimeStore.setState({
        lastError: `No messages for ${silentS} s although sending: connection stalled, reconnecting`,
      });
      this.events.emit({
        type: 'note',
        tMs: now,
        text: `mqtt stalled: nothing received for ${silentS} s while publishing; reconnecting`,
      });
      this.client = null;
      this.stopWatchdog();
      client.end(true);
      this.scheduleReconnect();
    }, STALL_CHECK_MS);
  }

  private stopWatchdog(): void {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
  }

  private dispatch(topic: string, payload: Uint8Array, retained = false): void {
    this.lastRxMs = Date.now();
    if (!retained) this.rxOnConnection = true;
    let json: unknown;
    try {
      json = JSON.parse(decoder.decode(payload));
    } catch {
      useRealtimeStore.setState((s) => ({
        received: s.received + 1,
        droppedInvalid: s.droppedInvalid + 1,
      }));
      return;
    }
    this.events.emit({ type: 'mqtt', dir: 'IN', tMs: Date.now(), topic, payload: json });
    let invalid = false;
    for (const sub of this.subs.values()) {
      if (!topicMatchesFilter(sub.filter, topic)) continue;
      const result = sub.schema.safeParse(json);
      if (!result.success) {
        invalid = true;
        continue;
      }
      try {
        sub.handler(result.data, topic);
      } catch (err) {
        console.error(`[realtime] handler for ${sub.filter} failed`, err);
      }
    }
    useRealtimeStore.setState((s) => ({
      received: s.received + 1,
      droppedInvalid: s.droppedInvalid + (invalid ? 1 : 0),
      lastRxMs: this.lastRxMs,
    }));
  }

  private wireSubscribe(filters: string[], attempt = 0): void {
    const client = this.client;
    if (!client) return;
    for (let i = 0; i < filters.length; i += MAX_FILTERS_PER_SUBSCRIBE) {
      const chunk = filters.slice(i, i + MAX_FILTERS_PER_SUBSCRIBE);
      client.subscribe(chunk, { qos: 1 }, (err, granted) => {
        const refused = (granted ?? [])
          .filter((g) => (g.qos as number) >= SUBACK_FAILURE)
          .map((g) => g.topic);
        if (!err && refused.length === 0) return;
        const text = err ? err.message : `Subscription refused: ${refused.join(', ')}`;
        useRealtimeStore.setState({ lastError: text });
        // Connection gone: every filter is subscribed again by the next 'connect'.
        if (this.client !== client || !client.connected) return;
        if (attempt >= SUBSCRIBE_RETRIES) {
          this.events.emit({
            type: 'note',
            tMs: Date.now(),
            text: `mqtt subscribe failed ${attempt + 1} times, giving up: ${text}`.slice(0, 500),
          });
          return;
        }
        setTimeout(
          () => {
            if (this.client !== client || !client.connected) return;
            // Only what is still wanted (the band may have changed meanwhile).
            const again = (refused.length > 0 ? refused : chunk).filter((f) => this.hasFilter(f));
            if (again.length > 0) this.wireSubscribe(again, attempt + 1);
          },
          SUBSCRIBE_RETRY_MS * (attempt + 1),
        );
      });
    }
  }

  private setStatus(status: RealtimeStatus): void {
    if (useRealtimeStore.getState().status === status) return;
    useRealtimeStore.setState({ status });
    const recorded = RECORDED_STATE[status];
    if (recorded) {
      const { lastError } = useRealtimeStore.getState();
      this.events.emit({
        type: 'conn',
        tMs: Date.now(),
        state: recorded,
        ...(status === 'error' && lastError ? { detail: lastError.slice(0, 256) } : {}),
      });
    }
  }

  private hasFilter(filter: string): boolean {
    for (const sub of this.subs.values()) if (sub.filter === filter) return true;
    return false;
  }

  private allFilters(): string[] {
    return [...new Set([...this.subs.values()].map((s) => s.filter))];
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    useRealtimeStore.setState({ nextRetryAtMs: null });
  }

  private closeClient(): void {
    const client = this.client;
    this.client = null;
    this.stopWatchdog();
    if (client) client.end(true);
  }

  private listenToNetwork(): void {
    if (this.listening || typeof window === 'undefined') return;
    this.listening = true;
    window.addEventListener('online', () => this.resume());
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') this.resume();
      });
    window.addEventListener('offline', () => {
      if (this.wanted) this.setStatus('offline');
    });
  }
}

const RECORDED_STATE: Partial<
  Record<RealtimeStatus, 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'OFFLINE' | 'ERROR'>
> = {
  connecting: 'CONNECTING',
  connected: 'CONNECTED',
  reconnecting: 'RECONNECTING',
  offline: 'OFFLINE',
  error: 'ERROR',
};

/** The single app-wide connection. */
export const realtime = new RealtimeManager(bus);
