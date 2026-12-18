/**
 * Fog ingest Lambda (plan §6.6), run by EventBridge Scheduler every 10 minutes:
 *  1. METAR from aviationweather.gov (one batched request; stations verified live on 18 Dec 2026:
 *     VIDP, VIDD, VIAG for the Yamuna Expressway, VEPT Patna and VEGY Gaya for Patna–Gaya);
 *  2. Open-Meteo hourly visibility, temperature, dew point and wind at a few points per corridor;
 *  3. core estimateFog -> FogState RETAINED on kk/v1/fog/{corridor} (expiry 1 h) and Fog table rows.
 * Network failures never throw: METAR falls back to the stations saved by the previous run (the
 * estimator drops observations that are too old), the model falls back to the last good copy in
 * this execution environment, and with no source at all the previous retained state is kept.
 */
import { BatchWriteCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { estimateFog, parseMetarJson, parseOpenMeteoHourly } from '@kk/core/fog';
import type { ModelPoint } from '@kk/core/fog';
import { pointAtChainage } from '@kk/core/geo';
import { FogStation, topics } from '@kk/core/protocol';
import type { Corridor, FogState } from '@kk/core/protocol';
import { z } from 'zod';
import { ddb } from '../lib/aws.js';
import { CORRIDOR_GEOMETRY } from '../lib/corridors.js';
import { requireEnv } from '../lib/env.js';
import { publishRetained, sleep } from '../lib/iot.js';
import { FOG_STATIONS_SORT_KEY, TTL_S, expiresAt, fogBandSortKey } from '../lib/keys.js';
import { logger } from '../lib/log.js';

export const METAR_STATIONS = ['VIDP', 'VIDD', 'VIAG', 'VEPT', 'VEGY'] as const;
export const METAR_URL = `https://aviationweather.gov/api/data/metar?ids=${METAR_STATIONS.join(',')}&format=json`;
/** Generic client name, no personal data (aviationweather.gov asks for a custom user agent). */
const USER_AGENT = 'KohraKavach-demo/1.0';
const FETCH_TIMEOUT_MS = 8000;
/** Retained fog state disappears after this if ingest stops (it runs every 10 min). */
export const FOG_EXPIRY_S = 3600;

/** Last good model points per corridor, kept across invocations of this execution environment. */
const lastModel = new Map<string, ModelPoint[]>();

export function resetFogCache(): void {
  lastModel.clear();
}

async function fetchJson(url: string): Promise<unknown> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as unknown;
    } catch (err) {
      logger.warn('fetch failed', { host: new URL(url).host, attempt, error: err instanceof Error ? err.message : String(err) });
      if (attempt < 2) await sleep(500);
    }
  }
  return null;
}

/** Points along the first carriageway where the weather model is sampled. */
export function modelPointsFor(c: Corridor): Array<{ lat: number; lon: number }> {
  const cw = c.carriageways[0];
  if (!cw) return [];
  const fractions = cw.lengthM < 20_000 ? [0.5] : [0, 0.25, 0.5, 0.75, 1];
  return fractions.map((f) => {
    const p = pointAtChainage(cw, f * cw.lengthM);
    return { lat: Math.round(p.lat * 1e4) / 1e4, lon: Math.round(p.lon * 1e4) / 1e4 };
  });
}

export function openMeteoUrl(points: ReadonlyArray<{ lat: number; lon: number }>): string {
  const q = new URLSearchParams({
    latitude: points.map((p) => p.lat).join(','),
    longitude: points.map((p) => p.lon).join(','),
    hourly: 'visibility,temperature_2m,dew_point_2m,wind_speed_10m',
    forecast_days: '1',
    timezone: 'GMT',
  });
  return `https://api.open-meteo.com/v1/forecast?${q.toString()}`;
}

async function fetchModel(c: Corridor, nowMs: number): Promise<ModelPoint[]> {
  const points = modelPointsFor(c);
  const json = await fetchJson(openMeteoUrl(points));
  const docs = json === null ? [] : Array.isArray(json) ? json : [json];
  const model = docs.flatMap((d) => {
    const p = parseOpenMeteoHourly(d, nowMs);
    return p ? [p] : [];
  });
  if (model.length > 0) {
    lastModel.set(c.id, model);
    return model;
  }
  return lastModel.get(c.id) ?? [];
}

const SavedStations = z.object({ stations: z.array(FogStation) });

async function savedStations(table: string, corridor: string): Promise<FogStation[]> {
  try {
    const res = await ddb.send(new GetCommand({ TableName: table, Key: { pk: corridor, sk: FOG_STATIONS_SORT_KEY } }));
    const parsed = SavedStations.safeParse(res.Item);
    return parsed.success ? parsed.data.stations : [];
  } catch (err) {
    logger.warn('saved stations unavailable', { corridor, error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}

async function writeFogTable(table: string, fog: FogState, nowMs: number): Promise<void> {
  const ttl = expiresAt(nowMs, TTL_S.fog);
  const items: Array<Record<string, unknown>> = fog.bands.map((b) => ({
    pk: fog.corridor,
    sk: fogBandSortKey(b.cw, b.band),
    corridor: fog.corridor,
    tMs: fog.tMs,
    ...b,
    expiresAt: ttl,
  }));
  if (fog.stations.length > 0) {
    items.push({ pk: fog.corridor, sk: FOG_STATIONS_SORT_KEY, corridor: fog.corridor, stations: fog.stations, tMs: fog.tMs, expiresAt: ttl });
  }
  for (let i = 0; i < items.length; i += 25) {
    const chunk = items.slice(i, i + 25).map((Item) => ({ PutRequest: { Item } }));
    const res = await ddb.send(new BatchWriteCommand({ RequestItems: { [table]: chunk } }));
    const left = res.UnprocessedItems?.[table];
    if (left && left.length > 0) {
      await sleep(200);
      await ddb.send(new BatchWriteCommand({ RequestItems: { [table]: left } }));
    }
  }
}

export interface FogCorridorResult {
  corridor: string;
  bands: number;
  stations: number;
  modelPoints: number;
  published: boolean;
  metarFallback: boolean;
}

export async function handler(): Promise<{ corridors: FogCorridorResult[] }> {
  const table = requireEnv('FOG_TABLE');
  const nowMs = Date.now();
  const metarJson = await fetchJson(METAR_URL);
  const metar = metarJson === null ? null : parseMetarJson(metarJson);
  if (metar && metar.rejected.length > 0) logger.info('METAR records rejected', { rejected: metar.rejected });

  const corridors = await Promise.all(
    CORRIDOR_GEOMETRY.map(async (c): Promise<FogCorridorResult> => {
      const fallback = !metar || metar.stations.length === 0;
      try {
        const stations = fallback ? await savedStations(table, c.id) : metar.stations;
        const model = await fetchModel(c, nowMs);
        const fog = estimateFog({ corridor: c, stations, model, nowMs });
        if (fog.bands.length === 0) {
          logger.warn('no fog source available; keeping the previous state', { corridor: c.id });
          return { corridor: c.id, bands: 0, stations: 0, modelPoints: model.length, published: false, metarFallback: fallback };
        }
        const [published] = await Promise.all([
          publishRetained({ topic: topics.fog(c.id), payload: fog, expiryS: FOG_EXPIRY_S }),
          writeFogTable(table, fog, nowMs),
        ]);
        return { corridor: c.id, bands: fog.bands.length, stations: fog.stations.length, modelPoints: model.length, published, metarFallback: fallback };
      } catch (err) {
        logger.error('fog estimate failed', { corridor: c.id, error: err instanceof Error ? err.message : String(err) });
        return { corridor: c.id, bands: 0, stations: 0, modelPoints: 0, published: false, metarFallback: fallback };
      }
    }),
  );
  logger.info('fog ingest done', { corridors });
  return { corridors };
}
