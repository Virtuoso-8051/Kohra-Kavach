/**
 * Sunrise and sunset from position and time (the standard "sunrise equation", accurate to about a
 * minute away from the poles). Used to switch Drive mode to the night palette after local sunset.
 * Longitude is east-positive, latitude north-positive, times are epoch milliseconds.
 */

const DAY_MS = 86_400_000;
const JULIAN_UNIX_EPOCH = 2440587.5;
const J2000 = 2451545.0;
const RAD = Math.PI / 180;
/** Apparent sunrise/sunset: sun centre 0.833° below the horizon (refraction + solar radius). */
const SUN_ALTITUDE_DEG = -0.833;
/** Obliquity of the ecliptic (degrees). */
const OBLIQUITY_DEG = 23.4397;

export interface SunTimes {
  /** Solar noon nearest to the query time. */
  solarNoonMs: number;
  sunriseMs: number | null;
  sunsetMs: number | null;
  /** 'day' = midnight sun, 'night' = polar night, null = normal day. */
  polar: 'day' | 'night' | null;
}

const toJulian = (ms: number): number => ms / DAY_MS + JULIAN_UNIX_EPOCH;
const fromJulian = (j: number): number => (j - JULIAN_UNIX_EPOCH) * DAY_MS;
const mod360 = (deg: number): number => ((deg % 360) + 360) % 360;

/** Sunrise and sunset around the solar noon nearest to `atMs` at the given position. */
export function sunTimes(atMs: number, latDeg: number, lonDeg: number): SunTimes {
  // Day count whose local solar noon is nearest to atMs.
  const n = Math.round(toJulian(atMs) - J2000 + lonDeg / 360);
  const meanSolarTime = n - lonDeg / 360;
  const anomaly = mod360(357.5291 + 0.98560028 * meanSolarTime);
  const m = anomaly * RAD;
  const center = 1.9148 * Math.sin(m) + 0.02 * Math.sin(2 * m) + 0.0003 * Math.sin(3 * m);
  const eclipticLon = mod360(anomaly + center + 180 + 102.9372) * RAD;
  const transit = J2000 + meanSolarTime + 0.0053 * Math.sin(m) - 0.0069 * Math.sin(2 * eclipticLon);
  const sinDec = Math.sin(eclipticLon) * Math.sin(OBLIQUITY_DEG * RAD);
  const cosDec = Math.cos(Math.asin(sinDec));
  const phi = latDeg * RAD;
  const cosHourAngle =
    (Math.sin(SUN_ALTITUDE_DEG * RAD) - Math.sin(phi) * sinDec) / (Math.cos(phi) * cosDec);
  const solarNoonMs = fromJulian(transit);
  if (cosHourAngle > 1) return { solarNoonMs, sunriseMs: null, sunsetMs: null, polar: 'night' };
  if (cosHourAngle < -1) return { solarNoonMs, sunriseMs: null, sunsetMs: null, polar: 'day' };
  const halfDay = Math.acos(cosHourAngle) / RAD / 360;
  return {
    solarNoonMs,
    sunriseMs: fromJulian(transit - halfDay),
    sunsetMs: fromJulian(transit + halfDay),
    polar: null,
  };
}

/** True between sunset and the next sunrise at the given position. */
export function isNightAt(atMs: number, latDeg: number, lonDeg: number): boolean {
  const sun = sunTimes(atMs, latDeg, lonDeg);
  if (sun.polar) return sun.polar === 'night';
  return atMs < (sun.sunriseMs ?? 0) || atMs > (sun.sunsetMs ?? 0);
}

/**
 * Rough position from the device time zone when no GPS fix is available: India (IST) maps to the
 * demo corridor near Mathura; elsewhere the UTC offset gives a longitude and we assume 30° N.
 */
export function approximateLocationFromTimeZone(
  timeZone: string | undefined,
  utcOffsetMinutes: number,
): { lat: number; lon: number } {
  if (timeZone === 'Asia/Kolkata' || timeZone === 'Asia/Calcutta') return { lat: 27.6, lon: 77.6 };
  return { lat: 30, lon: Math.max(-180, Math.min(180, (utcOffsetMinutes / 60) * 15)) };
}
