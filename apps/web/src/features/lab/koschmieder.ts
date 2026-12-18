/**
 * Koschmieder's law (PHYSICS): an object seen against the horizon sky loses contrast as
 * C(d) = C0 * exp(-sigma * d). Meteorological visibility V is the distance at which the contrast
 * falls to the 2% threshold, so sigma = ln(1/0.02) / V = 3.912 / V. The Fog Lab renders exactly
 * this transmittance, so what you see matches the visibility slider.
 *
 * TODO(core): move into the 'fog' parameter group of @kk/core when it exports the constant.
 */
export const CONTRAST_THRESHOLD = 0.02;
export const KOSCHMIEDER_K = 3.912; // ln(1 / CONTRAST_THRESHOLD) = 3.9120...

/** Extinction coefficient sigma in 1/m for a visibility in metres. */
export function extinctionPerM(visibilityM: number): number {
  if (!(visibilityM > 0)) throw new RangeError(`visibility must be positive, got ${visibilityM}`);
  return KOSCHMIEDER_K / visibilityM;
}

/** Fraction of contrast left at distance d (1 = clear, 0.02 = at the visibility distance). */
export function transmittance(distanceM: number, visibilityM: number): number {
  return Math.exp(-extinctionPerM(visibilityM) * Math.max(0, distanceM));
}

/** Visibility implied by an extinction coefficient (inverse of extinctionPerM). */
export function visibilityFromExtinction(sigmaPerM: number): number {
  if (!(sigmaPerM > 0)) throw new RangeError(`extinction must be positive, got ${sigmaPerM}`);
  return KOSCHMIEDER_K / sigmaPerM;
}

/**
 * Value for three.js `FogExp2.density` once the fog shader chunk is exponential (see
 * installExponentialFog in scene/fogShader.ts): density is sigma itself. `displayFactor` > 1 draws the
 * fog that many times thinner (the "Reveal" display aid); 1 is physically exact.
 */
export function fogDensityFor(visibilityM: number, displayFactor = 1): number {
  return extinctionPerM(visibilityM) / Math.max(1, displayFactor);
}

/**
 * Stock three.js FogExp2 is Gaussian, exp(-(density*d)^2). If it were used unmodified, the density
 * that matches Koschmieder at d = V is sqrt(3.912)/V; we use that to document the difference.
 */
export function gaussianFogDensityFor(visibilityM: number): number {
  return Math.sqrt(KOSCHMIEDER_K) / visibilityM;
}
