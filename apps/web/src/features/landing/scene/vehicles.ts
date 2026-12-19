/**
 * Vehicle models for the landing scene: Kenney "Car Kit" (CC0) glTF files in /models, fitted to
 * real-world dimensions, recoloured through their palette texture, with tail and head lamp positions
 * read from the geometry so brake lights can glow exactly where the lamps are.
 */
import * as THREE from 'three';
import type { VehicleModel } from './kinematics';

export interface ModelDef {
  file: string;
  /** Real-world size in metres: length (z), width (x, wheels included), height (y). */
  len: number;
  wid: number;
  hei: number;
  /** Palette cells [col, row] recoloured with the vehicle colour(s), in order. */
  paint: ReadonlyArray<readonly [number, number]>;
}

const base = '/models/';

export const MODELS: Record<VehicleModel, ModelDef> = {
  sedan: { file: `${base}sedan.glb`, len: 4.5, wid: 1.82, hei: 1.45, paint: [[6, 1]] },
  suv: { file: `${base}suv.glb`, len: 4.7, wid: 1.92, hei: 1.75, paint: [[3, 1]] },
  hatch: { file: `${base}hatchback-sports.glb`, len: 3.9, wid: 1.75, hei: 1.5, paint: [[3, 1]] },
  luxury: { file: `${base}suv-luxury.glb`, len: 4.9, wid: 1.95, hei: 1.72, paint: [[4, 1]] },
  taxi: { file: `${base}taxi.glb`, len: 4.3, wid: 1.72, hei: 1.55, paint: [[4, 1]] },
  truck: { file: `${base}delivery.glb`, len: 9, wid: 2.5, hei: 3.7, paint: [[3, 1]] },
  bus: { file: `${base}van.glb`, len: 11, wid: 2.5, hei: 3.2, paint: [[7, 1]] },
};

export const MODEL_FILES: readonly string[] = Array.from(
  new Set(Object.values(MODELS).map((m) => m.file)),
);

const CELL_W = 64;
const CELL_H = 128;
const SIZE = 512;

function shade(hex: string, dl: number): string {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(hsl.h, hsl.s, THREE.MathUtils.clamp(hsl.l + dl, 0, 1));
  return `#${c.getHexString()}`;
}

function paintCell(g: CanvasRenderingContext2D, col: number, row: number, hex: string): void {
  const x = col * CELL_W;
  const y = row * CELL_H;
  for (const [dx, d0, d1] of [
    [0, 0.07, -0.05],
    [CELL_W / 2, 0.02, -0.12],
  ] as const) {
    const gr = g.createLinearGradient(0, y, 0, y + CELL_H);
    gr.addColorStop(0, shade(hex, d0));
    gr.addColorStop(1, shade(hex, d1));
    g.fillStyle = gr;
    g.fillRect(x + dx, y, CELL_W / 2, CELL_H);
  }
}

const variants = new Map<string, THREE.CanvasTexture>();

function paletteVariant(
  source: THREE.Texture,
  cells: ReadonlyArray<readonly [number, number]>,
  colors: readonly string[],
): THREE.CanvasTexture {
  const key = cells.map((c, i) => `${c.join('.')}${colors[i] ?? ''}`).join('|');
  const hit = variants.get(key);
  if (hit) return hit;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const g = canvas.getContext('2d')!;
  g.drawImage(source.image as CanvasImageSource, 0, 0, SIZE, SIZE);
  cells.forEach(([c, r], i) => {
    const hex = colors[i];
    if (hex) paintCell(g, c, r, hex);
  });
  const t = new THREE.CanvasTexture(canvas);
  t.flipY = source.flipY;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  variants.set(key, t);
  return t;
}

let tailMap: THREE.CanvasTexture | null = null;
let headMap: THREE.CanvasTexture | null = null;

/** Emissive masks: only the lamp cells of the palette glow. */
function lampMap(kind: 'tail' | 'head'): THREE.CanvasTexture {
  const hit = kind === 'tail' ? tailMap : headMap;
  if (hit) return hit;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, SIZE, SIZE);
  const [c, r] = kind === 'tail' ? [2, 3] : [1, 3];
  g.fillStyle = kind === 'tail' ? '#ff2630' : '#fff0c2';
  g.fillRect(c * CELL_W, r * CELL_H, CELL_W, CELL_H);
  const t = new THREE.CanvasTexture(canvas);
  t.flipY = false;
  t.colorSpace = THREE.SRGBColorSpace;
  if (kind === 'tail') tailMap = t;
  else headMap = t;
  return t;
}

export interface VehicleBuild {
  object: THREE.Group;
  material: THREE.MeshStandardMaterial;
  /** Lamp positions in the vehicle frame (the vehicle faces +z). */
  tail: THREE.Vector3[];
  head: THREE.Vector3[];
  len: number;
  wid: number;
  hei: number;
}

/** Centres (left, right) of the vertices that use the given palette cell. */
function lampCentres(
  mesh: THREE.Mesh,
  cell: readonly [number, number],
  place: (p: THREE.Vector3) => THREE.Vector3,
): THREE.Vector3[] {
  const geo = mesh.geometry as THREE.BufferGeometry;
  const uv = geo.getAttribute('uv');
  const pos = geo.getAttribute('position');
  if (!uv || !pos) return [];
  const sums: Array<{ v: THREE.Vector3; n: number }> = [
    { v: new THREE.Vector3(), n: 0 },
    { v: new THREE.Vector3(), n: 0 },
  ];
  for (let i = 0; i < uv.count; i++) {
    const c = Math.min(7, Math.floor(uv.getX(i) * 8));
    const r = Math.min(3, Math.floor(uv.getY(i) * 4));
    if (c !== cell[0] || r !== cell[1]) continue;
    const p = place(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
    const s = sums[p.x < 0 ? 0 : 1]!;
    s.v.add(p);
    s.n++;
  }
  return sums.filter((s) => s.n > 0).map((s) => s.v.divideScalar(s.n));
}

/**
 * A fitted, recoloured instance of a model. Geometry is shared between instances; each instance has its
 * own material so its lamps can glow independently.
 */
export function buildVehicle(
  gltf: { scene: THREE.Object3D },
  def: ModelDef,
  colors: readonly string[],
  lamps: 'tail' | 'head',
): VehicleBuild {
  const src = gltf.scene;
  const box = new THREE.Box3().setFromObject(src);
  const sx = def.wid / (box.max.x - box.min.x);
  const sy = def.hei / (box.max.y - box.min.y);
  const sz = def.len / (box.max.z - box.min.z);
  const cx = (box.max.x + box.min.x) / 2;
  const cz = (box.max.z + box.min.z) / 2;

  let palette: THREE.Texture | null = null;
  src.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (!palette && m?.map) palette = m.map;
  });
  const material = new THREE.MeshStandardMaterial({
    roughness: 0.38,
    metalness: 0.22,
    envMapIntensity: 0.9,
    emissive: new THREE.Color('#ffffff'),
    emissiveMap: lampMap(lamps),
    emissiveIntensity: 0.35,
  });
  if (palette) material.map = paletteVariant(palette, def.paint, colors);

  const object = new THREE.Group();
  const tail: THREE.Vector3[] = [];
  const head: THREE.Vector3[] = [];
  const wheelScale = sy;
  src.children.forEach((child) => {
    const node = child as THREE.Mesh;
    if (!node.isMesh) return;
    const mesh = new THREE.Mesh(node.geometry, material);
    mesh.name = node.name;
    const p = node.position;
    const isWheel = node.name.startsWith('wheel');
    if (isWheel) {
      mesh.position.set((p.x - cx) * sx, (p.y - box.min.y) * sy, (p.z - cz) * sz);
      mesh.scale.setScalar(wheelScale);
    } else {
      mesh.position.set((p.x - cx) * sx, (p.y - box.min.y) * sy, (p.z - cz) * sz);
      mesh.scale.set(sx, sy, sz);
    }
    mesh.castShadow = false;
    object.add(mesh);
    if (node.name === 'body') {
      const place = (v: THREE.Vector3) => v.multiply(mesh.scale).add(mesh.position);
      tail.push(...lampCentres(node, [2, 3], place));
      head.push(...lampCentres(node, [1, 3], place));
    }
  });
  return { object, material, tail, head, len: def.len, wid: def.wid, hei: def.hei };
}
