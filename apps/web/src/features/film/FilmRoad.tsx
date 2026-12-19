/**
 * The road of the film: a divided expressway at dawn. Photographic asphalt (Poly Haven, CC0) with a
 * damp sheen, painted lines and studs, a concrete median with lamp posts, steel guard rails, an
 * overhead message sign, a kilometre board, fields and trees that the fog swallows.
 * x is across the road, z along it; the film's traffic drives towards +z and keeps left, so the
 * median and the opposite carriageway are at negative x.
 */
import { useTexture } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { hash01 } from './filmSim';
import { ROAD_Z0, ROAD_Z1 } from './roadDims';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { gantryTexture, glowTexture, groundTexture, kmTexture } from './textures';

const LEN = ROAD_Z1 - ROAD_Z0;
const MID = (ROAD_Z0 + ROAD_Z1) / 2;
export const MEDIAN_X = -7.6;
export const GANTRY_Z = -250;
export const KM_BOARD = { x: 9.5, z: -31 } as const;
const PAVED_X0 = -23.3;
const PAVED_X1 = 8.1;
const RAIL_X = [8.75, -23.95] as const;
const LAMP_STEP = 45;

function profile(points: ReadonlyArray<readonly [number, number]>): THREE.Shape {
  const s = new THREE.Shape();
  points.forEach(([x, y], i) => (i === 0 ? s.moveTo(x, y) : s.lineTo(x, y)));
  s.closePath();
  return s;
}

/** Extrudes a cross-section (x across, y up) along the whole road. */
function alongRoad(shape: THREE.Shape): THREE.ExtrudeGeometry {
  const g = new THREE.ExtrudeGeometry(shape, { depth: LEN, bevelEnabled: false, steps: 1 });
  g.translate(0, 0, ROAD_Z0);
  return g;
}

export function FilmRoad({ lite }: { lite: boolean }) {
  const { diff, nor, arm } = useTexture({
    diff: '/film/asphalt_diff_1k.jpg',
    nor: '/film/asphalt_nor_gl_1k.jpg',
    arm: '/film/asphalt_arm_1k.jpg',
  });
  useLayoutEffect(() => {
    for (const t of [diff, nor, arm]) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set((PAVED_X1 - PAVED_X0) / 5.2, LEN / 5.2);
      t.anisotropy = lite ? 4 : 8;
      t.needsUpdate = true;
    }
    diff.colorSpace = THREE.SRGBColorSpace;
  }, [diff, nor, arm, lite]);

  const ground = groundTexture();
  useLayoutEffect(() => {
    ground.repeat.set(9, 9);
  }, [ground]);

  const geo = useMemo(() => {
    const barrier = alongRoad(
      profile([
        [-0.32, 0],
        [-0.3, 0.08],
        [-0.14, 0.34],
        [-0.1, 0.86],
        [0.1, 0.86],
        [0.14, 0.34],
        [0.3, 0.08],
        [0.32, 0],
      ]),
    );
    barrier.translate(MEDIAN_X, 0, 0);
    const kerb = alongRoad(
      profile([
        [-1.35, 0],
        [-1.3, 0.14],
        [1.3, 0.14],
        [1.35, 0],
      ]),
    );
    kerb.translate(MEDIAN_X, 0, 0);
    // W-beam guard rail section, facing the traffic.
    const beam = alongRoad(
      profile([
        [0, 0.48],
        [0.07, 0.52],
        [0.07, 0.58],
        [0.015, 0.62],
        [0.015, 0.66],
        [0.07, 0.7],
        [0.07, 0.76],
        [0, 0.8],
        [-0.02, 0.8],
        [-0.02, 0.48],
      ]),
    );
    return { barrier, kerb, beam };
  }, []);

  const dashes = useRef<THREE.InstancedMesh>(null);
  const studs = useRef<THREE.InstancedMesh>(null);
  const edgeStuds = useRef<THREE.InstancedMesh>(null);
  const posts = useRef<THREE.InstancedMesh>(null);
  const delin = useRef<THREE.InstancedMesh>(null);
  const delinCaps = useRef<THREE.InstancedMesh>(null);
  const poles = useRef<THREE.InstancedMesh>(null);
  const arms = useRef<THREE.InstancedMesh>(null);
  const heads = useRef<THREE.InstancedMesh>(null);
  const trees = useRef<THREE.InstancedMesh>(null);
  const lampHalos = useRef<THREE.Sprite[]>([]);

  const dashX = useMemo(() => [-1.85, 1.85, -13.35, -17.05], []);
  const edgeX = useMemo(() => [-5.42, 5.42, -9.78, -20.62], []);
  const DASH_STEP = 9;
  const dashN = Math.floor(LEN / DASH_STEP);
  const postN = Math.floor(LEN / 4);
  const delinN = Math.floor(LEN / 30);
  const treeN = lite ? 40 : 90;
  const lampZ = useMemo(() => {
    const out: number[] = [];
    for (let z = Math.ceil(ROAD_Z0 / LAMP_STEP) * LAMP_STEP + 20; z < ROAD_Z1; z += LAMP_STEP)
      out.push(z);
    return out;
  }, []);

  const treeGeo = useMemo(() => {
    // A real volume, not a card: a few lumpy canopy masses on a trunk, so it holds up from the air.
    const parts: THREE.BufferGeometry[] = [];
    const lumps: ReadonlyArray<readonly [number, number, number, number]> = [
      [0, 0.64, 0, 0.3],
      [0.2, 0.52, 0.08, 0.22],
      [-0.19, 0.55, -0.1, 0.24],
      [0.03, 0.82, 0.04, 0.19],
      [-0.05, 0.5, 0.2, 0.2],
    ];
    lumps.forEach(([x, y, z, r], n) => {
      const g = mergeVertices(
        new THREE.IcosahedronGeometry(r, 2).deleteAttribute('uv').deleteAttribute('normal'),
      );
      const pos = g.getAttribute('position') as THREE.BufferAttribute;
      const col = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        const k = 1 + (hash01(i * 13 + n * 101) - 0.5) * 0.34;
        pos.setXYZ(i, pos.getX(i) * k + x, pos.getY(i) * k * 0.9 + y, pos.getZ(i) * k + z);
        const shade = 0.75 + hash01(i * 7 + n * 31) * 0.3 + (pos.getY(i) - 0.5) * 0.35;
        col[i * 3] = 0.3 * shade;
        col[i * 3 + 1] = 0.39 * shade;
        col[i * 3 + 2] = 0.27 * shade;
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      parts.push(g);
    });
    const trunk = mergeVertices(
      new THREE.CylinderGeometry(0.022, 0.036, 0.46, 7)
        .deleteAttribute('uv')
        .deleteAttribute('normal'),
    );
    trunk.translate(0, 0.23, 0);
    const tc = new Float32Array(trunk.getAttribute('position').count * 3);
    for (let i = 0; i < tc.length; i += 3) tc.set([0.26, 0.22, 0.18], i);
    trunk.setAttribute('color', new THREE.BufferAttribute(tc, 3));
    parts.push(trunk);
    const merged = mergeGeometries(parts);
    merged.computeVertexNormals();
    return merged;
  }, []);

  useLayoutEffect(() => {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const sc = new THREE.Vector3(1, 1, 1);
    const done = (r: React.RefObject<THREE.InstancedMesh | null>) => {
      if (r.current) r.current.instanceMatrix.needsUpdate = true;
    };
    let k = 0;
    for (const x of dashX)
      for (let d = 0; d < dashN; d++) {
        const z = ROAD_Z0 + d * DASH_STEP;
        dashes.current?.setMatrixAt(k, m.makeTranslation(x, 0.012, z));
        studs.current?.setMatrixAt(k, m.makeTranslation(x, 0.02, z + 4.5));
        k++;
      }
    k = 0;
    for (const x of edgeX)
      for (let d = 0; d < dashN; d++)
        edgeStuds.current?.setMatrixAt(k++, m.makeTranslation(x, 0.02, ROAD_Z0 + d * DASH_STEP));
    k = 0;
    for (let d = 0; d < postN; d++)
      for (const x of RAIL_X)
        posts.current?.setMatrixAt(
          k++,
          m.makeTranslation(x + Math.sign(x) * 0.09, 0.4, ROAD_Z0 + d * 4),
        );
    k = 0;
    for (let d = 0; d < delinN; d++)
      for (const x of [8.35, -23.55]) {
        const z = ROAD_Z0 + 12 + d * 30;
        delin.current?.setMatrixAt(k, m.makeTranslation(x, 0.5, z));
        delinCaps.current?.setMatrixAt(k, m.makeTranslation(x, 0.86, z));
        k++;
      }
    lampZ.forEach((z, i) => {
      poles.current?.setMatrixAt(i, m.makeTranslation(MEDIAN_X, 5.4, z));
      for (const [j, s] of [
        [0, 1],
        [1, -1],
      ] as const) {
        arms.current?.setMatrixAt(
          i * 2 + j,
          m.compose(
            p.set(MEDIAN_X + s * 1.5, 10.25, z),
            q.setFromEuler(new THREE.Euler(0, 0, s * 0.14)),
            sc,
          ),
        );
        heads.current?.setMatrixAt(i * 2 + j, m.makeTranslation(MEDIAN_X + s * 3.1, 10.42, z));
      }
    });
    q.identity();
    for (let i = 0; i < treeN; i++) {
      // Sparse trees along field edges, well back from the road: the plain is mostly open.
      const side = i % 2 === 0 ? 1 : -1;
      const row = Math.floor(hash01(i * 4 + 1) * 4);
      const off = 34 + row * 46 + hash01(i * 4 + 5) * 9;
      const x = side > 0 ? 8 + off : -24 - off;
      const z = ROAD_Z0 + hash01(i * 4 + 2) * LEN;
      const h = 8 + hash01(i * 4 + 3) * 7;
      q.setFromEuler(new THREE.Euler(0, hash01(i * 4 + 4) * Math.PI * 2, 0));
      trees.current?.setMatrixAt(i, m.compose(p.set(x, 0, z), q, sc.set(h, h, h)));
    }
    for (const r of [dashes, studs, edgeStuds, posts, delin, delinCaps, poles, arms, heads, trees])
      done(r);
  }, [dashN, dashX, delinN, edgeX, lampZ, postN, treeN]);

  const tmp = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, scene }) => {
    // Street lamps are seen through fog further than anything they light.
    const d = (scene.fog as THREE.FogExp2 | null)?.density ?? 0.02;
    for (const s of lampHalos.current) {
      const dist = tmp.copy(s.position).distanceTo(camera.position);
      (s.material as THREE.SpriteMaterial).opacity = 0.75 * Math.exp(-((d * dist * 0.42) ** 2));
    }
  });

  const glow = glowTexture();
  const sign = gantryTexture();
  const km = kmTexture();
  const steel = useMemo(
    () => new THREE.MeshStandardMaterial({ color: '#aeb6bd', roughness: 0.42, metalness: 0.85 }),
    [],
  );
  const paintMat = useMemo(
    () => new THREE.MeshStandardMaterial({ color: '#e6e9ea', roughness: 0.55 }),
    [],
  );

  return (
    <group>
      {/* Fields. */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[-7, -0.06, MID]}>
        <planeGeometry args={[1800, 1800]} />
        <meshStandardMaterial map={ground} roughness={1} envMapIntensity={0.5} />
      </mesh>
      {/* Gravel verges. */}
      {[10.6, -25.8].map((x) => (
        <mesh key={x} rotation={[-Math.PI / 2, 0, 0]} position={[x, -0.03, MID]}>
          <planeGeometry args={[5.4, LEN]} />
          <meshStandardMaterial color="#8e8b80" roughness={1} envMapIntensity={0.5} />
        </mesh>
      ))}
      {/* Asphalt: one slab under both carriageways and the median. */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[(PAVED_X0 + PAVED_X1) / 2, 0, MID]}>
        <planeGeometry args={[PAVED_X1 - PAVED_X0, LEN]} />
        <meshStandardMaterial
          map={diff}
          normalMap={nor}
          roughnessMap={arm}
          color="#9a9fa6"
          roughness={0.74}
          metalness={0}
          envMapIntensity={1.25}
          normalScale={new THREE.Vector2(0.9, 0.9)}
        />
      </mesh>
      {/* Solid edge lines. */}
      {edgeX.map((x) => (
        <mesh
          key={x}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[x, 0.012, MID]}
          material={paintMat}
        >
          <planeGeometry args={[0.16, LEN]} />
        </mesh>
      ))}
      <instancedMesh
        ref={dashes}
        args={[undefined, undefined, dashN * dashX.length]}
        frustumCulled={false}
        material={paintMat}
      >
        <boxGeometry args={[0.15, 0.004, 3]} />
      </instancedMesh>
      {/* Road studs: white between lanes, amber on the edges. */}
      <instancedMesh
        ref={studs}
        args={[undefined, undefined, dashN * dashX.length]}
        frustumCulled={false}
      >
        <boxGeometry args={[0.09, 0.02, 0.09]} />
        <meshStandardMaterial
          color="#e9ebe6"
          emissive="#fffbe8"
          emissiveIntensity={0.18}
          roughness={0.3}
        />
      </instancedMesh>
      <instancedMesh
        ref={edgeStuds}
        args={[undefined, undefined, dashN * edgeX.length]}
        frustumCulled={false}
      >
        <boxGeometry args={[0.09, 0.02, 0.09]} />
        <meshStandardMaterial
          color="#e0a431"
          emissive="#ffb72a"
          emissiveIntensity={0.3}
          roughness={0.3}
        />
      </instancedMesh>

      {/* Median: raised kerb, concrete barrier, lamp posts. */}
      <mesh geometry={geo.kerb}>
        <meshStandardMaterial color="#a7aaa9" roughness={0.95} />
      </mesh>
      <mesh geometry={geo.barrier}>
        <meshStandardMaterial color="#c3c5c4" roughness={0.88} />
      </mesh>
      <instancedMesh
        ref={poles}
        args={[undefined, undefined, lampZ.length]}
        frustumCulled={false}
        material={steel}
      >
        <cylinderGeometry args={[0.09, 0.16, 10.2, 10]} />
      </instancedMesh>
      <instancedMesh
        ref={arms}
        args={[undefined, undefined, lampZ.length * 2]}
        frustumCulled={false}
        material={steel}
      >
        <boxGeometry args={[3.1, 0.1, 0.1]} />
      </instancedMesh>
      <instancedMesh
        ref={heads}
        args={[undefined, undefined, lampZ.length * 2]}
        frustumCulled={false}
      >
        <boxGeometry args={[0.9, 0.12, 0.34]} />
        <meshStandardMaterial color="#fff" emissive="#ffe9bd" emissiveIntensity={5} />
      </instancedMesh>
      {lampZ.map((z, i) =>
        [3.1, -3.1].map((dx, j) => (
          <sprite
            key={`${z}${dx}`}
            ref={(s) => {
              if (s) lampHalos.current[i * 2 + j] = s;
            }}
            position={[MEDIAN_X + dx, 10.2, z]}
            scale={[7.5, 7.5, 1]}
            renderOrder={4}
          >
            <spriteMaterial
              map={glow}
              color="#fff0cf"
              transparent
              opacity={0.5}
              depthWrite={false}
              fog={false}
            />
          </sprite>
        )),
      )}

      {/* Steel guard rails on both outer edges. */}
      {RAIL_X.map((x) => (
        <mesh
          key={x}
          geometry={geo.beam}
          position={[x, 0, 0]}
          scale={[x > 0 ? -1 : 1, 1, 1]}
          material={steel}
        />
      ))}
      <instancedMesh
        ref={posts}
        args={[undefined, undefined, postN * 2]}
        frustumCulled={false}
        material={steel}
      >
        <boxGeometry args={[0.09, 0.8, 0.13]} />
      </instancedMesh>
      {/* Delineator posts with reflectors. */}
      <instancedMesh ref={delin} args={[undefined, undefined, delinN * 2]} frustumCulled={false}>
        <boxGeometry args={[0.1, 1, 0.04]} />
        <meshStandardMaterial color="#eef0ee" roughness={0.6} />
      </instancedMesh>
      <instancedMesh
        ref={delinCaps}
        args={[undefined, undefined, delinN * 2]}
        frustumCulled={false}
      >
        <boxGeometry args={[0.11, 0.16, 0.05]} />
        <meshStandardMaterial color="#c2382d" emissive="#ff4a36" emissiveIntensity={0.25} />
      </instancedMesh>

      {/* Overhead message sign across the main carriageway. */}
      <group position={[0, 0, GANTRY_Z]}>
        {[8.4, -6.9].map((x) => (
          <mesh key={x} position={[x, 4.4, 0]} material={steel}>
            <boxGeometry args={[0.4, 8.8, 0.4]} />
          </mesh>
        ))}
        {[8.5, 7.5].map((y) => (
          <mesh key={y} position={[0.75, y, 0]} material={steel}>
            <boxGeometry args={[15.7, 0.16, 0.42]} />
          </mesh>
        ))}
        <mesh position={[0, 6.2, -0.3]}>
          <boxGeometry args={[9.4, 2.5, 0.3]} />
          <meshStandardMaterial color="#14171b" roughness={0.6} />
        </mesh>
        <mesh position={[0, 6.2, -0.46]} rotation={[0, Math.PI, 0]}>
          <planeGeometry args={[9.0, 2.25]} />
          <meshStandardMaterial
            color="#000"
            emissive="#fff"
            emissiveMap={sign}
            emissiveIntensity={2.6}
            fog={false}
          />
        </mesh>
      </group>

      {/* Kilometre board beside the outer rail. */}
      <group position={[KM_BOARD.x, 0, KM_BOARD.z]}>
        <mesh position={[0, 0.9, 0]} material={steel}>
          <boxGeometry args={[0.07, 1.8, 0.07]} />
        </mesh>
        <mesh position={[0, 1.75, 0.05]}>
          <planeGeometry args={[0.8, 1.0]} />
          <meshStandardMaterial map={km} roughness={0.5} />
        </mesh>
        <mesh position={[0, 1.75, -0.05]} rotation={[0, Math.PI, 0]}>
          <planeGeometry args={[0.8, 1.0]} />
          <meshStandardMaterial map={km} roughness={0.5} />
        </mesh>
      </group>

      <instancedMesh ref={trees} args={[treeGeo, undefined, treeN]} frustumCulled={false}>
        <meshStandardMaterial vertexColors roughness={1} envMapIntensity={0.45} />
      </instancedMesh>
    </group>
  );
}
