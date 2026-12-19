/**
 * Builds one film vehicle as a plain three.js group: clear-coated paint, tinted glass that mirrors
 * the sky, alloy wheels that turn, emissive lamps with halos that punch through the fog, wet-road
 * streaks and a soft contact shadow. The scene drives it through `drive()` each frame.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { VehicleKind } from './filmSim';
import {
  BODIES,
  TRUCK_BOX,
  TRUCK_LEN,
  alloyTexture,
  beltAt,
  bodyGeometry,
  halfWidthAt,
  sizeOf,
  wheelGeometry,
  type BodyDef,
} from './vehicleGeo';
import { glowTexture, shadowTexture, stripeTexture } from './textures';

const paints = new Map<string, THREE.MeshPhysicalMaterial>();

function paint(color: string): THREE.MeshPhysicalMaterial {
  let m = paints.get(color);
  if (!m) {
    const c = new THREE.Color(color);
    const hsl = { h: 0, s: 0, l: 0 };
    c.getHSL(hsl);
    // Light solid colours are less metallic than dark metallic paints.
    m = new THREE.MeshPhysicalMaterial({
      color: c,
      metalness: hsl.l > 0.7 ? 0.05 : 0.28,
      roughness: hsl.l > 0.7 ? 0.45 : 0.4,
      clearcoat: 0.7,
      clearcoatRoughness: 0.1,
      envMapIntensity: 0.6,
    });
    paints.set(color, m);
  }
  return m;
}

let shared: {
  glass: THREE.MeshPhysicalMaterial;
  trim: THREE.MeshStandardMaterial;
  wheel: THREE.MeshStandardMaterial;
  head: THREE.MeshStandardMaterial;
  plate: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
  box: THREE.MeshStandardMaterial;
  shadow: THREE.MeshBasicMaterial;
  tape: THREE.MeshStandardMaterial;
} | null = null;

function mats(): NonNullable<typeof shared> {
  if (shared) return shared;
  shared = {
    glass: new THREE.MeshPhysicalMaterial({
      color: '#0a1016',
      metalness: 0.25,
      roughness: 0.05,
      clearcoat: 1,
      clearcoatRoughness: 0.02,
      envMapIntensity: 1.1,
    }),
    trim: new THREE.MeshStandardMaterial({ color: '#15171a', roughness: 0.72, metalness: 0.1 }),
    wheel: new THREE.MeshStandardMaterial({
      map: alloyTexture(),
      roughness: 0.5,
      metalness: 0.35,
    }),
    head: new THREE.MeshStandardMaterial({
      color: '#ffffff',
      emissive: '#fff1d2',
      emissiveIntensity: 7,
    }),
    plate: new THREE.MeshStandardMaterial({ color: '#f4f4ef', roughness: 0.6 }),
    metal: new THREE.MeshStandardMaterial({ color: '#8d949c', roughness: 0.4, metalness: 0.8 }),
    box: new THREE.MeshStandardMaterial({ color: '#d9dde2', roughness: 0.62, metalness: 0.1 }),
    shadow: new THREE.MeshBasicMaterial({
      map: shadowTexture(),
      color: '#0a0d12',
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      fog: false,
    }),
    tape: new THREE.MeshStandardMaterial({ map: stripeTexture(), roughness: 0.35 }),
  };
  return shared;
}

const box = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return g;
};

function wheelUvFix(g: THREE.CylinderGeometry): THREE.BufferGeometry {
  // The tread samples the dark corner of the wheel-face texture, so one material covers the wheel.
  const out = g.clone();
  const uv = out.getAttribute('uv') as THREE.BufferAttribute;
  const side = (30 + 1) * 2;
  for (let i = 0; i < side; i++) uv.setXY(i, 0.02, 0.02);
  uv.needsUpdate = true;
  return out;
}

let wheelG: THREE.BufferGeometry | null = null;
let arcG: THREE.CircleGeometry | null = null;

export interface VehicleState {
  /** Speed (m/s) and acceleration (m/s2) for wheels, pitch and brake lamps. */
  v: number;
  a: number;
  /** Distance travelled, for wheel rotation. */
  s: number;
  /** 0..1 brake-lamp level and hazard blink level. */
  brake: number;
  hazard: number;
  /** Camera distance and fog density, for lamp halos. */
  camDist: number;
  fogDensity: number;
}

export interface BuiltVehicle {
  readonly group: THREE.Group;
  /** Inner group that pitches and yaws on top of the road position. */
  readonly body: THREE.Group;
  readonly len: number;
  readonly wid: number;
  readonly hei: number;
  /** Where a phone sits (dashboard), in vehicle coordinates. */
  readonly phone: THREE.Vector3;
  drive(st: VehicleState): void;
  dispose(): void;
}

interface Lamps {
  tail: THREE.BufferGeometry[];
  head: THREE.BufferGeometry[];
  hazard: THREE.BufferGeometry[];
  trim: THREE.BufferGeometry[];
  plate: THREE.BufferGeometry[];
  tailPos: THREE.Vector3[];
  headPos: THREE.Vector3[];
  hazardPos: THREE.Vector3[];
}

function carLamps(def: BodyDef, kind: VehicleKind): Lamps {
  const L = def.len;
  const rearHw = halfWidthAt(def, 0.004);
  const frontHw = halfWidthAt(def, 0.996);
  const rearTop = beltAt(def, 0);
  const frontTop = beltAt(def, 1);
  const y0 = def.floor + 0.07;
  const zr = -L / 2;
  const zf = L / 2;
  const tall = kind === 'bus' || kind === 'van';
  const ty = tall ? y0 + 0.62 : y0 + (rearTop - y0) * 0.74;
  const hy = y0 + (frontTop - y0) * (kind === 'truck' ? 0.3 : tall ? 0.42 : 0.7);
  const tx = rearHw * (tall ? 0.86 : 0.7);
  const hx = frontHw * 0.7;
  const lamps: Lamps = {
    tail: tall
      ? [box(0.17, 0.5, 0.08, -tx, ty, zr), box(0.17, 0.5, 0.08, tx, ty, zr)]
      : [
          box(rearHw * 1.5, 0.05, 0.07, 0, ty, zr),
          box(0.34, 0.13, 0.08, -tx, ty, zr),
          box(0.34, 0.13, 0.08, tx, ty, zr),
        ],
    head: [box(0.38, 0.1, 0.08, -hx, hy, zf), box(0.38, 0.1, 0.08, hx, hy, zf)],
    hazard: [
      box(0.1, 0.1, 0.08, -tx - 0.24, ty - (tall ? 0.34 : 0), zr),
      box(0.1, 0.1, 0.08, tx + 0.24, ty - (tall ? 0.34 : 0), zr),
      box(0.1, 0.08, 0.08, -hx - 0.26, hy, zf),
      box(0.1, 0.08, 0.08, hx + 0.26, hy, zf),
    ],
    trim: [
      // Grille and lower intake.
      box(frontHw * 1.05, (frontTop - y0) * 0.3, 0.06, 0, y0 + (frontTop - y0) * 0.22, zf),
      box(rearHw * 1.2, 0.09, 0.05, 0, y0 + 0.06, zr),
    ],
    plate: [
      box(0.5, 0.115, 0.03, 0, y0 + (rearTop - y0) * 0.36, zr - 0.02),
      box(0.5, 0.115, 0.03, 0, y0 + (frontTop - y0) * 0.5, zf + 0.025),
    ],
    tailPos: [new THREE.Vector3(-tx, ty, zr - 0.1), new THREE.Vector3(tx, ty, zr - 0.1)],
    headPos: [new THREE.Vector3(-hx, hy, zf + 0.1), new THREE.Vector3(hx, hy, zf + 0.1)],
    hazardPos: [
      new THREE.Vector3(-tx - 0.2, ty, zr - 0.12),
      new THREE.Vector3(tx + 0.2, ty, zr - 0.12),
    ],
  };
  // Door mirrors.
  const [g0, g1, , fr] = def.glass;
  const um = g1 - (g1 - g0) * fr * 0.72;
  const mz = (um - 0.5) * L;
  const mx = halfWidthAt(def, um) + 0.07;
  const my = beltAt(def, um) + 0.07;
  if (kind !== 'bus') {
    lamps.trim.push(box(0.16, 0.1, 0.07, -mx, my, mz), box(0.16, 0.1, 0.07, mx, my, mz));
  } else {
    lamps.trim.push(
      box(0.1, 0.34, 0.06, -mx - 0.12, def.hei - 0.9, L / 2 - 0.15),
      box(0.1, 0.34, 0.06, mx + 0.12, def.hei - 0.9, L / 2 - 0.15),
    );
  }
  return lamps;
}

export function buildVehicle(
  kind: VehicleKind,
  color: string,
  opts: { cabColor?: string } = {},
): BuiltVehicle {
  const m = mats();
  const def = BODIES[kind];
  const size = sizeOf(kind);
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const owned: THREE.Material[] = [];

  const tailMat = new THREE.MeshStandardMaterial({
    color: '#3a0607',
    emissive: '#ff1a14',
    emissiveIntensity: 1,
  });
  const hazardMat = new THREE.MeshStandardMaterial({
    color: '#5a3206',
    emissive: '#ffa21f',
    emissiveIntensity: 0,
  });
  owned.push(tailMat, hazardMat);

  // The lofted shell. For the truck it is the cab, pushed to the front of the chassis.
  const shell = new THREE.Group();
  const shellZ = kind === 'truck' ? TRUCK_LEN / 2 - def.len / 2 : 0;
  shell.position.z = shellZ;
  body.add(shell);
  const geo = bodyGeometry(kind);
  const shellPaint = paint(kind === 'truck' ? (opts.cabColor ?? '#b4421c') : color);
  shell.add(new THREE.Mesh(geo.body, [shellPaint, m.glass, m.trim]));
  shell.add(new THREE.Mesh(geo.glass, [shellPaint, m.glass, m.trim]));

  const lamps = carLamps(def, kind);
  const wheels: THREE.Mesh[] = [];
  wheelG ??= wheelUvFix(wheelGeometry());
  arcG ??= new THREE.CircleGeometry(1, 28);
  const R = def.wheelR;
  const tyreW = kind === 'truck' || kind === 'bus' ? 0.32 : 0.23;

  const addWheel = (x: number, z: number, w: number, parent: THREE.Object3D): void => {
    const wh = new THREE.Mesh(wheelG!, m.wheel);
    wh.scale.set(w, R, R);
    wh.position.set(x, R, z);
    parent.add(wh);
    wheels.push(wh);
  };

  if (kind === 'truck') {
    const zRear = -TRUCK_LEN / 2;
    const boxMat = paint(color);
    const load = new THREE.Mesh(
      new RoundedBoxGeometry(TRUCK_BOX.wid, TRUCK_BOX.y1 - TRUCK_BOX.y0, TRUCK_BOX.len, 3, 0.06),
      boxMat,
    );
    load.position.set(0, (TRUCK_BOX.y0 + TRUCK_BOX.y1) / 2, zRear + 0.04 + TRUCK_BOX.len / 2);
    body.add(load);
    const chassis = mergeGeometries([
      box(1.9, 0.42, TRUCK_LEN - 0.5, 0, 0.92, -0.1),
      // Rear under-run bar, mud flaps, door seam and lock rods, fuel tank.
      box(2.36, 0.13, 0.12, 0, 0.62, zRear + 0.02),
      box(0.62, 0.62, 0.04, -0.9, 0.52, zRear + 0.62),
      box(0.62, 0.62, 0.04, 0.9, 0.52, zRear + 0.62),
      box(0.025, TRUCK_BOX.y1 - TRUCK_BOX.y0 - 0.2, 0.02, 0, 2.55, zRear + 0.03),
      box(0.035, 2.5, 0.035, -0.62, 2.55, zRear + 0.015),
      box(0.035, 2.5, 0.035, 0.62, 2.55, zRear + 0.015),
      box(0.035, 2.5, 0.035, -1.08, 2.55, zRear + 0.015),
      box(0.035, 2.5, 0.035, 1.08, 2.55, zRear + 0.015),
      box(0.5, 0.5, 1.3, -1.02, 0.86, 1.3),
      box(0.5, 0.5, 1.3, 1.02, 0.86, 1.3),
    ]);
    body.add(new THREE.Mesh(chassis, m.trim));
    const tape = new THREE.Mesh(new THREE.PlaneGeometry(2.36, 0.11), m.tape);
    tape.rotation.y = Math.PI;
    tape.position.set(0, 1.25, zRear + 0.02);
    body.add(tape);
    lamps.tail = [
      box(0.34, 0.15, 0.08, -0.92, 0.84, zRear),
      box(0.34, 0.15, 0.08, 0.92, 0.84, zRear),
    ];
    lamps.hazard = [
      box(0.15, 0.15, 0.08, -0.62, 0.84, zRear),
      box(0.15, 0.15, 0.08, 0.62, 0.84, zRear),
      box(0.12, 0.1, 0.08, -1.05, 1.02, TRUCK_LEN / 2),
      box(0.12, 0.1, 0.08, 1.05, 1.02, TRUCK_LEN / 2),
    ];
    lamps.plate = [box(0.5, 0.115, 0.03, 0, 0.84, zRear - 0.01)];
    lamps.tailPos = [
      new THREE.Vector3(-0.92, 0.84, zRear - 0.1),
      new THREE.Vector3(0.92, 0.84, zRear - 0.1),
    ];
    lamps.hazardPos = [
      new THREE.Vector3(-0.62, 0.84, zRear - 0.12),
      new THREE.Vector3(0.62, 0.84, zRear - 0.12),
    ];
    // Head lamps and trim were laid out in cab coordinates: move them to the front of the truck.
    for (const g of [...lamps.head, ...lamps.trim]) g.translate(0, 0, shellZ);
    for (const p of lamps.headPos) p.z += shellZ;
    for (const z of [3.5, -2.2, -3.55]) {
      const w = z > 0 ? 0.34 : 0.58;
      const x = TRUCK_BOX.wid / 2 - w / 2 - 0.02;
      addWheel(-x, z, w, body);
      addWheel(x, z, w, body);
    }
  } else {
    const arches: THREE.BufferGeometry[] = [];
    for (const u of def.axles) {
      const z = (u - 0.5) * def.len;
      const hw = halfWidthAt(def, u);
      const x = Math.min(hw + 0.015, def.wid / 2) - tyreW / 2;
      addWheel(-x, z, tyreW, body);
      addWheel(x, z, tyreW, body);
      for (const sx of [-1, 1]) {
        const a = arcG!.clone();
        a.scale(R * 1.2, R * 1.2, 1);
        a.rotateY((sx * Math.PI) / 2);
        a.translate(sx * (hw - 0.012), R * 1.02, z);
        arches.push(a);
      }
    }
    body.add(new THREE.Mesh(mergeGeometries(arches), m.trim));
  }

  body.add(new THREE.Mesh(mergeGeometries(lamps.tail), tailMat));
  body.add(new THREE.Mesh(mergeGeometries(lamps.head), m.head));
  body.add(new THREE.Mesh(mergeGeometries(lamps.hazard), hazardMat));
  body.add(new THREE.Mesh(mergeGeometries(lamps.trim), m.trim));
  body.add(new THREE.Mesh(mergeGeometries(lamps.plate), m.plate));

  // Soft contact shadow: in fog the light is diffuse, so this is what a real shadow looks like.
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m.shadow);
  shadow.rotation.x = -Math.PI / 2;
  shadow.scale.set(size.wid * 1.55, size.len * 1.22, 1);
  shadow.position.y = 0.03;
  shadow.renderOrder = 1;
  group.add(shadow);

  const glow = glowTexture();
  const mkHalo = (p: THREE.Vector3, hex: string, scale: number, boost: number): THREE.Sprite => {
    const sm = new THREE.SpriteMaterial({
      map: glow,
      color: hex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    // Brighter than white, so the lamp blooms and stays a light against pale fog.
    sm.color.multiplyScalar(boost);
    owned.push(sm);
    const sp = new THREE.Sprite(sm);
    sp.position.copy(p);
    sp.scale.setScalar(scale);
    sp.renderOrder = 4;
    body.add(sp);
    return sp;
  };
  const tailHalos = lamps.tailPos.map((p) => mkHalo(p, '#ff2018', 1.5, 1.7));
  const headHalos = lamps.headPos.map((p) => mkHalo(p, '#fff6e2', 1.8, 2.4));
  const hazardHalos = lamps.hazardPos.map((p) => mkHalo(p, '#ffab24', 1.3, 1.9));

  const mkStreak = (p: THREE.Vector3, hex: string, len: number, dir: number): THREE.Mesh => {
    const sm = new THREE.MeshBasicMaterial({
      map: glow,
      color: hex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    owned.push(sm);
    const me = new THREE.Mesh(new THREE.PlaneGeometry(1.1, len), sm);
    me.rotation.x = -Math.PI / 2;
    me.position.set(p.x, 0.045, p.z + dir * len * 0.46);
    me.renderOrder = 2;
    group.add(me);
    return me;
  };
  const tailStreaks = lamps.tailPos.map((p) => mkStreak(p, '#ff2a20', 6, -1));
  const headStreaks = lamps.headPos.map((p) => mkStreak(p, '#fff1d6', 9, 1));

  const phone = new THREE.Vector3(
    0.38,
    kind === 'truck' ? 2.25 : beltAt(def, 0.66) + 0.16,
    kind === 'truck' ? TRUCK_LEN / 2 - 0.75 : (def.glass[1] - 0.5) * def.len - def.len * 0.13,
  );

  const drive = (st: VehicleState): void => {
    const spin = st.s / R;
    for (const w of wheels) w.rotation.x = spin;
    // Nose dips under braking; springs settle when stopped.
    body.rotation.x = THREE.MathUtils.clamp(-st.a * 0.0042, -0.012, 0.04);
    const att = Math.exp(-((st.fogDensity * st.camDist * 0.5) ** 2));
    tailMat.emissiveIntensity = 1.1 + st.brake * 9;
    hazardMat.emissiveIntensity = st.hazard * 9;
    for (const h of tailHalos) {
      (h.material as THREE.SpriteMaterial).opacity = (0.1 + st.brake * 0.6) * att;
      h.scale.setScalar(0.9 + st.brake * 1.0);
    }
    for (const h of headHalos) (h.material as THREE.SpriteMaterial).opacity = 0.7 * att;
    for (const h of hazardHalos)
      (h.material as THREE.SpriteMaterial).opacity = st.hazard * 0.8 * att;
    for (const s of tailStreaks)
      (s.material as THREE.MeshBasicMaterial).opacity = (0.06 + st.brake * 0.4) * att;
    for (const s of headStreaks) (s.material as THREE.MeshBasicMaterial).opacity = 0.3 * att;
  };

  const dispose = (): void => {
    for (const o of owned) o.dispose();
  };

  return { group, body, len: size.len, wid: size.wid, hei: size.hei, phone, drive, dispose };
}
