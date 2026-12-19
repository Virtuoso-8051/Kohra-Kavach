import { useGLTF } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { useMemo, useRef, type MutableRefObject } from 'react';
import * as THREE from 'three';
import { glowTexture } from './glow';
import type { VehicleModel } from './kinematics';
import { MODEL_FILES, MODELS, buildVehicle } from './vehicles';

for (const f of MODEL_FILES) useGLTF.preload(f);

/** Lamp brightness, 0..1, written by the owner every frame and read by the car. */
export interface Levels {
  tail: number;
  head: number;
}
export type LevelsRef = MutableRefObject<Levels>;

const tmp = new THREE.Vector3();

/**
 * One car, lorry or bus built from a real glTF model. It faces +z; the owner rotates and moves it.
 * Tail lamps glow red with the brake level, head lamps glow white, and both cast a soft halo and a
 * streak on the wet road. Halos fade with the fog the same way the vehicle itself does.
 */
export function Car({
  model,
  color,
  lamps = 'tail',
  levels,
}: {
  model: VehicleModel;
  color: string;
  lamps?: 'tail' | 'head';
  levels: LevelsRef;
}) {
  const def = MODELS[model];
  const gltf = useGLTF(def.file);
  const build = useMemo(() => buildVehicle(gltf, def, [color], lamps), [gltf, def, color, lamps]);
  const root = useRef<THREE.Group>(null);
  const halos = useRef<THREE.SpriteMaterial[]>([]);
  const streaks = useRef<THREE.MeshBasicMaterial[]>([]);
  const camera = useThree((s) => s.camera);
  const scene = useThree((s) => s.scene);

  const lampPos = useMemo(() => {
    const fallbackY = build.hei * 0.4;
    const z = lamps === 'tail' ? -build.len / 2 : build.len / 2;
    const own = lamps === 'tail' ? build.tail : build.head;
    return own.length >= 2
      ? own
      : [
          new THREE.Vector3(-build.wid * 0.32, fallbackY, z),
          new THREE.Vector3(build.wid * 0.32, fallbackY, z),
        ];
  }, [build, lamps]);

  useFrame(() => {
    const g = root.current;
    if (!g) return;
    const fog = scene.fog as THREE.FogExp2 | null;
    const d = g.getWorldPosition(tmp).distanceTo(camera.position);
    // Lamps are seen through fog a little further than the paintwork.
    const att = Math.exp(-(fog?.density ?? 0.02) * d * 0.55);
    const lv = levels.current;
    const level = lamps === 'tail' ? lv.tail : lv.head;
    build.material.emissiveIntensity = lamps === 'tail' ? 0.18 + level * 2.8 : 0.4 + level * 1.6;
    const haloBase = lamps === 'tail' ? 0.05 : 0.3;
    const haloGain = lamps === 'tail' ? 0.85 : 0.2;
    for (const m of halos.current) m.opacity = (haloBase + level * haloGain) * att;
    for (const m of streaks.current)
      m.opacity = (lamps === 'tail' ? 0.02 + level * 0.5 : 0.22) * att;
  });

  const dir = lamps === 'tail' ? -1 : 1;
  const haloSize =
    lamps === 'tail' ? Math.max(1.9, build.wid * 1.0) : Math.max(2.2, build.wid * 1.1);
  const color3 = lamps === 'tail' ? '#ff2a31' : '#fff0c8';

  return (
    <group ref={root}>
      <primitive object={build.object} />
      {lampPos.map((p, i) => (
        <group key={i}>
          <sprite position={[p.x, p.y, p.z + dir * 0.12]} scale={[haloSize, haloSize, 1]}>
            <spriteMaterial
              ref={(m) => void (m && (halos.current[i] = m))}
              map={glowTexture()}
              color={color3}
              transparent
              opacity={0.2}
              depthWrite={false}
              blending={THREE.AdditiveBlending}
              fog={false}
            />
          </sprite>
          <mesh
            position={[p.x, 0.04, p.z + dir * (lamps === 'tail' ? 3.4 : 4.6)]}
            rotation={[-Math.PI / 2, 0, 0]}
          >
            <planeGeometry args={[1.5, lamps === 'tail' ? 7 : 9]} />
            <meshBasicMaterial
              ref={(m) => void (m && (streaks.current[i] = m))}
              map={glowTexture()}
              color={color3}
              transparent
              opacity={0.1}
              depthWrite={false}
              blending={THREE.AdditiveBlending}
              fog={false}
            />
          </mesh>
        </group>
      ))}
    </group>
  );
}
