import type { FogCategory } from '@kk/core/protocol';

/**
 * IMD fog categories by visibility (REGULATION: India Meteorological Department convention, as
 * documented on FogCategory in @kk/core/protocol): shallow 500–1000 m, moderate 200–500 m,
 * dense 50–200 m, very dense < 50 m. Upper bounds in metres.
 * TODO(core): move into the params registry ('fog' group) when it lands, and import from there.
 */
export const IMD_FOG_UPPER_M = {
  VERY_DENSE: 50,
  DENSE: 200,
  MODERATE: 500,
  SHALLOW: 1000,
} as const;

export function fogCategoryOf(visibilityM: number): FogCategory {
  if (visibilityM < IMD_FOG_UPPER_M.VERY_DENSE) return 'VERY_DENSE';
  if (visibilityM < IMD_FOG_UPPER_M.DENSE) return 'DENSE';
  if (visibilityM < IMD_FOG_UPPER_M.MODERATE) return 'MODERATE';
  if (visibilityM < IMD_FOG_UPPER_M.SHALLOW) return 'SHALLOW';
  return 'CLEAR';
}

export const FOG_LABEL_EN: Record<FogCategory, string> = {
  CLEAR: 'Clear',
  SHALLOW: 'Shallow fog',
  MODERATE: 'Moderate fog',
  DENSE: 'Dense fog',
  VERY_DENSE: 'Very dense fog',
};

/** Visibility range text for a category, e.g. "50–200 m". */
export function fogRangeText(category: FogCategory): string {
  switch (category) {
    case 'VERY_DENSE':
      return `under ${IMD_FOG_UPPER_M.VERY_DENSE} m`;
    case 'DENSE':
      return `${IMD_FOG_UPPER_M.VERY_DENSE}–${IMD_FOG_UPPER_M.DENSE} m`;
    case 'MODERATE':
      return `${IMD_FOG_UPPER_M.DENSE}–${IMD_FOG_UPPER_M.MODERATE} m`;
    case 'SHALLOW':
      return `${IMD_FOG_UPPER_M.MODERATE}–${IMD_FOG_UPPER_M.SHALLOW} m`;
    case 'CLEAR':
      return `over ${IMD_FOG_UPPER_M.SHALLOW} m`;
  }
}
