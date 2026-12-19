/**
 * Shared 3D world for the landing scenes: wet road with lane markings and guard rails, exponential fog
 * plus drifting haze banks, street lamps, scripted and oncoming traffic, and the blue warning wave.
 * Units are metres. The road runs along z; our carriageway (x -4..4) drives towards -z.
 */
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef, type MutableRefObject } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Car, type LevelsRef } from './Car';
import { glowTexture } from './glow';
import {
  WAVE_MPS,
  fogDensityFor,
  vehiclePose,
  waveZ,
  type VehicleModel,
  type VehicleSpec,
} from './kinematics';
import { MODELS } from './vehicles';

export const FOG_COLOR = '#b9c7dc';
export type TimeRef = MutableRefObject<number>;

/** The road dressing repeats every PERIOD metres, so the camera can drive forever. */
const PERIOD = 48;
const ROAD_LEN = 320;
const ROAD_CENTER_Z = -100;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fog whose density follows the visibility (m) smoothly. */
export function FogController({
  visibilityM,
  snap = false,
  unitsPerM = 1,
}: {
  visibilityM: number;
  snap?: boolean;
  unitsPerM?: number;
}) {
  const scene = useThree((s) => s.scene);
  const target = fogDensityFor(visibilityM) / unitsPerM;
  useEffect(() => {
    scene.fog = new THREE.FogExp2(FOG_COLOR, target);
    scene.background = new THREE.Color(FOG_COLOR);
    return () => {
      scene.fog = null;
    };
    // The fog object is created once; density is eased below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene]);
  useFrame(() => {
    const fog = scene.fog as THREE.FogExp2 | null;
    if (fog) fog.density = snap ? target : fog.density + (target - fog.density) * 0.12;
  });
  return null;
}

/** A soft studio environment: gives the wet road and the paintwork something to reflect. */
export function WetEnvironment({ intensity = 0.5 }: { intensity?: number }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const target = pmrem.fromScene(room, 0.04);
    scene.environment = target.texture;
    scene.environmentIntensity = intensity;
    return () => {
      scene.environment = null;
      target.dispose();
      pmrem.dispose();
    };
  }, [gl, scene, intensity]);
  return null;
}

export function Lights() {
  return (
    <>
      <hemisphereLight args={['#eef3fb', '#8d9db6', 0.95]} />
      <directionalLight position={[-12, 20, 14]} intensity={1.15} color="#fff1dc" />
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Road

const PX_PER_M = 32;
const TILE_M = 12;

/** Asphalt, lane markings and wet patches for one 8 m carriageway, tiled every 12 m. */
function roadTextures(): { map: THREE.CanvasTexture; rough: THREE.CanvasTexture } {
  const w = 8 * PX_PER_M;
  const h = TILE_M * PX_PER_M;
  const rand = rng(7);
  const mk = () => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return { c, g: c.getContext('2d')! };
  };
  const a = mk();
  a.g.fillStyle = '#434d5c';
  a.g.fillRect(0, 0, w, h);
  for (let i = 0; i < 5200; i++) {
    a.g.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.12)';
    a.g.fillRect(rand() * w, rand() * h, 1 + rand() * 2, 1 + rand() * 2);
  }
  // Worn, darker wheel tracks in each lane.
  for (const cx of [2, 6]) {
    const gr = a.g.createLinearGradient((cx - 1.3) * PX_PER_M, 0, (cx + 1.3) * PX_PER_M, 0);
    gr.addColorStop(0, 'rgba(0,0,0,0)');
    gr.addColorStop(0.5, 'rgba(0,0,0,0.2)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    a.g.fillStyle = gr;
    a.g.fillRect((cx - 1.3) * PX_PER_M, 0, 2.6 * PX_PER_M, h);
  }
  const line = (g: CanvasRenderingContext2D, x: number, y: number, lw: number, lh: number) =>
    g.fillRect(x * PX_PER_M, y * PX_PER_M, lw * PX_PER_M, lh * PX_PER_M);
  a.g.fillStyle = '#eef2f8';
  line(a.g, 0.32, 0, 0.16, TILE_M); // left edge line
  a.g.fillStyle = '#f3d36a';
  line(a.g, 7.52, 0, 0.16, TILE_M); // median edge line
  a.g.fillStyle = '#eef2f8';
  line(a.g, 3.92, 0, 0.16, 4); // lane dash: 4 m painted, 8 m gap

  const r = mk();
  r.g.fillStyle = '#8c8c8c';
  r.g.fillRect(0, 0, w, h);
  for (const cx of [2, 6]) {
    r.g.fillStyle = '#505050';
    r.g.fillRect((cx - 0.95) * PX_PER_M, 0, 1.9 * PX_PER_M, h);
  }
  for (let i = 0; i < 14; i++) {
    const px = rand() * w;
    const py = rand() * h;
    const rad = (14 + rand() * 40) * 1;
    const gr = r.g.createRadialGradient(px, py, 0, px, py, rad);
    gr.addColorStop(0, 'rgba(20,20,20,0.9)');
    gr.addColorStop(1, 'rgba(20,20,20,0)');
    r.g.fillStyle = gr;
    r.g.fillRect(px - rad, py - rad, rad * 2, rad * 2);
  }
  r.g.fillStyle = '#c4c4c4';
  line(r.g, 0.32, 0, 0.16, TILE_M);
  line(r.g, 7.52, 0, 0.16, TILE_M);
  line(r.g, 3.92, 0, 0.16, 4);

  const finish = (c: HTMLCanvasElement, srgb: boolean) => {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(1, ROAD_LEN / TILE_M);
    t.anisotropy = 8;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    return t;
  };
  return { map: finish(a.c, true), rough: finish(r.c, false) };
}

function GuardRail({ x, length }: { x: number; length: number }) {
  const posts = useRef<THREE.InstancedMesh>(null);
  const n = Math.floor(length / 4);
  useLayoutEffect(() => {
    const m = posts.current;
    if (!m) return;
    const o = new THREE.Object3D();
    for (let i = 0; i < n; i++) {
      o.position.set(x, 0.38, 60 - i * 4);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  }, [n, x]);
  return (
    <group>
      <mesh position={[x, 0.7, ROAD_CENTER_Z]}>
        <boxGeometry args={[0.1, 0.32, length]} />
        <meshStandardMaterial color="#c3ccd8" metalness={0.65} roughness={0.35} />
      </mesh>
      <mesh position={[x, 0.45, ROAD_CENTER_Z]}>
        <boxGeometry args={[0.07, 0.14, length]} />
        <meshStandardMaterial color="#b4bfce" metalness={0.65} roughness={0.4} />
      </mesh>
      <instancedMesh ref={posts} args={[undefined, undefined, n]}>
        <boxGeometry args={[0.12, 0.76, 0.12]} />
        <meshStandardMaterial color="#6f7a8b" roughness={0.7} />
      </instancedMesh>
    </group>
  );
}

function Shrubs({ lite }: { lite: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const step = lite ? 4.8 : 2.4;
  const n = Math.floor(ROAD_LEN / step);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    const o = new THREE.Object3D();
    const rand = rng(11);
    for (let i = 0; i < n; i++) {
      const side = i % 2 === 0 ? 5.15 : 6.85;
      o.position.set(side + (rand() - 0.5) * 0.3, 0.95, 60 - i * step);
      const s = 0.26 + rand() * 0.16;
      o.scale.set(s * 1.1, s * 1.2, s * 1.5);
      o.rotation.y = rand() * 6;
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  }, [n, step]);
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, n]}>
      <icosahedronGeometry args={[1, 1]} />
      <meshStandardMaterial color="#62806c" roughness={1} />
    </instancedMesh>
  );
}

function LampPosts({ lite }: { lite: boolean }) {
  const spacing = 24;
  const zs = useMemo(
    () =>
      Array.from({ length: Math.floor(ROAD_LEN / spacing) }, (_, i) => 60 - i * spacing).slice(
        0,
        lite ? 8 : 14,
      ),
    [lite],
  );
  const glow = glowTexture();
  return (
    <group>
      {zs.map((z) => (
        <group key={z} position={[6, 0, z]}>
          <mesh position={[0, 4.6, 0]}>
            <cylinderGeometry args={[0.07, 0.12, 9.2, 8]} />
            <meshStandardMaterial color="#8696ad" metalness={0.4} roughness={0.5} />
          </mesh>
          {[-1, 1].map((s) => (
            <group key={s}>
              <mesh position={[s * 1.4, 9.05, 0]} rotation={[0, 0, s * 0.08]}>
                <boxGeometry args={[2.9, 0.09, 0.09]} />
                <meshStandardMaterial color="#8696ad" metalness={0.4} roughness={0.5} />
              </mesh>
              <mesh position={[s * 2.7, 8.95, 0]}>
                <boxGeometry args={[0.8, 0.14, 0.34]} />
                <meshBasicMaterial color="#ffe2a0" />
              </mesh>
              <sprite position={[s * 2.7, 8.8, 0]} scale={[8, 8, 1]}>
                <spriteMaterial
                  map={glow}
                  color="#ffd27a"
                  transparent
                  opacity={0.7}
                  depthWrite={false}
                />
              </sprite>
              {/* Light pool on the wet road */}
              <mesh
                position={[s * 2.9 + (s < 0 ? -0.1 : 0.1), 0.03, 0]}
                rotation={[-Math.PI / 2, 0, 0]}
              >
                <planeGeometry args={[13, 15]} />
                <meshBasicMaterial
                  map={glow}
                  color="#ffcf80"
                  transparent
                  opacity={0.34}
                  depthWrite={false}
                  blending={THREE.AdditiveBlending}
                  fog={false}
                />
              </mesh>
            </group>
          ))}
        </group>
      ))}
    </group>
  );
}

/**
 * The carriageways, median, guard rails and lamps. With `follow` the whole set re-centres on the
 * camera in steps of PERIOD metres (the pattern repeats, so nobody can see it jump).
 */
export function Road({ lite, follow = true }: { lite: boolean; follow?: boolean }) {
  const group = useRef<THREE.Group>(null);
  const camera = useThree((s) => s.camera);
  const tex = useMemo(() => roadTextures(), []);
  useFrame(() => {
    if (group.current) {
      group.current.position.z = follow ? Math.round(camera.position.z / PERIOD) * PERIOD : 0;
    }
  });
  return (
    <group ref={group}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[6, -0.03, ROAD_CENTER_Z]}>
        <planeGeometry args={[560, ROAD_LEN + 80]} />
        <meshStandardMaterial color="#a3b2c6" roughness={1} />
      </mesh>
      {[0, 12].map((x) => (
        <mesh key={x} rotation={[-Math.PI / 2, 0, 0]} position={[x, 0, ROAD_CENTER_Z]}>
          <planeGeometry args={[8, ROAD_LEN]} />
          <meshStandardMaterial
            map={tex.map}
            roughnessMap={tex.rough}
            roughness={1}
            metalness={0.05}
            envMapIntensity={1.6}
          />
        </mesh>
      ))}
      {/* Median: low concrete barrier with shrubs either side */}
      <mesh position={[6, 0.45, ROAD_CENTER_Z]}>
        <boxGeometry args={[0.55, 0.9, ROAD_LEN]} />
        <meshStandardMaterial color="#d3dae5" roughness={0.8} />
      </mesh>
      <Shrubs lite={lite} />
      <GuardRail x={-4.9} length={ROAD_LEN} />
      <GuardRail x={16.9} length={ROAD_LEN} />
      <LampPosts lite={lite} />
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Haze: drifting soft banks of mist that sit between the camera and the cars

function puffTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const rand = rng(3);
  for (let i = 0; i < 9; i++) {
    const x = 64 + (rand() - 0.5) * 50;
    const y = 64 + (rand() - 0.5) * 40;
    const r = 24 + rand() * 24;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(255,255,255,0.55)');
    gr.addColorStop(0.5, 'rgba(255,255,255,0.22)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
  }
  const edge = g.createRadialGradient(64, 64, 30, 64, 64, 64);
  edge.addColorStop(0, 'rgba(0,0,0,0)');
  edge.addColorStop(1, 'rgba(0,0,0,1)');
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = edge;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

const HAZE_VERT = /* glsl */ `
  attribute vec4 aSeed;
  uniform float uTime;
  uniform float uCamZ;
  uniform float uSpan;
  varying vec2 vUv;
  varying float vFade;
  void main() {
    float zb = aSeed.z * uSpan + uTime * 1.4;
    float top = uCamZ + 8.0;
    float zw = top - mod(top - zb, uSpan);
    vec3 c = vec3(aSeed.x + sin(uTime * 0.06 + aSeed.z * 40.0) * 1.6, aSeed.y, zw);
    float d = distance(cameraPosition, c);
    vFade = smoothstep(14.0, 42.0, d) * (1.0 - smoothstep(uSpan * 0.5, uSpan * 0.92, d));
    float ang = fract(aSeed.x * 17.0 + aSeed.y * 3.0) * 6.2831;
    float ca = cos(ang);
    float sa = sin(ang);
    vec2 q = vec2(ca * position.x - sa * position.y, sa * position.x + ca * position.y) * aSeed.w;
    vec4 mv = viewMatrix * vec4(c, 1.0);
    mv.xy += q;
    vUv = uv;
    gl_Position = projectionMatrix * mv;
  }
`;
const HAZE_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vUv;
  varying float vFade;
  void main() {
    float a = texture2D(uMap, vUv).a * uOpacity * vFade;
    gl_FragColor = vec4(uColor, a);
    #include <colorspace_fragment>
  }
`;

/** Soft haze banks: low, wide and slow, so the fog reads as volume and not as a flat tint. */
export function Haze({ lite, opacity = 0.14 }: { lite: boolean; opacity?: number }) {
  const camera = useThree((s) => s.camera);
  const count = lite ? 34 : 84;
  const span = 130;
  const { geometry, material } = useMemo(() => {
    const quad = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = quad.index;
    geo.setAttribute('position', quad.getAttribute('position'));
    geo.setAttribute('uv', quad.getAttribute('uv'));
    const rand = rng(21);
    const seed = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      seed[i * 4] = -22 + rand() * 62;
      seed[i * 4 + 1] = 0.5 + rand() * rand() * 7;
      seed[i * 4 + 2] = rand();
      seed[i * 4 + 3] = 11 + rand() * 17;
    }
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
    geo.instanceCount = count;
    const mat = new THREE.ShaderMaterial({
      vertexShader: HAZE_VERT,
      fragmentShader: HAZE_FRAG,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uCamZ: { value: 0 },
        uSpan: { value: span },
        uMap: { value: puffTexture() },
        uColor: { value: new THREE.Color('#e3ebf6') },
        uOpacity: { value: opacity },
      },
    });
    return { geometry: geo, material: mat };
  }, [count, opacity]);
  useFrame((state) => {
    material.uniforms.uTime!.value = state.clock.elapsedTime;
    material.uniforms.uCamZ!.value = camera.position.z;
  });
  return <mesh geometry={geometry} material={material} frustumCulled={false} renderOrder={5} />;
}

// ---------------------------------------------------------------------------------------------
// Traffic

/** One scripted vehicle: pose from the scenario time, brake lights, headlight bloom, amber halo once warned. */
export function ScriptedVehicle({ spec, tRef }: { spec: VehicleSpec; tRef: TimeRef }) {
  const group = useRef<THREE.Group>(null);
  const levels = useRef({ tail: 0.05, head: 0.7 });
  const warn = useRef<THREE.SpriteMaterial>(null);
  const def = MODELS[spec.model];

  useFrame((state) => {
    const t = tRef.current;
    const p = vehiclePose(spec, t);
    group.current?.position.set(spec.x, 0, p.z);
    levels.current.tail += ((p.braking ? 1 : 0.05) - levels.current.tail) * 0.5;
    if (warn.current) {
      const on = spec.warnedAtS !== null && t >= spec.warnedAtS && p.speedMps > 0.05;
      const target = on ? 0.6 + 0.3 * Math.sin(state.clock.elapsedTime * 6) : 0;
      warn.current.opacity += (target - warn.current.opacity) * 0.3;
    }
  });

  return (
    <group ref={group} position={[spec.x, 0, spec.z0]}>
      <group rotation={[0, Math.PI, 0]}>
        <Car model={spec.model} color={spec.color} levels={levels} />
        {/* Lit fog ahead of the vehicle: its own headlights */}
        <sprite position={[0, def.hei * 0.35, def.len / 2 + 5]} scale={[10, 7, 1]}>
          <spriteMaterial
            map={glowTexture()}
            color="#fff3d6"
            transparent
            opacity={0.3}
            depthWrite={false}
          />
        </sprite>
      </group>
      {spec.warnedAtS !== null && (
        <sprite position={[0, def.hei + 0.9, 0]} scale={[4.4, 4.4, 1]}>
          <spriteMaterial
            ref={warn}
            map={glowTexture()}
            color="#ff9b1a"
            transparent
            opacity={0}
            depthWrite={false}
            fog={false}
          />
        </sprite>
      )}
    </group>
  );
}

const ONCOMING: ReadonlyArray<{ model: VehicleModel; color: string; x: number }> = [
  { model: 'suv', color: '#e6e8ec', x: 10.1 },
  { model: 'truck', color: '#d4501f', x: 13.9 },
  { model: 'sedan', color: '#9aa3b2', x: 13.9 },
  { model: 'taxi', color: '#f2b21a', x: 10.1 },
  { model: 'hatch', color: '#1f3b73', x: 13.9 },
  { model: 'bus', color: '#e8edf5', x: 10.1 },
];

/** Traffic in the other carriageway: headlights coming at us through the fog. */
export function Oncoming({ count }: { count: number }) {
  const camera = useThree((s) => s.camera);
  const refs = useRef<Array<THREE.Group | null>>([]);
  const levels = useRef({ tail: 0, head: 1 });
  const span = 230;
  const specs = useMemo(
    () => ONCOMING.slice(0, count).map((o, i) => ({ ...o, z: -(i * span) / count })),
    [count],
  );
  useFrame((state) => {
    const top = camera.position.z + 24;
    specs.forEach((s, i) => {
      const zb = s.z + 15 * state.clock.elapsedTime;
      const z = top - ((((top - zb) % span) + span) % span);
      refs.current[i]?.position.set(s.x, 0, z);
    });
  });
  return (
    <>
      {specs.map((s, i) => (
        <group key={i} ref={(g) => void (refs.current[i] = g)}>
          <Car model={s.model} color={s.color} lamps="head" levels={levels} />
        </group>
      ))}
    </>
  );
}

/** A stationary vehicle, tail lights on (used by the safe-speed scene). */
export function ParkedCar({
  model = 'sedan',
  color,
  x,
  z,
}: {
  model?: VehicleModel;
  color: string;
  x: number;
  z: number;
}) {
  const levels = useRef({ tail: 0.8, head: 0 });
  return (
    <group position={[x, 0, z]} rotation={[0, Math.PI, 0]}>
      <Car model={model} color={color} levels={levels} />
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// The blue warning wave

function waveTextures(): { curtain: THREE.CanvasTexture; slab: THREE.CanvasTexture } {
  const cv = document.createElement('canvas');
  cv.width = 16;
  cv.height = 128;
  const g = cv.getContext('2d')!;
  const gr = g.createLinearGradient(0, 0, 0, 128);
  gr.addColorStop(0, 'rgba(120,190,255,0)');
  gr.addColorStop(0.5, 'rgba(120,190,255,0.5)');
  gr.addColorStop(1, 'rgba(190,225,255,1)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 16, 128);
  const sl = document.createElement('canvas');
  sl.width = 16;
  sl.height = 128;
  const s = sl.getContext('2d')!;
  const sg = s.createLinearGradient(0, 0, 0, 128);
  sg.addColorStop(0, 'rgba(60,140,255,0)');
  sg.addColorStop(0.6, 'rgba(60,140,255,0.5)');
  sg.addColorStop(1, 'rgba(150,205,255,1)');
  s.fillStyle = sg;
  s.fillRect(0, 0, 16, 128);
  return { curtain: new THREE.CanvasTexture(cv), slab: new THREE.CanvasTexture(sl) };
}

/** The warning wave: a glowing curtain and a fading blue slab sweeping back along the carriageway. */
export function WarningWave({ tRef }: { tRef: TimeRef }) {
  const group = useRef<THREE.Group>(null);
  const mats = useRef<THREE.MeshBasicMaterial[]>([]);
  const tex = useMemo(() => waveTextures(), []);
  const add = (m: THREE.MeshBasicMaterial | null) => {
    if (m && !mats.current.includes(m)) mats.current.push(m);
  };
  useFrame((state) => {
    const z = waveZ(tRef.current);
    const g = group.current;
    if (!g) return;
    g.visible = z !== null && z < 110;
    if (z === null) return;
    g.position.z = z;
    const fade =
      THREE.MathUtils.clamp((110 - z) / 40, 0, 1) * THREE.MathUtils.clamp((z + 29) / 4, 0, 1);
    const pulse = 0.88 + 0.12 * Math.sin(state.clock.elapsedTime * 9);
    mats.current.forEach(
      (m, i) => (m.opacity = (i === 0 ? 0.85 : i === 1 ? 0.8 : 1) * fade * pulse),
    );
  });
  const WIDTH = 8.6;
  return (
    <group ref={group} visible={false}>
      <mesh position={[0, 2.5, 0]}>
        <planeGeometry args={[WIDTH, 5]} />
        <meshBasicMaterial
          ref={add}
          map={tex.curtain}
          color="#2a86ff"
          transparent
          side={THREE.DoubleSide}
          depthWrite={false}
          fog={false}
        />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.06, -(WAVE_MPS * 0.55)]}>
        <planeGeometry args={[WIDTH, WAVE_MPS * 1.1]} />
        <meshBasicMaterial
          ref={add}
          map={tex.slab}
          color="#2a86ff"
          transparent
          depthWrite={false}
          fog={false}
        />
      </mesh>
      <mesh position={[0, 0.12, 0]}>
        <boxGeometry args={[WIDTH, 0.12, 0.22]} />
        <meshBasicMaterial ref={add} color="#2f8bff" transparent fog={false} />
      </mesh>
    </group>
  );
}
