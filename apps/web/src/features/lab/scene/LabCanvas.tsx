/**
 * One 3D view of the split screen (react-three-fiber). Renders on demand: a frame is drawn only
 * when the shared playback clock ticks, the camera moves or a control changes, so a paused or
 * hidden tab costs nothing. Geometry and materials are created declaratively and disposed by
 * react-three-fiber on unmount.
 *
 * Fog: Koschmieder extinction (see ../koschmieder). With "See through fog" on, the fog is DRAWN
 * thinner for the viewer (the simulated drivers still see only the set visibility) and three aids
 * appear: the strip of road each driver can see, a beacon on the stopped vehicle and a blue glow
 * under every warned vehicle. Lamps are drawn with a thinner fog than bodies in both modes, because
 * a light source carries through fog further than an unlit object.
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
  DoubleSide,
  type FogExp2,
  type Points,
  type Group,
  type InstancedMesh,
  Matrix4,
  type Mesh,
  type MeshBasicMaterial,
  PlaneGeometry,
  RingGeometry,
  ShaderChunk,
  SRGBColorSpace,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { fogDensityFor } from '../koschmieder';
import {
  chasePose,
  displayVisibilityM,
  dronePose,
  overheadPose,
  type CameraPreset,
  type Pose,
} from './camera';
import { createParticleBuffers, fillBursts, MAX_DUST, MAX_SPARKS } from './effects';
import { frameAt, type Playback } from '../playback';
import { FRAME_DT_S, type SideRecording } from '../protocol';
import { installExponentialFog } from './fogShader';
import {
  GLOW_KINDS,
  LANE_W,
  PART_CAPACITY,
  VEHICLE_CLASSES,
  createGlowBuffers,
  laneZ,
  updateFleet,
  type FleetMeshes,
  type GlowKind,
} from './fleet';

installExponentialFog();

/** Views offered in the Fog Lab. */
export type CameraMode = Extract<CameraPreset, 'drone' | 'chase' | 'overhead' | 'orbit'>;

/** Fog and sky colour: a bright winter-morning haze (matches the site's fog layer). */
const HAZE = '#d3dae2';
/** Speed of the illustrative alert wave, m/s of simulated time. */
const WAVE_SPEED_MPS = 90;
const WAVE_MAX_M = 700;
/** Lamps are drawn with this fraction of the fog extinction (a light source out-ranges a body). */
const LAMP_FOG_FRACTION = 0.4;
/** Expanding ring on the road at every impact. */
const RING_SECONDS = 2.6;
const MAX_RINGS = 16;
const SHOULDER_W = 2.8;
/** Flat overlays on the road (sight strips, glows, the alert wave) are pulled towards the camera in depth. */
const OVERLAY = { polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 } as const;

/** Look of each lamp glow: colour, world size, opacity. */
const GLOW_STYLE: Record<GlowKind, { color: string; size: number; opacity: number }> = {
  run: { color: '#ff3030', size: 1.7, opacity: 0.6 },
  brake: { color: '#ff1414', size: 4.6, opacity: 0.95 },
  head: { color: '#fff1c2', size: 2.8, opacity: 0.9 },
  hazard: { color: '#ff9d00', size: 4.4, opacity: 0.95 },
  alert: { color: '#1f86ff', size: 5.4, opacity: 0.9 },
};

/** Switch a material to the thinner lamp fog (see LAMP_FOG_FRACTION). */
function lampFog(shader: WebGLProgramParametersWithUniforms): void {
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <fog_fragment>',
    ShaderChunk.fog_fragment.replace(
      'fogDensity * vFogDepth',
      `fogDensity * ${LAMP_FOG_FRACTION.toFixed(2)} * vFogDepth`,
    ),
  );
}
const lampFogKey = (): string => 'kk-lamp-fog';

interface SceneProps {
  recording: SideRecording;
  playback: Playback;
  visibilityM: number;
  /** Draw the fog thinner and show the viewing aids. Off = true fog density. */
  seeThrough: boolean;
  cameraMode: CameraMode;
  showWave: boolean;
}

function Road({ lanes, lengthM }: { lanes: number; lengthM: number }) {
  const width = lanes * LANE_W;
  const dashes = useRef<InstancedMesh>(null);
  const posts = useRef<InstancedMesh>(null);
  const dashPeriod = 9;
  const dashCount = Math.floor(lengthM / dashPeriod) * Math.max(0, lanes - 1);
  const postCount = Math.floor(lengthM / 25);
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
        m.makeTranslation(k * 25, 0.55, width / 2 + 3.4);
        posts.current.setMatrixAt(k, m);
      }
      posts.current.instanceMatrix.needsUpdate = true;
    }
  }, [lanes, lengthM, width, postCount]);
  // The surfaces sit side by side (never stacked) and are cut into ~40 m pieces: kilometre-long
  // triangles a few centimetres apart lose the depth test to each other on some GPUs.
  const total = lengthM + 400;
  const seg = Math.ceil(total / 40);
  const verge = 440;
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[lengthM / 2, 0, 0]}>
        <planeGeometry args={[total, width, seg, 1]} />
        <meshStandardMaterial color="#353c45" roughness={0.92} />
      </mesh>
      {[-1, 1].map((side) => (
        <mesh
          key={side}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[lengthM / 2, 0, side * (width / 2 + SHOULDER_W / 2)]}
        >
          <planeGeometry args={[total, SHOULDER_W, seg, 1]} />
          <meshStandardMaterial color="#515963" roughness={1} />
        </mesh>
      ))}
      {[-1, 1].map((side) => (
        <mesh
          key={`g${side}`}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[lengthM / 2, 0, side * (width / 2 + SHOULDER_W + verge / 2)]}
        >
          <planeGeometry args={[total, verge, seg, 4]} />
          <meshStandardMaterial color="#8f9a86" roughness={1} />
        </mesh>
      ))}
      {[-1, 1].map((side) => (
        <mesh
          key={`e${side}`}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[lengthM / 2, 0.02, side * (width / 2 - 0.15)]}
        >
          <planeGeometry args={[total, 0.2, seg, 1]} />
          <meshBasicMaterial
            color="#f4f6f8"
            polygonOffset
            polygonOffsetFactor={-2}
            polygonOffsetUnits={-4}
          />
        </mesh>
      ))}
      <instancedMesh
        ref={dashes}
        args={[undefined, undefined, Math.max(1, dashCount)]}
        frustumCulled={false}
      >
        <boxGeometry args={[3.2, 0.02, 0.16]} />
        <meshBasicMaterial
          color="#f4f6f8"
          polygonOffset
          polygonOffsetFactor={-2}
          polygonOffsetUnits={-4}
        />
      </instancedMesh>
      {/* Median barrier on the far side, reflector posts on the near side. */}
      <mesh position={[lengthM / 2, 0.45, -(width / 2 + 3.2)]}>
        <boxGeometry args={[lengthM + 400, 0.9, 0.45]} />
        <meshStandardMaterial color="#bcc3cc" roughness={0.8} />
      </mesh>
      <instancedMesh
        ref={posts}
        args={[undefined, undefined, Math.max(1, postCount)]}
        frustumCulled={false}
      >
        <boxGeometry args={[0.14, 1.1, 0.14]} />
        <meshStandardMaterial color="#f2f4f6" roughness={0.7} />
      </instancedMesh>
    </group>
  );
}

function useCanvasTexture(
  width: number,
  height: number,
  paint: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): CanvasTexture | null {
  const tex = useMemo(() => {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    paint(ctx, width, height);
    const t = new CanvasTexture(canvas);
    t.colorSpace = SRGBColorSpace;
    return t;
    // The painters are module constants: only the size identifies a texture.
  }, [width, height]);
  useEffect(() => () => tex?.dispose(), [tex]);
  return tex;
}

const paintWave = (ctx: CanvasRenderingContext2D, w: number, h: number): void => {
  const g = ctx.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.15, 'rgba(180,225,255,0.85)');
  g.addColorStop(1, 'rgba(14,118,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
};

/** Soft round lamp glow: hot centre, long falloff. */
const paintGlow = (ctx: CanvasRenderingContext2D, w: number, h: number): void => {
  const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.28)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
};

/** What a driver sees: bright at the bumper, gone at the visibility distance, soft lane edges. */
const paintSight = (ctx: CanvasRenderingContext2D, w: number, h: number): void => {
  const g = ctx.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.7, 'rgba(255,255,255,0.5)');
  g.addColorStop(0.97, 'rgba(255,255,255,0.32)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'destination-in';
  const e = ctx.createLinearGradient(0, 0, 0, h);
  e.addColorStop(0, 'rgba(0,0,0,0)');
  e.addColorStop(0.3, 'rgba(0,0,0,1)');
  e.addColorStop(0.7, 'rgba(0,0,0,1)');
  e.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = e;
  ctx.fillRect(0, 0, w, h);
};

const paintLabel = (ctx: CanvasRenderingContext2D, w: number, h: number): void => {
  const r = h * 0.42;
  ctx.fillStyle = 'rgba(11,15,20,0.9)';
  ctx.beginPath();
  ctx.roundRect(4, 4, w - 8, h - 8, r);
  ctx.fill();
  ctx.fillStyle = '#ffb020';
  ctx.beginPath();
  ctx.arc(4 + r + 6, h / 2, h * 0.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `600 ${Math.round(h * 0.4)}px system-ui, "Segoe UI", sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillText('STOPPED TRUCK', 4 + r * 2 + 6, h / 2 + 2);
};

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

const ringColor = new Color();
const ringMatrix = new Matrix4();

function SceneContents({
  recording,
  playback,
  visibilityM,
  seeThrough,
  cameraMode,
  showWave,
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
  const sight = useRef<InstancedMesh>(null);
  const halos = useRef<InstancedMesh>(null);
  const hazards = useRef<InstancedMesh>(null);
  const shields = useRef<InstancedMesh>(null);
  const rings = useRef<InstancedMesh>(null);
  const beacon = useRef<Group>(null);
  const waveBand = useRef<Mesh>(null);
  const waveZone = useRef<Mesh>(null);
  const waveGroup = useRef<Group>(null);
  const sparksRef = useRef<Points>(null);
  const dustRef = useRef<Points>(null);
  const waveTex = useCanvasTexture(256, 4, paintWave);
  const glowTex = useCanvasTexture(128, 128, paintGlow);
  const sightTex = useCanvasTexture(256, 32, paintSight);
  const labelTex = useCanvasTexture(512, 112, paintLabel);
  const bursts = useMemo(() => createParticleBuffers(), []);
  const sparks = usePoints(MAX_SPARKS);
  const dust = usePoints(MAX_DUST);

  const n = recording.vehicleCount;
  const width = recording.lanes * LANE_W;
  const fogColor = useMemo(() => new Color(HAZE), []);

  // Lamp glow points: one geometry per kind, positions written by updateFleet.
  const glow = useMemo(() => {
    const buffers = createGlowBuffers(n);
    const geometries = {} as Record<GlowKind, BufferGeometry>;
    for (const kind of GLOW_KINDS) {
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(buffers[kind].pos, 3));
      g.setDrawRange(0, 0);
      g.boundingSphere = null;
      geometries[kind] = g;
    }
    return { buffers, geometries };
  }, [n]);
  useEffect(
    () => () => {
      for (const kind of GLOW_KINDS) glow.geometries[kind].dispose();
    },
    [glow],
  );

  // Flat geometries lying on the road: x forward from the origin (sight) or centred (halo, ring).
  const flat = useMemo(() => {
    const strip = new PlaneGeometry(1, 1);
    strip.rotateX(-Math.PI / 2);
    strip.translate(0.5, 0, 0);
    const disc = new PlaneGeometry(1, 1);
    disc.rotateX(-Math.PI / 2);
    const ring = new RingGeometry(0.8, 1, 48);
    ring.rotateX(-Math.PI / 2);
    return { strip, disc, ring };
  }, []);
  useEffect(
    () => () => {
      flat.strip.dispose();
      flat.disc.dispose();
      flat.ring.dispose();
    },
    [flat],
  );

  const draw = useCallback(() => {
    const bodies = bodyRefs.current;
    const parts = [cabins, wheels, lights, headlights, sight, halos, hazards, shields].map(
      (r) => r.current,
    );
    if (parts.some((p) => !p) || !VEHICLE_CLASSES.every((c) => bodies[c])) return;
    const [cb, wh, lt, hl, sg, ha, hz, sh] = parts as InstancedMesh[];
    const meshes: FleetMeshes = {
      bodies: bodies as FleetMeshes['bodies'],
      cabins: cb!,
      wheels: wh!,
      lights: lt!,
      headlights: hl!,
      sight: sg!,
      halos: ha!,
      hazards: hz!,
      shields: sh!,
    };
    const t = playback.timeS;
    const fleet = updateFleet(recording, t, meshes, glow.buffers, {
      sightM: Math.min(visibilityM, 160),
      aids: seeThrough,
    });
    const focus = fleet.focus;
    for (const kind of GLOW_KINDS) {
      const g = glow.geometries[kind];
      g.setDrawRange(0, glow.buffers[kind].count);
      (g.attributes.position as BufferAttribute).needsUpdate = true;
    }

    // Fog: Koschmieder at the visibility it is drawn with (thinned when "See through fog" is on).
    const displayV = displayVisibilityM(visibilityM, seeThrough);
    const fog = scene.fog as FogExp2 | null;
    if (fog) fog.density = fogDensityFor(displayV);

    // Camera.
    let pose: Pose | null = null;
    if (cameraMode === 'drone') pose = dronePose(focus);
    else if (cameraMode === 'chase') pose = chasePose(focus, displayV);
    else if (cameraMode === 'overhead') pose = overheadPose(focus);
    if (pose) {
      if (pose.topDown) camera.up.set(0, 0, -1);
      else camera.up.set(0, 1, 0);
      camera.position.set(pose.px, pose.py, pose.pz);
      camera.lookAt(pose.lx, pose.ly, pose.lz);
      lastFocus.current = null;
    } else {
      camera.up.set(0, 1, 0);
      const c = controlsRef.current;
      if (lastFocus.current === null) {
        camera.position.set(focus - 34, 14, 26);
        if (c) c.target.set(focus, 1, 0);
      } else {
        const dx = focus - lastFocus.current;
        camera.position.x += dx;
        if (c) c.target.x += dx;
      }
      lastFocus.current = focus;
      c?.update();
    }

    // Beacon over the stopped vehicle.
    const b = beacon.current;
    if (b) {
      const on = seeThrough && Number.isFinite(fleet.stalledX);
      b.visible = on;
      if (on) b.position.set(fleet.stalledX, 0, fleet.stalledZ);
    }

    // Crash particles and impact rings.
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

    const rg = rings.current;
    if (rg) {
      let k = 0;
      const events = recording.collisions;
      for (let ei = events.length - 1; ei >= 0 && k < MAX_RINGS; ei--) {
        const e = events[ei]!;
        const age = t - e.tS;
        if (age < 0 || age >= RING_SECONDS) continue;
        const u = age / RING_SECONDS;
        const radius = 1.5 + 11 * (1 - (1 - u) * (1 - u));
        ringMatrix.makeScale(radius, 1, radius);
        ringMatrix.setPosition(e.xM, 0.1, laneZ(e.lane, recording.lanes));
        rg.setMatrixAt(k, ringMatrix);
        rg.setColorAt(k, ringColor.setRGB(1, 0.16, 0.12).multiplyScalar((1 - u) * (1 - u)));
        k++;
      }
      rg.count = k;
      rg.instanceMatrix.needsUpdate = true;
      if (rg.instanceColor) rg.instanceColor.needsUpdate = true;
    }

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
    invalidate();
  }, [
    recording,
    playback,
    cameraMode,
    showWave,
    visibilityM,
    seeThrough,
    camera,
    scene,
    invalidate,
    bursts,
    sparks,
    dust,
    glow,
  ]);

  // Draw on every playback tick and whenever the inputs of draw change.
  useEffect(() => {
    draw();
    return playback.subscribe(draw);
  }, [draw, playback]);

  const density = fogDensityFor(displayVisibilityM(visibilityM, seeThrough));
  const unit = [undefined, undefined, n] as const;
  // The sight strips fade as the fog lifts: in light fog every driver sees far anyway.
  const sightOpacity = Math.min(0.62, Math.max(0.16, 0.72 - visibilityM / 300));
  return (
    <>
      <color attach="background" args={[HAZE]} />
      <fogExp2 attach="fog" args={[fogColor, density]} />
      <hemisphereLight args={['#f6f9fc', '#6d7480', 1.2]} />
      <directionalLight position={[-60, 90, 70]} intensity={1.5} color="#fff7ea" />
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
          <meshStandardMaterial roughness={0.42} metalness={0.2} />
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
        <meshBasicMaterial
          toneMapped={false}
          onBeforeCompile={lampFog}
          customProgramCacheKey={lampFogKey}
        />
      </instancedMesh>
      <instancedMesh key={`hl-${n}`} ref={headlights} args={unit} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial
          toneMapped={false}
          onBeforeCompile={lampFog}
          customProgramCacheKey={lampFogKey}
        />
      </instancedMesh>
      <instancedMesh
        key={`sg-${n}`}
        ref={sight}
        args={unit}
        frustumCulled={false}
        geometry={flat.strip}
        renderOrder={1}
      >
        <meshBasicMaterial
          color="#ffe45c"
          map={sightTex}
          {...OVERLAY}
          transparent
          opacity={sightOpacity}
          depthWrite={false}
          toneMapped={false}
        />
      </instancedMesh>
      <instancedMesh
        key={`ha-${n}`}
        ref={halos}
        args={unit}
        frustumCulled={false}
        geometry={flat.disc}
        renderOrder={2}
      >
        <meshBasicMaterial
          map={glowTex}
          {...OVERLAY}
          transparent
          depthWrite={false}
          blending={AdditiveBlending}
          toneMapped={false}
          onBeforeCompile={lampFog}
          customProgramCacheKey={lampFogKey}
        />
      </instancedMesh>
      <instancedMesh
        key={`hz-${n}`}
        ref={hazards}
        args={[undefined, undefined, n * PART_CAPACITY.hazards]}
        frustumCulled={false}
      >
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial
          toneMapped={false}
          onBeforeCompile={lampFog}
          customProgramCacheKey={lampFogKey}
        />
      </instancedMesh>
      <instancedMesh key={`sh-${n}`} ref={shields} args={unit} frustumCulled={false}>
        <cylinderGeometry args={[0.5, 0.5, 1, 6]} />
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>

      {GLOW_KINDS.map((kind) => (
        <points
          key={`${kind}-${n}`}
          geometry={glow.geometries[kind]}
          frustumCulled={false}
          renderOrder={4}
        >
          <pointsMaterial
            map={glowTex}
            color={GLOW_STYLE[kind].color}
            size={GLOW_STYLE[kind].size}
            opacity={GLOW_STYLE[kind].opacity}
            sizeAttenuation
            transparent
            depthWrite={false}
            toneMapped={false}
            onBeforeCompile={lampFog}
            customProgramCacheKey={lampFogKey}
          />
        </points>
      ))}

      <instancedMesh
        ref={rings}
        args={[undefined, undefined, MAX_RINGS]}
        frustumCulled={false}
        geometry={flat.ring}
        renderOrder={3}
      >
        <meshBasicMaterial
          {...OVERLAY}
          transparent
          depthWrite={false}
          blending={AdditiveBlending}
          side={DoubleSide}
          fog={false}
          toneMapped={false}
        />
      </instancedMesh>

      <group ref={beacon} visible={false}>
        <mesh position={[0, 8, 0]}>
          <cylinderGeometry args={[0.22, 0.22, 9, 10, 1, true]} />
          <meshBasicMaterial
            color="#ffab1a"
            transparent
            opacity={0.55}
            depthWrite={false}
            fog={false}
            toneMapped={false}
          />
        </mesh>
        <sprite position={[0, 13.6, 0]} scale={[0.34, 0.0744, 1]} renderOrder={6}>
          <spriteMaterial
            map={labelTex}
            transparent
            depthTest={false}
            depthWrite={false}
            sizeAttenuation={false}
            fog={false}
            toneMapped={false}
          />
        </sprite>
      </group>

      <points ref={sparksRef} geometry={sparks.geometry} frustumCulled={false} visible={false}>
        <pointsMaterial
          size={0.5}
          vertexColors
          sizeAttenuation
          depthWrite={false}
          fog={false}
          toneMapped={false}
        />
      </points>
      <points ref={dustRef} geometry={dust.geometry} frustumCulled={false} visible={false}>
        <pointsMaterial
          size={2.6}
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
            {...OVERLAY}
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
            {...OVERLAY}
            transparent
            opacity={0.09}
            depthWrite={false}
            fog={false}
          />
        </mesh>
      </group>

      {cameraMode === 'orbit' && (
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
        camera={{ fov: 40, near: 1, far: 1400, position: [0, 10, 13] }}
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
