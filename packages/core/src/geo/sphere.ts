/**
 * Spherical geometry on a mean-radius Earth, plus a local tangent plane for short distances.
 * Angles in degrees at the API, metres for distances. Pure functions.
 */
import { GEO_PARAMS } from './params.js';

const DEG = Math.PI / 180;
const DEFAULT_R = GEO_PARAMS.earthRadiusM.value;

export interface LatLon {
  readonly lat: number;
  readonly lon: number;
}

/** Great-circle distance in metres (haversine formula). */
export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number, radiusM = DEFAULT_R): number {
  const p1 = lat1 * DEG;
  const p2 = lat2 * DEG;
  const dp = p2 - p1;
  const dl = (lon2 - lon1) * DEG;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * radiusM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing (forward azimuth) from point 1 to point 2, degrees clockwise from north in [0, 360). */
export function initialBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p1 = lat1 * DEG;
  const p2 = lat2 * DEG;
  const dl = (lon2 - lon1) * DEG;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return normalizeDeg(Math.atan2(y, x) / DEG);
}

/** Point reached by travelling distM along a great circle from (lat, lon) with the given initial bearing. */
export function destinationPoint(lat: number, lon: number, bearingDeg: number, distM: number, radiusM = DEFAULT_R): LatLon {
  const d = distM / radiusM;
  const th = bearingDeg * DEG;
  const p1 = lat * DEG;
  const l1 = lon * DEG;
  const sinP2 = Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(th);
  const p2 = Math.asin(Math.max(-1, Math.min(1, sinP2)));
  const l2 = l1 + Math.atan2(Math.sin(th) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * sinP2);
  return { lat: p2 / DEG, lon: normalizeLon(l2 / DEG) };
}

/** Normalise an angle to [0, 360). */
export function normalizeDeg(a: number): number {
  const r = a % 360;
  const n = r < 0 ? r + 360 : r;
  return n >= 360 ? 0 : n;
}

/** Normalise a longitude to [-180, 180). */
export function normalizeLon(lon: number): number {
  return normalizeDeg(lon + 180) - 180;
}

/** Smallest absolute difference between two bearings, in [0, 180]. */
export function angleDiffDeg(a: number, b: number): number {
  const d = Math.abs(normalizeDeg(a) - normalizeDeg(b));
  return d > 180 ? 360 - d : d;
}

/**
 * Local tangent plane around an origin: x east, y north, metres. Uses the mid-latitude
 * equirectangular form x = R·Δλ·cos((φ + φ0)/2), y = R·Δφ, whose error grows only with the cube of
 * the distance (millimetres at 5 km). `fromLocal` is its exact inverse.
 */
export class LocalFrame {
  readonly lat0: number;
  readonly lon0: number;
  private readonly radiusM: number;

  constructor(lat0: number, lon0: number, radiusM = DEFAULT_R) {
    this.lat0 = lat0;
    this.lon0 = lon0;
    this.radiusM = radiusM;
  }

  toLocal(lat: number, lon: number): { x: number; y: number } {
    let dl = lon - this.lon0;
    if (dl > 180) dl -= 360;
    else if (dl < -180) dl += 360;
    const cosMid = Math.cos(((lat + this.lat0) / 2) * DEG);
    return { x: this.radiusM * dl * DEG * cosMid, y: this.radiusM * (lat - this.lat0) * DEG };
  }

  fromLocal(x: number, y: number): LatLon {
    const lat = this.lat0 + y / (this.radiusM * DEG);
    const cosMid = Math.cos(((lat + this.lat0) / 2) * DEG);
    return { lat, lon: normalizeLon(this.lon0 + x / (this.radiusM * DEG * cosMid)) };
  }
}
