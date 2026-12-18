/**
 * Fog estimation parameters (plan §6.6). ENGINEERING values carry the reason in `note`.
 */
import { defineParams, valuesOf } from '../params/registry.js';

const DESIGN = 'Kohra Kavach design (plan §6.6)';
const IMD = 'India Meteorological Department fog intensity convention (visibility classes used in IMD fog bulletins)';

export const FOG_PARAMS = defineParams('fog', {
  shallowMaxM: {
    value: 1000,
    unit: 'm',
    description: 'Visibility below this is fog (SHALLOW 500-1000 m); at or above it the band is CLEAR.',
    range: [500, 5000],
    provenance: { kind: 'REGULATION', ref: IMD },
  },
  moderateMaxM: {
    value: 500,
    unit: 'm',
    description: 'Visibility below this is MODERATE fog (200-500 m).',
    range: [100, 1000],
    provenance: { kind: 'REGULATION', ref: IMD },
  },
  denseMaxM: {
    value: 200,
    unit: 'm',
    description: 'Visibility below this is DENSE fog (50-200 m).',
    range: [50, 500],
    provenance: { kind: 'REGULATION', ref: IMD },
  },
  veryDenseMaxM: {
    value: 50,
    unit: 'm',
    description: 'Visibility below this is VERY_DENSE fog (< 50 m).',
    range: [10, 200],
    provenance: { kind: 'REGULATION', ref: IMD },
  },
  fogSpreadMaxC: {
    value: 1,
    unit: '°C',
    description: 'Dew-point spread T - Td at or below this (with calm wind) makes fog likely.',
    range: [0, 5],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Meteorological rule of thumb (radiation fog forms near saturation in light wind); thresholds unverified',
      note: 'Transparent, explainable heuristic; 1 °C is the strict end of the commonly quoted 1-2 °C range.',
    },
  },
  fogWindMaxMps: {
    value: 3,
    unit: 'm/s',
    description: 'Wind speed below this (with a small dew-point spread) makes fog likely.',
    range: [0, 10],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Meteorological rule of thumb (stronger wind mixes out radiation fog); threshold unverified',
      note: 'About 6 knots: light air to light breeze.',
    },
  },
  idwMinDistanceM: {
    value: 1000,
    unit: 'm',
    description: 'Distances below this are raised to it in the 1/d² weights (avoids division by ~0 at a station).',
    range: [1, 50000],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'An airport observation represents roughly its own few-km area.' },
  },
  idwMaxDistanceM: {
    value: 150000,
    unit: 'm',
    description: 'Stations further than this from a band are not used.',
    range: [1000, 1000000],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Fog is regional over the Indo-Gangetic plain; 150 km reaches Agra and Delhi from mid Yamuna Expressway.' },
  },
  idwLogSpace: {
    value: true,
    unit: 'bool',
    description: 'Blend visibilities in log space (geometric weighting) instead of linearly.',
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Visibility spans 3 orders of magnitude; a linear blend of 700 m and 10 km hides the fog.' },
  },
  maxStationAgeS: {
    value: 7200,
    unit: 's',
    description: 'METAR observations older than this are not used.',
    range: [600, 86400],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'METARs are issued every 30-60 min; 2 h tolerates a missed report.' },
  },
  metarRelUncertainty: {
    value: 0.2,
    unit: '1',
    description: 'Relative uncertainty of a METAR visibility at the station itself.',
    range: [0, 5],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Prevailing visibility is a human/sensor estimate reported in coarse steps.' },
  },
  metarRelUncertaintyPerKm: {
    value: 0.01,
    unit: '1/km',
    description: 'Added relative uncertainty per km of (weighted) distance from the stations.',
    range: [0, 1],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Fog is patchy: 50 km from a station the METAR is worth +50 % uncertainty, still far better than the model, which misses fog entirely.' },
  },
  modelRelUncertainty: {
    value: 0.8,
    unit: '1',
    description: 'Relative uncertainty of the weather-model (Open-Meteo) visibility.',
    range: [0, 10],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Observed 17 Dec 2026: Open-Meteo gave 4.5-8.5 km near Mathura while the Agra (VIAG) METAR reported 700 m FG',
      note: 'The model badly misses real fog, so it is the weakest source.',
    },
  },
  fogLikelyModelRelUncertainty: {
    value: 10,
    unit: '1',
    description: 'Model relative uncertainty when fog is likely but the model says visibility >= shallowMaxM.',
    range: [0, 20],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Plan §6.6: the dew-point test lowers confidence in a high model visibility.' },
  },
  fogLikelyVisibilityM: {
    value: 800,
    unit: 'm',
    description: 'Visibility hint added as a weak source when fog is likely by the dew-point test.',
    range: [50, 1000],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Inside the SHALLOW class: "fog likely" without saying how dense.' },
  },
  fogLikelyRelUncertainty: {
    value: 2,
    unit: '1',
    description: 'Relative uncertainty of the dew-point fog hint.',
    range: [0, 20],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'A weak nudge: it moves a high model value down but never overrides a nearby METAR.' },
  },
  crowdTapVisibilityM: {
    value: 100,
    unit: 'm',
    description: 'Visibility implied by a driver "dense fog here" tap.',
    range: [10, 1000],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'The button means dense fog (IMD 50-200 m); 100 m is the class mid-point in log terms.' },
  },
  crowdTapRelUncertainty: {
    value: 1.5,
    unit: '1',
    description: 'Relative uncertainty of a single crowd tap (divided by sqrt(taps)).',
    range: [0, 20],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Subjective; several independent taps agree more.' },
  },
  maxVisibilityM: {
    value: 20000,
    unit: 'm',
    description: 'Upper clamp of any visibility (METAR 9999 = 10 km or more; models report up to ~24 km).',
    range: [10000, 100000],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Beyond 20 km visibility is irrelevant for driving.' },
  },
});

export type FogParams = ReturnType<typeof fogParams>;

export function fogParams(overrides: Parameters<typeof valuesOf<typeof FOG_PARAMS>>[1] = {}) {
  return valuesOf(FOG_PARAMS, overrides);
}
