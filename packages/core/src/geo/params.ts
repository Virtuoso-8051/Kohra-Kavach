/**
 * Geometry, map-matching and corridor-building parameters. Values marked ENGINEERING are tuning
 * choices with the reason in `note`; they are candidates for MEASURED values from our recorded drives.
 */
import { defineParams, valuesOf } from '../params/registry.js';

const NK2009 =
  'Newson, P. & Krumm, J. (2009). Hidden Markov Map Matching Through Noise and Sparseness. ACM SIGSPATIAL GIS 2009, 336-343';

export const GEO_PARAMS = defineParams('geo', {
  earthRadiusM: {
    value: 6_371_008.8,
    unit: 'm',
    description: 'Mean Earth radius for haversine distances and the local tangent plane.',
    range: [6_356_752, 6_378_137],
    provenance: {
      kind: 'LITERATURE',
      ref: 'Moritz, H. (2000). Geodetic Reference System 1980. Journal of Geodesy 74, 128-133 (mean radius R1 = 6 371 008.8 m)',
    },
  },
  matchRadiusM: {
    value: 35,
    unit: 'm',
    description: 'Map matching: carriageway projections within this distance of a GPS fix are candidates.',
    range: [10, 200],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach plan §6.2',
      note: 'About 5-6 sigmaZ: a true position is almost never outside it, while the opposite carriageway (15-40 m away) stays a candidate that the heading and route terms must reject explicitly.',
    },
  },
  sigmaZM: {
    value: 6,
    unit: 'm',
    description: 'Standard deviation of GPS position noise across the road (Gaussian emission).',
    range: [2, 30],
    provenance: {
      kind: 'ENGINEERING',
      ref: `${NK2009}: sigmaZ = 4.07 m for an in-car GPS`,
      note: 'N&K measured 4.07 m with a car GPS. A phone inside the car is noisier, and on a 3-lane carriageway the lane position adds about 2.9 m (lanes at -3.5/0/+3.5 m from the centreline): sqrt(4.07² + 2.9²) = 5.0 m, rounded up to 6 m for phone GNSS. Within the plan range 5-8 m.',
    },
  },
  betaM: {
    value: 5,
    unit: 'm',
    description: 'Scale of the exponential transition term on |route distance - great-circle distance|.',
    range: [0.5, 100],
    provenance: {
      kind: 'ENGINEERING',
      ref: `${NK2009}: transition p = exp(-|d_route - d_gc| / beta) / beta`,
      note: 'Open Traffic uses beta = 3 m with sigmaZ = 4.07 m; we scale it by our noisier sigmaZ (6 / 4.07 x 3 = 4.4 m) and round up.',
    },
  },
  headingGateDeg: {
    value: 60,
    unit: 'deg',
    description: 'A candidate whose carriageway bearing differs from a reliable GPS heading by more than this is rejected.',
    range: [20, 120],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach plan §6.2',
      note: 'The two directions of a road differ by 180°, so the gate rejects the opposite carriageway with a 120° margin while tolerating curves and course noise.',
    },
  },
  headingSigmaDeg: {
    value: 30,
    unit: 'deg',
    description: 'Soft heading-agreement term inside the gate: log p = -0.5 (dHeading / sigma)².',
    range: [5, 90],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Half the gate width: a 30° disagreement costs only 0.5 nats, so the term ranks candidates without overriding distance evidence.',
    },
  },
  headingMinSpeedMps: {
    value: 1,
    unit: 'm/s',
    description: 'GPS heading is trusted only at or above this speed (it is null or noisy when stationary).',
    range: [0, 10],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'W3C Geolocation API: heading is null when the device is stationary',
      note: 'Doppler course error is about sigma_speed / v radians: 0.3 m/s / 1 m/s = 17° (1 sigma), so the 60° gate is > 3 sigma even at walking pace. MEASURED on the 18 Dec field walk (Chrome Android): headings were consistent at >= 1 m/s, random at 0.1-0.35 m/s, and at 0.6-0.9 m/s they swung by 90-150° whenever a walker slowed and turned to look back (a lower threshold flipped a stopping walker onto the opposite carriageway). Below the threshold cwHoldNoHeadingNats keeps the carriageway.',
    },
  },
  cwHoldNoHeadingNats: {
    value: 10_000,
    unit: 'nats',
    description: 'Extra penalty for switching carriageway on a fix without a reliable heading (stationary or very slow): effectively a hard hold.',
    range: [0, 1_000_000],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'A vehicle cannot change carriageway without moving, so distance evidence alone (lateral GPS error, a pedestrian on the shoulder) must not flip it across the median. Field walk 18 Dec: a stopped phone flipped from nb to sb after ~10 s and saw the other direction\'s hazards. Any finite soft penalty is eventually outweighed by persistent distance evidence (about 9 nats per fix for a fix 22 m from one line and 3 m from the other), so the hold is hard; with a reliable heading the gate still switches at once, and if only the other carriageway has candidates it is still chosen.',
    },
  },
  cwSwitchPenaltyNats: {
    value: 10,
    unit: 'nats',
    description: 'Log-probability penalty for a transition from one carriageway to another.',
    range: [0, 50],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'exp(-10) = 4.5e-5. Without a heading, switching needs about 4 s of consistent distance evidence (a point 5 m from one carriageway and 15 m from the other gives 2.8 nats per fix); with a reliable heading the gate decides at once.',
    },
  },
  viterbiLagSamples: {
    value: 2,
    unit: 'samples',
    description: 'Fixed lag of the online Viterbi smoother (smoothed() reports the best path this many fixes back).',
    range: [0, 10],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach plan §6.2', note: 'Plan value: online matching with a 2-sample lag.' },
  },
  maxCandidates: {
    value: 8,
    unit: 'count',
    description: 'Most candidates kept per GPS fix (nearest first).',
    range: [1, 64],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'A divided road gives 2 candidates per fix; 8 leaves room for loops and hairpins on test roads.',
    },
  },
  matchResetGapS: {
    value: 20,
    unit: 's',
    description: 'After a GPS outage longer than this, the matcher restarts instead of chaining transitions.',
    range: [2, 600],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Covers flyovers and short tunnels (a few seconds); after 20 s at 30 m/s (600 m) the route/great-circle comparison carries little information.',
    },
  },
  onRoadPrior: {
    value: 0.9,
    unit: '1',
    description: 'Prior probability that a fix near the corridor is really on it (versus a parallel service road or a roadside stop).',
    range: [0.5, 0.999],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'With sigmaZ = 6 m and a 35 m radius, matchConf stays >= 0.8 up to about 2.2 sigma (13 m) from the centreline and falls quickly beyond 3 sigma, so roadside stops do not pass the 0.8 STOPPED gate.',
    },
  },
  gpsAccuracyConfidence: {
    value: 0.95,
    unit: '1',
    description: 'Confidence level of the browser-reported accuracy radius (used to widen sigmaZ when accuracy is poor).',
    range: [0.5, 0.999],
    provenance: {
      kind: 'LITERATURE',
      ref: 'MDN, GeolocationCoordinates.accuracy: "the accuracy, with a 95% confidence level, of latitude and longitude"',
      url: 'https://developer.mozilla.org/en-US/docs/Web/API/GeolocationCoordinates/accuracy',
    },
  },
  simplifyToleranceM: {
    value: 3,
    unit: 'm',
    description: 'Douglas-Peucker tolerance when simplifying OSM carriageway geometry.',
    range: [0, 20],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Half of sigmaZ: the simplified line never moves more than 3 m, invisible next to GPS noise. Chainage keeps the original (unsimplified) lengths.',
    },
  },
  stitchGapReportM: {
    value: 30,
    unit: 'm',
    description: 'Gaps between consecutive OSM ways longer than this are reported when stitching a carriageway.',
    range: [1, 1000],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Smaller than the carriageway separation of a divided road, so any real break in the mapped line is visible in the build report.',
    },
  },
  stitchGapMaxChordM: {
    value: 2000,
    unit: 'm',
    description: 'Longest gap the builder will bridge with a straight line; longer gaps must be filled with real OSM ways.',
    range: [30, 20_000],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'A straight chord over a few hundred metres of expressway stays within the 35 m match radius; over kilometres it may not, so the build fails instead of inventing geometry.',
    },
  },
  pairMaxSeparationM: {
    value: 300,
    unit: 'm',
    description: 'Divided roads: a stitched fragment is kept only if most of it lies within this distance of the opposite direction.',
    range: [20, 5000],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Carriageways of an expressway are 15-40 m apart and up to ~150 m around toll plazas and interchanges; route relations sometimes include extra stretches beyond the road ends, which have no opposite direction alongside.',
    },
  },
  trimToleranceM: {
    value: 100,
    unit: 'm',
    description: 'Divided roads: a carriageway extending further than this beyond the opposite one is trimmed to the common stretch.',
    range: [0, 5000],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Larger than the carriageway separation, so ends that are simply opposite each other are not cut.',
    },
  },
  exclusionHalfWidthM: {
    value: 300,
    unit: 'm',
    description: 'Exclusion zone half-width around a toll booth or service area (no STOPPED reports inside).',
    range: [0, 2000],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach plan §6.1',
      note: 'Toll plaza queues and the approach/exit tapers extend a few hundred metres either side of the booth line.',
    },
  },
  coordDecimals: {
    value: 6,
    unit: 'decimals',
    description: 'Decimal places kept for longitude/latitude in corridor JSON.',
    range: [4, 9],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: '1e-6 degree is 0.11 m, far below GPS noise, and keeps the committed JSON small.',
    },
  },
  chainageDecimals: {
    value: 2,
    unit: 'decimals',
    description: 'Decimal places kept for chainage values in corridor JSON.',
    range: [0, 6],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'Centimetre resolution.' },
  },
  lengthCheckToleranceM: {
    value: 1,
    unit: 'm',
    description: 'loadCorridor: allowed difference between a carriageway lengthM and its last cumM value.',
    range: [0, 100],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Covers centimetre rounding in the JSON; anything larger means the file was edited inconsistently.',
    },
  },
});

export type GeoParams = ReturnType<typeof geoParams>;

/** Effective geometry parameter values, optionally overridden. */
export function geoParams(overrides: Parameters<typeof valuesOf<typeof GEO_PARAMS>>[1] = {}) {
  return valuesOf(GEO_PARAMS, overrides);
}

/**
 * WALKING TEST (labelled demo): pedestrians walk on the shoulder or the far side of a divided road,
 * well away from their carriageway's centreline (MEASURED on the 18 Dec field walk: 17-18 m from
 * the OSM line while walking the right way). With the car value (6 m) the match stayed on the right
 * carriageway (heading gate) but its confidence fell to about 0.35, below detect.stopMinMatchConf,
 * so the leader's stop was never reported. Not for real driving.
 */
export const WALKING_TEST_GEO_OVERRIDES = Object.freeze({
  sigmaZM: 12,
} satisfies NonNullable<Parameters<typeof geoParams>[0]>);
