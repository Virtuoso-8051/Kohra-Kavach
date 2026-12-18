/**
 * three.js FogExp2 is Gaussian, exp(-(density d)^2). Koschmieder's law is exponential,
 * exp(-sigma d), so the fog chunk is switched to the exponential form once, before any material is
 * compiled. Afterwards FogExp2.density is the extinction coefficient sigma in 1/m.
 */
import { ShaderChunk } from 'three';

const GAUSSIAN = 'fogDensity * fogDensity * vFogDepth * vFogDepth';
const EXPONENTIAL = 'fogDensity * vFogDepth';

let installed = false;

export function installExponentialFog(): void {
  if (installed) return;
  installed = true;
  const chunk = ShaderChunk.fog_fragment;
  if (chunk.includes(GAUSSIAN)) ShaderChunk.fog_fragment = chunk.replace(GAUSSIAN, EXPONENTIAL);
}
