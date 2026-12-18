/** Shared 3D world for the landing scenes: road, fog, traffic, tail lights, the warning wave. */
import { RoundedBox } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import * as THREE from 'three';
import { glowTexture } from './glow';
import { fogDensityFor, vehiclePose, waveZ, type Scenario, type VehicleSpec } from './kinematics';

export const FOG_COLOR = '#c9d8ee';
export type TimeRef = MutableRefObject<number>;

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

function roadTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#46546a';
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = 'rgba(255,255,255,0.12)';
  for (let i = 0; i < 90; i++) g.fillRect(Math.random() * 128, Math.random() * 128, 2, 2);
  g.fillStyle = '#eef3fa';
  g.fillRect(4, 0, 4, 128);
  g.fillRect(120, 0, 4, 128);
  g.fillRect(62, 8, 4, 64);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

const ROAD_LEN = 360;
const ROAD_Z = -120;

export function Road({ lite }: { lite: boolean }) {
  const tex = useMemo(() => {
    const t = roadTexture();
    t.repeat.set(1, ROAD_LEN / 6);
    return t;
  }, []);
  const posts = useMemo(() => Array.from({ length: lite ? 7 : 16 }, (_, i) => 24 - i * 16), [lite]);
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, ROAD_Z]}>
        <planeGeometry args={[500, ROAD_LEN]} />
        <meshStandardMaterial color="#b4c4d8" roughness={1} />
      </mesh>
      {[0, 12].map((x) => (
        <mesh key={x} rotation={[-Math.PI / 2, 0, 0]} position={[x, 0, ROAD_Z]}>
          <planeGeometry args={[8, ROAD_LEN]} />
          <meshStandardMaterial map={tex} roughness={0.85} />
        </mesh>
      ))}
      {/* Median barrier */}
      <mesh position={[6, 0.45, ROAD_Z]}>
        <boxGeometry args={[0.5, 0.9, ROAD_LEN]} />
        <meshStandardMaterial color="#dfe7f2" />
      </mesh>
      {/* Lamp posts: warm heads that glow through the fog */}
      {posts.map((z) => (
        <group key={z} position={[6, 0, z]}>
          <mesh position={[0, 3.5, 0]}>
            <cylinderGeometry args={[0.08, 0.1, 7, 6]} />
            <meshStandardMaterial color="#8fa0b8" />
          </mesh>
          <mesh position={[0, 7, 0]}>
            <sphereGeometry args={[0.28, 10, 8]} />
            <meshBasicMaterial color="#ffd77a" />
          </mesh>
          <sprite position={[0, 7, 0]} scale={[5.5, 5.5, 1]}>
            <spriteMaterial
              map={glowTexture()}
              color="#ffcf6b"
              transparent
              opacity={0.65}
              depthWrite={false}
            />
          </sprite>
        </group>
      ))}
    </group>
  );
}

function CarModel({
  kind,
  color,
  brakeMat,
}: {
  kind: 'truck' | 'car';
  color: string;
  brakeMat: THREE.MeshStandardMaterial;
}) {
  const glass = '#1d2a3d';
  if (kind === 'truck') {
    return (
      <group>
        <RoundedBox args={[2.5, 3.1, 8.6]} radius={0.14} smoothness={2} position={[0, 2.15, 1.6]}>
          <meshStandardMaterial color={color} roughness={0.5} metalness={0.1} />
        </RoundedBox>
        <RoundedBox args={[2.4, 2.3, 2.3]} radius={0.2} smoothness={2} position={[0, 1.7, -4.2]}>
          <meshStandardMaterial color="#2d6cdf" roughness={0.45} />
        </RoundedBox>
        <mesh position={[0, 2.3, -5.36]}>
          <boxGeometry args={[2.0, 0.9, 0.05]} />
          <meshStandardMaterial color={glass} />
        </mesh>
        {[-1, 1].map((s) => (
          <group key={s}>
            {[-4.2, 0.2, 2.4, 4.6].map((z) => (
              <mesh key={z} position={[s * 1.2, 0.5, z]} rotation={[0, 0, Math.PI / 2]}>
                <cylinderGeometry args={[0.5, 0.5, 0.35, 10]} />
                <meshStandardMaterial color="#1a1f27" />
              </mesh>
            ))}
            <mesh position={[s * 0.85, 0.95, 5.93]}>
              <boxGeometry args={[0.5, 0.28, 0.06]} />
              <primitive object={brakeMat} attach="material" />
            </mesh>
          </group>
        ))}
      </group>
    );
  }
  return (
    <group>
      <RoundedBox args={[1.9, 0.75, 4.4]} radius={0.22} smoothness={3} position={[0, 0.72, 0]}>
        <meshStandardMaterial color={color} roughness={0.35} metalness={0.25} />
      </RoundedBox>
      <RoundedBox args={[1.65, 0.62, 2.3]} radius={0.22} smoothness={3} position={[0, 1.32, 0.2]}>
        <meshStandardMaterial color={glass} roughness={0.2} metalness={0.4} />
      </RoundedBox>
      {[-1, 1].map((s) => (
        <group key={s}>
          {[-1.45, 1.45].map((z) => (
            <mesh key={z} position={[s * 0.92, 0.38, z]} rotation={[0, 0, Math.PI / 2]}>
              <cylinderGeometry args={[0.38, 0.38, 0.26, 10]} />
              <meshStandardMaterial color="#161b22" />
            </mesh>
          ))}
          <mesh position={[s * 0.68, 0.88, 2.21]}>
            <boxGeometry args={[0.42, 0.17, 0.06]} />
            <primitive object={brakeMat} attach="material" />
          </mesh>
          <mesh position={[s * 0.68, 0.82, -2.21]}>
            <boxGeometry args={[0.38, 0.14, 0.05]} />
            <meshBasicMaterial color="#fff6d6" />
          </mesh>
        </group>
      ))}
    </group>
  );
}

/** One scripted vehicle: pose from the scenario time, brake lights, and an amber halo once warned. */
export function Vehicle({
  spec,
  tRef,
  showGlow = true,
}: {
  spec: VehicleSpec;
  tRef: TimeRef;
  showGlow?: boolean;
}) {
  const group = useRef<THREE.Group>(null);
  const brakeMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#7a1318',
        emissive: '#ff2a31',
        emissiveIntensity: 0.5,
      }),
    [],
  );
  const tailGlow = useRef<THREE.SpriteMaterial>(null);
  const warnGlow = useRef<THREE.SpriteMaterial>(null);
  const rearZ = spec.kind === 'truck' ? 6 : 2.3;
  const rearY = spec.kind === 'truck' ? 1 : 0.9;
  const halo = spec.kind === 'truck' ? 4.8 : 3;

  useFrame((state) => {
    const t = tRef.current;
    const p = vehiclePose(spec, t);
    group.current?.position.set(spec.x, 0, p.z);
    const pulse = 0.75 + 0.25 * Math.sin(state.clock.elapsedTime * 7);
    brakeMat.emissiveIntensity = p.braking ? 3.2 * pulse : 0.5;
    if (tailGlow.current) tailGlow.current.opacity = p.braking ? 0.85 * pulse : 0.2;
    if (warnGlow.current) {
      const on = spec.warnedAtS !== null && t >= spec.warnedAtS;
      warnGlow.current.opacity = on ? 0.55 + 0.3 * Math.sin(state.clock.elapsedTime * 5) : 0;
    }
  });

  return (
    <group ref={group} position={[spec.x, 0, spec.z0]}>
      <CarModel kind={spec.kind} color={spec.color} brakeMat={brakeMat} />
      {showGlow &&
        [-1, 1].map((s) => (
          <sprite
            key={s}
            position={[s * (spec.kind === 'truck' ? 0.85 : 0.68), rearY, rearZ + 0.2]}
            scale={[2.6, 2.6, 1]}
          >
            <spriteMaterial
              ref={s === -1 ? tailGlow : undefined}
              map={glowTexture()}
              color="#ff2a31"
              transparent
              opacity={0.2}
              depthWrite={false}
            />
          </sprite>
        ))}
      {spec.warnedAtS !== null && (
        <sprite position={[0, spec.kind === 'truck' ? 4.4 : 2.6, 0]} scale={[halo, halo, 1]}>
          <spriteMaterial
            ref={warnGlow}
            map={glowTexture()}
            color="#f08c00"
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

/** The blue warning wave: a glowing curtain and ground slab sweeping back along the carriageway. */
export function WarningWave({ tRef, waveStartS }: { tRef: TimeRef; waveStartS: number }) {
  const group = useRef<THREE.Group>(null);
  const mats = useRef<THREE.MeshBasicMaterial[]>([]);
  const add = (m: THREE.MeshBasicMaterial | null) => {
    if (m && !mats.current.includes(m)) mats.current.push(m);
  };
  useFrame(() => {
    const z = waveZ(tRef.current, waveStartS);
    const g = group.current;
    if (!g) return;
    g.visible = z !== null && z < 90;
    if (z === null) return;
    g.position.z = z;
    const fade = THREE.MathUtils.clamp((90 - z) / 40, 0, 1);
    mats.current.forEach((m, i) => (m.opacity = (i === 0 ? 0.38 : i === 1 ? 0.55 : 0.9) * fade));
  });
  return (
    <group ref={group} visible={false}>
      <mesh position={[0, 1.6, 0]}>
        <planeGeometry args={[8.6, 3.2]} />
        <meshBasicMaterial
          ref={add}
          color="#3d8bff"
          transparent
          opacity={0.38}
          side={THREE.DoubleSide}
          depthWrite={false}
          fog={false}
        />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.05, 0]}>
        <planeGeometry args={[8.6, 6]} />
        <meshBasicMaterial
          ref={add}
          color="#58a6ff"
          transparent
          opacity={0.55}
          depthWrite={false}
          fog={false}
        />
      </mesh>
      <mesh position={[0, 3.2, 0]}>
        <boxGeometry args={[8.6, 0.12, 0.12]} />
        <meshBasicMaterial ref={add} color="#bfe0ff" transparent opacity={0.9} fog={false} />
      </mesh>
    </group>
  );
}

/** Traffic in the other carriageway (adds life; unaffected by the story). */
export function Oncoming({ tRef, count }: { tRef: TimeRef; count: number }) {
  const refs = useRef<Array<THREE.Group | null>>([]);
  const specs = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => ({
        x: 10.1 + (i % 2) * 3.8,
        z0: -90 + i * 41,
        color: ['#d9e2ef', '#f08c8c', '#9fb7d9', '#e7dcc4'][i % 4]!,
      })),
    [count],
  );
  const mats = useMemo(
    () =>
      specs.map(
        () =>
          new THREE.MeshStandardMaterial({
            color: '#7a1318',
            emissive: '#ff2a31',
            emissiveIntensity: 0.5,
          }),
      ),
    [specs],
  );
  useFrame(() => {
    const t = tRef.current;
    specs.forEach((s, i) => {
      const z = -120 + ((((s.z0 + 120 + 16 * t) % 170) + 170) % 170);
      refs.current[i]?.position.set(s.x, 0, z);
    });
  });
  return (
    <>
      {specs.map((s, i) => (
        <group key={i} ref={(g) => void (refs.current[i] = g)} rotation={[0, Math.PI, 0]}>
          <CarModel kind="car" color={s.color} brakeMat={mats[i]!} />
        </group>
      ))}
    </>
  );
}

export function Lights() {
  return (
    <>
      <hemisphereLight args={['#ffffff', '#9fb2cc', 1.15]} />
      <directionalLight position={[10, 18, 8]} intensity={1.5} color="#fff4e0" />
    </>
  );
}

export function Traffic({
  scenario,
  tRef,
  lite,
}: {
  scenario: Scenario;
  tRef: TimeRef;
  lite: boolean;
}) {
  return (
    <>
      {scenario.vehicles.map((v) => (
        <Vehicle key={v.id} spec={v} tRef={tRef} />
      ))}
      <WarningWave tRef={tRef} waveStartS={scenario.waveStartS} />
      <Oncoming tRef={tRef} count={lite ? 2 : 4} />
    </>
  );
}

/** A stationary vehicle (used by the safe-speed scene). */
export function ParkedCar({
  kind = 'car',
  color,
  x,
  z,
}: {
  kind?: 'car' | 'truck';
  color: string;
  x: number;
  z: number;
}) {
  const mat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#7a1318',
        emissive: '#ff2a31',
        emissiveIntensity: 0.6,
      }),
    [],
  );
  return (
    <group position={[x, 0, z]}>
      <CarModel kind={kind} color={color} brakeMat={mat} />
    </group>
  );
}
