/**
 * Parsers for the external weather feeds used by fog estimation (plan §6.6):
 * - aviationweather.gov data API METAR JSON (`/api/data/metar?ids=...&format=json`): `visib` is in
 *   statute miles (number, or strings such as "10+" / "6+"); `temp`/`dewp` in °C; `wspd` in knots;
 *   `obsTime` in epoch seconds; `rawOb` holds the raw report whose visibility group is in metres
 *   (e.g. "0700", "9999") and is preferred when present.
 * - Open-Meteo forecast JSON (hourly visibility, temperature, dew point, wind).
 * Pure: no network, no clock.
 */
import { z } from 'zod';
import { FogStation } from '../protocol/messages.js';

export const METRES_PER_STATUTE_MILE = 1609.344;
export const MPS_PER_KNOT = 1852 / 3600;
export const MPS_PER_KMH = 1 / 3.6;
export const MPS_PER_MPH = METRES_PER_STATUTE_MILE / 3600;

export function statuteMilesToM(sm: number): number {
  return sm * METRES_PER_STATUTE_MILE;
}

export function knotsToMps(kt: number): number {
  return kt * MPS_PER_KNOT;
}

/**
 * METAR `visib` field to metres: numbers are statute miles; strings may carry a "+" suffix
 * ("10+" = 10 SM or more, taken as 10 SM) or be a fraction ("1/2", "1 1/2"). Null when unparseable.
 */
export function metarVisibToM(visib: unknown): number | null {
  if (typeof visib === 'number') return Number.isFinite(visib) && visib >= 0 ? statuteMilesToM(visib) : null;
  if (typeof visib !== 'string') return null;
  const s = visib.trim().replace(/\+$/, '').replace(/^[PM]/, '').replace(/SM$/i, '').trim();
  const mixed = /^(\d+)\s+(\d+)\/(\d+)$/.exec(s);
  if (mixed) {
    const den = Number(mixed[3]);
    return den > 0 ? statuteMilesToM(Number(mixed[1]) + Number(mixed[2]) / den) : null;
  }
  const frac = /^(\d+)\/(\d+)$/.exec(s);
  if (frac) {
    const den = Number(frac[2]);
    return den > 0 ? statuteMilesToM(Number(frac[1]) / den) : null;
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return statuteMilesToM(Number(s));
}

/**
 * Prevailing visibility in metres from a raw METAR: the first 4-digit group after the wind group
 * (9999 = 10 km or more, taken as 10 000 m), CAVOK = 10 000 m. Null if absent (e.g. US-style SM).
 */
export function rawMetarVisibilityM(rawOb: string): number | null {
  const tokens = rawOb.trim().split(/\s+/);
  const windIdx = tokens.findIndex((t) => /^(\d{3}|VRB)\d{2,3}(G\d{2,3})?(KT|MPS)$/.test(t));
  if (windIdx < 0) return null;
  let i = windIdx + 1;
  if (tokens[i] && /^\d{3}V\d{3}$/.test(tokens[i] as string)) i++;
  const t = tokens[i];
  if (t === undefined) return null;
  if (t === 'CAVOK') return 10000;
  const m = /^(\d{4})(NDV)?$/.exec(t);
  if (!m) return null;
  return Number(m[1]);
}

/** Loose shape of one aviationweather.gov METAR JSON record (unknown fields are ignored). */
export const MetarRecord = z.looseObject({
  icaoId: z.string(),
  lat: z.number(),
  lon: z.number(),
  obsTime: z.number(),
  visib: z.union([z.number(), z.string()]).nullish(),
  temp: z.number().nullish(),
  dewp: z.number().nullish(),
  wspd: z.number().nullish(),
  wxString: z.string().nullish(),
  rawOb: z.string().nullish(),
});
export type MetarRecord = z.infer<typeof MetarRecord>;

export interface MetarParseResult {
  readonly stations: FogStation[];
  /** ICAO id (or index) and reason for each record that could not be used. */
  readonly rejected: Array<{ readonly id: string; readonly reason: string }>;
}

/**
 * aviationweather.gov METAR JSON (array) to validated FogStation entries. When a station appears
 * more than once the latest observation wins. Records without visibility, temperature or dew point
 * are rejected (listed, never thrown); missing wind is taken as calm only if the raw report says
 * 00000KT, else rejected.
 */
export function parseMetarJson(json: unknown): MetarParseResult {
  const raw: unknown = typeof json === 'string' ? JSON.parse(json) : json;
  const rejected: Array<{ id: string; reason: string }> = [];
  if (!Array.isArray(raw)) return { stations: [], rejected: [{ id: '*', reason: 'not an array' }] };
  const latest = new Map<string, FogStation>();
  raw.forEach((item, idx) => {
    const rec = MetarRecord.safeParse(item);
    if (!rec.success) {
      rejected.push({ id: `#${idx}`, reason: 'malformed record' });
      return;
    }
    const r = rec.data;
    const fromRaw = r.rawOb ? rawMetarVisibilityM(r.rawOb) : null;
    const visibilityM = fromRaw ?? metarVisibToM(r.visib);
    if (visibilityM === null) return void rejected.push({ id: r.icaoId, reason: 'no visibility' });
    if (r.temp == null || r.dewp == null) return void rejected.push({ id: r.icaoId, reason: 'no temperature/dew point' });
    let windMps: number;
    if (r.wspd != null) windMps = knotsToMps(r.wspd);
    else if (r.rawOb && /\s00000KT\s/.test(` ${r.rawOb} `)) windMps = 0;
    else return void rejected.push({ id: r.icaoId, reason: 'no wind' });
    const st = FogStation.safeParse({
      icao: r.icaoId,
      lat: r.lat,
      lon: r.lon,
      visibilityM,
      tempC: r.temp,
      dewpointC: r.dewp,
      windMps,
      obsMs: Math.round(r.obsTime * 1000),
    });
    if (!st.success) return void rejected.push({ id: r.icaoId, reason: 'out of range' });
    const prev = latest.get(st.data.icao);
    if (!prev || st.data.obsMs > prev.obsMs) latest.set(st.data.icao, st.data);
  });
  const stations = [...latest.values()].sort((a, b) => a.icao.localeCompare(b.icao));
  return { stations, rejected };
}

/** Weather-model sample at one grid point (Open-Meteo). Temperature, dew point and wind are optional. */
export interface ModelPoint {
  readonly lat: number;
  readonly lon: number;
  readonly visibilityM: number;
  readonly tempC?: number;
  readonly dewpointC?: number;
  readonly windMps?: number;
  readonly tMs: number;
}

const OpenMeteoForecast = z.looseObject({
  latitude: z.number(),
  longitude: z.number(),
  utc_offset_seconds: z.number().default(0),
  hourly_units: z.record(z.string(), z.string()).optional(),
  hourly: z.looseObject({
    time: z.array(z.union([z.string(), z.number()])),
    visibility: z.array(z.number().nullable()),
    temperature_2m: z.array(z.number().nullable()).optional(),
    dew_point_2m: z.array(z.number().nullable()).optional(),
    wind_speed_10m: z.array(z.number().nullable()).optional(),
  }),
});

function windToMps(value: number, unit: string | undefined): number {
  switch (unit) {
    case 'm/s':
      return value;
    case 'kn':
      return knotsToMps(value);
    case 'mph':
      return value * MPS_PER_MPH;
    default:
      // Open-Meteo default wind unit is km/h.
      return value * MPS_PER_KMH;
  }
}

/** Open-Meteo time entry ("2026-12-17T20:00" local to utc_offset_seconds, or unix seconds) to epoch ms. */
export function openMeteoTimeToMs(time: string | number, utcOffsetS: number): number | null {
  if (typeof time === 'number') return Number.isFinite(time) ? time * 1000 : null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(time);
  if (!m) return null;
  const local = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return local - utcOffsetS * 1000;
}

/**
 * The hourly Open-Meteo sample closest to nowMs (visibility in m; wind converted to m/s using
 * hourly_units). Null when the document has no usable hour.
 */
export function parseOpenMeteoHourly(json: unknown, nowMs: number): ModelPoint | null {
  const raw: unknown = typeof json === 'string' ? JSON.parse(json) : json;
  const doc = OpenMeteoForecast.safeParse(raw);
  if (!doc.success) return null;
  const { hourly } = doc.data;
  let best = -1;
  let bestDt = Infinity;
  let bestMs = 0;
  hourly.time.forEach((t, i) => {
    const ms = openMeteoTimeToMs(t, doc.data.utc_offset_seconds);
    const vis = hourly.visibility[i];
    if (ms === null || vis == null || !Number.isFinite(vis)) return;
    const dt = Math.abs(ms - nowMs);
    if (dt < bestDt) {
      best = i;
      bestDt = dt;
      bestMs = ms;
    }
  });
  if (best < 0) return null;
  const temp = hourly.temperature_2m?.[best];
  const dew = hourly.dew_point_2m?.[best];
  const wind = hourly.wind_speed_10m?.[best];
  return {
    lat: doc.data.latitude,
    lon: doc.data.longitude,
    visibilityM: hourly.visibility[best] as number,
    ...(temp != null ? { tempC: temp } : {}),
    ...(dew != null ? { dewpointC: dew } : {}),
    ...(wind != null ? { windMps: windToMps(wind, doc.data.hourly_units?.['wind_speed_10m']) } : {}),
    tMs: bestMs,
  };
}
