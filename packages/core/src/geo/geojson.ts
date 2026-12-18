/**
 * GeoJSON input for two-way test roads drawn by hand (e.g. geojson.io): a LineString,
 * MultiLineString (parts joined in order), Feature, or FeatureCollection holding exactly one line.
 */
import { z } from 'zod';
import type { LonLatTuple } from './polyline.js';

const Position = z.array(z.number()).min(2);
const LineGeometry = z.union([
  z.object({ type: z.literal('LineString'), coordinates: z.array(Position).min(2) }),
  z.object({ type: z.literal('MultiLineString'), coordinates: z.array(z.array(Position).min(2)).min(1) }),
]);
const GeoJsonInput = z.union([
  LineGeometry,
  z.object({ type: z.literal('Feature'), geometry: LineGeometry }),
  z.object({
    type: z.literal('FeatureCollection'),
    features: z.array(z.object({ type: z.literal('Feature'), geometry: z.unknown() })),
  }),
]);

/** Extract one [lon, lat] line from a GeoJSON document. Throws if there is not exactly one line. */
export function lineFromGeoJson(doc: unknown): LonLatTuple[] {
  const parsed = GeoJsonInput.parse(doc);
  let geom: z.infer<typeof LineGeometry>;
  if (parsed.type === 'Feature') geom = parsed.geometry;
  else if (parsed.type === 'FeatureCollection') {
    const lines = parsed.features.flatMap((f) => {
      const r = LineGeometry.safeParse(f.geometry);
      return r.success ? [r.data] : [];
    });
    const only = lines[0];
    if (lines.length !== 1 || !only) throw new Error('the FeatureCollection must hold exactly one LineString');
    geom = only;
  } else geom = parsed;
  const pts = geom.type === 'LineString' ? geom.coordinates : geom.coordinates.flat();
  return pts.map((c) => {
    const [lon, lat] = c as [number, number];
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error(`invalid position [${lon}, ${lat}]`);
    return [lon, lat] as const;
  });
}
