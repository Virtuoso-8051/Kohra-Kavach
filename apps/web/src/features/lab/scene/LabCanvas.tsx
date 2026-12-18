/**
 * One 3D view of the split screen (react-three-fiber). Renders on demand: a frame is drawn only
 * when the shared playback clock ticks, the camera moves or a control changes, so a paused or
 * hidden tab costs nothing. Geometry and materials are created declaratively and disposed by
 * react-three-fiber on unmount.
 */
import { OrbitControls } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  DoubleSide,
  type FogExp2,
  type Points,
  type Group,
  type InstancedMesh,
  Matrix4,
  type Mesh,
  type MeshBasicMaterial,
  SRGBColorSpace,
} from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { fogDensityFor } from '../koschmieder';
import { storyCameraAt, storyFogFactor } from '../story';
import {
  FLY_IN_S,
  chasePose,
  cinematicOrbitPose,
  flyInPose,
  overheadPose,
  type CameraPreset,
  type Pose,
} from './camera';
import { createParticleBuffers, fillBursts, MAX_DUST, MAX_SPARKS } from './effects';
import { frameAt, type Playback } from '../playback';
import { FRAME_DT_S, type SideRecording } from '../protocol';
import { installExponentialFog } from './fogShader';
import {
  LANE_W,
  PART_CAPACITY,
  VEHICLE_CLASSES,
  laneZ,
  updateFleet,
  type FleetMeshes,
} from './fleet';

installExponentialFog();

export type CameraMode = CameraPreset;

/** Fog and sky colour: a bright winter-morning haze (matches the site's fog layer). */
const HAZE = '#d3dae2';
/** Speed of the illustrative alert wave, m/s of simulated time. */
const WAVE_SPEED_MPS = 90;
const WAVE_MAX_M = 700;
const CHASE_HEIGHT_M = 6.2;

interface SceneProps {
  recording: SideRecording;
  playback: Playback;
  visibilityM: number;
  reveal: boolean;
  cameraMode: CameraMode;
  /** The scripted story drives the camera and the fog thickness from the playback time. */
  story: boolean;
  showWave: boolean;
  onFrame?: (focusX: number) => void;
}

function Road({ lanes, lengthM }: { lanes: number; lengthM: number }) {
  const width = lanes * LANE_W;
  const dashes = useRef<InstancedMesh>(null);
  const posts = useRef<InstancedMesh>(null);
  const dashPeriod = 9;
  const dashCount = Math.floor(lengthM / dashPeriod) * Math.max(0, lanes - 1);
  const postCount = Math.floor(lengthM / 50);
  useLayoutEffect(() => {
    const m = new Matrix4();
    if (dashes.current) {
      let k = 0;
      for (let line = 1; line < lanes; line++) {
        const z = (line - lanes / 2) * LANE_W;
        for (let d = 0; d < Math.floor(lengthM / dashPeriod); d++) {
          m.makeTranslation(d * dashPeriod + 2.5, 0.03, z);
          dashes.current.setMatrixAt(k++, m);
        }
      }
      dashes.current.instanceMatrix.needsUpdate = true;
    }
    if (posts.current) {
      for (let k = 0; k < postCount; k++) {
        m.makeTranslation(k * 50, 0.6, width / 2 + 3.4);
        posts.current.setMatrixAt(k, m);
      }
      posts.current.instanceMatrix.needsUpdate = true;
    }
  }, [lanes, lengthM, width, postCount]);
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[lengthM / 2, 0, 0]}>
        <planeGeometry args={[lengthM + 400, width]} />
        <meshStandardMaterial color="#3e454e" roughness={0.95} />
      </mesh>
      {[-1, 1].map((side) => (
        <mesh
          key={side}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[lengthM / 2, 0.005, side * (width / 2 + 1.4)]}
        >
          <planeGeometry args={[lengthM + 400, 2.8]} />
          <meshStandardMaterial color="#59606a" roughness={1} />
        </mesh>
      ))}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[lengthM / 2, -0.02, 0]}>
        <planeGeometry args={[lengthM + 400, 600]} />
        <meshStandardMaterial color="#8b9487" roughness={1} />
      </mesh>
      {[-1, 1].map((side) => (
        <mesh key={`e${side}`} position={[lengthM / 2, 0.025, side * (width / 2 - 0.15)]}>
          <boxGeometry args={[lengthM + 400, 0.02, 0.18]} />
          <meshBasicMaterial color="#eef1f4" />
        </mesh>
      ))}
      <instancedMesh
        ref={dashes}
        args={[undefined, undefined, Math.max(1, dashCount)]}
        frustumCulled={false}
      >
        <boxGeometry args={[3.2, 0.02, 0.15]} />
        <meshBasicMaterial color="#eef1f4" />
      </instancedMesh>
      {/* Median barrier on the left, kilometre posts on the right. */}
      <mesh position={[lengthM / 2, 0.45, -(width / 2 + 3.2)]}>
        <boxGeometry args={[lengthM + 400, 0.9, 0.45]} />
        <meshStandardMaterial color="#b4bbc4" roughness={0.8} />
      </mesh>
      <instancedMesh
        ref={posts}
        args={[undefined, undefined, Math.max(1, postCount)]}
        frustumCulled={false}
      >
        <boxGeometry args={[0.16, 1.2, 0.16]} />
        <meshStandardMaterial color="#f2f4f6" roughness={0.7} />
      </instancedMesh>
    </group>
  );
}

function useWaveTexture(): CanvasTexture | null {
  const tex = useMemo(() => {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 4;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const g = ctx.createLinearGradient(0, 0, 256, 0);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.15, 'rgba(180,225,255,0.85)');
    g.addColorStop(1, 'rgba(14,118,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 4);
    const t = new CanvasTexture(canvas);
    t.colorSpace = SRGBColorSpace;
    return t;
  }, []);
  useEffect(() => () => tex?.dispose(), [tex]);
  return tex;
}

const HAZE_RGB = { r: 0.83, g: 0.855, b: 0.886 };

function usePoints(count: number): {
  geometry: BufferGeometry;
  pos: Float32Array;
  col: Float32Array;
} {
  const g = useMemo(() => {
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(pos, 3));
    geometry.setAttribute('color', new BufferAttribute(col, 3));
    geometry.setDrawRange(0, 0);
    geometry.boundingSphere = null;
    return { geometry, pos, col };
  }, [count]);
  useEffect(() => () => g.geometry.dispose(), [g]);
  return g;
}

function SceneContents({
  recording,
  playback,
  visibilityM,
  reveal,
  cameraMode,
  story,
  showWave,
  onFrame,
}: SceneProps) {
  const invalidate = useThree((s) => s.invalidate);
  const camera = useThree((s) => s.camera);
  const scene = useThree((s) => s.scene);
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const lastFocus = useRef<number | null>(null);

  const bodyRefs = useRef<Partial<Record<(typeof VEHICLE_CLASSES)[number], InstancedMesh>>>({});
  const cabins = useRef<InstancedMesh>(null);
  const wheels = useRef<InstancedMesh>(null);
  const lights = useRef<InstancedMesh>(null);
  const headlights = useRef<InstancedMesh>(null);
  const glow = useRef<InstancedMesh>(null);
  const cones = useRef<InstancedMesh>(null);
  const hazards = useRef<InstancedMesh>(null);
  const shields = useRef<InstancedMesh>(null);
  const waveBand = useRef<Mesh>(null);
  const waveZone = useRef<Mesh>(null);
  const waveGroup = useRef<Group>(null);
  const sparksRef = useRef<Points>(null);
  const dustRef = useRef<Points>(null);
  const waveTex = useWaveTexture();
  const bursts = useMemo(() => createParticleBuffers(), []);
  const sparks = usePoints(MAX_SPARKS);
  const dust = usePoints(MAX_DUST);
  const coneGeometry = useMemo(() => {
    // Apex at the origin, opening along +x.
    const g = new ConeGeometry(1, 1, 14, 1, true);
    g.rotateZ(Math.PI / 2);
    g.translate(0.5, 0, 0);
    return g;
  }, []);
  useEffect(() => () => coneGeometry.dispose(), [coneGeometry]);

  const n = recording.vehicleCount;
  const width = recording.lanes * LANE_W;
  const fogColor = useMemo(() => new Color(HAZE), []);

  const draw = useCallback(() => {
    const bodies = bodyRefs.current;
    const parts = [cabins, wheels, lights, headlights, glow, cones, hazards, shields].map(
      (r) => r.current,
    );
    if (parts.some((p) => !p) || !VEHICLE_CLASSES.every((c) => bodies[c])) return;
    const [cb, wh, lt, hl, gl, cn, hz, sh] = parts as InstancedMesh[];
    const meshes: FleetMeshes = {
      bodies: bodies as FleetMeshes['bodies'],
      cabins: cb!,
      wheels: wh!,
      lights: lt!,
      headlights: hl!,
      glow: gl!,
      cones: cn!,
      hazards: hz!,
      shields: sh!,
    };
    const t = playback.timeS;
    const focus = updateFleet(recording, t, meshes);

    // Fog: physically exact unless the Reveal aid or the story's opening thins it.
    const factor = (reveal ? 3 : 1) * (story ? storyFogFactor(t) : 1);
    const preset = story ? storyCameraAt(t) : null;
    const mode: CameraPreset | 'cinematic' = preset ? preset.preset : cameraMode;
    const displayFactor = mode === 'overhead' ? Math.max(factor, 4) : factor;
    const fog = scene.fog as FogExp2 | null;
    if (fog) fog.density = fogDensityFor(visibilityM, displayFactor);
    const displayV = visibilityM * displayFactor;

    // Camera.
    let pose: Pose | null = null;
    if (mode === 'chase') pose = chasePose(focus, displayV);
    else if (mode === 'flyin') {
      const u = preset ? preset.u : t / FLY_IN_S;
      pose = flyInPose(focus, displayV, u);
    } else if (mode === 'overhead') pose = overheadPose(focus);
    else if (mode === 'cinematic') pose = cinematicOrbitPose(focus, 0.9 + (preset?.u ?? 0) * 0.16);
    if (pose) {
      camera.up.set(pose.topDown ? 1 : 0, pose.topDown ? 0 : 1, 0);
      camera.position.set(pose.px, pose.py, pose.pz);
      camera.lookAt(pose.lx, pose.ly, pose.lz);
      lastFocus.current = null;
    } else {
      camera.up.set(0, 1, 0);
      const c = controlsRef.current;
      if (lastFocus.current === null) {
        camera.position.set(focus - 38, 15, 24);
        if (c) c.target.set(focus, 1, 0);
      } else {
        const dx = focus - lastFocus.current;
        camera.position.x += dx;
        if (c) c.target.x += dx;
      }
      lastFocus.current = focus;
      c?.update();
    }

    // Crash particles.
    const live = fillBursts(
      recording.collisions,
      t,
      (lane) => laneZ(lane, recording.lanes),
      HAZE_RGB,
      bursts,
    );
    sparks.pos.set(bursts.sparkPos);
    sparks.col.set(bursts.sparkCol);
    dust.pos.set(bursts.dustPos);
    dust.col.set(bursts.dustCol);
    sparks.geometry.setDrawRange(0, live.sparks);
    dust.geometry.setDrawRange(0, live.dust);
    (sparks.geometry.attributes.position as BufferAttribute).needsUpdate = true;
    (sparks.geometry.attributes.color as BufferAttribute).needsUpdate = true;
    (dust.geometry.attributes.position as BufferAttribute).needsUpdate = true;
    (dust.geometry.attributes.color as BufferAttribute).needsUpdate = true;
    if (sparksRef.current) sparksRef.current.visible = live.sparks > 0;
    if (dustRef.current) dustRef.current.visible = live.dust > 0;

    // Alert wave (right-hand view only).
    const wg = waveGroup.current;
    if (wg) {
      const { f0, f1, a } = frameAt(recording.frameCount, FRAME_DT_S, t);
      const tail0 = recording.hazardTailM[f0]!;
      const first = recording.hazardFirstReportS[f0]!;
      const tail1 = recording.hazardTailM[f1]!;
      const tail = Number.isNaN(tail0)
        ? tail1
        : Number.isNaN(tail1)
          ? tail0
          : tail0 * (1 - a) + tail1 * a;
      if (showWave && !Number.isNaN(tail) && !Number.isNaN(first) && t >= first) {
        const dist = Math.min(WAVE_MAX_M, (t - first) * WAVE_SPEED_MPS);
        const front = tail - dist;
        wg.visible = true;
        const band = waveBand.current;
        const zone = waveZone.current;
        if (band) {
          band.position.set(front + 12, 0.12, 0);
          const mat = band.material as MeshBasicMaterial;
          mat.opacity =
            dist >= WAVE_MAX_M ? Math.max(0, 1 - (t - first - WAVE_MAX_M / WAVE_SPEED_MPS) / 2) : 1;
        }
        if (zone) {
          zone.position.set((tail + front) / 2, 0.09, 0);
          zone.scale.set(Math.max(0.01, tail - front), 1, 1);
        }
      } else {
        wg.visible = false;
      }
    }
    onFrame?.(focus);
    invalidate();
  }, [
    recording,
    playback,
    cameraMode,
    story,
    showWave,
    visibilityM,
    reveal,
    camera,
    scene,
    invalidate,
    onFrame,
    bursts,
    sparks,
    dust,
  ]);

  // Draw on every playback tick and whenever the inputs of draw change.
  useEffect(() => {
    draw();
    return playback.subscribe(draw);
  }, [draw, playback]);

  const density = fogDensityFor(visibilityM, reveal ? 3 : 1);
  const unit = [undefined, undefined, n] as const;
  return (
    <>
      <color attach="background" args={[HAZE]} />
      <fogExp2 attach="fog" args={[fogColor, density]} />
      <hemisphereLight args={['#f3f7fb', '#6d7480', 1.15]} />
      <directionalLight position={[-60, 90, 40]} intensity={1.4} color="#fff7ea" />
      <Road lanes={recording.lanes} lengthM={recording.roadLengthM} />

      {VEHICLE_CLASSES.map((cls) => (
        <instancedMesh
          key={`${cls}-${n}`}
          ref={(m) => {
            if (m) bodyRefs.current[cls] = m;
          }}
          args={unit}
          frustumCulled={false}
        >
          <boxGeometry args={[1, 1, 1]} />
          <meshStandardMaterial roughness={0.5} metalness={0.12} />
        </instancedMesh>
      ))}
      <instancedMesh
        key={`cab-${n}`}
        ref={cabins}
        args={[undefined, undefined, n * PART_CAPACITY.cabins]}
        frustumCulled={false}
      >
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial roughness={0.3} metalness={0.35} />
      </instancedMesh>
      <instancedMesh
        key={`wh-${n}`}
        ref={wheels}
        args={[undefined, undefined, n * PART_CAPACITY.wheels]}
        frustumCulled={false}
      >
        <cylinderGeometry args={[0.5, 0.5, 1, 12]} />
        <meshStandardMaterial roughness={0.9} />
      </instancedMesh>
      <instancedMesh key={`lt-${n}`} ref={lights} args={unit} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      <instancedMesh key={`hl-${n}`} ref={headlights} args={unit} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      <instancedMesh key={`gl-${n}`} ref={glow} args={unit} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial transparent opacity={0.3} depthWrite={false} toneMapped={false} />
      </instancedMesh>
      <instancedMesh
        key={`cn-${n}`}
        ref={cones}
        args={unit}
        frustumCulled={false}
        geometry={coneGeometry}
      >
        <meshBasicMaterial
          color="#fff3b8"
          transparent
          opacity={0.13}
          depthWrite={false}
          side={DoubleSide}
          toneMapped={false}
        />
      </instancedMesh>
      <instancedMesh
        key={`hz-${n}`}
        ref={hazards}
        args={[undefined, undefined, n * PART_CAPACITY.hazards]}
        frustumCulled={false}
      >
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      <instancedMesh key={`sh-${n}`} ref={shields} args={unit} frustumCulled={false}>
        <cylinderGeometry args={[0.5, 0.5, 1, 6]} />
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>

      <points ref={sparksRef} geometry={sparks.geometry} frustumCulled={false} visible={false}>
        <pointsMaterial
          size={0.34}
          vertexColors
          sizeAttenuation
          depthWrite={false}
          fog={false}
          toneMapped={false}
        />
      </points>
      <points ref={dustRef} geometry={dust.geometry} frustumCulled={false} visible={false}>
        <pointsMaterial
          size={2.2}
          vertexColors
          sizeAttenuation
          transparent
          opacity={0.45}
          depthWrite={false}
          fog={false}
          toneMapped={false}
        />
      </points>

      <group ref={waveGroup} visible={false}>
        <mesh ref={waveBand} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[24, width + 9]} />
          <meshBasicMaterial
            map={waveTex}
            transparent
            depthWrite={false}
            blending={AdditiveBlending}
            side={DoubleSide}
            fog={false}
            toneMapped={false}
          />
        </mesh>
        <mesh ref={waveZone} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[1, width + 6]} />
          <meshBasicMaterial
            color="#0e76ff"
            transparent
            opacity={0.07}
            depthWrite={false}
            fog={false}
          />
        </mesh>
      </group>

      {cameraMode === 'orbit' && !story && (
        <OrbitControls
          ref={controlsRef as never}
          makeDefault
          enableDamping={false}
          minDistance={6}
          maxDistance={260}
          maxPolarAngle={Math.PI / 2 - 0.03}
          onChange={() => invalidate()}
        />
      )}
    </>
  );
}

export interface LabCanvasProps extends SceneProps {
  testId: string;
  label: string;
}

export default function LabCanvas(props: LabCanvasProps) {
  const { testId, label, ...scene } = props;
  return (
    <div className="absolute inset-0" data-testid={testId} role="img" aria-label={label}>
      <Canvas
        frameloop="demand"
        dpr={[1, 1.75]}
        flat
        camera={{ fov: 56, near: 0.5, far: 760, position: [0, CHASE_HEIGHT_M, 2] }}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
        onCreated={({ gl }) => {
          gl.domElement.dataset.ready = 'true';
        }}
      >
        <SceneContents {...scene} />
      </Canvas>
    </div>
  );
}
