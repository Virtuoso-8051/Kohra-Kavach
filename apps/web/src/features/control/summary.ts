/** Pure summaries for the side panel. */
import type { FogCategory, FogState, FogSource } from '@kk/core/protocol';

const SEVERITY: Record<FogCategory, number> = {
  CLEAR: 0,
  SHALLOW: 1,
  MODERATE: 2,
  DENSE: 3,
  VERY_DENSE: 4,
};

export interface FogSummary {
  worst: FogCategory;
  minVisibilityM: number;
  uncertaintyM: number;
  sources: FogSource[];
  /** One entry per band index along the corridor, worst of the carriageways. */
  strip: Array<{ band: number; category: FogCategory }>;
  stations: FogState['stations'];
  bandCount: number;
  tMs: number;
}

export function summarizeFog(fog: FogState | undefined): FogSummary | null {
  if (!fog || fog.bands.length === 0) return null;
  let worst: FogCategory = 'CLEAR';
  let minBand = fog.bands[0]!;
  const sources = new Set<FogSource>();
  const byBand = new Map<number, FogCategory>();
  for (const b of fog.bands) {
    if (SEVERITY[b.category] > SEVERITY[worst]) worst = b.category;
    if (b.visibilityM < minBand.visibilityM) minBand = b;
    for (const s of b.sources) sources.add(s);
    const cur = byBand.get(b.band);
    if (!cur || SEVERITY[b.category] > SEVERITY[cur]) byBand.set(b.band, b.category);
  }
  return {
    worst,
    minVisibilityM: minBand.visibilityM,
    uncertaintyM: minBand.uncertaintyM,
    sources: [...sources],
    strip: [...byBand].sort((a, b) => a[0] - b[0]).map(([band, category]) => ({ band, category })),
    stations: fog.stations,
    bandCount: byBand.size,
    tMs: fog.tMs,
  };
}

export const FOG_STRIP_COLOR: Record<FogCategory, string> = {
  CLEAR: '#E1E5E9',
  SHALLOW: '#C9D8EC',
  MODERATE: '#8FB0D9',
  DENSE: '#4F7DB8',
  VERY_DENSE: '#1F3F73',
};

export const SOURCE_LABEL: Record<FogSource, string> = {
  METAR: 'Airport METAR',
  MODEL: 'Fog model',
  CROWD: 'Driver reports',
  OPS: 'Operator',
};

export const STATUS_TEXT: Record<string, string> = {
  CANDIDATE: 'Possible',
  CONFIRMED: 'Confirmed',
  GROWING: 'Queue growing',
  CLEARING: 'Clearing',
  CLEARED: 'Cleared',
  OPEN: 'Open',
  ACKED: 'Acknowledged',
  ESCALATED: 'Escalated',
  CLOSED: 'Closed',
};
