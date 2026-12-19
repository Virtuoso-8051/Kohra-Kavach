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

export type VehicleKind = 'CAR' | 'TRUCK' | 'BUS' | 'TWO_WHEELER';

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
  /** Speed of the previous sample (braking = speed dropping). */
  prevSpeedMps: number;
  /** Longitudinal acceleration reported with the sample (0 when unknown). */
  accelMps2: number;
  chainageM: number;
  src: 'phone' | 'ghost' | 'telematics' | 'ops';
  demo: boolean;
  crashed: boolean;
  vclass: VehicleKind;
}

export interface VehicleSample {
  sid: string;
  corridor: string;
  cw: string;
  chainageM: number;
  lat: number;
  lon: number;
  speedMps: number;
  accelMps2?: number | undefined;
  /** Heading if known (phones); otherwise derived from movement or the road direction. */
  headingDeg?: number | undefined;
  /** Road bearing at the chainage, used when neither heading nor movement is available. */
  roadBearingDeg?: number | undefined;
  src: VehicleTrack['src'];
  demo: boolean;
  crashed?: boolean | undefined;
  vclass?: VehicleKind | undefined;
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
      prevSpeedMps: s.speedMps,
      accelMps2: s.accelMps2 ?? 0,
      chainageM: s.chainageM,
      src: s.src,
      demo: s.demo,
      crashed: s.crashed ?? false,
      vclass: s.vclass ?? 'CAR',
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
    prevSpeedMps: prev.speedMps,
    accelMps2: s.accelMps2 ?? 0,
    chainageM: s.chainageM,
    src: s.src,
    demo: s.demo,
    crashed: s.crashed ?? prev.crashed,
    vclass: s.vclass ?? prev.vclass,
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
      return { widthM: 70, alpha: 26, label: 'Shallow' };
    case 'MODERATE':
      return { widthM: 100, alpha: 42, label: 'Moderate' };
    case 'DENSE':
      return { widthM: 140, alpha: 64, label: 'Dense' };
    case 'VERY_DENSE':
      return { widthM: 190, alpha: 90, label: 'Very dense' };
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

// ---------------------------------------------------------------------------------------------
// Render-ready vehicles, composite 3D shapes
// ---------------------------------------------------------------------------------------------

/** A vehicle at one instant, from live tracks or from the replay buffer. */
export interface RenderVehicle {
  sid: string;
  lat: number;
  lon: number;
  headingDeg: number;
  speedMps: number;
  src: VehicleTrack['src'];
  vclass: VehicleKind;
  crashed: boolean;
  demo: boolean;
  corridor: string;
  cw: string;
  chainageM: number;
  /** Speed of the previous sample and reported acceleration (braking detection). */
  prevSpeedMps: number;
  accelMps2: number;
}

export function renderVehicleOf(t: VehicleTrack, nowMs: number): RenderVehicle {
  const p = poseAt(t, nowMs);
  return {
    sid: t.sid,
    lat: p.lat,
    lon: p.lon,
    headingDeg: p.headingDeg,
    speedMps: t.speedMps,
    src: t.src,
    vclass: t.vclass,
    crashed: t.crashed,
    demo: t.demo,
    corridor: t.corridor,
    cw: t.cw,
    chainageM: t.chainageM,
    prevSpeedMps: t.prevSpeedMps,
    accelMps2: t.accelMps2,
  };
}

/** One box of a vehicle, in vehicle space (metres: along = forward, across = right, z up). */
export interface PartSpec {
  name: 'body' | 'cabin' | 'cargo' | 'wheel' | 'head' | 'tail' | 'roof';
  a0: number;
  a1: number;
  c0: number;
  c1: number;
  z0: number;
  z1: number;
}

export const VEHICLE_SIZE: Record<VehicleKind, { length: number; width: number }> = {
  CAR: { length: 4.6, width: 1.9 },
  TRUCK: { length: 10.5, width: 2.5 },
  BUS: { length: 11.5, width: 2.6 },
  TWO_WHEELER: { length: 2.0, width: 0.8 },
};

/**
 * A vehicle as a handful of boxes: chassis, cabin, lights and wheels (cars), a cab plus a tall
 * cargo box (trucks), a long glazed body (buses). `detail` adds wheels and lamps (close zoom only).
 */
export function vehicleSpecs(kind: VehicleKind, detail: boolean): PartSpec[] {
  const { length: L, width: W } = VEHICLE_SIZE[kind];
  const h = L / 2;
  const w = W / 2;
  const lamps = (z0: number, z1: number): PartSpec[] =>
    detail
      ? [
          { name: 'head', a0: h - 0.15, a1: h, c0: -w + 0.1, c1: -w + 0.45, z0, z1 },
          { name: 'head', a0: h - 0.15, a1: h, c0: w - 0.45, c1: w - 0.1, z0, z1 },
          { name: 'tail', a0: -h, a1: -h + 0.12, c0: -w + 0.1, c1: -w + 0.45, z0, z1 },
          { name: 'tail', a0: -h, a1: -h + 0.12, c0: w - 0.45, c1: w - 0.1, z0, z1 },
        ]
      : [];
  const wheels = (aPos: number[], rad: number): PartSpec[] =>
    detail
      ? aPos.flatMap((a) => [
          {
            name: 'wheel' as const,
            a0: a - rad,
            a1: a + rad,
            c0: -w - 0.02,
            c1: -w + 0.28,
            z0: 0,
            z1: rad * 2,
          },
          {
            name: 'wheel' as const,
            a0: a - rad,
            a1: a + rad,
            c0: w - 0.28,
            c1: w + 0.02,
            z0: 0,
            z1: rad * 2,
          },
        ])
      : [];
  switch (kind) {
    case 'CAR':
      return [
        { name: 'body', a0: -h, a1: h, c0: -w, c1: w, z0: 0.3, z1: 0.95 },
        {
          name: 'cabin',
          a0: -h * 0.55,
          a1: h * 0.3,
          c0: -w * 0.86,
          c1: w * 0.86,
          z0: 0.95,
          z1: 1.5,
        },
        ...lamps(0.55, 0.8),
        ...wheels([-h * 0.62, h * 0.62], 0.32),
      ];
    case 'TRUCK':
      return [
        { name: 'body', a0: -h, a1: h, c0: -w * 0.9, c1: w * 0.9, z0: 0.5, z1: 1.0 },
        { name: 'cabin', a0: h - 2.3, a1: h, c0: -w, c1: w, z0: 1.0, z1: 2.9 },
        { name: 'cargo', a0: -h, a1: h - 2.5, c0: -w, c1: w, z0: 1.0, z1: 3.6 },
        ...lamps(0.7, 1.0),
        ...wheels([-h * 0.7, -h * 0.4, h * 0.65], 0.5),
      ];
    case 'BUS':
      return [
        { name: 'body', a0: -h, a1: h, c0: -w, c1: w, z0: 0.45, z1: 1.6 },
        { name: 'cabin', a0: -h + 0.3, a1: h - 0.3, c0: -w * 0.94, c1: w * 0.94, z0: 1.6, z1: 3.0 },
        { name: 'roof', a0: -h + 0.3, a1: h - 0.3, c0: -w * 0.9, c1: w * 0.9, z0: 3.0, z1: 3.15 },
        ...lamps(0.7, 1.0),
        ...wheels([-h * 0.6, h * 0.62], 0.5),
      ];
    case 'TWO_WHEELER':
      return [
        { name: 'body', a0: -h, a1: h, c0: -w * 0.5, c1: w * 0.5, z0: 0.35, z1: 0.9 },
        { name: 'cabin', a0: -h * 0.4, a1: h * 0.1, c0: -w * 0.6, c1: w * 0.6, z0: 0.9, z1: 1.7 },
        ...(detail
          ? [{ name: 'head' as const, a0: h - 0.1, a1: h, c0: -0.15, c1: 0.15, z0: 0.7, z1: 0.9 }]
          : []),
      ];
  }
}

/** Closed rectangle ring [lon, lat][] of a part, at `scale` (far-zoom enlargement) around the vehicle. */
export function partRing(
  lat: number,
  lon: number,
  headingDeg: number,
  p: Pick<PartSpec, 'a0' | 'a1' | 'c0' | 'c1'>,
  scale: number,
): [number, number][] {
  const h = (headingDeg * Math.PI) / 180;
  const fx = Math.sin(h);
  const fy = Math.cos(h);
  const rx = Math.cos(h);
  const ry = -Math.sin(h);
  const cosLat = Math.max(0.01, Math.cos((lat * Math.PI) / 180));
  const corner = (a: number, c: number): [number, number] => {
    const x = (a * fx + c * rx) * scale;
    const y = (a * fy + c * ry) * scale;
    return [lon + x / (M_PER_DEG_LAT * cosLat), lat + y / M_PER_DEG_LAT];
  };
  return [corner(p.a0, p.c0), corner(p.a0, p.c1), corner(p.a1, p.c1), corner(p.a1, p.c0)];
}

// ---------------------------------------------------------------------------------------------
// Camera smoothing
// ---------------------------------------------------------------------------------------------

/** Frame-rate independent smoothing factor: reaches ~63% of the way in `tauS` seconds. */
export function smoothingK(dtS: number, tauS: number): number {
  return 1 - Math.exp(-Math.max(0, dtS) / Math.max(1e-3, tauS));
}

export interface QueueView {
  center: [number, number];
  bearing: number;
  zoom: number;
  pitch: number;
}

/**
 * Camera for inspecting a queue: centred on the middle of tail..head, looking along the direction
 * of travel from upstream (towards the queue, as an approaching driver would see it), zoomed to fit.
 */
export function queueView(
  pointAt: (m: number) => { lat: number; lon: number; bearingDeg: number },
  tailM: number,
  headM: number,
): QueueView {
  const lengthM = Math.max(60, headM - tailM);
  const mid = pointAt((tailM + headM) / 2);
  const back = pointAt(Math.max(0, tailM - 120));
  const zoom = clamp(17.6 - Math.log2(lengthM / 90), 14.6, 17.6);
  return { center: [mid.lon, mid.lat], bearing: back.bearingDeg, zoom, pitch: 62 };
}

// ---------------------------------------------------------------------------------------------
// Live dots: state of each protected vehicle
// ---------------------------------------------------------------------------------------------

export type DotState = 'moving' | 'braking' | 'stopped' | 'warned';

/** Below this speed a vehicle counts as stopped (same as the detector stop threshold). */
export const DOT_STOPPED_MPS = 1;
/** Deceleration (reported, or from the speed drop between samples) that counts as braking. */
export const DOT_BRAKING_MPS2 = 1.5;
/** How far upstream of a hazard tail approaching vehicles are being warned (the warning wave reach). */
export const WARN_REACH_M = 3000;

export interface HazardSpan {
  hazardId: string;
  corridor: string;
  cw: string;
  tailChainageM: number;
  reporterSids?: readonly string[] | undefined;
}

/** Vehicles currently warned: approaching an active hazard within WARN_REACH_M, or one of its reporters. */
export function warnedSids(
  vehicles: ReadonlyArray<Pick<RenderVehicle, 'sid' | 'corridor' | 'cw' | 'chainageM'>>,
  hazards: readonly HazardSpan[],
  reachM = WARN_REACH_M,
): Set<string> {
  const out = new Set<string>();
  if (hazards.length === 0) return out;
  for (const h of hazards) for (const sid of h.reporterSids ?? []) out.add(sid);
  for (const v of vehicles) {
    for (const h of hazards) {
      if (v.corridor !== h.corridor || v.cw !== h.cw) continue;
      const d = h.tailChainageM - v.chainageM;
      if (d >= 0 && d <= reachM) {
        out.add(v.sid);
        break;
      }
    }
  }
  return out;
}

/** Stopped beats braking beats warned beats moving (the most urgent state is shown). */
export function dotState(
  v: Pick<RenderVehicle, 'sid' | 'speedMps' | 'prevSpeedMps' | 'accelMps2' | 'crashed'>,
  warned: ReadonlySet<string>,
): DotState {
  if (v.crashed || v.speedMps < DOT_STOPPED_MPS) return 'stopped';
  const drop = v.prevSpeedMps - v.speedMps;
  if (v.accelMps2 <= -DOT_BRAKING_MPS2 || drop >= DOT_BRAKING_MPS2) return 'braking';
  if (warned.has(v.sid)) return 'warned';
  return 'moving';
}

export const DOT_COLORS: Record<DotState, [number, number, number]> = {
  moving: [22, 163, 74],
  warned: [245, 158, 11],
  braking: [234, 88, 12],
  stopped: [220, 38, 38],
};

/** A virtual (Ghost Fleet) vehicle: drawn hollow, never presented as a real phone. */
export function isVirtual(v: Pick<RenderVehicle, 'src' | 'demo'>): boolean {
  return v.src === 'ghost' || v.demo;
}

// ---------------------------------------------------------------------------------------------
// Camera: fit a bbox or a stretch of road
// ---------------------------------------------------------------------------------------------

/** Tilted camera over a bbox, zoomed so it fills the viewport (pitch foreshortens the depth). */
export function bboxView(
  bbox: readonly [number, number, number, number],
  viewportW: number,
  viewportH: number,
  pitch = 50,
  bearing = 0,
): CameraView {
  const [w, s, e, n] = bbox;
  const lat = (s + n) / 2;
  const spanX = (e - w) * M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
  const spanY = (n - s) * M_PER_DEG_LAT;
  const zx = zoomForSpan(Math.max(200, spanX), viewportW * 0.9, lat);
  const zy = zoomForSpan(Math.max(200, spanY), viewportH * 0.75, lat);
  return { center: [(w + e) / 2, lat], zoom: clamp(Math.min(zx, zy), 9, 17.5), bearing, pitch };
}

/**
 * Camera over a stretch of road (e.g. the Ghost Fleet window): centred on it, looking along the
 * direction of travel, zoomed so the stretch fits.
 */
export function stretchView(
  pointAt: (m: number) => { lat: number; lon: number; bearingDeg: number },
  fromM: number,
  toM: number,
  viewportPx: number,
  pitch = 58,
): CameraView {
  const a = Math.min(fromM, toM);
  const b = Math.max(fromM, toM);
  const mid = pointAt((a + b) / 2);
  const p0 = pointAt(a);
  const p1 = pointAt(b);
  const bearing = initialBearingDeg(p0.lat, p0.lon, p1.lat, p1.lon);
  const span = Math.max(400, b - a);
  const zoom = clamp(zoomForSpan(span, viewportPx * 1.05, mid.lat), 9, 17);
  return { center: [mid.lon, mid.lat], zoom, bearing, pitch };
}

/** Chainage range covering most of a fleet (5th..95th percentile), padded; null if too few. */
export function fleetRange(chainages: readonly number[], padM = 250): [number, number] | null {
  if (chainages.length < 5) return null;
  return [Math.max(0, percentile(chainages, 0.05) - padM), percentile(chainages, 0.95) + padM];
}
