/**
 * Per band visibility estimate (plan §6.6). Three signals, because a weather model alone misses real
 * fog:
 *  1. METAR station visibility, inverse-distance weighted (1/d²) to each band centre;
 *  2. weather-model visibility (Open-Meteo), down-weighted when the dew-point test says fog is likely
 *     (T - Td <= fogSpreadMaxC and wind < fogWindMaxMps), which also adds a weak "fog likely" hint;
 *  3. crowd "dense fog here" taps on the band.
 * Each source is (visibility V, relative uncertainty u). They are fused by inverse variance in log
 * space with sigma = ln(1 + u): ln V = sum(ln V_i / s_i²) / sum(1 / s_i²), s = 1 / sqrt(sum(1 / s_i²)).
 * Reported uncertaintyM = V (e^s - 1) and confidence = e^-s.
 */
import { FogState } from '../protocol/messages.js';
import type { FogCategory, FogSource, FogStation } from '../protocol/messages.js';
import type { Corridor } from '../protocol/corridor.js';
import { BAND_LENGTH_M } from '../protocol/topics.js';
import { lastBand } from '../geo/corridor.js';
import { pointAtChainage } from '../geo/polyline.js';
import { haversineM } from '../geo/sphere.js';
import { fogParams } from './params.js';
import type { FogParams } from './params.js';
import type { ModelPoint } from './sources.js';

export interface VisibilityPoint {
  readonly lat: number;
  readonly lon: number;
  readonly visibilityM: number;
}

export interface IdwResult {
  readonly visibilityM: number;
  /** Weighted mean distance to the contributing points, metres. */
  readonly meanDistanceM: number;
  readonly count: number;
}

export interface SourceEstimate {
  readonly source: FogSource;
  readonly visibilityM: number;
  /** Relative (1-sigma) uncertainty, e.g. 0.2 = 20 %. */
  readonly relUncertainty: number;
}

export interface FusedVisibility {
  readonly visibilityM: number;
  readonly uncertaintyM: number;
  readonly confidence: number;
  readonly sources: FogSource[];
}

/** Driver taps of "dense fog here" on one band within the caller's window. */
export interface CrowdFogSignal {
  readonly cw: string;
  readonly band: number;
  readonly fogTaps: number;
}

export interface FogInputs {
  readonly corridor: Corridor;
  readonly stations: readonly FogStation[];
  readonly model?: readonly ModelPoint[];
  readonly crowd?: readonly CrowdFogSignal[];
  readonly nowMs: number;
}

/** IMD category: CLEAR >= 1000 m > SHALLOW >= 500 > MODERATE >= 200 > DENSE >= 50 > VERY_DENSE. */
export function fogCategory(visibilityM: number, params: FogParams = fogParams()): FogCategory {
  if (visibilityM < params.veryDenseMaxM) return 'VERY_DENSE';
  if (visibilityM < params.denseMaxM) return 'DENSE';
  if (visibilityM < params.moderateMaxM) return 'MODERATE';
  if (visibilityM < params.shallowMaxM) return 'SHALLOW';
  return 'CLEAR';
}

/** Dew-point spread test: fog likely when T - Td <= fogSpreadMaxC and wind < fogWindMaxMps. */
export function fogLikely(tempC: number, dewpointC: number, windMps: number, params: FogParams = fogParams()): boolean {
  return tempC - dewpointC <= params.fogSpreadMaxC && windMps < params.fogWindMaxMps;
}

/**
 * Inverse-distance (1/d²) weighted visibility at (lat, lon) from points within idwMaxDistanceM;
 * distances are floored at idwMinDistanceM; log-space blend when idwLogSpace. Null if none in range.
 */
export function idwVisibility(
  points: readonly VisibilityPoint[],
  lat: number,
  lon: number,
  params: FogParams = fogParams(),
): IdwResult | null {
  let sw = 0;
  let sv = 0;
  let sd = 0;
  let count = 0;
  for (const p of points) {
    const d = haversineM(lat, lon, p.lat, p.lon);
    if (d > params.idwMaxDistanceM) continue;
    const df = Math.max(d, params.idwMinDistanceM);
    const w = 1 / (df * df);
    const v = Math.min(Math.max(p.visibilityM, 1), params.maxVisibilityM);
    sw += w;
    sv += w * (params.idwLogSpace ? Math.log(v) : v);
    sd += w * d;
    count++;
  }
  if (count === 0) return null;
  const mean = sv / sw;
  return { visibilityM: params.idwLogSpace ? Math.exp(mean) : mean, meanDistanceM: sd / sw, count };
}

/** Inverse-variance fusion of source estimates in log space. Null when there is no source. */
export function fuseVisibility(estimates: readonly SourceEstimate[], params: FogParams = fogParams()): FusedVisibility | null {
  let sInv = 0;
  let sLog = 0;
  const sources = new Set<FogSource>();
  for (const e of estimates) {
    if (!(e.visibilityM > 0) || !(e.relUncertainty >= 0)) continue;
    const sigma = Math.max(Math.log1p(e.relUncertainty), 1e-6);
    const w = 1 / (sigma * sigma);
    sInv += w;
    sLog += w * Math.log(Math.min(e.visibilityM, params.maxVisibilityM));
    sources.add(e.source);
  }
  if (sInv === 0) return null;
  const visibilityM = Math.exp(sLog / sInv);
  const sigma = 1 / Math.sqrt(sInv);
  const order: FogSource[] = ['METAR', 'MODEL', 'CROWD', 'OPS'];
  return {
    visibilityM,
    uncertaintyM: Math.min(100_000, visibilityM * Math.expm1(sigma)),
    confidence: Math.exp(-sigma),
    sources: order.filter((s) => sources.has(s)),
  };
}

interface MetPoint {
  readonly lat: number;
  readonly lon: number;
  readonly tempC: number;
  readonly dewpointC: number;
  readonly windMps: number;
}

function nearestMet(points: readonly MetPoint[], lat: number, lon: number): MetPoint | null {
  let best: MetPoint | null = null;
  let bestD = Infinity;
  for (const p of points) {
    const d = haversineM(lat, lon, p.lat, p.lon);
    if (d < bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

/** Source estimates for one location (exported for the "why" panel and tests). */
export function sourceEstimatesAt(
  lat: number,
  lon: number,
  stations: readonly FogStation[],
  model: readonly ModelPoint[],
  fogTaps: number,
  params: FogParams = fogParams(),
): SourceEstimate[] {
  const out: SourceEstimate[] = [];
  const metar = idwVisibility(stations, lat, lon, params);
  if (metar) {
    out.push({
      source: 'METAR',
      visibilityM: metar.visibilityM,
      relUncertainty: params.metarRelUncertainty + (params.metarRelUncertaintyPerKm * metar.meanDistanceM) / 1000,
    });
  }
  const met: MetPoint[] = [
    ...model.flatMap((m) =>
      m.tempC !== undefined && m.dewpointC !== undefined && m.windMps !== undefined
        ? [{ lat: m.lat, lon: m.lon, tempC: m.tempC, dewpointC: m.dewpointC, windMps: m.windMps }]
        : [],
    ),
    ...stations,
  ];
  const nearest = nearestMet(met, lat, lon);
  const likely = nearest !== null && fogLikely(nearest.tempC, nearest.dewpointC, nearest.windMps, params);
  const modelVis = idwVisibility(model, lat, lon, params);
  if (modelVis) {
    const doubtful = likely && modelVis.visibilityM >= params.shallowMaxM;
    out.push({
      source: 'MODEL',
      visibilityM: modelVis.visibilityM,
      relUncertainty: doubtful ? params.fogLikelyModelRelUncertainty : params.modelRelUncertainty,
    });
  }
  if (likely) {
    out.push({ source: 'MODEL', visibilityM: params.fogLikelyVisibilityM, relUncertainty: params.fogLikelyRelUncertainty });
  }
  if (fogTaps > 0) {
    out.push({ source: 'CROWD', visibilityM: params.crowdTapVisibilityM, relUncertainty: params.crowdTapRelUncertainty / Math.sqrt(fogTaps) });
  }
  return out;
}

/** Centre chainage of a band, clipped to the carriageway length. */
export function bandCentreM(band: number, lengthM: number): number {
  const from = band * BAND_LENGTH_M;
  const to = Math.min((band + 1) * BAND_LENGTH_M, lengthM);
  return Math.max(0, (from + Math.max(from, to)) / 2);
}

/**
 * FogState for a corridor: one entry per carriageway band that has at least one source, plus the
 * fresh stations used (within idwMaxDistanceM of any band centre, at most 30). Stations older than
 * maxStationAgeS are dropped. Validated against the schema.
 */
export function estimateFog(inputs: FogInputs, params: FogParams = fogParams()): FogState {
  const { corridor, nowMs } = inputs;
  const fresh = inputs.stations.filter((s) => nowMs - s.obsMs <= params.maxStationAgeS * 1000 && s.obsMs <= nowMs + 600_000);
  const model = inputs.model ?? [];
  const taps = new Map<string, number>();
  for (const c of inputs.crowd ?? []) taps.set(`${c.cw}|${c.band}`, (taps.get(`${c.cw}|${c.band}`) ?? 0) + Math.max(0, c.fogTaps));
  const used = new Set<string>();
  const bands: FogState['bands'] = [];
  for (const cw of corridor.carriageways) {
    for (let band = 0; band <= lastBand(cw); band++) {
      const centre = bandCentreM(band, cw.lengthM);
      const p = pointAtChainage(cw, centre);
      for (const s of fresh) if (haversineM(p.lat, p.lon, s.lat, s.lon) <= params.idwMaxDistanceM) used.add(s.icao);
      const fused = fuseVisibility(sourceEstimatesAt(p.lat, p.lon, fresh, model, taps.get(`${cw.id}|${band}`) ?? 0, params), params);
      if (!fused) continue;
      bands.push({
        cw: cw.id,
        band,
        visibilityM: fused.visibilityM,
        uncertaintyM: fused.uncertaintyM,
        category: fogCategory(fused.visibilityM, params),
        confidence: fused.confidence,
        sources: fused.sources,
      });
    }
  }
  const stations = fresh.filter((s) => used.has(s.icao)).sort((a, b) => a.icao.localeCompare(b.icao)).slice(0, 30);
  return FogState.parse({ v: 1, type: 'fog', corridor: corridor.id, tMs: Math.round(nowMs), bands, stations });
}
