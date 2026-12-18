/**
 * Flow Lambda: the flow path (plan §3.2 path 3, §6.5). Consumes the Kinesis stream (telemetry only,
 * via an event-source filter on kkTopic), keeps a sliding window per carriageway in memory, and
 *  - publishes FlowState RETAINED to kk/v1/flow/{corridor}/{cw} (<= 1/s, MQTT 5 expiry 2 windows);
 *  - writes the Flow table for GET /v1/state (every few seconds, short expiry so stale bands vanish);
 *  - detects vehicles passing hazard heads and member sightings (core detectPasses) and folds them
 *    into the fusion state with applyPassing (same optimistic write as the fusion Lambda), then
 *    republishes changed hazard bands.
 *
 * Why in memory: the IoT rule partitions the stream by corridor#cw, so one carriageway always lands
 * on one shard and is processed by one invocation at a time. After a cold start the window simply
 * refills within windowS. Telemetry is stamped with the broker receive time (kkRxMs), which makes
 * the window immune to phone clock skew. Never throws: the same records are archived to the lake by
 * Firehose, so a bad record or a failed write can always be investigated and replayed.
 */
import { BatchWriteCommand } from '@aws-sdk/lib-dynamodb';
import { analyzeFlow, detectPasses, flowParams } from '@kk/core/flow';
import { applyPassing, isIgnoredCorridor } from '@kk/core/fusion';
import type { FusionObservation, FusionState } from '@kk/core/fusion';
import { Telemetry, TelemetryBatch, parseTopic, topics } from '@kk/core/protocol';
import type { FlowState } from '@kk/core/protocol';
import type { KinesisStreamEvent } from 'aws-lambda';
import { ddb } from '../lib/aws.js';
import { corridorById } from '../lib/corridors.js';
import { RuleEnvelope, stripEnvelope } from '../lib/envelope.js';
import { requireEnv } from '../lib/env.js';
import { loadFusion, mutateFusion, publishBands } from '../lib/fusion-store.js';
import { emitIncidents } from '../lib/incidents.js';
import { publishRetained, sleep } from '../lib/iot.js';
import { carriagewayKey } from '../lib/keys.js';
import { logger } from '../lib/log.js';

const params = flowParams();
/** Flow table rows are rewritten at most this often per carriageway. */
export const FLOW_TABLE_EVERY_MS = 5000;
/** Flow rows expire quickly so GET /v1/state never shows bands that emptied long ago. */
export const FLOW_ITEM_TTL_S = 120;
/** Unchanged FlowState is republished at most this often (keeps the retained copy fresh). */
const FLOW_REPUBLISH_MS = 5000;
const MAX_WINDOW_MESSAGES = 20_000;

type TelMessage = Telemetry | TelemetryBatch;

interface Window {
  corridor: string;
  cw: string;
  lengthM: number;
  messages: TelMessage[];
  lastPublishMs: number;
  lastPublishedSig: string;
  lastTableMs: number;
  /** Observations up to this time were already folded into fusion. */
  lastObsMs: number;
}

/** Per carriageway window, kept across invocations of this execution environment. */
const windows = new Map<string, Window>();

/** Test hook. */
export function resetFlowWindows(): void {
  windows.clear();
}

export interface FlowHandlerResult {
  records: number;
  accepted: number;
  rejected: number;
  carriageways: number;
  flowPublished: number;
  hazardBandsPublished: number;
}

export async function handler(event: KinesisStreamEvent): Promise<FlowHandlerResult> {
  const touched = new Set<string>();
  let accepted = 0;
  let rejected = 0;
  for (const rec of event.Records) {
    const msg = decodeRecord(rec.kinesis.data);
    if (!msg) {
      rejected++;
      continue;
    }
    const key = carriagewayKey(msg.corridor, msg.cw);
    let w = windows.get(key);
    if (!w) {
      const cw = corridorById(msg.corridor)?.carriageways.find((c) => c.id === msg.cw);
      if (!cw) {
        rejected++;
        continue;
      }
      w = { corridor: msg.corridor, cw: msg.cw, lengthM: cw.lengthM, messages: [], lastPublishMs: 0, lastPublishedSig: '', lastTableMs: 0, lastObsMs: 0 };
      windows.set(key, w);
    }
    w.messages.push(msg);
    touched.add(key);
    accepted++;
  }

  const nowMs = Date.now();
  let flowPublished = 0;
  let hazardBandsPublished = 0;
  await Promise.all(
    [...touched].map(async (key) => {
      const w = windows.get(key) as Window;
      prune(w, nowMs);
      try {
        const flow = analyzeFlow(w.messages, w.corridor, w.cw, nowMs, params, w.lengthM);
        const [published] = await Promise.all([publishFlow(w, flow), writeFlowTable(w, flow, nowMs)]);
        if (published) flowPublished++;
      } catch (err) {
        logger.error('flow analysis failed', { key, error: err instanceof Error ? err.message : String(err) });
      }
      try {
        hazardBandsPublished += await foldPasses(w, nowMs);
      } catch (err) {
        logger.error('passing observations failed', { key, error: err instanceof Error ? err.message : String(err) });
      }
    }),
  );

  const result = { records: event.Records.length, accepted, rejected, carriageways: touched.size, flowPublished, hazardBandsPublished };
  logger.info('flow batch', { ...result });
  return result;
}

/** Kinesis record (IoT rule output: message + kkTopic/kkRxMs) -> telemetry stamped with receive time. */
export function decodeRecord(base64: string): TelMessage | null {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
  } catch {
    return null;
  }
  const env = RuleEnvelope.safeParse(raw);
  if (!env.success) return null;
  const topic = parseTopic(env.data.kkTopic);
  if (!topic || topic.kind !== 'tel' || !topic.corridor || isIgnoredCorridor(topic.corridor)) return null;
  const body = { ...stripEnvelope(raw as Record<string, unknown>), tMs: env.data.kkRxMs };
  const parsed = (body as { type?: unknown }).type === 'telb' ? TelemetryBatch.safeParse(body) : Telemetry.safeParse(body);
  if (!parsed.success) return null;
  const m = parsed.data;
  if (m.corridor !== topic.corridor || m.cw !== topic.cw) return null;
  return m;
}

function prune(w: Window, nowMs: number): void {
  const fromMs = nowMs - params.windowS * 1000;
  w.messages = w.messages.filter((m) => m.tMs >= fromMs);
  if (w.messages.length > MAX_WINDOW_MESSAGES) w.messages = w.messages.slice(-MAX_WINDOW_MESSAGES);
}

function flowSig(f: FlowState): string {
  return JSON.stringify([f.bands.map((b) => [b.band, b.n, b.condition, Math.round(b.meanSpeedMps * 2)]), f.shockwaves.map((s) => [s.band, Math.round(s.speedMps)])]);
}

async function publishFlow(w: Window, flow: FlowState): Promise<boolean> {
  const sig = flowSig(flow);
  const now = Date.now();
  if (sig === w.lastPublishedSig && now - w.lastPublishMs < FLOW_REPUBLISH_MS) return false;
  const waitMs = w.lastPublishMs + 1000 - now;
  if (waitMs > 0) await sleep(waitMs);
  w.lastPublishMs = Date.now();
  w.lastPublishedSig = sig;
  return publishRetained({ topic: topics.flow(w.corridor, w.cw), payload: flow, expiryS: 2 * params.windowS });
}

async function writeFlowTable(w: Window, flow: FlowState, nowMs: number): Promise<void> {
  if (nowMs - w.lastTableMs < FLOW_TABLE_EVERY_MS || flow.bands.length === 0) return;
  w.lastTableMs = nowMs;
  const table = requireEnv('FLOW_TABLE');
  const shock = new Map(flow.shockwaves.map((s) => [s.band, s.speedMps]));
  const items = flow.bands.map((b) => ({
    pk: carriagewayKey(w.corridor, w.cw),
    sk: b.band,
    band: b.band,
    meanSpeedMps: b.meanSpeedMps,
    n: b.n,
    condition: b.condition,
    corridor: w.corridor,
    cw: w.cw,
    windowS: flow.windowS,
    tMs: flow.tMs,
    ...(shock.has(b.band) ? { shockwaveSpeedMps: shock.get(b.band) } : {}),
    expiresAt: Math.floor(nowMs / 1000) + FLOW_ITEM_TTL_S,
  }));
  for (let i = 0; i < items.length; i += 25) {
    const chunk = items.slice(i, i + 25);
    const res = await ddb.send(new BatchWriteCommand({ RequestItems: { [table]: chunk.map((Item) => ({ PutRequest: { Item } })) } }));
    const left = res.UnprocessedItems?.[table];
    if (left && left.length > 0) {
      await sleep(100);
      await ddb.send(new BatchWriteCommand({ RequestItems: { [table]: left } }));
    }
  }
}

function openHeads(state: FusionState, corridor: string, cw: string) {
  return Object.values(state.hazards).filter((h) => h.corridor === corridor && h.cw === cw && h.status !== 'CLEARED');
}

/** New pass/sighting observations relevant to an open hazard -> applyPassing -> band publishes. */
async function foldPasses(w: Window, nowMs: number): Promise<number> {
  const table = requireEnv('HAZARDS_TABLE');
  const current = await loadFusion(table, w.corridor, w.cw);
  const heads = openHeads(current.state, w.corridor, w.cw);
  const since = w.lastObsMs;
  // Receive-time watermark: a record received before the previous batch but delivered now still counts.
  w.lastObsMs = w.messages.reduce((m, x) => Math.max(m, x.tMs), since);
  if (heads.length === 0) return 0;
  const members = new Set(heads.flatMap((h) => Object.keys(h.members)));
  const obs = detectPasses(w.messages, heads, nowMs).filter(
    (o: FusionObservation) => o.tMs > since && (o.type === 'pass' || members.has(o.sid)),
  );
  if (obs.length === 0) return 0;
  const r = await mutateFusion(table, w.corridor, w.cw, (state, now) => ({ state: applyPassing(state, obs, now).state, extra: null }));
  const [published] = await Promise.all([publishBands(table, w.corridor, w.cw, r.scheduled), emitIncidents(r.opened)]);
  logger.info('passing observations folded', {
    corridor: w.corridor,
    cw: w.cw,
    passes: obs.filter((o) => o.type === 'pass').length,
    sightings: obs.filter((o) => o.type === 'sighting').length,
    published,
  });
  return published;
}
