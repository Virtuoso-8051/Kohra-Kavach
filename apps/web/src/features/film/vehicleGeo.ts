/**
 * Vehicle bodies for the film, built in code so nothing depends on a third-party model or on any
 * real manufacturer's design. Each body is a smooth loft: rounded cross-sections swept from the
 * rear bumper to the nose, with a second loft for the glasshouse. Triangles are sorted into material
 * groups (paint, glass, dark trim) so paint can be clear-coated and glass can mirror the sky.
 * A vehicle faces +z, sits on y = 0 and is centred on x = 0, z = 0.
 */
import * as THREE from 'three';
import type { VehicleKind } from './filmSim';

export const G_PAINT = 0;
export const G_GLASS = 1;
export const G_TRIM = 2;

type Pts = ReadonlyArray<readonly [number, number]>;

/** Smooth interpolation through control points (x ascending). */
function curve(pts: Pts, x: number): number {
  if (x <= pts[0]![0]) return pts[0]![1];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    if (x <= b[0]) {
      const t = (x - a[0]) / (b[0] - a[0]);
      const s = t * t * (3 - 2 * t);
      return a[1] + (b[1] - a[1]) * s;
    }
  }
  return pts[pts.length - 1]![1];
}

const spow = (v: number, e: number): number => Math.sign(v) * Math.pow(Math.abs(v), e);

interface Section {
  z: number;
  hw: number;
  y0: number;
  y1: number;
}

/**
 * Sweeps a rounded section (superellipse, exponents nSide across and nTop upward) along the given
 * stations and closes both ends. `groupOf` sorts every quad into a material group.
 */
function loft(
  stations: readonly Section[],
  ring: number,
  nSide: number,
  nTop: number,
  groupOf: (u: number, phi: number, y: number) => number,
  underside: boolean,
): THREE.BufferGeometry {
  const S = stations.length;
  const R = ring + 1;
  const pos: number[] = [];
  for (const st of stations) {
    for (let j = 0; j < R; j++) {
      const phi = (j / ring) * Math.PI;
      pos.push(
        st.hw * spow(Math.cos(phi), 2 / nSide),
        st.y0 + (st.y1 - st.y0) * Math.pow(Math.max(0, Math.sin(phi)), 2 / nTop),
        st.z,
      );
    }
  }
  const idx: number[][] = [[], [], []];
  for (let i = 0; i < S - 1; i++) {
    const u = (i + 0.5) / (S - 1);
    for (let j = 0; j < ring; j++) {
      const a = i * R + j;
      const b = a + 1;
      const c = a + R;
      const d = c + 1;
      const phi = ((j + 0.5) / ring) * Math.PI;
      const y = (pos[a * 3 + 1]! + pos[b * 3 + 1]! + pos[c * 3 + 1]! + pos[d * 3 + 1]!) / 4;
      idx[groupOf(u, phi, y)]!.push(a, b, c, b, d, c);
    }
    if (underside) {
      const a = i * R;
      const b = i * R + ring;
      idx[G_TRIM]!.push(a, a + R, b, b, a + R, b + R);
    }
  }
  // End caps: a fan to the section centre.
  for (const end of [0, S - 1]) {
    const st = stations[end]!;
    const centre = pos.length / 3;
    pos.push(0, (st.y0 + st.y1) / 2, st.z);
    for (let j = 0; j < ring; j++) {
      const a = end * R + j;
      const b = a + 1;
      if (end === 0) idx[G_PAINT]!.push(centre, b, a);
      else idx[G_PAINT]!.push(centre, a, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const all: number[] = [];
  idx.forEach((list, g) => {
    if (list.length === 0) return;
    geo.addGroup(all.length, list.length, g);
    for (const v of list) all.push(v);
  });
  geo.setIndex(all);
  geo.computeVertexNormals();
  return geo;
}

export interface BodyDef {
  readonly len: number;
  readonly wid: number;
  readonly hei: number;
  /** Underside height in the middle of the car. */
  readonly floor: number;
  /** Beltline (top of the lower body) as a fraction of `belt`, rear (0) to nose (1). */
  readonly belt: number;
  readonly beltPts: Pts;
  /** Glasshouse: start and end along the body, rear and front ramp fractions. */
  readonly glass: readonly [g0: number, g1: number, rearRamp: number, frontRamp: number];
  /** Roundness of the lower body section (higher is boxier). */
  readonly box: number;
  /** Plan-view taper towards the ends, 0..0.3. */
  readonly taper: number;
  /** Dark cladding up to this height (0 for none). */
  readonly cladding: number;
  /** Glass only ahead of this glasshouse fraction (panel van, truck cab); 0 for all round. */
  readonly glassFrom: number;
  /** Pillars: glasshouse fractions painted in trim. */
  readonly pillars: readonly number[];
  readonly wheelR: number;
  /** Axle positions as fractions of the length from the rear. */
  readonly axles: readonly number[];
  /** Twin rear wheels (truck). */
  readonly dualRear?: boolean;
}

const SEDAN: BodyDef = {
  len: 4.6,
  wid: 1.82,
  hei: 1.46,
  floor: 0.19,
  belt: 0.9,
  beltPts: [
    [0, 0.82],
    [0.04, 0.98],
    [0.18, 1.02],
    [0.66, 0.99],
    [0.82, 0.9],
    [0.95, 0.8],
    [1, 0.7],
  ],
  glass: [0.115, 0.7, 0.27, 0.3],
  box: 4.4,
  taper: 0.13,
  cladding: 0.31,
  glassFrom: 0,
  pillars: [0.5],
  wheelR: 0.33,
  axles: [0.2, 0.8],
};

export const BODIES: Record<VehicleKind, BodyDef> = {
  sedan: SEDAN,
  hatch: {
    ...SEDAN,
    len: 4.0,
    wid: 1.76,
    hei: 1.5,
    belt: 0.95,
    beltPts: [
      [0, 0.84],
      [0.05, 0.99],
      [0.6, 0.98],
      [0.78, 0.88],
      [0.94, 0.76],
      [1, 0.66],
    ],
    glass: [0.035, 0.7, 0.15, 0.3],
    pillars: [0.26, 0.6],
    wheelR: 0.31,
    axles: [0.18, 0.8],
  },
  suv: {
    ...SEDAN,
    len: 4.8,
    wid: 1.94,
    hei: 1.76,
    floor: 0.29,
    belt: 1.1,
    beltPts: [
      [0, 0.86],
      [0.04, 0.99],
      [0.64, 0.99],
      [0.78, 0.94],
      [0.95, 0.86],
      [1, 0.74],
    ],
    glass: [0.03, 0.68, 0.13, 0.24],
    box: 4.4,
    taper: 0.12,
    cladding: 0.46,
    pillars: [0.24, 0.6],
    wheelR: 0.38,
    axles: [0.19, 0.8],
  },
  van: {
    ...SEDAN,
    len: 5.2,
    wid: 2.0,
    hei: 2.3,
    floor: 0.3,
    belt: 1.22,
    beltPts: [
      [0, 0.95],
      [0.03, 1.0],
      [0.84, 1.0],
      [0.94, 0.9],
      [1, 0.72],
    ],
    glass: [0.015, 0.9, 0.04, 0.16],
    box: 5.2,
    taper: 0.08,
    cladding: 0.4,
    glassFrom: 0.7,
    pillars: [],
    wheelR: 0.36,
    axles: [0.2, 0.8],
  },
  bus: {
    ...SEDAN,
    len: 11.4,
    wid: 2.5,
    hei: 3.2,
    floor: 0.34,
    belt: 1.5,
    beltPts: [
      [0, 0.96],
      [0.02, 1.0],
      [0.98, 1.0],
      [1, 0.96],
    ],
    glass: [0.006, 0.994, 0.02, 0.035],
    box: 6.5,
    taper: 0.04,
    cladding: 0.52,
    pillars: [0.14, 0.25, 0.36, 0.47, 0.58, 0.69, 0.8, 0.9],
    wheelR: 0.5,
    axles: [0.24, 0.84],
  },
  // The truck's loft is its cab; the load box and chassis are added by the builder.
  truck: {
    ...SEDAN,
    len: 2.5,
    wid: 2.46,
    hei: 3.0,
    floor: 0.62,
    belt: 1.86,
    beltPts: [
      [0, 1.0],
      [0.9, 1.0],
      [1, 0.94],
    ],
    glass: [0.2, 0.985, 0.1, 0.1],
    box: 6,
    taper: 0.05,
    cladding: 0.95,
    glassFrom: 0.42,
    pillars: [],
    wheelR: 0.52,
    axles: [0.5],
  },
};

/** Overall size of each vehicle (the truck is cab plus load box). */
export const TRUCK_LEN = 9.6;
export const TRUCK_BOX = { len: 6.9, wid: 2.5, y0: 1.18, y1: 3.92 } as const;

export function sizeOf(kind: VehicleKind): { len: number; wid: number; hei: number } {
  if (kind === 'truck') return { len: TRUCK_LEN, wid: TRUCK_BOX.wid, hei: TRUCK_BOX.y1 };
  const b = BODIES[kind];
  return { len: b.len, wid: b.wid, hei: b.hei };
}

/** Half-width of the lower body at fraction u along its length. */
export function halfWidthAt(def: BodyDef, u: number): number {
  const e = Math.abs(2 * u - 1);
  const tip = e > 0.93 ? 0.88 + 0.12 * Math.sqrt(Math.max(0, 1 - ((e - 0.93) / 0.07) ** 2)) : 1;
  return (def.wid / 2) * (1 - def.taper * Math.pow(e, 3.2)) * tip;
}

export function beltAt(def: BodyDef, u: number): number {
  return def.belt * curve(def.beltPts, u);
}

function stationsU(n: number): number[] {
  // Denser towards the ends, where the nose and tail curve.
  const out: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    out.push(0.5 - 0.5 * Math.cos(Math.PI * t) * 0.35 + (t - 0.5) * 0.65);
  }
  out[0] = 0;
  out[n] = 1;
  return out;
}

const cache = new Map<VehicleKind, { body: THREE.BufferGeometry; glass: THREE.BufferGeometry }>();

/** Lower body and glasshouse geometry of a vehicle kind (shared by every instance). */
export function bodyGeometry(kind: VehicleKind): {
  body: THREE.BufferGeometry;
  glass: THREE.BufferGeometry;
} {
  const hit = cache.get(kind);
  if (hit) return hit;
  const def = BODIES[kind];
  const L = def.len;
  const us = stationsU(kind === 'bus' ? 64 : 44);
  const lower: Section[] = us.map((u) => {
    const e = Math.abs(2 * u - 1);
    const lift = e > 0.8 ? ((e - 0.8) / 0.2) ** 2 * 0.07 : 0;
    return { z: (u - 0.5) * L, hw: halfWidthAt(def, u), y0: def.floor + lift, y1: beltAt(def, u) };
  });
  const body = loft(
    lower,
    28,
    def.box,
    def.box * 0.8,
    (_u, _phi, y) => (y < def.cladding ? G_TRIM : G_PAINT),
    true,
  );

  const [g0, g1, rr, fr] = def.glass;
  const upper: Section[] = [];
  const gs = kind === 'bus' ? 72 : 40;
  for (let i = 0; i <= gs; i++) {
    const w = i / gs;
    const u = g0 + (g1 - g0) * w;
    const up = Math.min(1, w / rr);
    const down = Math.min(1, (1 - w) / fr);
    const sh = Math.min(up * up * (3 - 2 * up), down * down * (3 - 2 * down));
    const belt = beltAt(def, u);
    const crown = 1 - 0.035 * (2 * w - 1) ** 2;
    upper.push({
      z: (u - 0.5) * L,
      hw: halfWidthAt(def, u) * (0.955 - 0.05 * sh),
      y0: belt - 0.05,
      y1: belt - 0.04 + (def.hei * crown - belt + 0.04) * sh,
    });
  }
  const roofLo = Math.PI * (kind === 'bus' ? 0.165 : 0.27);
  const glass = loft(
    upper,
    24,
    kind === 'bus' || kind === 'truck' || kind === 'van' ? 4.2 : 2.9,
    kind === 'bus' ? 5 : 3.4,
    (w, phi) => {
      const side = phi < roofLo || phi > Math.PI - roofLo;
      const onRamp = w < rr * 0.9 || w > 1 - fr * 0.9;
      if (!side && !onRamp) return G_PAINT;
      if (def.glassFrom > 0 && w < def.glassFrom) return G_PAINT;
      if (side && def.pillars.some((p) => Math.abs(w - p) < (kind === 'bus' ? 0.008 : 0.022)))
        return G_TRIM;
      // A painted sill under the glass and a painted header above it.
      if (side && (phi < 0.05 || phi > Math.PI - 0.05)) return G_PAINT;
      return G_GLASS;
    },
    false,
  );
  const out = { body, glass };
  cache.set(kind, out);
  return out;
}

let alloy: THREE.CanvasTexture | null = null;

/** Wheel face: a dark tyre wall with a five-spoke alloy, so rotation is visible. */
export function alloyTexture(): THREE.CanvasTexture {
  if (alloy) return alloy;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#15171a';
  g.fillRect(0, 0, 256, 256);
  g.translate(128, 128);
  g.fillStyle = '#0d0e10';
  g.beginPath();
  g.arc(0, 0, 92, 0, Math.PI * 2);
  g.fill();
  const rim = g.createRadialGradient(0, 0, 10, 0, 0, 92);
  rim.addColorStop(0, '#f1f3f5');
  rim.addColorStop(1, '#9aa1a9');
  g.strokeStyle = rim;
  g.lineWidth = 9;
  g.beginPath();
  g.arc(0, 0, 87, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = rim;
  for (let i = 0; i < 5; i++) {
    g.save();
    g.rotate((i / 5) * Math.PI * 2);
    g.beginPath();
    g.moveTo(-9, -8);
    g.lineTo(-15, -84);
    g.lineTo(15, -84);
    g.lineTo(9, -8);
    g.closePath();
    g.fill();
    g.restore();
  }
  g.beginPath();
  g.arc(0, 0, 21, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#5c636b';
  g.beginPath();
  g.arc(0, 0, 8, 0, Math.PI * 2);
  g.fill();
  alloy = new THREE.CanvasTexture(c);
  alloy.colorSpace = THREE.SRGBColorSpace;
  alloy.anisotropy = 4;
  return alloy;
}

let wheelGeo: THREE.CylinderGeometry | null = null;

/** Unit wheel (radius 1, width 1) lying along x; scale it per vehicle. */
export function wheelGeometry(): THREE.CylinderGeometry {
  if (!wheelGeo) {
    wheelGeo = new THREE.CylinderGeometry(1, 1, 1, 30, 1, false);
    wheelGeo.rotateZ(Math.PI / 2);
  }
  return wheelGeo;
}
