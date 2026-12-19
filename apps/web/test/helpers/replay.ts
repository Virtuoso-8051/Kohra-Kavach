/**
 * Replays a flight recording through the live pipeline exactly as the phone ran it: GPS fixes and
 * motion rows at their recorded times, the recorded incoming MQTT messages (rep / haz / fog)
 * delivered only if the pipeline is subscribed to that topic at that moment, and a 4 Hz tick.
 * Pending promises (publish acknowledgements) settle between steps, as they would on the phone:
 * without that, a pipeline's report queue would wait forever for its first publish to resolve.
 */
import type { Corridor, RecordingLine } from '@kk/core/protocol';
import { topicMatchesFilter } from '../../src/lib/realtime/topicMatch';
import { createEventBus, type BusEvent } from '../../src/lib/events/bus';
import type { MessageSchema } from '../../src/lib/realtime';
import { CoLocationTracker } from '../../src/live/coLocation';
import { LivePipeline, type LiveMode } from '../../src/live/pipeline';
import { TrafficWatcher } from '../../src/live/traffic';
import type { LiveTransport } from '../../src/live/transport';
import type { AlertLevel } from '@kk/core/protocol';

export interface ReplayFrame {
  tMs: number;
  level: AlertLevel;
  gapM: number | null;
  cw: string | null;
  chainageM: number | null;
  speedMps: number;
  hazardId: string | null;
  matchConf: number | null;
  distanceM: number | null;
  /** Phones judged to be in this phone's own vehicle at this frame (co-location option). */
  coLocated: string[];
}

export interface ReplayResult {
  frames: ReplayFrame[];
  published: Array<{ topic: string; payload: unknown; tMs: number }>;
  events: BusEvent[];
  pipeline: LivePipeline;
}

export function sessionSettings(lines: RecordingLine[]): {
  mode: LiveMode;
  cw: string | null;
  sid: string;
  role: 'LEAD' | 'FOLLOWER';
} {
  const header = lines[0] as Extract<RecordingLine, { type: 'header' }>;
  const note = lines.find(
    (l): l is Extract<RecordingLine, { type: 'note' }> =>
      l.type === 'note' && l.text.includes('live mode='),
  );
  const mode = (/mode=(\w+)/.exec(note?.text ?? '')?.[1] ?? 'WALKING') as LiveMode;
  const cw = /cw=([a-z0-9-]+)/.exec(note?.text ?? '')?.[1] ?? 'auto';
  return {
    mode,
    cw: cw === 'auto' ? null : cw,
    sid: header.sid,
    role: header.role === 'LEAD' ? 'LEAD' : 'FOLLOWER',
  };
}

export interface ReplayOptions {
  /** Force the carriageway override (null = automatic); default: as recorded. */
  cw?: string | null;
  /** Deliver the MQTT messages the phone received in the field (default true for one phone). */
  deliverRecorded?: boolean;
  /**
   * Run the session's telemetry watcher and co-location test (src/live/session.ts) next to each
   * pipeline: phones in the same vehicle never alarm each other. Default false (pipeline only).
   */
  coLocation?: boolean;
}

/** Replay one recording (field messages delivered as recorded). */
export async function replay(
  lines: RecordingLine[],
  corridor: Corridor,
  opts: ReplayOptions = {},
): Promise<ReplayResult> {
  return (await replayMany([lines], corridor, opts))[0]!;
}

/** Let every pending promise callback run (publish acknowledgements, queue flushes). */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Replay several phones' recordings together on one shared in-memory broker: what each pipeline
 * publishes reaches the others immediately (FAST path, no fusion), on the same time base.
 */
export async function replayMany(
  recordings: RecordingLine[][],
  corridor: Corridor,
  opts: ReplayOptions = {},
): Promise<ReplayResult[]> {
  const deliverRecorded = opts.deliverRecorded ?? recordings.length === 1;
  let t = Math.min(...recordings.map((l) => (l[0] as { startedMs: number }).startedMs));
  type Sub = {
    filter: string;
    schema: MessageSchema<unknown>;
    handler: (m: unknown, topic: string) => void;
  };
  const deliver = (subs: Sub[], topic: string, payload: unknown) => {
    for (const sub of [...subs]) {
      if (!topicMatchesFilter(sub.filter, topic)) continue;
      const r = sub.schema.safeParse(payload);
      if (r.success) sub.handler(r.data, topic);
    }
  };
  const allSubs: Sub[][] = [];
  type Item = { t: number; i: number; run: () => void };
  const items: Item[] = [];
  let i = 0;
  const traffic: Array<TrafficWatcher | null> = [];
  const lastFix: Array<{
    lat: number;
    lon: number;
    headingDeg: number | null;
    accuracyM: number;
  } | null> = [];
  const lastChainage: Array<number | null> = [];
  const trackers: Array<CoLocationTracker | null> = [];
  const results: ReplayResult[] = recordings.map((lines, idx) => {
    const s = sessionSettings(lines);
    let offset = 0;
    let rtt = 0;
    let known = false;
    const subs: Sub[] = [];
    allSubs.push(subs);
    const published: ReplayResult['published'] = [];
    const transport: LiveTransport = {
      kind: 'loopback',
      connected: () => true,
      publish: async (topic, schema, message) => {
        const payload = schema.parse(message);
        published.push({ topic, payload, tMs: t });
        if (!deliverRecorded) for (const other of allSubs) deliver(other, topic, payload);
      },
      subscribe: (filter, schema, handler) => {
        const sub = {
          filter,
          schema: schema as MessageSchema<unknown>,
          handler: handler as Sub['handler'],
        };
        subs.push(sub);
        return () => {
          const k = subs.indexOf(sub);
          if (k >= 0) subs.splice(k, 1);
        };
      },
    };
    const events: BusEvent[] = [];
    const bus = createEventBus();
    bus.onAny((e) => events.push(e));
    let n = 0;
    const pipeline = new LivePipeline({
      corridor,
      mode: s.mode,
      role: s.role,
      sid: s.sid,
      transport,
      clock: {
        serverNow: () => t + offset,
        get estimate() {
          return known ? { offsetMs: offset, rttMs: rtt } : null;
        },
      },
      bus,
      newId: () => `00000000-0000-4000-8${idx}00-${String(++n).padStart(12, '0')}`,
      now: () => t,
      cwOverride: opts.cw !== undefined ? opts.cw : s.cw,
    });
    traffic.push(
      opts.coLocation
        ? new TrafficWatcher({
            corridor,
            sid: s.sid,
            transport,
            now: () => t,
            serverNow: () => t + offset,
          })
        : null,
    );
    lastFix.push(null);
    lastChainage.push(null);
    // As the session: no merging at walking pace.
    trackers.push(s.mode === 'WALKING' ? null : new CoLocationTracker());
    for (const l of lines) {
      if (l.type === 'gps')
        items.push({
          t: l.tMs,
          i: i++,
          run: () => {
            lastFix[idx] = l;
            pipeline.onGps(l);
          },
        });
      else if (l.type === 'motion')
        for (const r of l.rows) {
          const tm = l.t0Ms + r[0];
          items.push({
            t: tm,
            i: i++,
            run: () => pipeline.onMotion(tm, [r[1], r[2], r[3], r[4], r[5], r[6]]),
          });
        }
      else if (l.type === 'clock')
        items.push({
          t: l.tMs,
          i: i++,
          run: () => ((offset = l.offsetMs), (rtt = l.rttMs), (known = true)),
        });
      else if (deliverRecorded && l.type === 'mqtt' && l.dir === 'IN')
        items.push({ t: l.tMs, i: i++, run: () => deliver(subs, l.topic, l.payload) });
    }
    return { frames: [], published, events, pipeline };
  });
  items.sort((a, b) => a.t - b.t || a.i - b.i);
  const starts = recordings.map((l) => (l[0] as { startedMs: number }).startedMs);
  const ends = recordings.map((l) => {
    const last = [...l].reverse().find((x) => x.type === 'gps') as { tMs: number } | undefined;
    return last?.tMs ?? 0;
  });
  const end = Math.max(...ends);
  let k = 0;
  for (let next = t; next <= end; next += 250) {
    while (k < items.length && items[k]!.t <= next) {
      t = Math.max(t, items[k]!.t);
      items[k]!.run();
      k++;
    }
    await settle();
    t = next;
    results.forEach((res, idx) => {
      if (next < starts[idx]! || next > ends[idx]!) return;
      const tw = traffic[idx];
      let co = new Set<string>();
      const tracker = trackers[idx];
      if (tw && tracker) {
        // As the live session does before every tick (session.ts).
        const before = res.pipeline.stats();
        const fx = lastFix[idx];
        co = tracker.update(
          fx
            ? {
                lat: fx.lat,
                lon: fx.lon,
                cw: before.position && lastChainage[idx] !== null ? before.position.cw : null,
                chainageM: before.position ? lastChainage[idx]! : null,
                speedMps: before.speedMps,
                headingDeg: fx.headingDeg,
                accuracyM: fx.accuracyM,
              }
            : null,
          tw.list(lastChainage[idx]),
          t,
        );
        res.pipeline.setCoLocated(co);
      }
      const f = res.pipeline.tick();
      const pos = res.pipeline.stats().position;
      lastChainage[idx] = pos ? f.chainageM : null;
      tw?.follow(pos);
      res.frames.push({
        tMs: t,
        level: f.alert.level,
        gapM: f.alert.gapM,
        cw: pos?.cw ?? null,
        chainageM: pos ? f.chainageM : null,
        speedMps: f.speedMps,
        hazardId: f.alert.hazard?.hazardId ?? null,
        matchConf: pos?.matchConf ?? null,
        distanceM: pos?.distanceM ?? null,
        coLocated: [...co],
      });
    });
    await settle();
  }
  return results;
}

/** Compact level timeline: consecutive frames with the same level merged. */
export function timeline(frames: ReplayFrame[], t0: number): string[] {
  const out: string[] = [];
  let prev = '';
  for (const f of frames) {
    const key = `${f.level}|${f.hazardId ?? ''}`;
    if (key === prev) continue;
    prev = key;
    out.push(
      `${((f.tMs - t0) / 1000).toFixed(0)}s ${f.level}${f.gapM !== null ? ` gap ${f.gapM.toFixed(0)}` : ''} me ${f.cw ?? '-'}@${f.chainageM?.toFixed(0) ?? '-'} v ${f.speedMps.toFixed(1)} ${f.hazardId ?? ''}`,
    );
  }
  return out;
}
