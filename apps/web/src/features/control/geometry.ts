/**
 * Pure helpers for the Control Room map: vehicle interpolation, warning-wave geometry, colour
 * mapping for flow, fog and hazards, vehicle footprints, camera maths. No React, no map, no
 * network: everything here is unit-tested. Road geometry maths comes from @kk/core/geo.
 */
import { destinationPoint, initialBearingDeg, normalizeDeg, type LonLatTuple } from '@kk/core/geo';
import type { FogCategory, FlowCondition, HazardStatus } from '@kk/core/protocol';

export type Rgba = [number, number, number, number];

// ---------------------------------------------------------------------------------------------
// Vehicle interpolation (1 Hz samples drawn at display frame rate)
// ---------------------------------------------------------------------------------------------

export interface Pose {
  lat: number;
  lon: number;
  headingDeg: number;
}

export interface VehicleTrack {
  sid: string;
  corridor: string;
  cw: string;
  /** Pose displayed at the moment the latest sample arrived: the interpolation starts here. */
  from: Pose;
  /** Pose reported by the latest sample. */
  to: Pose;
  recvMs: number;
  /** Time over which `from` is blended into `to` (about one sample period). */
  intervalMs: number;
  speedMps: number;
  chainageM: number;
  src: 'phone' | 'ghost' | 'telematics' | 'ops';
  demo: boolean;
  crashed: boolean;
}

export interface VehicleSample {
  sid: string;
  corridor: string;
  cw: string;
  chainageM: number;
  lat: number;
  lon: number;
  speedMps: number;
  /** Heading if known (phones); otherwise derived from movement or the road direction. */
  headingDeg?: number | undefined;
  /** Road bearing at the chainage, used when neither heading nor movement is available. */
  roadBearingDeg?: number | undefined;
  src: VehicleTrack['src'];
  demo: boolean;
  crashed?: boolean | undefined;
}

export const MIN_INTERVAL_MS = 400;
export const MAX_INTERVAL_MS = 2500;
/** Dead reckoning continues this long past the blend before the marker holds still. */
export const MAX_EXTRAPOLATION_MS = 1500;
/** A sample further than this from the displayed position snaps (no sliding across the map). */
export const SNAP_DISTANCE_M = 400;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Interpolate between two compass angles along the shorter arc. */
export function lerpAngleDeg(a: number, b: number, t: number): number {
  const d = ((((b - a) % 360) + 540) % 360) - 180;
  return normalizeDeg(a + d * t);
}

function approxDistanceM(a: Pose, b: Pose): number {
  const dLat = (b.lat - a.lat) * 111_320;
  const dLon = (b.lon - a.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
}

/** Where to draw a vehicle at `nowMs`. */
export function poseAt(track: VehicleTrack, nowMs: number): Pose {
  const dt = nowMs - track.recvMs;
  if (dt <= 0) return track.from;
  if (dt <= track.intervalMs) {
    const u = dt / track.intervalMs;
    return {
      lat: lerp(track.from.lat, track.to.lat, u),
      lon: lerp(track.from.lon, track.to.lon, u),
      headingDeg: lerpAngleDeg(track.from.headingDeg, track.to.headingDeg, u),
    };
  }
  const extraS = Math.min(dt - track.intervalMs, MAX_EXTRAPOLATION_MS) / 1000;
  if (track.speedMps < 0.3 || extraS <= 0) return track.to;
  const p = destinationPoint(
    track.to.lat,
    track.to.lon,
    track.to.headingDeg,
    track.speedMps * extraS,
  );
  return { lat: p.lat, lon: p.lon, headingDeg: track.to.headingDeg };
}

/** Fold a new sample into a track (or start one). Continuous: nothing jumps on arrival. */
export function ingestSample(
  prev: VehicleTrack | undefined,
  s: VehicleSample,
  nowMs: number,
): VehicleTrack {
  const target = { lat: s.lat, lon: s.lon };
  let heading = s.headingDeg;
  if (heading === undefined && prev) {
    const moved = approxDistanceM(prev.to, { ...target, headingDeg: 0 });
    if (moved > 2) heading = initialBearingDeg(prev.to.lat, prev.to.lon, s.lat, s.lon);
  }
  heading ??= s.roadBearingDeg ?? prev?.to.headingDeg ?? 0;
  const to: Pose = { ...target, headingDeg: normalizeDeg(heading) };
  if (!prev) {
    return {
      sid: s.sid,
      corridor: s.corridor,
      cw: s.cw,
      from: to,
      to,
      recvMs: nowMs,
      intervalMs: 1000,
      speedMps: s.speedMps,
      chainageM: s.chainageM,
      src: s.src,
      demo: s.demo,
      crashed: s.crashed ?? false,
    };
  }
  const shown = poseAt(prev, nowMs);
  const snap = approxDistanceM(shown, to) > SNAP_DISTANCE_M;
  return {
    sid: s.sid,
    corridor: s.corridor,
    cw: s.cw,
    from: snap ? to : shown,
    to,
    recvMs: nowMs,
    intervalMs: clamp(nowMs - prev.recvMs, MIN_INTERVAL_MS, MAX_INTERVAL_MS),
    speedMps: s.speedMps,
    chainageM: s.chainageM,
    src: s.src,
    demo: s.demo,
    crashed: s.crashed ?? prev.crashed,
  };
}

// ---------------------------------------------------------------------------------------------
// Vehicle footprint (3D box with a pointed nose, drawn extruded)
// ---------------------------------------------------------------------------------------------

export const CAR_LENGTH_M = 4.6;
export const CAR_WIDTH_M = 1.9;
export const CAR_HEIGHT_M = 1.5;
const M_PER_DEG_LAT = 111_320;

/** Web-Mercator metres per screen pixel for a MapLibre zoom (512 px tiles). */
export function metersPerPixel(zoom: number, latDeg: number): number {
  return (78_271.517 * Math.cos((latDeg * Math.PI) / 180)) / 2 ** zoom;
}

/**
 * How much to enlarge a vehicle so it stays readable from far out: a car is ~4.6 m, which at
 * zoom 14 is about one pixel. The target on-screen length is `targetPx`; at street zoom the
 * scale is 1 (true size).
 */
export function vehicleScale(zoom: number, latDeg: number, targetPx = 24): number {
  return clamp((targetPx * metersPerPixel(zoom, latDeg)) / CAR_LENGTH_M, 1, 80);
}

/** Closed-form ring [lon, lat][] for a vehicle at (lat, lon) heading `headingDeg` (clockwise from north). */
export function vehicleFootprint(
  lat: number,
  lon: number,
  headingDeg: number,
  scale = 1,
): [number, number][] {
  const h = (headingDeg * Math.PI) / 180;
  const fx = Math.sin(h);
  const fy = Math.cos(h);
  const rx = Math.cos(h);
  const ry = -Math.sin(h);
  const L = CAR_LENGTH_M * scale;
  const W = CAR_WIDTH_M * scale;
  // (along, across): rear-left, rear-right... then the nose.
  const ring: Array<[number, number]> = [
    [-L / 2, -W / 2],
    [-L / 2, W / 2],
    [L * 0.18, W / 2],
    [L / 2, 0],
    [L * 0.18, -W / 2],
  ];
  const cosLat = Math.max(0.01, Math.cos((lat * Math.PI) / 180));
  return ring.map(([a, c]) => {
    const x = a * fx + c * rx;
    const y = a * fy + c * ry;
    return [lon + x / (M_PER_DEG_LAT * cosLat), lat + y / M_PER_DEG_LAT];
  });
}

// ---------------------------------------------------------------------------------------------
// Warning wave: a glowing band travelling upstream from a new or changed hazard
// ---------------------------------------------------------------------------------------------

export interface Wave {
  id: string;
  hazardId: string;
  corridor: string;
  cw: string;
  startMs: number;
  /** Chainage where the wave starts (the hazard tail). */
  originM: number;
  /** How far upstream it travels. */
  reachM: number;
  durationMs: number;
  /** Length of the glowing band. */
  bandM: number;
}

export const WAVE_DEFAULTS = { reachM: 3000, durationMs: 5000, bandM: 220 } as const;

export function makeWave(
  hazard: { hazardId: string; corridor: string; cw: string; tailChainageM: number },
  nowMs: number,
  overrides: Partial<Pick<Wave, 'reachM' | 'durationMs' | 'bandM'>> = {},
): Wave {
  return {
    id: `${hazard.hazardId}@${nowMs}`,
    hazardId: hazard.hazardId,
    corridor: hazard.corridor,
    cw: hazard.cw,
    startMs: nowMs,
    originM: hazard.tailChainageM,
    reachM: Math.min(overrides.reachM ?? WAVE_DEFAULTS.reachM, hazard.tailChainageM),
    durationMs: overrides.durationMs ?? WAVE_DEFAULTS.durationMs,
    bandM: overrides.bandM ?? WAVE_DEFAULTS.bandM,
  };
}

export interface WaveSegment {
  /** Chainage range of the glowing band (fromM < toM, both <= originM). */
  fromM: number;
  toM: number;
  /** 0..1 brightness: quick fade in, slow fade out. */
  alpha: number;
  progress: number;
}

const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

/**
 * The band at time `nowMs`, or null outside the wave's life. The band's leading edge moves from the
 * origin upstream by `reachM` (ease-out); behind it trails `bandM` of glow towards the hazard.
 * With `reducedMotion` the whole reach is lit statically and only fades.
 */
export function waveSegment(wave: Wave, nowMs: number, reducedMotion = false): WaveSegment | null {
  const progress = (nowMs - wave.startMs) / wave.durationMs;
  if (progress < 0 || progress > 1 || wave.reachM <= 0) return null;
  const fadeIn = Math.min(1, progress / 0.06);
  const fadeOut = progress < 0.6 ? 1 : (1 - progress) / 0.4;
  const alpha = clamp(Math.min(fadeIn, fadeOut), 0, 1);
  if (reducedMotion) {
    return { fromM: wave.originM - wave.reachM, toM: wave.originM, alpha: alpha * 0.45, progress };
  }
  const front = wave.originM - wave.reachM * easeOutCubic(progress);
  const fromM = Math.max(0, front);
  const toM = Math.min(wave.originM, front + wave.bandM);
  if (toM <= fromM) return null;
  return { fromM, toM, alpha, progress };
}

/** Should a hazard update launch a new wave? New hazards, escalations and a tail that moved upstream. */
export function shouldLaunchWave(
  prev: { status: HazardStatus; tailChainageM: number; updatedMs: number } | undefined,
  next: { status: HazardStatus; tailChainageM: number; updatedMs: number },
  lastWaveMs: number | undefined,
  nowMs: number,
  minGapMs = 6000,
): boolean {
  if (next.status === 'CLEARED' || next.status === 'CLEARING') return false;
  if (lastWaveMs !== undefined && nowMs - lastWaveMs < minGapMs) return false;
  if (!prev) return true;
  if (prev.status === next.status && prev.tailChainageM === next.tailChainageM) return false;
  if (prev.status !== next.status) return STATUS_RANK[next.status] > STATUS_RANK[prev.status];
  return next.tailChainageM < prev.tailChainageM - 30;
}

const STATUS_RANK: Record<HazardStatus, number> = {
  CANDIDATE: 0,
  CONFIRMED: 1,
  GROWING: 2,
  CLEARING: -1,
  CLEARED: -2,
};

// ---------------------------------------------------------------------------------------------
// Colour language
// ---------------------------------------------------------------------------------------------

export const COLORS = {
  advisory: [37, 99, 235] as const,
  warning: [240, 140, 0] as const,
  critical: [229, 72, 77] as const,
  safe: [22, 163, 74] as const,
  brand: [14, 118, 255] as const,
  violet: [124, 92, 255] as const,
  ink: [11, 15, 20] as const,
  white: [255, 255, 255] as const,
};

export function hazardColor(status: HazardStatus, alpha = 255): Rgba {
  const c =
    status === 'CANDIDATE'
      ? COLORS.advisory
      : status === 'CONFIRMED'
        ? COLORS.warning
        : status === 'GROWING'
          ? COLORS.critical
          : status === 'CLEARING'
            ? COLORS.safe
            : ([138, 148, 163] as const);
  return [c[0], c[1], c[2], alpha];
}

const FLOW_STOPS: ReadonlyArray<readonly [kmh: number, rgb: readonly [number, number, number]]> = [
  [0, [190, 40, 48]],
  [15, [229, 72, 77]],
  [35, [240, 140, 0]],
  [55, [250, 204, 21]],
  [80, [22, 163, 74]],
];

/** Flow-strip colour: red when jammed through amber to green at free speed (smooth in km/h). */
export function flowColor(meanSpeedMps: number, condition?: FlowCondition, alpha = 230): Rgba {
  const kmh = Math.max(0, meanSpeedMps * 3.6);
  const first = FLOW_STOPS[0]!;
  const last = FLOW_STOPS[FLOW_STOPS.length - 1]!;
  let rgb: readonly [number, number, number];
  if (condition === 'JAM' && kmh > 25) rgb = FLOW_STOPS[1]![1];
  else if (kmh <= first[0]) rgb = first[1];
  else if (kmh >= last[0]) rgb = last[1];
  else {
    rgb = last[1];
    for (let i = 1; i < FLOW_STOPS.length; i++) {
      const [k1, c1] = FLOW_STOPS[i]!;
      const [k0, c0] = FLOW_STOPS[i - 1]!;
      if (kmh <= k1) {
        const t = (kmh - k0) / (k1 - k0);
        rgb = [lerp(c0[0], c1[0], t), lerp(c0[1], c1[1], t), lerp(c0[2], c1[2], t)];
        break;
      }
    }
  }
  return [Math.round(rgb[0]), Math.round(rgb[1]), Math.round(rgb[2]), alpha];
}

export interface FogStyle {
  /** Overlay width in metres. */
  widthM: number;
  alpha: number;
  label: string;
}

/** Translucent mist band per IMD category (thicker and denser as visibility drops). */
export function fogStyle(category: FogCategory): FogStyle | null {
  switch (category) {
    case 'CLEAR':
      return null;
    case 'SHALLOW':
      return { widthM: 110, alpha: 38, label: 'Shallow' };
    case 'MODERATE':
      return { widthM: 160, alpha: 62, label: 'Moderate' };
    case 'DENSE':
      return { widthM: 220, alpha: 92, label: 'Dense' };
    case 'VERY_DENSE':
      return { widthM: 290, alpha: 125, label: 'Very dense' };
  }
}

/** Pulse radius (m) for a hazard marker: 0..1 phase from time, with a heartbeat shape. */
export function pulseRadiusM(nowMs: number, baseM: number, periodMs = 1400): number {
  const phase = (nowMs % periodMs) / periodMs;
  return baseM * (1 + 1.4 * easeOutCubic(phase));
}
export function pulseAlpha(nowMs: number, periodMs = 1400): number {
  const phase = (nowMs % periodMs) / periodMs;
  return Math.round(255 * (1 - phase) ** 1.5);
}

// ---------------------------------------------------------------------------------------------
// Statistics, camera, formatting
// ---------------------------------------------------------------------------------------------

/** Linear-interpolated percentile (q in 0..1) of a numeric sample; NaN when empty. */
export function percentile(values: readonly number[], q: number): number {
  if (values.length === 0) return Number.NaN;
  const s = [...values].sort((a, b) => a - b);
  const pos = clamp(q, 0, 1) * (s.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = s[lo]!;
  const b = s[hi]!;
  return a + (b - a) * (pos - lo);
}

/** [minLon, minLat, maxLon, maxLat] grown by `marginM` metres on every side. */
export function expandBbox(
  bbox: readonly [number, number, number, number],
  marginM: number,
): [number, number, number, number] {
  const [w, s, e, n] = bbox;
  const midLat = (s + n) / 2;
  const dLat = marginM / M_PER_DEG_LAT;
  const dLon = marginM / (M_PER_DEG_LAT * Math.max(0.01, Math.cos((midLat * Math.PI) / 180)));
  return [w - dLon, s - dLat, e + dLon, n + dLat];
}

export interface CameraView {
  center: [number, number];
  zoom: number;
  bearing: number;
  pitch: number;
}

export const CAMERA_PITCH = 55;
/** Corridors longer than this are not fitted whole: the camera opens on a 3 km stretch. */
export const FIT_MAX_LENGTH_M = 15_000;

/** Zoom at which `spanM` metres fill `viewportPx` pixels at latitude `latDeg`. */
export function zoomForSpan(spanM: number, viewportPx: number, latDeg: number): number {
  return Math.log2((78_271.517 * Math.cos((latDeg * Math.PI) / 180) * viewportPx) / spanM);
}

/**
 * Opening camera for a carriageway: looking along the direction of travel, tilted. Short roads are
 * fitted whole; long roads open on the stretch around `focusM` (default the middle).
 */
export function corridorView(
  line: { coords: readonly LonLatTuple[]; cumM: readonly number[] },
  lengthM: number,
  pointAt: (m: number) => { lat: number; lon: number; bearingDeg: number },
  viewportPx = 900,
  focusM?: number,
): CameraView {
  const long = lengthM > FIT_MAX_LENGTH_M;
  const mid = focusM ?? lengthM / 2;
  const centre = pointAt(mid);
  const a = pointAt(long ? Math.max(0, mid - 1500) : 0);
  const b = pointAt(long ? Math.min(lengthM, mid + 1500) : lengthM);
  const bearing = initialBearingDeg(a.lat, a.lon, b.lat, b.lon);
  const span = long ? 4600 : Math.max(2500, lengthM * 1.0);
  // The tilt foreshortens depth, so fit the span into roughly 60% of the viewport height.
  const zoom = clamp(zoomForSpan(span, viewportPx * 0.95, centre.lat), 9, 16.5);
  return { center: [centre.lon, centre.lat], zoom, bearing, pitch: CAMERA_PITCH };
}

export function formatChainageKm(chainageM: number): string {
  return `km ${(chainageM / 1000).toFixed(1)}`;
}

export function formatAgo(nowMs: number, thenMs: number): string {
  const s = Math.max(0, Math.round((nowMs - thenMs) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.floor(m / 60)} h ago`;
}
