/**
 * Writes one playback time of a recorded side into instanced meshes. Vehicles are assembled from
 * simple parts, all instanced (a handful of draw calls for ~300 vehicles): bodies per class,
 * cabins / cabs / window bands, wheels, tail and head lamp bars, hazard blinkers and the blue Kavach
 * shield badge. Lamps also write soft glow points (tail, brake, head, hazard, Kavach alert) that
 * the scene draws with a thinner fog, because a lamp carries through fog further than a body does.
 * Two viewing aids: the strip of road each driver can actually see, and a blue under-glow for
 * every vehicle that has been warned.
 */
import { VEHICLE_FLAG } from '@kk/core/sim';
import type { VehicleClass } from '@kk/core/protocol';
import { Color, Euler, type InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three';
import { FRAME_DT_S, type SideRecording } from '../protocol';
import { frameAt } from '../playback';

export const LANE_W = 3.5;
export const WINDOW_BACK_M = 430;
export const WINDOW_FWD_M = 170;
const CLEARANCE = 0.28;

export const VEHICLE_CLASSES: readonly VehicleClass[] = ['CAR', 'TRUCK', 'BUS', 'TWO_WHEELER'];

const DIMS: Record<VehicleClass, { w: number; h: number; wheelR: number }> = {
  CAR: { w: 1.8, h: 1.55, wheelR: 0.33 },
  TRUCK: { w: 2.5, h: 3.3, wheelR: 0.55 },
  BUS: { w: 2.5, h: 3.2, wheelR: 0.52 },
  TWO_WHEELER: { w: 0.75, h: 1.35, wheelR: 0.34 },
};

const CAR_COLORS = [
  '#e6e9ee',
  '#5d6b7c',
  '#a8b0bb',
  '#2f3a48',
  '#9a3340',
  '#2c5d8f',
  '#c7c1b3',
].map((c) => new Color(c));
const TRUCK_TRAILERS = ['#d9dde3', '#c9702b', '#3c6e9e', '#b3b8c0'].map((c) => new Color(c));
const CAB_COLORS = ['#c9702b', '#2f5f8f', '#b0322f', '#3d7a52'].map((c) => new Color(c));
const BUS_COLORS = ['#d8a31a', '#c8402f', '#2f6db0'].map((c) => new Color(c));
const GLASS = new Color('#1d2631');
const RIDER = new Color('#c86a2c');
const TWO_W = new Color('#2f3844');
const WHEEL = new Color('#12161b');
const CRASH_RED = new Color('#ff2b36');
const LIGHT_IDLE = new Color(0.34, 0.02, 0.025);
const LIGHT_STOPPED = new Color(0.8, 0.04, 0.05);
const LIGHT_BRAKE = new Color(1.0, 0.05, 0.05);
const HEADLIGHT = new Color(1.0, 0.95, 0.72);
const AMBER_ON = new Color(1.0, 0.62, 0.0);
const AMBER_OFF = new Color(0.25, 0.12, 0.0);
const SHIELD_BLUE = new Color('#0e76ff');
const SHIELD_ALERT = new Color('#7fd1ff');

export interface FleetMeshes {
  readonly bodies: Record<VehicleClass, InstancedMesh>;
  readonly cabins: InstancedMesh;
  readonly wheels: InstancedMesh;
  readonly lights: InstancedMesh;
  readonly headlights: InstancedMesh;
  /** The stretch of road ahead that each moving driver can see (length = visibility). */
  readonly sight: InstancedMesh;
  /** Blue under-glow of vehicles whose phone has warned the driver. */
  readonly halos: InstancedMesh;
  readonly hazards: InstancedMesh;
  readonly shields: InstancedMesh;
}

/** Instances needed per vehicle for each part (capacity = vehicles x this). */
export const PART_CAPACITY = { wheels: 6, hazards: 4, cabins: 1 } as const;

/** Soft lamp glows, drawn as camera-facing points. */
export const GLOW_KINDS = ['run', 'brake', 'head', 'hazard', 'alert'] as const;
export type GlowKind = (typeof GLOW_KINDS)[number];
/** Points per vehicle of each glow kind (capacity = vehicles x this). */
export const GLOW_PER_VEHICLE: Record<GlowKind, number> = {
  run: 2,
  brake: 2,
  head: 2,
  hazard: 4,
  alert: 1,
};

export interface GlowBuffer {
  readonly pos: Float32Array;
  count: number;
}
export type GlowBuffers = Record<GlowKind, GlowBuffer>;

export function createGlowBuffers(vehicleCount: number): GlowBuffers {
  const make = (kind: GlowKind): GlowBuffer => ({
    pos: new Float32Array(Math.max(1, vehicleCount * GLOW_PER_VEHICLE[kind]) * 3),
    count: 0,
  });
  return {
    run: make('run'),
    brake: make('brake'),
    head: make('head'),
    hazard: make('hazard'),
    alert: make('alert'),
  };
}

export interface FleetView {
  /** Length of the "what the driver sees" strip in metres; 0 hides it. */
  readonly sightM: number;
  /** Draw the viewing aids (sight strips, warned under-glow). */
  readonly aids: boolean;
}

export interface FleetResult {
  /** Camera focus (queue tail) at this time, metres along the road. */
  readonly focus: number;
  /** Centre of the stopped trigger vehicle once it has stalled, else NaN. */
  readonly stalledX: number;
  readonly stalledZ: number;
  /** Roof height of the stalled vehicle. */
  readonly stalledTopY: number;
}

const hash01 = (id: number, salt: number): number => {
  let h = Math.imul(id + 1, 2654435761) ^ Math.imul(salt + 7, 40503);
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
};

export function laneZ(lane: number, lanes: number): number {
  return (lane - (lanes - 1) / 2) * LANE_W;
}

const base = new Matrix4();
const local = new Matrix4();
const out = new Matrix4();
const pos = new Vector3();
const scl = new Vector3();
const off = new Vector3();
const quat = new Quaternion();
const identity = new Quaternion();
const wheelQ = new Quaternion().setFromEuler(new Euler(Math.PI / 2, 0, 0));
const euler = new Euler();
const color = new Color();
const world = new Vector3();

/** Append a glow point at a position given in the current vehicle frame. */
function glowAt(buf: GlowBuffer, ox: number, oy: number, oz: number): void {
  if ((buf.count + 1) * 3 > buf.pos.length) return;
  world.set(ox, oy, oz).applyMatrix4(base);
  const k = buf.count * 3;
  buf.pos[k] = world.x;
  buf.pos[k + 1] = world.y;
  buf.pos[k + 2] = world.z;
  buf.count++;
}

/** child = base * local(offset, rotation, scale) */
function put(
  mesh: InstancedMesh,
  index: number,
  ox: number,
  oy: number,
  oz: number,
  sx: number,
  sy: number,
  sz: number,
  rot: Quaternion = identity,
): void {
  local.compose(off.set(ox, oy, oz), rot, scl.set(sx, sy, sz));
  out.multiplyMatrices(base, local);
  mesh.setMatrixAt(index, out);
}

/** Blend two recorded frames into the meshes and the glow buffers. */
export function updateFleet(
  rec: SideRecording,
  timeS: number,
  m: FleetMeshes,
  glows: GlowBuffers,
  view: FleetView,
): FleetResult {
  const n = rec.vehicleCount;
  const { f0, f1, a } = frameAt(rec.frameCount, FRAME_DT_S, timeS);
  const focus = rec.focusX[f0]! * (1 - a) + rec.focusX[f1]! * a;
  const lo = focus - WINDOW_BACK_M;
  const hi = focus + WINDOW_FWD_M;
  const pulse = 0.5 + 0.5 * Math.sin(timeS * 7);
  const slow = 0.5 + 0.5 * Math.sin(timeS * 3.2);
  const counts: Record<VehicleClass, number> = { CAR: 0, TRUCK: 0, BUS: 0, TWO_WHEELER: 0 };
  let cabinN = 0;
  let wheelN = 0;
  let lightN = 0;
  let headN = 0;
  let sightN = 0;
  let haloN = 0;
  let hazardN = 0;
  let stalledX = NaN;
  let stalledZ = 0;
  let stalledTopY = 0;
  for (const kind of GLOW_KINDS) glows[kind].count = 0;
  let shieldN = 0;
  const prevF = Math.max(0, f0 - 1);
  const blink = Math.floor(timeS * 2.6) % 2 === 0;

  for (let i = 0; i < n; i++) {
    const o0 = f0 * n + i;
    const o1 = f1 * n + i;
    const flags = a < 0.5 ? rec.flags[o0]! : rec.flags[o1]!;
    if (flags & VEHICLE_FLAG.EXITED) continue;
    const info = rec.vehicles[i]!;
    const xf = rec.x[o0]! * (1 - a) + rec.x[o1]! * a;
    const len = info.lengthM;
    if (xf < lo || xf - len > hi) continue;

    const cls = info.vclass;
    const d = DIMS[cls];
    const crashed = (flags & VEHICLE_FLAG.CRASHED) !== 0;
    const stalled = (flags & VEHICLE_FLAG.STALLED) !== 0;
    const speed = rec.speed[o0]! * (1 - a) + rec.speed[o1]! * a;
    const dv = rec.speed[prevF * n + i]! - rec.speed[o1]!;
    const braking = !crashed && dv > 0.5 * FRAME_DT_S * (f0 === prevF ? 1 : 2);
    const stopped = speed < 0.5;
    const down = crashed || stalled;

    let roll = 0;
    let yaw = 0;
    let pitch = 0;
    if (crashed) {
      roll = (hash01(i, 1) - 0.5) * 0.55;
      yaw = (hash01(i, 2) - 0.5) * 0.5;
      pitch = (hash01(i, 3) - 0.5) * 0.14;
    }
    euler.set(pitch, yaw, roll, 'YXZ');
    quat.setFromEuler(euler);
    const z = laneZ(info.lane, rec.lanes) + (crashed ? (hash01(i, 4) - 0.5) * 1.2 : 0);
    const lift = crashed ? Math.abs(Math.sin(roll)) * d.w * 0.5 : 0;
    const cx = xf - len / 2;
    // Vehicle frame: origin at the ground under the centre, x forward, y up.
    pos.set(cx, lift, z);
    base.compose(pos, quat, scl.set(1, 1, 1));

    // ---- Body and cabin per class.
    const idx = counts[cls]++;
    const mesh = m.bodies[cls];
    let topY = CLEARANCE + d.h;
    let bodyColor: Color;
    if (cls === 'CAR') {
      bodyColor = CAR_COLORS[Math.floor(hash01(i, 5) * CAR_COLORS.length)]!;
      const bh = d.h * 0.58;
      put(mesh, idx, 0, CLEARANCE + bh / 2, 0, len, bh, d.w);
      put(
        m.cabins,
        cabinN,
        -len * 0.06,
        CLEARANCE + bh + d.h * 0.2,
        0,
        len * 0.52,
        d.h * 0.4,
        d.w * 0.88,
      );
      m.cabins.setColorAt(cabinN++, GLASS);
      topY = CLEARANCE + bh + d.h * 0.4;
    } else if (cls === 'TRUCK') {
      bodyColor = TRUCK_TRAILERS[Math.floor(hash01(i, 5) * TRUCK_TRAILERS.length)]!;
      put(mesh, idx, -len * 0.11, CLEARANCE + d.h / 2, 0, len * 0.78, d.h, d.w);
      put(
        m.cabins,
        cabinN,
        len * 0.4,
        CLEARANCE + d.h * 0.36,
        0,
        len * 0.2,
        d.h * 0.72,
        d.w * 0.98,
      );
      m.cabins.setColorAt(cabinN++, CAB_COLORS[Math.floor(hash01(i, 6) * CAB_COLORS.length)]!);
    } else if (cls === 'BUS') {
      bodyColor = BUS_COLORS[Math.floor(hash01(i, 5) * BUS_COLORS.length)]!;
      put(mesh, idx, 0, CLEARANCE + d.h / 2, 0, len, d.h, d.w);
      put(m.cabins, cabinN, 0, CLEARANCE + d.h * 0.66, 0, len * 0.94, d.h * 0.3, d.w * 1.02);
      m.cabins.setColorAt(cabinN++, GLASS);
    } else {
      bodyColor = TWO_W;
      const bh = d.h * 0.5;
      put(mesh, idx, 0, CLEARANCE + bh / 2, 0, len, bh, d.w * 0.5);
      put(
        m.cabins,
        cabinN,
        -len * 0.05,
        CLEARANCE + bh + d.h * 0.22,
        0,
        len * 0.28,
        d.h * 0.5,
        d.w * 0.7,
      );
      m.cabins.setColorAt(cabinN++, RIDER);
      topY = CLEARANCE + bh + d.h * 0.5;
    }
    color.copy(bodyColor);
    if (crashed) color.lerp(CRASH_RED, 0.25 + 0.55 * pulse);
    mesh.setColorAt(idx, color);

    // ---- Wheels.
    const wheelXs =
      cls === 'TRUCK'
        ? [len * 0.4, -len * 0.3, -len * 0.4]
        : cls === 'TWO_WHEELER'
          ? [len * 0.36, -len * 0.36]
          : [len * 0.32, -len * 0.3];
    const wz = cls === 'TWO_WHEELER' ? 0 : d.w / 2 - 0.12;
    const ww = cls === 'TWO_WHEELER' ? 0.14 : 0.26;
    for (const wx of wheelXs) {
      for (const side of cls === 'TWO_WHEELER' ? [0] : [-1, 1]) {
        put(m.wheels, wheelN, wx, d.wheelR, side * wz, d.wheelR * 2, ww, d.wheelR * 2, wheelQ);
        m.wheels.setColorAt(wheelN++, WHEEL);
      }
    }

    // ---- Tail lamp bar; the lamps glow through the fog, brighter when braking or down.
    const lightY = CLEARANCE + (cls === 'CAR' ? d.h * 0.4 : d.h * 0.3);
    const lampZ = cls === 'TWO_WHEELER' ? 0.08 : d.w / 2 - 0.28;
    put(m.lights, lightN, -len / 2 - 0.02, lightY, 0, 0.1, Math.max(0.14, d.h * 0.1), d.w * 0.82);
    m.lights.setColorAt(
      lightN++,
      braking || down ? LIGHT_BRAKE : stopped ? LIGHT_STOPPED : LIGHT_IDLE,
    );
    const rearGlow = braking || down || stopped ? glows.brake : glows.run;
    glowAt(rearGlow, -len / 2 - 0.12, lightY, -lampZ);
    glowAt(rearGlow, -len / 2 - 0.12, lightY, lampZ);

    // ---- Headlamps, and the strip of road this driver can see (moving, intact vehicles only).
    const lamp = !crashed;
    if (lamp) {
      put(
        m.headlights,
        headN,
        len / 2 + 0.02,
        lightY,
        0,
        0.08,
        Math.max(0.12, d.h * 0.08),
        d.w * 0.76,
      );
      m.headlights.setColorAt(headN++, HEADLIGHT);
      glowAt(glows.head, len / 2 + 0.1, lightY, -lampZ);
      glowAt(glows.head, len / 2 + 0.1, lightY, lampZ);
      if (view.aids && view.sightM > 0 && speed > 1.5) {
        put(m.sight, sightN++, len / 2, 0.05, 0, view.sightM, 1, LANE_W * 0.72);
      }
    }
    if (stalled && i === rec.triggerId) {
      stalledX = cx;
      stalledZ = z;
      stalledTopY = topY;
    }

    // ---- Hazard blinkers at the four corners for a stopped or crashed vehicle.
    if (down) {
      const on = blink !== hash01(i, 8) > 0.5;
      const c = on ? AMBER_ON : AMBER_OFF;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          put(
            m.hazards,
            hazardN,
            sx * (len / 2 - 0.1),
            lightY + 0.1,
            sz * (d.w / 2 - 0.15),
            0.2,
            0.2,
            0.32,
          );
          m.hazards.setColorAt(hazardN++, c);
          if (on) glowAt(glows.hazard, sx * (len / 2), lightY + 0.1, sz * (d.w / 2));
        }
      }
    }

    // ---- Kavach shield badge on the roof.
    if (flags & VEHICLE_FLAG.EQUIPPED) {
      const alerted = (flags & (VEHICLE_FLAG.ALERTED | VEHICLE_FLAG.COMPLYING)) !== 0;
      put(m.shields, shieldN, -len * 0.05, topY + 0.06, 0, 0.9, 0.12, 0.9);
      m.shields.setColorAt(
        shieldN++,
        alerted ? color.copy(SHIELD_BLUE).lerp(SHIELD_ALERT, slow) : SHIELD_BLUE,
      );
      if (alerted && !crashed) {
        glowAt(glows.alert, -len * 0.05, topY + 0.9, 0);
        if (view.aids) {
          put(m.halos, haloN, 0, 0.07, 0, len + 5, 1, LANE_W * 1.5);
          m.halos.setColorAt(haloN++, color.copy(SHIELD_BLUE).multiplyScalar(0.55 + 0.45 * slow));
        }
      }
    }
  }

  for (const cls of VEHICLE_CLASSES) commit(m.bodies[cls], counts[cls]);
  commit(m.cabins, cabinN);
  commit(m.wheels, wheelN);
  commit(m.lights, lightN);
  commit(m.headlights, headN);
  commit(m.sight, sightN);
  commit(m.halos, haloN);
  commit(m.hazards, hazardN);
  commit(m.shields, shieldN);
  return { focus, stalledX, stalledZ, stalledTopY };
}

function commit(mesh: InstancedMesh, count: number): void {
  mesh.count = count;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}
