/**
 * Builds the GET /v1/state snapshot from raw DynamoDB items: the same information the retained
 * MQTT topics carry (HazardBand per band, FlowState per carriageway, FogState per corridor), for
 * clients that subscribe with wildcards and therefore receive no retained messages (plan §5.1).
 *
 * Pure and deterministic: no I/O, `nowMs` is passed in. Invalid items are skipped and reported,
 * never allowed to break the whole snapshot. Expired and CLEARED entries are dropped silently,
 * because DynamoDB TTL deletes lazily.
 */
import { PROTOCOL_VERSION } from '@kk/core/protocol';
import type { FlowState, FogState, HazardBand, HazardState, StateSnapshot } from '@kk/core/protocol';
import { toHazardState } from '@kk/core/fusion';
import { decodeFusionItem, isFusionItem } from './fusion-store.js';
import { FlowItem, FogBandItem, FogStationsItem, HazardItem } from './items.js';
import { FOG_STATIONS_SORT_KEY } from './keys.js';

/** HazardBand.hazards holds at most 20 entries in the core contract (locked by a unit test). */
export const MAX_HAZARDS_PER_BAND = 20;

export interface StateItems {
  hazards: readonly unknown[];
  flow: readonly unknown[];
  fog: readonly unknown[];
}

export interface SkippedItem {
  table: 'hazards' | 'flow' | 'fog';
  reason: string;
  key?: string;
}

export interface SnapshotResult {
  snapshot: StateSnapshot;
  skipped: SkippedItem[];
}

export function buildSnapshot(items: StateItems, nowMs: number): SnapshotResult {
  const nowS = Math.floor(nowMs / 1000);
  const skipped: SkippedItem[] = [];
  const snapshot: StateSnapshot = {
    tMs: nowMs,
    hazardBands: buildHazardBands(items.hazards, nowMs, nowS, skipped),
    flows: buildFlows(items.flow, nowS, skipped),
    fog: buildFog(items.fog, nowS, skipped),
  };
  return { snapshot, skipped };
}

function buildHazardBands(raw: readonly unknown[], nowMs: number, nowS: number, skipped: SkippedItem[]): HazardBand[] {
  const groups = new Map<string, HazardState[]>();
  for (const r of raw) {
    if (isFusionItem(r)) {
      // The fusion Lambda's state item: the same source the retained haz topics are built from.
      let decoded;
      try {
        decoded = decodeFusionItem(r);
      } catch {
        skipped.push({ table: 'hazards', reason: 'invalid fusion item', key: keyOf(r) });
        continue;
      }
      if (decoded.expiresAt <= nowS) continue;
      for (const h of Object.values(decoded.state.hazards)) {
        const state = toHazardState(h, nowMs);
        if (state.expiresMs <= nowMs || state.status === 'CLEARED') continue;
        pushTo(groups, `${state.corridor}|${state.cw}|${state.band}`, state);
      }
      continue;
    }
    const parsed = HazardItem.safeParse(r);
    if (!parsed.success) {
      skipped.push({ table: 'hazards', reason: 'invalid item', key: keyOf(r) });
      continue;
    }
    const { state, expiresAt } = parsed.data;
    if (expiresAt <= nowS || state.expiresMs <= nowMs || state.status === 'CLEARED') continue;
    pushTo(groups, `${state.corridor}|${state.cw}|${state.band}`, state);
  }

  const bands: HazardBand[] = [];
  for (const list of groups.values()) {
    // Keep the most recently updated hazards if a band ever exceeds the contract limit.
    list.sort((a, b) => b.updatedMs - a.updatedMs);
    for (const dropped of list.slice(MAX_HAZARDS_PER_BAND)) {
      skipped.push({ table: 'hazards', reason: 'band over capacity', key: dropped.hazardId });
    }
    const kept = list.slice(0, MAX_HAZARDS_PER_BAND);
    kept.sort((a, b) => a.tailChainageM - b.tailChainageM || a.hazardId.localeCompare(b.hazardId));
    const first = kept[0];
    if (!first) continue;
    bands.push({
      v: PROTOCOL_VERSION,
      type: 'hazband',
      corridor: first.corridor,
      cw: first.cw,
      band: first.band,
      hazards: kept,
      publishedMs: Math.max(...kept.map((h) => h.updatedMs)),
    });
  }
  return bands.sort((a, b) => compareKeys([a.corridor, a.cw, a.band], [b.corridor, b.cw, b.band]));
}

function buildFlows(raw: readonly unknown[], nowS: number, skipped: SkippedItem[]): FlowState[] {
  const groups = new Map<string, FlowItem[]>();
  for (const r of raw) {
    const parsed = FlowItem.safeParse(r);
    if (!parsed.success) {
      skipped.push({ table: 'flow', reason: 'invalid item', key: keyOf(r) });
      continue;
    }
    if (parsed.data.expiresAt <= nowS) continue;
    pushTo(groups, parsed.data.pk, parsed.data);
  }

  const flows: FlowState[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => a.band - b.band);
    const first = list[0];
    if (!first) continue;
    flows.push({
      v: PROTOCOL_VERSION,
      type: 'flow',
      corridor: first.corridor,
      cw: first.cw,
      windowS: Math.max(...list.map((i) => i.windowS)),
      tMs: Math.max(...list.map((i) => i.tMs)),
      bands: list.map((i) => ({ band: i.band, meanSpeedMps: i.meanSpeedMps, n: i.n, condition: i.condition })),
      shockwaves: list.flatMap((i) =>
        i.shockwaveSpeedMps === undefined ? [] : [{ band: i.band, speedMps: i.shockwaveSpeedMps }],
      ),
    });
  }
  return flows.sort((a, b) => compareKeys([a.corridor, a.cw], [b.corridor, b.cw]));
}

function buildFog(raw: readonly unknown[], nowS: number, skipped: SkippedItem[]): FogState[] {
  const groups = new Map<string, { bands: FogBandItem[]; stations?: FogStationsItem }>();
  const groupFor = (corridor: string) => {
    let g = groups.get(corridor);
    if (!g) {
      g = { bands: [] };
      groups.set(corridor, g);
    }
    return g;
  };

  for (const r of raw) {
    const isStations = isRecord(r) && r.sk === FOG_STATIONS_SORT_KEY;
    if (isStations) {
      const parsed = FogStationsItem.safeParse(r);
      if (!parsed.success) {
        skipped.push({ table: 'fog', reason: 'invalid stations item', key: keyOf(r) });
        continue;
      }
      if (parsed.data.expiresAt <= nowS) continue;
      groupFor(parsed.data.corridor).stations = parsed.data;
    } else {
      const parsed = FogBandItem.safeParse(r);
      if (!parsed.success) {
        skipped.push({ table: 'fog', reason: 'invalid item', key: keyOf(r) });
        continue;
      }
      if (parsed.data.expiresAt <= nowS) continue;
      groupFor(parsed.data.corridor).bands.push(parsed.data);
    }
  }

  const fog: FogState[] = [];
  for (const [corridor, g] of groups) {
    if (g.bands.length === 0 && !g.stations) continue;
    g.bands.sort((a, b) => compareKeys([a.cw, a.band], [b.cw, b.band]));
    const times = g.bands.map((i) => i.tMs);
    if (g.stations) times.push(g.stations.tMs);
    fog.push({
      v: PROTOCOL_VERSION,
      type: 'fog',
      corridor,
      tMs: Math.max(...times),
      bands: g.bands.map((i) => ({
        cw: i.cw,
        band: i.band,
        visibilityM: i.visibilityM,
        uncertaintyM: i.uncertaintyM,
        category: i.category,
        confidence: i.confidence,
        sources: i.sources,
      })),
      stations: g.stations?.stations ?? [],
    });
  }
  return fog.sort((a, b) => compareKeys([a.corridor], [b.corridor]));
}

function pushTo<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** Table key of a raw item, for logs (keys hold corridor/cw/band/ids only, never personal data). */
function keyOf(r: unknown): string | undefined {
  if (!isRecord(r)) return undefined;
  return `${String(r.pk)}|${String(r.sk)}`.slice(0, 160);
}

function compareKeys(a: ReadonlyArray<string | number>, b: ReadonlyArray<string | number>): number {
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x).localeCompare(String(y));
  }
  return 0;
}
