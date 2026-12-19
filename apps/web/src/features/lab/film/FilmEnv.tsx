/**
 * Static dressing of the story film: a multi-lane carriageway with a median, guard rails, lamp
 * posts, shrubs and an overhead gantry sign. Everything is instanced so the whole road is a handful
 * of draw calls. Positions: x across the road, z along it (traffic drives toward +z).
 */
import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { glowTexture } from '../../landing/scene/glow';

export const S_MIN = 120;
export const S_MAX = 1280;
const LEN = S_MAX - S_MIN;
const MID = (S_MAX + S_MIN) / 2;
/** Main carriageway edges, median line, opposing carriageway. */
const MAIN_L = -5.55;
const MAIN_R = 5.55;
export const MEDIAN_X = -7.4;
export const OPP_LANES = [-10.15, -13.85] as const;
export const GANTRY_S = 640;

function rand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function useAsphalt(): THREE.CanvasTexture {
  return useMemo(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d')!;
    g.fillStyle = '#4b525b';
    g.fillRect(0, 0, 256, 256);
    const r = rand(7);
    for (let i = 0; i < 5200; i++) {
      const v = 60 + Math.floor(r() * 70);
      g.fillStyle = `rgba(${v},${v + 3},${v + 8},${0.25 + r() * 0.4})`;
      g.fillRect(r() * 256, r() * 256, 1 + r() * 2, 1 + r() * 2);
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(5, LEN / 9);
    t.anisotropy = 8;
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, []);
}

function gantryTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1536;
  c.height = 420;
  const g = c.getContext('2d')!;
  g.fillStyle = '#0c2d6b';
  g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = '#f2f6ff';
  g.lineWidth = 12;
  g.strokeRect(14, 14, c.width - 28, c.height - 28);
  g.textAlign = 'center';
  g.fillStyle = '#ffc233';
  g.font = '800 168px "Segoe UI", Arial, sans-serif';
  g.fillText('DENSE FOG AHEAD', c.width / 2, 190);
  g.fillStyle = '#ffffff';
  g.font = '600 112px "Segoe UI", Arial, sans-serif';
  g.fillText('Visibility < 150 m', c.width / 2, 340);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function FilmEnv({ blink }: { blink: React.MutableRefObject<THREE.MeshBasicMaterial[]> }) {
  const asphalt = useAsphalt();
  const sign = useMemo(gantryTexture, []);
  const dashes = useRef<THREE.InstancedMesh>(null);
  const posts = useRef<THREE.InstancedMesh>(null);
  const poles = useRef<THREE.InstancedMesh>(null);
  const arms = useRef<THREE.InstancedMesh>(null);
  const heads = useRef<THREE.InstancedMesh>(null);
  const shrubs = useRef<THREE.InstancedMesh>(null);

  const lampS = useMemo(() => {
    const a: number[] = [];
    for (let s = Math.ceil(S_MIN / 42) * 42; s < S_MAX; s += 42) a.push(s);
    return a;
  }, []);
  const dashLines = [-1.85, 1.85, OPP_LANES[0] - 1.85];
  const dashPer = 12;
  const dashN = Math.floor(LEN / dashPer);
  const postS = Math.floor(LEN / 4);
  const shrubN = 260;

  useLayoutEffect(() => {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const p = new THREE.Vector3();
    if (dashes.current) {
      let k = 0;
      for (const x of dashLines)
        for (let d = 0; d < dashN; d++)
          dashes.current.setMatrixAt(k++, m.makeTranslation(x, 0.02, S_MIN + d * dashPer));
      dashes.current.instanceMatrix.needsUpdate = true;
    }
    if (posts.current) {
      let k = 0;
      for (let d = 0; d < postS; d++) {
        for (const x of [6.35, -16.95])
          posts.current.setMatrixAt(k++, m.makeTranslation(x, 0.45, S_MIN + d * 4));
      }
      posts.current.instanceMatrix.needsUpdate = true;
    }
    lampS.forEach((s, i) => {
      poles.current?.setMatrixAt(i, m.makeTranslation(MEDIAN_X, 4.6, s));
      arms.current?.setMatrixAt(i * 2, m.makeTranslation(MEDIAN_X + 1.5, 9.0, s));
      arms.current?.setMatrixAt(i * 2 + 1, m.makeTranslation(MEDIAN_X - 1.5, 9.0, s));
      heads.current?.setMatrixAt(i * 2, m.compose(p.set(MEDIAN_X + 2.7, 8.9, s), q, one));
      heads.current?.setMatrixAt(i * 2 + 1, m.compose(p.set(MEDIAN_X - 2.7, 8.9, s), q, one));
    });
    for (const r of [poles, arms, heads])
      if (r.current) r.current.instanceMatrix.needsUpdate = true;
    if (shrubs.current) {
      const r = rand(11);
      const sc = new THREE.Vector3();
      for (let i = 0; i < shrubN; i++) {
        const side = i % 2 === 0 ? 1 : -1;
        const x = side > 0 ? 13 + r() * 34 : -25 - r() * 36;
        const s = S_MIN + r() * LEN;
        const k = 0.6 + r() * 1.3;
        shrubs.current.setMatrixAt(
          i,
          m.compose(p.set(x, k * 0.8, s), q, sc.set(k * 1.15, k, k * 1.15)),
        );
      }
      shrubs.current.instanceMatrix.needsUpdate = true;
    }
  }, [dashLines, dashN, postS, lampS]);

  const glow = glowTexture();
  return (
    <group>
      {/* Ground, carriageways, shoulders. */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[-6, -0.04, MID]}>
        <planeGeometry args={[1400, LEN + 600]} />
        <meshStandardMaterial color="#a2ac9d" roughness={1} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, MID]}>
        <planeGeometry args={[MAIN_R - MAIN_L + 2.4, LEN]} />
        <meshStandardMaterial map={asphalt} roughness={0.62} metalness={0.08} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[-12, 0, MID]}>
        <planeGeometry args={[9.4, LEN]} />
        <meshStandardMaterial map={asphalt} roughness={0.62} metalness={0.08} />
      </mesh>
      {[MAIN_L, MAIN_R, -8.2, -16.0].map((x) => (
        <mesh key={x} position={[x, 0.025, MID]}>
          <boxGeometry args={[0.16, 0.02, LEN]} />
          <meshBasicMaterial color="#f3f5f7" />
        </mesh>
      ))}
      <instancedMesh
        ref={dashes}
        args={[undefined, undefined, dashN * dashLines.length]}
        frustumCulled={false}
      >
        <boxGeometry args={[0.15, 0.02, 4]} />
        <meshBasicMaterial color="#f3f5f7" />
      </instancedMesh>
      {/* Median: concrete barrier with a glare screen. */}
      <mesh position={[MEDIAN_X, 0.5, MID]}>
        <boxGeometry args={[0.7, 1, LEN]} />
        <meshStandardMaterial color="#b7bdc4" roughness={0.9} />
      </mesh>
      {/* Guard rails with posts. */}
      {[6.35, -16.95].map((x) => (
        <mesh key={x} position={[x, 0.7, MID]}>
          <boxGeometry args={[0.1, 0.32, LEN]} />
          <meshStandardMaterial color="#c4ccd4" roughness={0.45} metalness={0.6} />
        </mesh>
      ))}
      <instancedMesh ref={posts} args={[undefined, undefined, postS * 2]} frustumCulled={false}>
        <boxGeometry args={[0.1, 0.9, 0.1]} />
        <meshStandardMaterial color="#8d959e" roughness={0.6} metalness={0.5} />
      </instancedMesh>
      {/* Lamp posts on the median. */}
      <instancedMesh ref={poles} args={[undefined, undefined, lampS.length]} frustumCulled={false}>
        <cylinderGeometry args={[0.13, 0.18, 9.2, 8]} />
        <meshStandardMaterial color="#8e98a3" roughness={0.5} metalness={0.5} />
      </instancedMesh>
      <instancedMesh
        ref={arms}
        args={[undefined, undefined, lampS.length * 2]}
        frustumCulled={false}
      >
        <boxGeometry args={[3, 0.12, 0.12]} />
        <meshStandardMaterial color="#8e98a3" roughness={0.5} metalness={0.5} />
      </instancedMesh>
      <instancedMesh
        ref={heads}
        args={[undefined, undefined, lampS.length * 2]}
        frustumCulled={false}
      >
        <boxGeometry args={[0.9, 0.16, 0.42]} />
        <meshBasicMaterial color="#fff2cf" toneMapped={false} fog={false} />
      </instancedMesh>
      {lampS.map((s) =>
        [2.7, -2.7].map((dx) => (
          <sprite key={`${s}${dx}`} position={[MEDIAN_X + dx, 8.4, s]} scale={[5.5, 5.5, 1]}>
            <spriteMaterial
              map={glow}
              color="#ffe2a8"
              transparent
              opacity={0.42}
              depthWrite={false}
              blending={THREE.AdditiveBlending}
              fog={false}
            />
          </sprite>
        )),
      )}
      {/* Shrubs beyond the rails, vanishing into the haze. */}
      <instancedMesh ref={shrubs} args={[undefined, undefined, shrubN]} frustumCulled={false}>
        <icosahedronGeometry args={[1, 2]} />
        <meshStandardMaterial color="#5d7859" roughness={1} />
      </instancedMesh>
      {/* Overhead gantry with the warning sign. */}
      <group position={[0, 0, GANTRY_S]}>
        {[6.9, -7.4].map((x) => (
          <mesh key={x} position={[x, 4.2, 0]}>
            <boxGeometry args={[0.45, 8.4, 0.45]} />
            <meshStandardMaterial color="#9aa4af" roughness={0.5} metalness={0.5} />
          </mesh>
        ))}
        <mesh position={[-0.25, 8.3, 0]}>
          <boxGeometry args={[14.7, 0.5, 0.6]} />
          <meshStandardMaterial color="#9aa4af" roughness={0.5} metalness={0.5} />
        </mesh>
        <mesh position={[0, 6.7, -0.23]} rotation={[0, Math.PI, 0]}>
          <planeGeometry args={[9.6, 2.64]} />
          <meshBasicMaterial map={sign} toneMapped={false} />
        </mesh>
        <mesh position={[0, 6.7, -0.15]}>
          <boxGeometry args={[9.8, 2.8, 0.1]} />
          <meshStandardMaterial color="#1a2433" />
        </mesh>
        {[-4.4, 4.4].map((x) => (
          <mesh key={x} position={[x, 8.85, -0.1]}>
            <sphereGeometry args={[0.28, 12, 12]} />
            <meshBasicMaterial
              ref={(m) => void (m && !blink.current.includes(m) && blink.current.push(m))}
              color="#ffb020"
              toneMapped={false}
              fog={false}
            />
          </mesh>
        ))}
      </group>
    </group>
  );
}
