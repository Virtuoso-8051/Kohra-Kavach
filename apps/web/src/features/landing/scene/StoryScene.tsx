import { Html } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import type { MotionValue } from 'motion/react';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { glowTexture } from './glow';
import { TRUCK_STOPPED_S, buildScenario, vehiclePose } from './kinematics';
import { LazyCanvas } from './LazyCanvas';
import { FogController, Lights, Road, Traffic } from './world';

const WAVE_START_S = 6.5;
const PULSE_START_S = TRUCK_STOPPED_S;
const NODE = new THREE.Vector3(3, 12.5, -24);

interface CamKey {
  p: number;
  pos: [number, number, number];
  look: [number, number, number];
}
const CAM: readonly CamKey[] = [
  { p: 0, pos: [10, 6, 12], look: [-1, 1.5, -16] },
  { p: 0.25, pos: [13, 9.5, -4], look: [0, 5, -26] },
  { p: 0.5, pos: [17, 11, 18], look: [0, 3, -8] },
  { p: 0.75, pos: [14, 8.5, 31], look: [0, 1, -12] },
  { p: 1, pos: [12, 7.5, 26], look: [0, 1, -14] },
];

const smooth = (x: number) => x * x * (3 - 2 * x);

export function cameraAt(p: number): { pos: THREE.Vector3; look: THREE.Vector3 } {
  const c = THREE.MathUtils.clamp(p, 0, 1);
  let i = CAM.length - 2;
  for (let k = 0; k < CAM.length - 1; k++)
    if (c <= CAM[k + 1]!.p) {
      i = k;
      break;
    }
  const a = CAM[i]!;
  const b = CAM[i + 1]!;
  const u = smooth((c - a.p) / (b.p - a.p));
  return {
    pos: new THREE.Vector3(...a.pos).lerp(new THREE.Vector3(...b.pos), u),
    look: new THREE.Vector3(...a.look).lerp(new THREE.Vector3(...b.look), u),
  };
}

function Packet({
  pos,
  color = '#2f8bff',
  size = 0.5,
}: {
  pos: THREE.Vector3;
  color?: string;
  size?: number;
}) {
  return (
    <group position={pos}>
      <mesh>
        <sphereGeometry args={[size * 0.4, 10, 8]} />
        <meshBasicMaterial color={color} fog={false} />
      </mesh>
      <sprite scale={[size * 4, size * 4, 1]}>
        <spriteMaterial
          map={glowTexture()}
          color={color}
          transparent
          opacity={0.9}
          depthWrite={false}
          fog={false}
        />
      </sprite>
    </group>
  );
}

function Story({
  progress,
  lite,
  frozen,
}: {
  progress: MotionValue<number>;
  lite: boolean;
  frozen: boolean;
}) {
  const scenario = useMemo(() => buildScenario(WAVE_START_S, lite ? 2 : 3), [lite]);
  const endS = scenario.loopS - 4.5;
  const tRef = useRef(0);
  const camera = useThree((s) => s.camera);
  const node = useRef<THREE.Group>(null);
  const ring = useRef<THREE.Mesh>(null);
  const pulse = useRef<THREE.Mesh>(null);
  const packets = useRef<Array<THREE.Group | null>>([]);
  const beams = useRef<THREE.Line[]>([]);
  const truckSpec = scenario.vehicles[0]!;
  const followers = scenario.vehicles.slice(1);

  /** Scroll progress -> story seconds (linear inside each stage). */
  const timeAt = (p: number) => {
    const keys: Array<[number, number]> = [
      [0, 0],
      [0.25, TRUCK_STOPPED_S],
      [0.5, WAVE_START_S],
      [0.75, WAVE_START_S + 3],
      [1, endS],
    ];
    for (let i = 0; i < keys.length - 1; i++) {
      const [p0, t0] = keys[i]!;
      const [p1, t1] = keys[i + 1]!;
      if (p <= p1) return t0 + ((p - p0) / (p1 - p0)) * (t1 - t0);
    }
    return endS;
  };

  useFrame((state) => {
    const p = THREE.MathUtils.clamp(progress.get(), 0, 1);
    const t = timeAt(p);
    tRef.current = t;
    const cam = cameraAt(p);
    camera.position.lerp(cam.pos, frozen ? 1 : 0.18);
    camera.lookAt(cam.look);

    const truckPose = vehiclePose(truckSpec, t);
    const truckTop = new THREE.Vector3(truckSpec.x, 3.9, truckPose.z + 1.5);

    // Phone pulse at the truck, packet up to the IoT Core node.
    const upU = THREE.MathUtils.clamp((t - PULSE_START_S) / (WAVE_START_S - PULSE_START_S), 0, 1);
    const pulsing = t >= PULSE_START_S && t < WAVE_START_S + 2;
    if (pulse.current) {
      pulse.current.visible = pulsing;
      pulse.current.position.copy(truckTop);
      const s = 1 + ((state.clock.elapsedTime * 1.4) % 1) * 4;
      pulse.current.scale.setScalar(s);
      (pulse.current.material as THREE.MeshBasicMaterial).opacity = 0.8 * (1 - (s - 1) / 4);
    }
    if (node.current) node.current.rotation.y = state.clock.elapsedTime * 0.6;
    if (ring.current) ring.current.rotation.z = state.clock.elapsedTime * 0.8;

    // packets[0]: truck -> node; packets[1..]: node -> followers.
    const set = (i: number, v: THREE.Vector3 | null) => {
      const g = packets.current[i];
      if (!g) return;
      g.visible = v !== null;
      if (v) g.position.copy(v);
    };
    set(0, upU > 0 && upU < 1 ? truckTop.clone().lerp(NODE, upU) : null);
    const downU = THREE.MathUtils.clamp((t - WAVE_START_S) / 1.6, 0, 1.2);
    followers.forEach((f, i) => {
      const fz = vehiclePose(f, t).z;
      const target = new THREE.Vector3(f.x, 3.2, fz);
      const showDown = downU > 0 && downU < 1;
      set(i + 1, showDown ? NODE.clone().lerp(target, downU) : null);
      const beam = beams.current[i + 1];
      if (beam) {
        beam.visible = downU > 0 && t < WAVE_START_S + 4;
        beam.geometry.setFromPoints([NODE, target]);
      }
    });
    const up = beams.current[0];
    if (up) {
      up.visible = t >= PULSE_START_S;
      up.geometry.setFromPoints([truckTop, NODE]);
    }
  });

  const makeBeam = (i: number) => {
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([NODE, NODE]),
      new THREE.LineBasicMaterial({
        color: '#2f8bff',
        transparent: true,
        opacity: 0.7,
        fog: false,
      }),
    );
    line.visible = false;
    beams.current[i] = line;
    return <primitive key={i} object={line} />;
  };

  return (
    <>
      <FogController visibilityM={85} snap={frozen} />
      <Lights />
      <Road lite={lite} />
      <Traffic scenario={scenario} tRef={tRef} lite={lite} />
      {/* AWS IoT Core node */}
      <group ref={node} position={NODE}>
        <mesh>
          <icosahedronGeometry args={[1.5, 1]} />
          <meshStandardMaterial
            color="#0a1f44"
            emissive="#2f8bff"
            emissiveIntensity={0.9}
            roughness={0.3}
            metalness={0.4}
            fog={false}
          />
        </mesh>
        <mesh ref={ring} rotation={[Math.PI / 2.4, 0, 0]}>
          <torusGeometry args={[2.4, 0.07, 8, 48]} />
          <meshBasicMaterial color="#7cc0ff" fog={false} />
        </mesh>
        <sprite scale={[11, 11, 1]}>
          <spriteMaterial
            map={glowTexture()}
            color="#58a6ff"
            transparent
            opacity={0.7}
            depthWrite={false}
            fog={false}
          />
        </sprite>
      </group>
      <Html
        position={[NODE.x, NODE.y + 3.6, NODE.z]}
        center
        zIndexRange={[5, 0]}
        style={{ pointerEvents: 'none' }}
      >
        <div className="whitespace-nowrap rounded-md bg-brand-900/90 px-3 py-1.5 text-[13px] font-semibold text-white shadow-lg">
          AWS IoT Core
        </div>
      </Html>
      {[0, 1, 2, 3].map(makeBeam)}
      <mesh ref={pulse} rotation={[Math.PI / 2, 0, 0]} visible={false}>
        <torusGeometry args={[1.2, 0.06, 8, 40]} />
        <meshBasicMaterial color="#58a6ff" transparent opacity={0.8} fog={false} />
      </mesh>
      {[0, 1, 2, 3].map((i) => (
        <group key={i} ref={(g) => void (packets.current[i] = g)} visible={false}>
          <Packet
            pos={new THREE.Vector3()}
            size={i === 0 ? 0.7 : 0.55}
            color={i === 0 ? '#2f8bff' : '#14b8a6'}
          />
        </group>
      ))}
    </>
  );
}

/** Scroll-driven 3D story: the camera and the action follow `progress` (0..1). */
export default function StoryStage({
  progress,
  lite,
  frozen,
  className,
  fallback,
}: {
  progress: MotionValue<number>;
  lite: boolean;
  frozen: boolean;
  className?: string;
  fallback?: React.ReactNode;
}) {
  return (
    <LazyCanvas
      className={className}
      camera={{ position: CAM[0]!.pos, fov: 42 }}
      lite={lite}
      frozen={frozen}
      {...(fallback ? { fallback } : {})}
      label="Scroll-driven 3D story: the lead car stops, its phone alerts AWS IoT Core, a warning wave reaches the followers and they slow down"
    >
      <Story progress={progress} lite={lite} frozen={frozen} />
    </LazyCanvas>
  );
}
