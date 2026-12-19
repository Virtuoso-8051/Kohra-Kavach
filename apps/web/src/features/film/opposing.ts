/** Traffic on the opposite carriageway: it drives on, untouched by the alert. */
import { ROAD_Z0, ROAD_Z1 } from './roadDims';
import type { VehicleKind } from './filmSim';
import type { Frame } from './frame';

export const OPPOSING: ReadonlyArray<{
  kind: VehicleKind;
  color: string;
  lane: 0 | 1 | 2;
  z0: number;
  mps: number;
}> = [
  { kind: 'sedan', color: '#d9dde2', lane: 0, z0: -52, mps: 21 },
  { kind: 'suv', color: '#39434f', lane: 1, z0: -128, mps: 19 },
  { kind: 'truck', color: '#d9dde2', lane: 2, z0: -214, mps: 16 },
  { kind: 'hatch', color: '#a3261d', lane: 0, z0: -296, mps: 21 },
  { kind: 'sedan', color: '#f0f2f4', lane: 1, z0: 46, mps: 19 },
  { kind: 'bus', color: '#e9ecef', lane: 2, z0: 150, mps: 16 },
  { kind: 'suv', color: '#7b8591', lane: 0, z0: -470, mps: 21 },
  { kind: 'sedan', color: '#274b8f', lane: 1, z0: -560, mps: 19 },
];

const SPAN = ROAD_Z1 - ROAD_Z0 - 60;

/** Road position of an opposing vehicle: `z0` is where it is when the alert goes out. */
export function opposingZ(k: number, frame: Frame): number {
  const o = OPPOSING[k]!;
  const ref = frame.run.kind === 'with' ? 7.25 : 9;
  const raw = o.z0 - o.mps * (frame.simT - ref) - (ROAD_Z0 + 30);
  return ROAD_Z0 + 30 + (((raw % SPAN) + SPAN) % SPAN);
}
