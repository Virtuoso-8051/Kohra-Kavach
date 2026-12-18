/**
 * Persistence of the server fusion state (plan §6.4) and publication of the retained HazardBand
 * snapshots it implies.
 *
 * One DynamoDB item per carriageway in the Hazards table (pk = `${corridor}#${cw}`, sk = '#fusion'):
 *   version  optimistic-concurrency counter (conditional put; conflicts reload and retry)
 *   blob     gzip(JSON(FusionState)) from @kk/core/fusion (plain JSON, so replays reproduce it)
 *   pub      band -> { s: snapshot signature last scheduled, t: when it was (or will be) published }
 *   inc      hazardId -> time an IncidentOpened event was emitted (once per hazard)
 * GET /v1/state decodes the same item, so the Control Room snapshot equals what the retained topics
 * carry.
 *
 * Every mutation runs core `tick` first (decay, expiry, pruning), then the caller's reducer, then
 * plans retained publishes: a band is published when its snapshot signature changed, at most once
 * per second per topic (IoT limit). If a publish for the band is already scheduled in the future,
 * the change rides on it (that publisher reloads the latest state when its time comes: latest wins).
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { emptyFusionState, hazardBandExpiryS, tick, toHazardBands, toHazardState } from '@kk/core/fusion';
import type { FusionState } from '@kk/core/fusion';
import { HazardBand, PROTOCOL_VERSION, topics } from '@kk/core/protocol';
import type { HazardState } from '@kk/core/protocol';
import { z } from 'zod';
import { ddb } from './aws.js';
import { publishRetained, sleep } from './iot.js';
import { TTL_S, carriagewayKey, expiresAt } from './keys.js';
import { logger } from './log.js';

/** Sort key of the fusion state item in the Hazards table. */
export const FUSION_SORT_KEY = '#fusion';

/** Minimum spacing of retained publishes on one topic (IoT Core: 1 per second per topic). */
export const RETAIN_SPACING_MS = 1000;
/** A publish scheduled at least this far ahead will reload state, so later changes can ride on it. */
const PIGGYBACK_MARGIN_MS = 100;
/** DynamoDB items are limited to 400 KB; keep a margin for the other attributes. */
const MAX_BLOB_BYTES = 350_000;
const MAX_ATTEMPTS = 8;

export interface PubEntry {
  /** Signature of the band snapshot last scheduled. */
  s: string;
  /** Epoch ms of that publish (may be in the future while it waits for the 1 s window). */
  t: number;
}

export interface FusionMeta {
  pub: Record<string, PubEntry>;
  inc: Record<string, number>;
}

export interface LoadedFusion {
  state: FusionState;
  version: number;
  meta: FusionMeta;
  exists: boolean;
}

const FusionItem = z.object({
  pk: z.string(),
  sk: z.literal(FUSION_SORT_KEY),
  version: z.number().int().min(0),
  blob: z.instanceof(Uint8Array),
  pub: z.record(z.string(), z.object({ s: z.string(), t: z.number() })).default({}),
  inc: z.record(z.string(), z.number()).default({}),
  updatedMs: z.number().optional(),
  expiresAt: z.number().int().positive(),
});

export function encodeState(state: FusionState): Uint8Array {
  return new Uint8Array(gzipSync(Buffer.from(JSON.stringify(state), 'utf8')));
}

export function decodeState(blob: Uint8Array): FusionState {
  const parsed = JSON.parse(gunzipSync(blob).toString('utf8')) as Partial<FusionState>;
  return { hazards: parsed.hazards ?? {}, seen: parsed.seen ?? {}, vacated: parsed.vacated ?? [] };
}

/** True when a raw Hazards-table item is a fusion state item (used by GET /v1/state). */
export function isFusionItem(raw: unknown): boolean {
  return typeof raw === 'object' && raw !== null && (raw as { sk?: unknown }).sk === FUSION_SORT_KEY;
}

export interface DecodedFusionItem {
  corridor: string;
  cw: string;
  state: FusionState;
  version: number;
  meta: FusionMeta;
  expiresAt: number;
}

/** Parse and decompress a fusion item; throws on a malformed item. */
export function decodeFusionItem(raw: unknown): DecodedFusionItem {
  const item = FusionItem.parse(raw);
  const [corridor, cw, ...rest] = item.pk.split('#');
  if (!corridor || !cw || rest.length > 0) throw new Error(`fusion item has an invalid pk: ${item.pk}`);
  return {
    corridor,
    cw,
    state: decodeState(item.blob),
    version: item.version,
    meta: { pub: item.pub, inc: item.inc },
    expiresAt: item.expiresAt,
  };
}

export async function loadFusion(table: string, corridor: string, cw: string): Promise<LoadedFusion> {
  const res = await ddb.send(
    new GetCommand({ TableName: table, Key: { pk: carriagewayKey(corridor, cw), sk: FUSION_SORT_KEY }, ConsistentRead: true }),
  );
  if (!res.Item) return { state: emptyFusionState(), version: 0, meta: { pub: {}, inc: {} }, exists: false };
  const d = decodeFusionItem(res.Item);
  return { state: d.state, version: d.version, meta: d.meta, exists: true };
}

/** Signature of a band snapshot: changes exactly when a hazard in it changed (core bumps updatedMs). */
export function bandSignature(msg: HazardBand): string {
  return msg.hazards.map((h) => `${h.hazardId}:${h.updatedMs}:${h.status}`).join('|');
}

export function emptyBand(corridor: string, cw: string, band: number, nowMs: number): HazardBand {
  return HazardBand.parse({ v: PROTOCOL_VERSION, type: 'hazband', corridor, cw, band, hazards: [], publishedMs: Math.round(nowMs) });
}

export interface ScheduledPublish {
  band: number;
  /** When to publish (epoch ms); later than now when the 1 s window is still closed. */
  atMs: number;
  /** Snapshot computed at mutation time (used as is when no wait is needed). */
  msg: HazardBand;
}

export interface PublishPlan {
  pub: Record<string, PubEntry>;
  scheduled: ScheduledPublish[];
}

/**
 * Decide which band snapshots to publish and when. `refreshAfterMs`: also republish non-empty bands
 * whose last publish is older than this (periodic safety net for a publish lost to a crash).
 */
export function planPublishes(
  bands: readonly HazardBand[],
  prevPub: Readonly<Record<string, PubEntry>>,
  nowMs: number,
  refreshAfterMs?: number,
): PublishPlan {
  const pub: Record<string, PubEntry> = {};
  const scheduled: ScheduledPublish[] = [];
  for (const msg of bands) {
    const key = String(msg.band);
    const sig = bandSignature(msg);
    const prev = prevPub[key];
    const stale = refreshAfterMs !== undefined && msg.hazards.length > 0 && prev !== undefined && nowMs - prev.t >= refreshAfterMs;
    if (prev && prev.s === sig && !stale) {
      pub[key] = prev;
      continue;
    }
    if (prev && prev.t > nowMs + PIGGYBACK_MARGIN_MS) {
      pub[key] = { s: sig, t: prev.t };
      continue;
    }
    const atMs = prev ? Math.max(nowMs, prev.t + RETAIN_SPACING_MS) : nowMs;
    pub[key] = { s: sig, t: atMs };
    scheduled.push({ band: msg.band, atMs, msg });
  }
  // Bands no longer listed (empty snapshot already published and past retention) are forgotten.
  return { pub, scheduled };
}

/** Hazards that just became an incident: CONFIRMED/GROWING with >= 2 vehicles, once per hazard. */
export function openedIncidents(
  state: FusionState,
  prevInc: Readonly<Record<string, number>>,
  nowMs: number,
): { inc: Record<string, number>; opened: HazardState[] } {
  const inc: Record<string, number> = {};
  const opened: HazardState[] = [];
  for (const h of Object.values(state.hazards)) {
    const prev = prevInc[h.hazardId];
    if (prev !== undefined) {
      inc[h.hazardId] = prev;
      continue;
    }
    if (h.status !== 'CONFIRMED' && h.status !== 'GROWING') continue;
    const s = toHazardState(h, nowMs);
    if (s.vehicles < 2) continue;
    inc[h.hazardId] = nowMs;
    opened.push(s);
  }
  return { inc, opened };
}

export interface MutationOptions {
  /** Republish unchanged non-empty bands older than this (tick safety net). */
  refreshAfterMs?: number;
  /** Clock (tests). */
  now?: () => number;
}

export interface MutationResult<T> {
  state: FusionState;
  version: number;
  written: boolean;
  attempts: number;
  scheduled: ScheduledPublish[];
  opened: HazardState[];
  /** Whatever the reducer returned besides the state (e.g. the report outcome). */
  extra: T;
}

export type FusionReducer<T> = (state: FusionState, nowMs: number) => { state: FusionState; extra: T };

function isConditionFailure(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'ConditionalCheckFailedException';
}

function boundedBlob(state: FusionState, key: string): { blob: Uint8Array; state: FusionState } {
  let blob = encodeState(state);
  if (blob.byteLength <= MAX_BLOB_BYTES) return { blob, state };
  // Dedupe ids are the only unbounded part; keep the newest 2000 (hazards are bounded by TTL).
  const seen = Object.fromEntries(Object.entries(state.seen).sort((a, b) => b[1] - a[1]).slice(0, 2000));
  const pruned = { ...state, seen };
  blob = encodeState(pruned);
  logger.warn('fusion state over size budget, pruned dedupe ids', { key, bytes: blob.byteLength });
  if (blob.byteLength > MAX_BLOB_BYTES) throw new Error(`fusion state for ${key} exceeds ${MAX_BLOB_BYTES} bytes`);
  return { blob, state: pruned };
}

/**
 * Load, tick, reduce and conditionally write the fusion state of one carriageway, retrying on
 * version conflicts (concurrent invocations). Skips the write when nothing changed.
 */
export async function mutateFusion<T>(
  table: string,
  corridor: string,
  cw: string,
  reducer: FusionReducer<T>,
  opts: MutationOptions = {},
): Promise<MutationResult<T>> {
  const clock = opts.now ?? Date.now;
  const key = carriagewayKey(corridor, cw);
  for (let attempt = 1; ; attempt++) {
    const loaded = await loadFusion(table, corridor, cw);
    const nowMs = clock();
    const ticked = tick(loaded.state, nowMs);
    const { state: reduced, extra } = reducer(ticked.state, nowMs);
    const bands = toHazardBands(reduced, corridor, cw, nowMs);
    const plan = planPublishes(bands, loaded.meta.pub, nowMs, opts.refreshAfterMs);
    const { inc, opened } = openedIncidents(reduced, loaded.meta.inc, nowMs);

    const stateChanged = JSON.stringify(reduced) !== JSON.stringify(loaded.state);
    const metaChanged = JSON.stringify(plan.pub) !== JSON.stringify(loaded.meta.pub) || JSON.stringify(inc) !== JSON.stringify(loaded.meta.inc);
    if (!stateChanged && !metaChanged) {
      return { state: reduced, version: loaded.version, written: false, attempts: attempt, scheduled: [], opened: [], extra };
    }

    const { blob, state } = boundedBlob(reduced, key);
    const version = loaded.version + 1;
    try {
      await ddb.send(
        new PutCommand({
          TableName: table,
          Item: {
            pk: key,
            sk: FUSION_SORT_KEY,
            version,
            blob,
            pub: plan.pub,
            inc,
            updatedMs: nowMs,
            expiresAt: expiresAt(nowMs, TTL_S.hazards),
          },
          ConditionExpression: loaded.exists ? '#v = :v' : 'attribute_not_exists(pk)',
          ...(loaded.exists ? { ExpressionAttributeNames: { '#v': 'version' }, ExpressionAttributeValues: { ':v': loaded.version } } : {}),
        }),
      );
      return { state, version, written: true, attempts: attempt, scheduled: plan.scheduled, opened, extra };
    } catch (err) {
      if (!isConditionFailure(err) || attempt >= MAX_ATTEMPTS) throw err;
      logger.info('fusion version conflict, retrying', { key, attempt });
      await sleep(5 + Math.random() * 20 * attempt);
    }
  }
}

/**
 * Publish scheduled band snapshots as retained messages with MQTT 5 expiry. A publish that had to
 * wait for the 1 s window reloads the state first, so it carries the latest snapshot.
 */
export async function publishBands(
  table: string,
  corridor: string,
  cw: string,
  scheduled: readonly ScheduledPublish[],
  clock: () => number = Date.now,
): Promise<number> {
  if (scheduled.length === 0) return 0;
  const results = await Promise.all(
    scheduled.map(async (p) => {
      let msg = p.msg;
      const waitMs = p.atMs - clock();
      if (waitMs > 0) {
        await sleep(waitMs);
        try {
          const fresh = await loadFusion(table, corridor, cw);
          const nowMs = clock();
          msg = toHazardBands(tick(fresh.state, nowMs).state, corridor, cw, nowMs).find((b) => b.band === p.band) ?? emptyBand(corridor, cw, p.band, nowMs);
        } catch (err) {
          logger.warn('reload before delayed publish failed; publishing the planned snapshot', {
            corridor,
            cw,
            band: p.band,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      const nowMs = clock();
      return publishRetained({ topic: topics.haz(corridor, cw, p.band), payload: msg, expiryS: hazardBandExpiryS(msg, nowMs) });
    }),
  );
  return results.filter(Boolean).length;
}
