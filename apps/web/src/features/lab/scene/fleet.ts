/**
 * Writes one playback time of a recorded side into instanced meshes: vehicle bodies (per class),
 * car cabins, tail lights (brighter when braking), a glow around braking lights and the blue
 * Kavach shield badges. Everything is instanced so ~300 visible vehicles are a handful of draw calls.
 */
import { VEHICLE_FLAG } from '@kk/core/sim';
import type { VehicleClass } from '@kk/core/protocol';
import { Color, Euler, type InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three';
import { FRAME_DT_S, type SideRecording } from '../protocol';
import { frameAt } from '../playback';

export const LANE_W = 3.5;
export const WINDOW_BACK_M = 430;
export const WINDOW_FWD_M = 170;
const GROUND_CLEARANCE = 0.25;

export const VEHICLE_CLASSES: readonly VehicleClass[] = ['CAR', 'TRUCK', 'BUS', 'TWO_WHEELER'];

const DIMS: Record<VehicleClass, { w: number; h: number }> = {
  CAR: { w: 1.8, h: 1.55 },
  TRUCK: { w: 2.5, h: 3.4 },
  BUS: { w: 2.5, h: 3.3 },
  TWO_WHEELER: { w: 0.75, h: 1.3 },
};

const CAR_COLORS = ['#dfe3e8', '#5d6b7c', '#a8b0bb', '#2f3a48', '#8c2f39', '#2c5d8f'].map(
  (c) => new Color(c),
);
const CLASS_COLOR: Record<VehicleClass, Color> = {
  CAR: new Color('#dfe3e8'),
  TRUCK: new Color('#c9702b'),
  BUS: new Color('#d8a31a'),
  TWO_WHEELER: new Color('#3a4350'),
};
const CRASH_RED = new Color('#ff2b36');
const LIGHT_IDLE = new Color(0.34, 0.02, 0.025);
const LIGHT_STOPPED = new Color(0.8, 0.04, 0.05);
const LIGHT_BRAKE = new Color(1.0, 0.05, 0.05);
const GLOW_BRAKE = new Color(1.0, 0.12, 0.1);
const SHIELD_BLUE = new Color('#0e76ff');
const SHIELD_ALERT = new Color('#7fd1ff');

export interface FleetMeshes {
  readonly bodies: Record<VehicleClass, InstancedMesh>;
  readonly cabins: InstancedMesh;
  readonly lights: InstancedMesh;
  readonly glow: InstancedMesh;
  readonly shields: InstancedMesh;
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
const euler = new Euler();
const color = new Color();

/** Linear blend of two recorded frames. Returns the camera focus (queue tail) at this time. */
export function updateFleet(rec: SideRecording, timeS: number, m: FleetMeshes): number {
  const n = rec.vehicleCount;
  const { f0, f1, a } = frameAt(rec.frameCount, FRAME_DT_S, timeS);
  const focus = rec.focusX[f0]! * (1 - a) + rec.focusX[f1]! * a;
  const lo = focus - WINDOW_BACK_M;
  const hi = focus + WINDOW_FWD_M;
  const pulse = 0.5 + 0.5 * Math.sin(timeS * 7);
  const slow = 0.5 + 0.5 * Math.sin(timeS * 3.2);
  const counts: Record<VehicleClass, number> = { CAR: 0, TRUCK: 0, BUS: 0, TWO_WHEELER: 0 };
  let cabinCount = 0;
  let lightCount = 0;
  let glowCount = 0;
  let shieldCount = 0;
  const prevF = Math.max(0, f0 - 1);

  for (let i = 0; i < n; i++) {
    const o0 = f0 * n + i;
    const o1 = f1 * n + i;
    const flags = a < 0.5 ? rec.flags[o0]! : rec.flags[o1]!;
    if (flags & VEHICLE_FLAG.EXITED) continue;
    const info = rec.vehicles[i]!;
    const xf = rec.x[o0]! * (1 - a) + rec.x[o1]! * a;
    const len = info.lengthM;
    if (xf < lo || xf - len > hi) continue;

    const dims = DIMS[info.vclass];
    const crashed = (flags & VEHICLE_FLAG.CRASHED) !== 0;
    const stalled = (flags & VEHICLE_FLAG.STALLED) !== 0;
    const speed = rec.speed[o0]! * (1 - a) + rec.speed[o1]! * a;
    // Braking: speed fell over the last recorded frame by more than 0.5 m/s^2.
    const dv = rec.speed[prevF * n + i]! - rec.speed[o1]!;
    const braking = !crashed && dv > 0.5 * FRAME_DT_S * (f0 === prevF ? 1 : 2);
    const stopped = speed < 0.5;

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
    const lift = crashed ? Math.abs(Math.sin(roll)) * dims.w * 0.5 : 0;
    const cx = xf - len / 2;

    // Body (cars: lower body + separate cabin).
    const isCar = info.vclass === 'CAR';
    const bodyH = isCar ? dims.h * 0.6 : dims.h;
    const bodyY = GROUND_CLEARANCE + bodyH / 2 + lift;
    const mesh = m.bodies[info.vclass];
    const idx = counts[info.vclass]++;
    pos.set(cx, bodyY, z);
    scl.set(len, bodyH, dims.w);
    base.compose(pos, quat, scl);
    mesh.setMatrixAt(idx, base);
    if (info.vclass === 'CAR') {
      color.copy(CAR_COLORS[Math.floor(hash01(i, 5) * CAR_COLORS.length)]!);
    } else {
      color.copy(CLASS_COLOR[info.vclass]);
    }
    if (crashed) color.lerp(CRASH_RED, 0.25 + 0.55 * pulse);
    mesh.setColorAt(idx, color);

    // Transform without scale, for children.
    pos.set(cx, bodyY, z);
    base.compose(pos, quat, scl.set(1, 1, 1));

    if (isCar) {
      local.compose(
        off.set(-len * 0.08, bodyH / 2 + dims.h * 0.2, 0),
        identity,
        scl.set(len * 0.52, dims.h * 0.4, dims.w * 0.88),
      );
      out.multiplyMatrices(base, local);
      m.cabins.setMatrixAt(cabinCount++, out);
    }

    // Tail light bar at the rear.
    const lightY = -bodyH / 2 + bodyH * (isCar ? 0.72 : 0.3);
    local.compose(
      off.set(-len / 2 - 0.02, lightY, 0),
      identity,
      scl.set(0.1, Math.max(0.14, bodyH * 0.14), dims.w * 0.82),
    );
    out.multiplyMatrices(base, local);
    m.lights.setMatrixAt(lightCount, out);
    m.lights.setColorAt(
      lightCount,
      braking || crashed || stalled ? LIGHT_BRAKE : stopped ? LIGHT_STOPPED : LIGHT_IDLE,
    );
    lightCount++;
    if (braking || crashed || stalled) {
      local.compose(
        off.set(-len / 2 - 0.35, lightY, 0),
        identity,
        scl.set(0.9, Math.max(0.5, bodyH * 0.4), dims.w * 1.25),
      );
      out.multiplyMatrices(base, local);
      m.glow.setMatrixAt(glowCount, out);
      m.glow.setColorAt(
        glowCount,
        color.copy(GLOW_BRAKE).multiplyScalar(crashed ? 0.4 + 0.6 * pulse : 1),
      );
      glowCount++;
    }

    // Kavach shield badge on the roof.
    if (flags & VEHICLE_FLAG.EQUIPPED) {
      const alerted = (flags & (VEHICLE_FLAG.ALERTED | VEHICLE_FLAG.COMPLYING)) !== 0;
      local.compose(
        off.set(-len * 0.05, bodyH / 2 + (isCar ? dims.h * 0.4 : 0) + 0.06, 0),
        identity,
        scl.set(0.9, 0.12, 0.9),
      );
      out.multiplyMatrices(base, local);
      m.shields.setMatrixAt(shieldCount, out);
      m.shields.setColorAt(
        shieldCount,
        alerted ? color.copy(SHIELD_BLUE).lerp(SHIELD_ALERT, slow) : SHIELD_BLUE,
      );
      shieldCount++;
    }
  }

  for (const cls of VEHICLE_CLASSES) commit(m.bodies[cls], counts[cls]);
  commit(m.cabins, cabinCount);
  commit(m.lights, lightCount);
  commit(m.glow, glowCount);
  commit(m.shields, shieldCount);
  return focus;
}

function commit(mesh: InstancedMesh, count: number): void {
  mesh.count = count;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}
