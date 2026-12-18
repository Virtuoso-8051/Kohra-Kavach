/** MQTT round trip through AWS IoT Core (pre-flight): publish to a diagnostics topic, time the echo. */
import { realtime, useRealtimeStore, type MessageSchema } from '../lib/realtime';

const PING_TOPIC = 'kk/v1/rep/diag-test/fwd/0';
const ECHO_TIMEOUT_MS = 3000;

interface PingMsg {
  diag: true;
  run: string;
  seq: number;
  sentAtMs: number;
}
const schema: MessageSchema<PingMsg> = {
  parse: (x) => x as PingMsg,
  safeParse: (x) => {
    const m = x as Partial<PingMsg> | null;
    return m && m.diag === true && typeof m.run === 'string' && typeof m.seq === 'number'
      ? { success: true, data: m as PingMsg }
      : { success: false };
  },
};

/** Median round trip of `count` echoes and how many were lost; null when not connected. */
export async function mqttPing(
  count = 3,
): Promise<{ medianMs: number | null; lost: number } | null> {
  if (useRealtimeStore.getState().status !== 'connected') return null;
  const run = Math.random().toString(36).slice(2, 10);
  const pending = new Map<number, (ms: number) => void>();
  const off = realtime.subscribe(PING_TOPIC, schema, (msg) => {
    if (msg.run !== run) return;
    pending.get(msg.seq)?.(performance.now() - msg.sentAtMs);
    pending.delete(msg.seq);
  });
  const rtts: number[] = [];
  try {
    // Let the SUBSCRIBE reach the broker before the first publish.
    await new Promise((r) => setTimeout(r, 300));
    for (let seq = 0; seq < count; seq++) {
      const echo = new Promise<number | null>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(seq);
          resolve(null);
        }, ECHO_TIMEOUT_MS);
        pending.set(seq, (ms) => {
          clearTimeout(timer);
          resolve(ms);
        });
      });
      await realtime.publish(
        PING_TOPIC,
        schema,
        { diag: true, run, seq, sentAtMs: performance.now() },
        { qos: 0 },
      );
      const rtt = await echo;
      if (rtt !== null) rtts.push(rtt);
    }
  } catch {
    /* counted as lost */
  } finally {
    off();
  }
  const sorted = [...rtts].sort((a, b) => a - b);
  return {
    medianMs: sorted.length ? sorted[sorted.length >> 1]! : null,
    lost: count - rtts.length,
  };
}
