import { Html } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { Suspense, useRef } from 'react';
import * as THREE from 'three';
import { LazyCanvas } from './LazyCanvas';
import { FogController, Lights, ParkedCar, Road, WetEnvironment } from './world';

/** Scene units per metre: 300 m of road is 36 units. */
const K = 0.12;
const LANE_SAFE = -1.9;
const LANE_LIMIT = 1.9;

export interface SafeSpeedInput {
  visibilityM: number;
  reactionS: number;
  decelMps2: number;
  safeKmh: number;
  limitKmh: number;
}

interface Dist {
  reaction: number;
  braking: number;
}
const dist = (kmh: number, tr: number, a: number): Dist => {
  const v = kmh / 3.6;
  return { reaction: v * tr, braking: (v * v) / (2 * a) };
};

/** A bar on the road surface from metre a to metre b (scaled, animated by the parent). */
function Bar({
  color,
  emissive,
  meshRef,
}: {
  color: string;
  emissive: string;
  meshRef: React.RefObject<THREE.Mesh | null>;
}) {
  return (
    <mesh ref={meshRef} position={[0, 0.12, 0]}>
      <boxGeometry args={[1.5, 0.2, 1]} />
      <meshStandardMaterial
        color={color}
        emissive={emissive}
        emissiveIntensity={0.55}
        fog={false}
      />
    </mesh>
  );
}

function SafeSpeed({
  input,
  lite,
  frozen,
}: {
  input: SafeSpeedInput;
  lite: boolean;
  frozen: boolean;
}) {
  const camera = useThree((s) => s.camera);
  const refs = {
    safeReact: useRef<THREE.Mesh>(null),
    safeBrake: useRef<THREE.Mesh>(null),
    limReact: useRef<THREE.Mesh>(null),
    limBrake: useRef<THREE.Mesh>(null),
    limOver: useRef<THREE.Mesh>(null),
  };
  const wall = useRef<THREE.Group>(null);
  const cur = useRef({ v: input.visibilityM, sr: 0, sb: 0, lr: 0, lb: 0 });

  const safe = dist(input.safeKmh, input.reactionS, input.decelMps2);
  const lim = dist(input.limitKmh, input.reactionS, input.decelMps2);
  const limEnd = lim.reaction + lim.braking;
  const over = limEnd > input.visibilityM;

  useFrame((_, dt) => {
    const c = cur.current;
    const k = frozen ? 1 : 1 - Math.pow(0.0005, dt);
    c.v += (input.visibilityM - c.v) * k;
    c.sr += (safe.reaction - c.sr) * k;
    c.sb += (safe.braking - c.sb) * k;
    c.lr += (lim.reaction - c.lr) * k;
    c.lb += (lim.braking - c.lb) * k;
    const place = (m: THREE.Mesh | null, x: number, a: number, b: number) => {
      if (!m) return;
      const len = Math.max(0.001, b - a) * K;
      m.visible = b - a > 0.01;
      m.scale.z = len;
      m.position.set(x, 0.12, -(a * K + len / 2));
    };
    place(refs.safeReact.current, LANE_SAFE, 0, c.sr);
    place(refs.safeBrake.current, LANE_SAFE, c.sr, c.sr + c.sb);
    const limInside = Math.min(c.v, c.lr + c.lb);
    place(refs.limReact.current, LANE_LIMIT, 0, Math.min(c.lr, c.v));
    place(refs.limBrake.current, LANE_LIMIT, Math.min(c.lr, c.v), limInside);
    place(refs.limOver.current, LANE_LIMIT, c.v, Math.max(c.v, c.lr + c.lb));
    if (wall.current) wall.current.position.z = -c.v * K;

    const span = Math.max(c.v, c.lr + c.lb + 15, 60) * K;
    const pos = new THREE.Vector3(span * 0.35 + 3, span * 0.45 + 3, span * 0.35 + 7);
    camera.position.lerp(pos, frozen ? 1 : 0.1);
    camera.lookAt(0, 0, -span * 0.48);
  });

  return (
    <>
      <FogController visibilityM={input.visibilityM} snap={frozen} unitsPerM={K * 4} />
      <WetEnvironment />
      <Lights />
      <Road lite={lite} follow={false} />
      <Suspense fallback={null}>
        <ParkedCar model="suv" color="#e9ecf1" x={LANE_SAFE} z={2.6} />
        <ParkedCar model="sedan" color="#2a4a8f" x={LANE_LIMIT} z={2.6} />
      </Suspense>
      <Bar color="#86e0a8" emissive="#16a34a" meshRef={refs.safeReact} />
      <Bar color="#16a34a" emissive="#0c7a35" meshRef={refs.safeBrake} />
      <Bar color="#c3ccd9" emissive="#6a7788" meshRef={refs.limReact} />
      <Bar color="#4b5563" emissive="#1f2937" meshRef={refs.limBrake} />
      <Bar color="#ff6b70" emissive="#e5484d" meshRef={refs.limOver} />
      {/* Edge of what the driver can see, with a stopped truck just inside it */}
      <group ref={wall}>
        <mesh position={[0, 2.6, 0]}>
          <planeGeometry args={[9, 5.2]} />
          <meshBasicMaterial
            color="#e9f1fb"
            transparent
            opacity={0.5}
            depthWrite={false}
            fog={false}
            side={THREE.DoubleSide}
          />
        </mesh>
        <mesh position={[0, 0.1, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[9, 0.3]} />
          <meshBasicMaterial color="#0b0f14" fog={false} />
        </mesh>
        <Html position={[0, 5.9, 0]} center style={{ pointerEvents: 'none' }}>
          <div className="whitespace-nowrap rounded-md bg-ink-900 px-3 py-1.5 text-[13px] font-semibold text-white">
            You see {Math.round(input.visibilityM)} m
          </div>
        </Html>
        <Suspense fallback={null}>
          <ParkedCar model="truck" color="#2563b8" x={LANE_LIMIT} z={-7} />
        </Suspense>
      </group>
      <Html position={[LANE_SAFE - 1.2, 1.8, 6]} center style={{ pointerEvents: 'none' }}>
        <div className="whitespace-nowrap rounded-md bg-safe-strong px-2.5 py-1 text-[13px] font-semibold text-white">
          {Math.round(input.safeKmh)} km/h: stops in {Math.round(safe.reaction + safe.braking)} m
        </div>
      </Html>
      <Html position={[LANE_LIMIT + 1.2, 1.8, 6]} center style={{ pointerEvents: 'none' }}>
        <div
          className={`whitespace-nowrap rounded-md px-2.5 py-1 text-[13px] font-semibold text-white ${over ? 'bg-critical-strong' : 'bg-ink-600'}`}
        >
          {input.limitKmh} km/h: needs {Math.round(limEnd)} m
        </div>
      </Html>
    </>
  );
}

export default function SafeSpeedStage({
  input,
  lite,
  frozen,
  className,
  fallback,
}: {
  input: SafeSpeedInput;
  lite: boolean;
  frozen: boolean;
  className?: string;
  fallback?: React.ReactNode;
}) {
  return (
    <LazyCanvas
      className={className}
      camera={{ position: [10, 10, 14], fov: 42 }}
      lite={lite}
      frozen={frozen}
      {...(fallback ? { fallback } : {})}
      label={`3D road: stopping distance at ${Math.round(input.safeKmh)} km/h fits inside ${Math.round(input.visibilityM)} m of visibility; at ${input.limitKmh} km/h it ${
        dist(input.limitKmh, input.reactionS, input.decelMps2).reaction +
          dist(input.limitKmh, input.reactionS, input.decelMps2).braking >
        input.visibilityM
          ? 'does not'
          : 'does'
      }`}
    >
      <SafeSpeed input={input} lite={lite} frozen={frozen} />
    </LazyCanvas>
  );
}
