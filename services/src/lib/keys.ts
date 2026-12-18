/**
 * DynamoDB key and TTL conventions for the Kohra Kavach tables (plan §7). Every writer and reader
 * builds keys through these helpers so the layout can't drift.
 *
 *   Hazards    pk = `${corridor}#${cw}`  sk = hazardId (S)
 *   Reports    pk = eventId
 *   Incidents  pk = incidentId
 *   Fog        pk = corridor             sk = `${cw}#${band:0000}` (S), plus sk = '#stations'
 *   Flow       pk = `${corridor}#${cw}`  sk = band (N)
 *   Runs       pk = runId
 *   RateLimit  pk = `${clientId}#${minute}`
 *
 * Corridor and carriageway ids are slugs ([a-z0-9-]), so '#' can never appear inside them.
 */

/** Partition key shared by the Hazards and Flow tables. */
export function carriagewayKey(corridor: string, cw: string): string {
  return `${corridor}#${cw}`;
}

/** Fog sort key: FogState bands are per carriageway, because each carriageway has its own chainage. */
export function fogBandSortKey(cw: string, band: number): string {
  return `${cw}#${String(band).padStart(4, '0')}`;
}

/** Fog sort key of the item holding the METAR stations behind a corridor's estimate. */
export const FOG_STATIONS_SORT_KEY = '#stations';

/** Retention per table in seconds (plan §7). Raw data must expire (privacy, plan §10). */
export const TTL_S = {
  hazards: 24 * 3600,
  reports: 24 * 3600,
  incidents: 7 * 24 * 3600,
  fog: 6 * 3600,
  flow: 3600,
  runs: 7 * 24 * 3600,
  rateLimit: 120,
} as const;

/** Value for the `expiresAt` TTL attribute (epoch seconds). */
export function expiresAt(nowMs: number, ttlS: number): number {
  return Math.floor(nowMs / 1000) + ttlS;
}
