/**
 * Helpers over the Corridor contract: lookup, bands, exclusion zones and validated loading.
 */
import { Corridor } from '../protocol/corridor.js';
import type { Carriageway, ExclusionZone } from '../protocol/corridor.js';
import { bandOf } from '../protocol/topics.js';
import { geoParams } from './params.js';
import type { GeoParams } from './params.js';

/** The carriageway with this id, or undefined. */
export function carriagewayOf(corridor: Corridor, cw: string): Carriageway | undefined {
  return corridor.carriageways.find((c) => c.id === cw);
}

/** Index of the band that holds the end of the carriageway (driverHazardTopics clips to it). */
export function lastBand(carriageway: Pick<Carriageway, 'lengthM'>): number {
  return bandOf(carriageway.lengthM);
}

/** The exclusion zone (toll plaza, service area) covering this chainage, if any. Bounds are inclusive. */
export function exclusionAt(corridor: Corridor, cw: string, chainageM: number): ExclusionZone | undefined {
  return corridor.exclusions.find((z) => z.cw === cw && chainageM >= z.fromM && chainageM <= z.toM);
}

/** True when a stopped vehicle at this chainage is expected (toll plaza, service area). */
export function inExclusion(corridor: Corridor, cw: string, chainageM: number): boolean {
  return exclusionAt(corridor, cw, chainageM) !== undefined;
}

/**
 * Parse and validate a corridor (object or JSON text) against the Corridor schema, then check the
 * cross-field rules the schema cannot express. Throws an Error listing every problem found.
 */
export function loadCorridor(json: unknown, params: GeoParams = geoParams()): Corridor {
  const raw: unknown = typeof json === 'string' ? JSON.parse(json) : json;
  const corridor = Corridor.parse(raw);
  const problems: string[] = [];
  const ids = new Set<string>();
  const tolDeg = 10 ** -params.coordDecimals;
  const [minLon, minLat, maxLon, maxLat] = corridor.bbox;
  if (minLon > maxLon || minLat > maxLat) problems.push('bbox min exceeds max');
  for (const cw of corridor.carriageways) {
    if (ids.has(cw.id)) problems.push(`duplicate carriageway id ${cw.id}`);
    ids.add(cw.id);
    const last = cw.cumM.at(-1) ?? 0;
    if (Math.abs(last - cw.lengthM) > params.lengthCheckToleranceM) {
      problems.push(`carriageway ${cw.id}: lengthM ${cw.lengthM} differs from last cumM ${last}`);
    }
    const outside = cw.coords.findIndex(
      ([lon, lat]) => lon < minLon - tolDeg || lon > maxLon + tolDeg || lat < minLat - tolDeg || lat > maxLat + tolDeg,
    );
    if (outside >= 0) problems.push(`carriageway ${cw.id}: vertex ${outside} lies outside bbox`);
  }
  for (const z of corridor.exclusions) {
    const cw = corridor.carriageways.find((c) => c.id === z.cw);
    if (!cw) problems.push(`exclusion zone references unknown carriageway ${z.cw}`);
    else if (z.toM > cw.lengthM + params.lengthCheckToleranceM) {
      problems.push(`exclusion zone on ${z.cw} ends at ${z.toM} m, beyond the carriageway (${cw.lengthM} m)`);
    }
  }
  if (problems.length > 0) throw new Error(`invalid corridor ${corridor.id}: ${problems.join('; ')}`);
  return corridor;
}
