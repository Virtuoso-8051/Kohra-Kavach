/**
 * The 3D scene of the explainer film. Everything is a pure function of the film clock:
 * Director (clock, simulation sample, camera, fog) runs first each frame, then the road, the
 * traffic, the atmosphere and the explanation visuals read the shared frame.
 */
import { Environment } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import {
  Bloom,
  DepthOfField,
  EffectComposer,
  Noise,
  SMAA,
  ToneMapping,
  Vignette,
} from '@react-three/postprocessing';
import {
  BlendFunction,
  SMAAPreset,
  ToneMappingMode,
  type DepthOfFieldEffect,
} from 'postprocessing';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { Lang } from '../../lib/i18n';
import { FilmFx } from './FilmFx';
import { FilmRoad } from './FilmRoad';
import { OPP_LANES } from './roadDims';
import { OPPOSING, opposingZ } from './opposing';
import { FILM_VEHICLES, N, hash01 } from './filmSim';
import { FOG_COLOR, computeFrame, type FilmClock, type Frame } from './frame';
import { glowTexture, mistTexture } from './textures';
import { FILM_END_S } from './timeline';
import { buildVehicle, type BuiltVehicle } from './vehicleBuild';

function Director({ clock, frame }: { clock: FilmClock; frame: Frame }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const scene = useThree((s) => s.scene);
  const fog = useMemo(() => new THREE.FogExp2(FOG_COLOR, 0.02), []);
  const lastTick = useRef(-1);

  useLayoutEffect(() => {
    scene.fog = fog;
    scene.background = FOG_COLOR;
    return () => {
      scene.fog = null;
    };
  }, [scene, fog]);

  useFrame((_, delta) => {
    if (clock.playing) {
      let t = clock.t + Math.min(delta, 0.1);
      // With sound on, the track is the master clock: follow it gently, jump only when far off.
      const heard = clock.audioTime?.() ?? null;
      if (heard !== null) {
        const err = heard - t;
        t = Math.abs(err) > 0.25 ? heard : t + err * 0.15;
      }
      clock.t = Math.min(FILM_END_S, Math.max(0, t));
      if (clock.t >= FILM_END_S) {
        clock.playing = false;
        clock.onEnd?.();
      }
    }
    computeFrame(frame, clock.t);
    const p = frame.pose;
    camera.position.set(p.px, p.py, p.pz);
    camera.lookAt(p.lx, p.ly, p.lz);
    if (Math.abs(camera.fov - p.fov) > 0.005) {
      camera.fov = p.fov;
      camera.updateProjectionMatrix();
    }
    fog.density = frame.fogDensity;
    clock.onFrame?.(clock.t, delta);
    if (Math.abs(clock.t - lastTick.current) >= 0.08) {
      lastTick.current = clock.t;
      clock.onTick?.(clock.t);
    }
  }, -2);
  return null;
}

function Traffic({ frame }: { frame: Frame }) {
  const main = useMemo<BuiltVehicle[]>(
    () => FILM_VEHICLES.map((v) => buildVehicle(v.kind, v.color)),
    [],
  );
  const opp = useMemo<BuiltVehicle[]>(
    () => OPPOSING.map((o) => buildVehicle(o.kind, o.color, { cabColor: '#2f5d8a' })),
    [],
  );
  useEffect(
    () => () => {
      for (const v of [...main, ...opp]) v.dispose();
    },
    [main, opp],
  );
  const state = useMemo(
    () => ({ v: 0, a: 0, s: 0, brake: 0, hazard: 0, camDist: 0, fogDensity: 0.02 }),
    [],
  );

  useFrame(() => {
    const { smp, run, simT, pose, t } = frame;
    for (let i = 0; i < N; i++) {
      const b = main[i]!;
      const spec = FILM_VEHICLES[i]!;
      b.group.position.set(frame.x[i]!, 0, frame.z[i]!);
      b.group.rotation.y = frame.yaw[i]!;
      const v = smp.v[i]!;
      const a = smp.a[i]!;
      const crashed = simT > run.crashT[i]!;
      const stopped = v < 0.25;
      state.v = v;
      state.a = crashed ? 0 : a;
      state.s = smp.s[i]!;
      state.brake = crashed ? 0.35 : stopped ? 1 : Math.min(1, Math.max(0, -a / 2));
      // Hazard lamps: the stopped leaders, anything that has crashed, and a queue that has stopped.
      const wantsHazard =
        (spec.brake !== undefined && v < 4) ||
        (crashed && simT > run.crashT[i]! + 0.7) ||
        (run.kind === 'with' && simT > run.stopT[i]! + 0.8);
      const phase = (t * 1.35 + hash01(i * 9 + 1) * 0.4) % 1;
      state.hazard = wantsHazard && phase < 0.5 ? 1 : 0;
      state.camDist = Math.hypot(pose.px - frame.x[i]!, pose.py - 1, pose.pz - frame.z[i]!);
      state.fogDensity = frame.fogDensity;
      b.drive(state);
    }
    for (let k = 0; k < OPPOSING.length; k++) {
      const o = OPPOSING[k]!;
      const b = opp[k]!;
      const z = opposingZ(k, frame);
      b.group.position.set(OPP_LANES[o.lane], 0, z);
      b.group.rotation.y = Math.PI;
      state.v = o.mps;
      state.a = 0;
      state.s = -z;
      state.brake = 0;
      state.hazard = 0;
      state.camDist = Math.hypot(pose.px - OPP_LANES[o.lane], pose.py - 1, pose.pz - z);
      state.fogDensity = frame.fogDensity;
      b.drive(state);
    }
  });

  return (
    <>
      {main.map((b, i) => (
        <primitive key={FILM_VEHICLES[i]!.id} object={b.group} />
      ))}
      {opp.map((b, k) => (
        <primitive key={`o${k}`} object={b.group} />
      ))}
    </>
  );
}

/** Drifting banks of mist around the camera and a low sun: what makes the fog feel like a volume. */
function Atmosphere({ frame, lite }: { frame: Frame; lite: boolean }) {
  const count = lite ? 14 : 34;
  const sprites = useRef<(THREE.Sprite | null)[]>([]);
  const sun = useRef<THREE.Sprite>(null);
  const sunCore = useRef<THREE.Sprite>(null);
  const mist = mistTexture();
  const glow = glowTexture();
  const BOX = 150;

  useFrame(() => {
    const { pose, t } = frame;
    // Thin fog (overview shots) has no visible banks.
    const k = Math.min(1, Math.max(0, (260 - pose.vis) / 170));
    for (let i = 0; i < count; i++) {
      const s = sprites.current[i];
      if (!s) continue;
      const bx = hash01(i * 6 + 1) * BOX + t * (0.9 + hash01(i * 6 + 4) * 0.8);
      const bz = hash01(i * 6 + 2) * BOX + t * 0.35;
      const wrap = (v: number, c: number): number =>
        c + ((((v - c) % BOX) + BOX * 1.5) % BOX) - BOX / 2;
      const size = 26 + hash01(i * 6 + 3) * 30;
      s.position.set(
        wrap(bx, pose.px),
        size * (0.22 + hash01(i * 6 + 5) * 0.16),
        wrap(bz, pose.pz),
      );
      s.scale.set(size * 1.7, size, 1);
      const d = Math.hypot(s.position.x - pose.px, s.position.z - pose.pz);
      // Fade in away from the lens (no popping in the face) and out at the edge of the box.
      const near = Math.min(1, Math.max(0, (d - 16) / 34));
      const far = Math.min(1, Math.max(0, (BOX / 2 - d) / 20));
      (s.material as THREE.SpriteMaterial).opacity = 0.3 * k * near * far;
      s.visible = k > 0.01;
    }
    // The sun sits low ahead of the traffic, a pale disc with a wide halo.
    const dir = SUN_DIR;
    for (const [ref, dist] of [
      [sun, 600],
      [sunCore, 590],
    ] as const) {
      ref.current?.position.set(
        pose.px + dir.x * dist,
        pose.py + dir.y * dist,
        pose.pz + dir.z * dist,
      );
    }
    // In thick fog the sun is a bright smear; as the fog thins the disc sharpens.
    if (sunCore.current)
      sunCore.current.material.opacity = 0.3 + 0.55 * Math.min(1, pose.vis / 700);
  });

  return (
    <>
      <sprite ref={sun} scale={[520, 520, 1]} renderOrder={-2}>
        <spriteMaterial
          map={glow}
          color={SUN_TINT}
          transparent
          opacity={0.7}
          depthWrite={false}
          fog={false}
        />
      </sprite>
      <sprite ref={sunCore} scale={[70, 70, 1]} renderOrder={-1}>
        <spriteMaterial
          map={glow}
          color="#fffaf0"
          transparent
          opacity={0.6}
          depthWrite={false}
          fog={false}
        />
      </sprite>
      {Array.from({ length: count }, (_, i) => (
        <sprite
          key={i}
          ref={(s) => {
            sprites.current[i] = s;
          }}
          renderOrder={5}
        >
          <spriteMaterial
            map={mist}
            color="#f4f7fa"
            transparent
            opacity={0}
            depthWrite={false}
            fog={false}
          />
        </sprite>
      ))}
    </>
  );
}

export const SUN_DIR = new THREE.Vector3(0.5, 0.16, 0.85).normalize();
/** Warmer and brighter than the fog, so the low sun reads as a glow in it. */
const SUN_TINT = new THREE.Color('#ffe9c4').multiplyScalar(1.5);

/** 2: depth of field, bloom, grain, SMAA. 1: the same without depth of field. 0: no post-processing. */
export type FilmTier = 0 | 1 | 2;

function Post({ frame, tier }: { frame: Frame; tier: 1 | 2 }) {
  const dof = useRef<DepthOfFieldEffect>(null);
  useFrame(() => {
    const e = dof.current;
    if (!e) return;
    const p = frame.pose;
    e.target?.set(p.fx, p.fy, p.fz);
    const dist = Math.hypot(p.fx - p.px, p.fy - p.py, p.fz - p.pz);
    // Ground shots get a gentle, filmic focus; the overview shots stay sharp front to back.
    e.cocMaterial.worldFocusRange = Math.max(22, dist * 2.2);
    e.bokehScale = dist > 60 ? 0.4 : 1.6;
  });
  const rest = [
    <Bloom
      key="bloom"
      mipmapBlur
      levels={6}
      intensity={0.55}
      luminanceThreshold={1.05}
      luminanceSmoothing={0.35}
      radius={0.72}
    />,
    <ToneMapping key="tone" mode={ToneMappingMode.ACES_FILMIC} />,
    <Noise key="grain" premultiply blendFunction={BlendFunction.SOFT_LIGHT} opacity={0.07} />,
    <Vignette key="vignette" offset={0.22} darkness={0.42} />,
    <SMAA key="smaa" preset={SMAAPreset.MEDIUM} />,
  ];
  return (
    <EffectComposer key={tier} multisampling={0}>
      {tier === 2 ? (
        <DepthOfField
          ref={dof}
          target={[0, 1, 0]}
          worldFocusRange={24}
          bokehScale={1.6}
          resolutionScale={0.5}
        />
      ) : (
        <></>
      )}
      {rest}
    </EffectComposer>
  );
}

export interface FilmSceneProps {
  clock: FilmClock;
  frame: Frame;
  lite: boolean;
  tier: FilmTier;
  lang: Lang;
}

export default function FilmScene({ clock, frame, lite, tier, lang }: FilmSceneProps) {
  const gl = useThree((s) => s.gl);
  useLayoutEffect(() => {
    // The composer tone-maps; without it the renderer does.
    gl.toneMapping = tier === 0 ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    gl.toneMappingExposure = 1;
  }, [gl, tier]);

  return (
    <>
      <Director clock={clock} frame={frame} />
      <Environment files="/film/dawn_sky_1k.hdr" environmentIntensity={0.85} />
      <hemisphereLight args={['#f3f6fa', '#8d9499', 0.55]} />
      <directionalLight
        position={[SUN_DIR.x * 100, SUN_DIR.y * 100 + 30, SUN_DIR.z * 100]}
        intensity={1.1}
        color="#fff0d8"
      />
      <FilmRoad lite={lite} />
      <Traffic frame={frame} />
      <Atmosphere frame={frame} lite={lite} />
      <FilmFx frame={frame} lang={lang} />
      {tier > 0 && <Post frame={frame} tier={tier as 1 | 2} />}
    </>
  );
}
