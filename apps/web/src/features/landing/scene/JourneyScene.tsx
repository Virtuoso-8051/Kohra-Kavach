import { Html } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import type { MotionValue } from 'motion/react';
import { Suspense, useMemo, useRef, useState, type MutableRefObject } from 'react';
import * as THREE from 'three';
import { cloudTexture, glowTexture } from './glow';
import { CRUISE_MPS, PULSE_START_S, WAVE_START_S, buildScenario, vehiclePose } from './kinematics';
import { LazyCanvas } from './LazyCanvas';
import { timeAt } from './stages';
import {
  FogController,
  Haze,
  Lights,
  Oncoming,
  Road,
  ScriptedVehicle,
  WarningWave,
  WetEnvironment,
} from './world';

/** Where the AWS IoT Core cloud floats, in script coordinates (above the median, near the truck). */
const NODE = new THREE.Vector3(2.5, 12.5, -25);
/** The cloud fades in shortly before the phone's first pulse. */
const NODE_IN_S = 5.8;

interface CamKey {
  p: number;
  /** Offsets from the car the camera follows (script coordinates). */
  pos: [number, number, number];
  look: [number, number, number];
}
/** Opening shot: a chase camera behind the convoy; then up and around the queue, the cloud and the wave. */
const CAM: readonly CamKey[] = [
  { p: 0, pos: [2.4, 3.9, 14], look: [-1.7, 0.2, -5] },
  { p: 0.14, pos: [3.4, 3.8, 15], look: [-1.8, 1.0, -12] },
  { p: 0.3, pos: [5.5, 4.2, 14], look: [-1.8, 1.5, -12] },
  { p: 0.46, pos: [8.5, 5.5, 17], look: [-1.5, 1.6, -6] },
  { p: 0.6, pos: [15, 9.5, 17], look: [2, 8.5, -6.5] },
  { p: 0.74, pos: [26, 13, 20], look: [0, 3, 0] },
  { p: 0.88, pos: [21, 10, 24], look: [0, 2.5, 0] },
  { p: 1, pos: [17, 8.5, 28], look: [0, 2, 0] },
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
  const u = smooth(THREE.MathUtils.clamp((c - a.p) / (b.p - a.p), 0, 1));
  return {
    pos: new THREE.Vector3(...a.pos).lerp(new THREE.Vector3(...b.pos), u),
    look: new THREE.Vector3(...a.look).lerp(new THREE.Vector3(...b.look), u),
  };
}

function Packet({ size = 0.5, color = '#2f8bff' }: { size?: number; color?: string }) {
  return (
    <group>
      <mesh>
        <sphereGeometry args={[size * 0.4, 12, 10]} />
        <meshBasicMaterial color="#ffffff" fog={false} depthTest={false} />
      </mesh>
      <sprite scale={[size * 5, size * 5, 1]}>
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

/** The IoT Core node: a bright cloud with a blue glow behind it. */
function CloudNode({ tRef }: { tRef: MutableRefObject<number> }) {
  const g = useRef<THREE.Group>(null);
  useFrame((state) => {
    if (!g.current) return;
    g.current.position.y = NODE.y + Math.sin(state.clock.elapsedTime * 0.9) * 0.25;
    const u = THREE.MathUtils.clamp((tRef.current - NODE_IN_S) / 1.2, 0, 1);
    g.current.scale.setScalar(Math.max(0.001, u * u * (3 - 2 * u)));
  });
  return (
    <group ref={g} position={NODE}>
      <sprite scale={[26, 17, 1]}>
        <spriteMaterial
          map={glowTexture()}
          color="#4aa3ff"
          transparent
          opacity={0.5}
          depthWrite={false}
          fog={false}
        />
      </sprite>
      <sprite scale={[15, 9.4, 1]}>
        <spriteMaterial map={cloudTexture()} transparent depthWrite={false} fog={false} />
      </sprite>
      <Html position={[0, 0.4, 0]} center zIndexRange={[5, 0]} style={{ pointerEvents: 'none' }}>
        <div className="whitespace-nowrap rounded-md bg-brand-900/90 px-3 py-1.5 text-[13px] font-semibold text-white shadow-lg">
          AWS IoT Core
        </div>
      </Html>
    </group>
  );
}

const UP = new THREE.Vector3(0, 0, 1);
function placeBeam(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3) {
  const len = a.distanceTo(b);
  mesh.position.copy(a).lerp(b, 0.5);
  mesh.quaternion.setFromUnitVectors(UP, b.clone().sub(a).normalize());
  mesh.scale.set(1, 1, Math.max(0.001, len));
}

function Journey({
  progress,
  lite,
  frozen,
  visibilityM,
}: {
  progress: MotionValue<number>;
  lite: boolean;
  frozen: boolean;
  visibilityM: number;
}) {
  const scenario = useMemo(() => buildScenario(lite ? 2 : 4), [lite]);
  const vehicles = scenario.vehicles;
  const truck = vehicles[0]!;
  const lead = vehicles[2]!; // the car the camera follows
  const followers = useMemo(() => vehicles.filter((v) => v.warnedAtS !== null), [vehicles]);
  const tRef = useRef(0);
  const smoothP = useRef<number | null>(null);
  const idle = useRef(0);
  const camera = useThree((s) => s.camera);
  const pointer = useThree((s) => s.pointer);
  const size = useThree((s) => s.size);
  const story = useRef<THREE.Group>(null);
  const ripple = useRef<THREE.Mesh>(null);
  const packets = useRef<Array<THREE.Group | null>>([]);
  const beams = useRef<Array<THREE.Mesh | null>>([]);
  const [nodeOn, setNodeOn] = useState(false);
  const nodeOnRef = useRef(false);
  const camPos = useMemo(() => new THREE.Vector3(), []);
  const camLook = useMemo(() => new THREE.Vector3(), []);
  const a = useMemo(() => new THREE.Vector3(), []);
  const b = useMemo(() => new THREE.Vector3(), []);

  useFrame((state, dtRaw) => {
    const dt = Math.min(dtRaw, 0.05);
    const target = THREE.MathUtils.clamp(progress.get(), 0, 1);
    const sp = smoothP.current ?? target;
    const ps = frozen ? target : sp + (target - sp) * (1 - Math.exp(-dt * 7));
    smoothP.current = ps;

    // At the very top of the page the convoy keeps cruising: the whole story drives on.
    if (!frozen && target < 0.004) idle.current += dt;
    const shift = -CRUISE_MPS * idle.current;
    if (story.current) story.current.position.z = shift;

    const t = timeAt(ps);
    tRef.current = t;
    const wantNode = t >= NODE_IN_S - 0.1;
    if (wantNode !== nodeOnRef.current) {
      nodeOnRef.current = wantNode;
      setNodeOn(wantNode);
    }
    const anchorZ = vehiclePose(lead, t).z;
    const cam = cameraAt(ps);
    camPos.set(cam.pos.x, cam.pos.y, cam.pos.z + anchorZ + shift);
    camLook.set(cam.look.x, cam.look.y, cam.look.z + anchorZ + shift);
    if (!frozen && ps < 0.2) {
      camPos.x += pointer.x * 1.4 * (1 - ps / 0.2);
      camPos.y += pointer.y * 0.5 * (1 - ps / 0.2);
    }
    // Portrait phones: wider lens, pulled back, aimed a little lower (the captions cover the bottom).
    const narrow = THREE.MathUtils.clamp((1.25 - size.width / size.height) / 0.8, 0, 1);
    const persp = camera as THREE.PerspectiveCamera;
    const fov = 42 + narrow * 20;
    if (persp.fov !== fov) {
      persp.fov = fov;
      persp.updateProjectionMatrix();
    }
    camPos
      .sub(camLook)
      .multiplyScalar(1 + narrow * 0.55)
      .add(camLook);
    camLook.y -= narrow * 1.4;
    camera.position.copy(camPos);
    camera.lookAt(camLook);

    // Phone pulse at the truck, packets to the cloud and back down to each follower.
    const truckPose = vehiclePose(truck, t);
    const truckTop = a.set(truck.x, 4.6, truckPose.z);
    const pulsing = t >= PULSE_START_S && t < WAVE_START_S + 1.5;
    const rp = ripple.current;
    if (rp) {
      rp.visible = pulsing;
      rp.position.copy(truckTop);
      const s = 1 + ((state.clock.elapsedTime * 1.3) % 1) * 4.5;
      rp.scale.setScalar(s);
      (rp.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - (s - 1) / 4.5);
    }
    const setPacket = (i: number, v: THREE.Vector3 | null) => {
      const g = packets.current[i];
      if (!g) return;
      g.visible = v !== null;
      if (v) g.position.copy(v);
    };
    const upU = THREE.MathUtils.clamp((t - PULSE_START_S) / (WAVE_START_S - PULSE_START_S), 0, 1);
    setPacket(0, t >= PULSE_START_S && upU < 1 ? b.copy(truckTop).lerp(NODE, upU) : null);
    const up = beams.current[0];
    if (up) {
      up.visible = t >= PULSE_START_S && t < WAVE_START_S + 3;
      if (up.visible) placeBeam(up, truckTop, NODE);
    }
    followers.forEach((f, i) => {
      const meet = f.warnedAtS ?? WAVE_START_S;
      const u = THREE.MathUtils.clamp((t - WAVE_START_S) / (meet - WAVE_START_S), 0, 1);
      const roof = new THREE.Vector3(f.x, 2.2, vehiclePose(f, t).z);
      const flying = t >= WAVE_START_S && u < 1;
      setPacket(
        i + 1,
        flying
          ? roof
              .clone()
              .lerp(NODE, 1 - u)
              .add(new THREE.Vector3(0, 0, 0))
          : null,
      );
      const beam = beams.current[i + 1];
      if (beam) {
        beam.visible = t >= WAVE_START_S && t < meet + 0.8;
        if (beam.visible) placeBeam(beam, NODE, roof);
      }
    });
  });

  const beamCount = followers.length + 1;
  return (
    <>
      <FogController visibilityM={visibilityM} snap={frozen} />
      <WetEnvironment />
      <Lights />
      <Road lite={lite} />
      <Haze lite={lite} />
      <Suspense fallback={null}>
        <Oncoming count={lite ? 2 : 5} />
      </Suspense>
      <group ref={story}>
        <Suspense fallback={null}>
          {vehicles.map((v) => (
            <ScriptedVehicle key={v.id} spec={v} tRef={tRef} />
          ))}
        </Suspense>
        <WarningWave tRef={tRef} />
        {nodeOn && <CloudNode tRef={tRef} />}
        {Array.from({ length: beamCount }, (_, i) => (
          <mesh key={i} ref={(m) => void (beams.current[i] = m)} visible={false}>
            <boxGeometry args={[0.09, 0.09, 1]} />
            <meshBasicMaterial
              color="#1f7bff"
              transparent
              opacity={0.85}
              depthWrite={false}
              fog={false}
            />
          </mesh>
        ))}
        <mesh ref={ripple} rotation={[Math.PI / 2, 0, 0]} visible={false}>
          <torusGeometry args={[1.1, 0.07, 8, 40]} />
          <meshBasicMaterial color="#7cc0ff" transparent opacity={0.8} fog={false} />
        </mesh>
        {Array.from({ length: beamCount }, (_, i) => (
          <group key={i} ref={(g) => void (packets.current[i] = g)} visible={false}>
            <Packet size={i === 0 ? 0.75 : 0.55} color={i === 0 ? '#2f8bff' : '#3fe0c8'} />
          </group>
        ))}
      </group>
    </>
  );
}

/** One scroll-driven 3D scene: the camera and the action follow `progress` (0..1). */
export default function JourneyStage({
  progress,
  lite,
  frozen,
  visibilityM,
  className,
  fallback,
}: {
  progress: MotionValue<number>;
  lite: boolean;
  frozen: boolean;
  visibilityM: number;
  className?: string;
  fallback?: React.ReactNode;
}) {
  return (
    <LazyCanvas
      className={className}
      camera={{ position: [4, 3, 70], fov: 42 }}
      lite={lite}
      frozen={frozen}
      {...(fallback ? { fallback } : {})}
      label="3D simulation: cars cruise in fog, a truck brakes and a queue forms, its phone alerts AWS IoT Core, a blue warning wave runs back along the road and the following cars brake smoothly and stop with room to spare"
    >
      <Journey progress={progress} lite={lite} frozen={frozen} visibilityM={visibilityM} />
    </LazyCanvas>
  );
}
