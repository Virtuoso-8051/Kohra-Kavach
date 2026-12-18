import { useFrame, useThree } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { buildScenario } from './kinematics';
import { LazyCanvas } from './LazyCanvas';
import { FogController, Lights, Road, Traffic } from './world';

/** Loop of the hero story: the truck brakes, the queue forms, the blue wave runs back, the loop restarts. */
const HERO_WAVE_START_S = 3.5;
const BASE = new THREE.Vector3(9, 6, 16);
const TARGET = new THREE.Vector3(0, 1.5, -20);

function Rig({
  lite,
  frozen,
  visibilityM,
}: {
  lite: boolean;
  frozen: boolean;
  visibilityM: number;
}) {
  const scenario = useMemo(() => buildScenario(HERO_WAVE_START_S, lite ? 2 : 3), [lite]);
  const tRef = useRef(frozen ? scenario.loopS - 1.5 : 0);
  const camera = useThree((s) => s.camera);
  const pointer = useThree((s) => s.pointer);

  useFrame((state, dt) => {
    if (!frozen) tRef.current = (tRef.current + Math.min(dt, 0.05)) % scenario.loopS;
    // Gentle parallax with the pointer.
    const k = 1 - Math.pow(0.001, dt);
    camera.position.x += (BASE.x + pointer.x * 2.2 - camera.position.x) * k;
    camera.position.y += (BASE.y + pointer.y * 1.2 - camera.position.y) * k;
    camera.position.z = BASE.z;
    camera.lookAt(TARGET);
  });

  return (
    <>
      <FogController visibilityM={visibilityM} snap={frozen} />
      <Lights />
      <Road lite={lite} />
      <Traffic scenario={scenario} tRef={tRef} lite={lite} />
    </>
  );
}

/** The hero's canvas: a fog highway at dusk with the braking truck, the forming queue and the wave. */
export default function HeroStage({
  lite,
  frozen,
  visibilityM,
  className,
  fallback,
}: {
  lite: boolean;
  frozen: boolean;
  visibilityM: number;
  className?: string;
  fallback?: React.ReactNode;
}) {
  return (
    <LazyCanvas
      className={className}
      camera={{ position: [BASE.x, BASE.y, BASE.z], fov: 40 }}
      lite={lite}
      frozen={frozen}
      {...(fallback ? { fallback } : {})}
      label="Interactive 3D scene: a truck brakes in fog, a queue forms and a blue warning wave travels back along the road"
    >
      <Rig lite={lite} frozen={frozen} visibilityM={visibilityM} />
    </LazyCanvas>
  );
}
