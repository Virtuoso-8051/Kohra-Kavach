/**
 * The 3D background of the landing page: a pale, misty mountain valley with a winding elevated
 * highway lit by lamp posts. The camera rides the highway as the page scrolls, so the sections
 * appear to float above the road. Renders on demand (scroll, a slow drift tick) at a low pixel
 * ratio; a still frame is drawn for reduced motion and a lighter version on phones.
 */
import { Html } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import '../../styles/valley.css';
import { glowTexture } from '../../features/landing/scene/glow';
import { ROAD_CURVE, ROAD_LEN, Z_MAX, Z_MIN, cameraStop, heightAt } from './terrain';

const HORIZON = '#e4edf6';
const ROAD_W = 11;

interface Chip {
  u: number;
  side: 1 | -1;
  text: string;
  value: string;
  tone: 'amber' | 'red' | 'blue' | 'green';
}
const CHIPS: readonly Chip[] = [
  { u: 0.07, side: 1, text: 'Visibility', value: '64 m', tone: 'amber' },
  { u: 0.2, side: -1, text: 'Collision risk', value: 'High', tone: 'red' },
  { u: 0.34, side: 1, text: 'Safe speed', value: '38 km/h', tone: 'blue' },
  { u: 0.48, side: -1, text: 'V2V alert', value: '0.8 s', tone: 'blue' },
  { u: 0.62, side: 1, text: 'Queue ahead', value: '310 m', tone: 'red' },
  { u: 0.78, side: -1, text: 'Visibility', value: '142 m', tone: 'green' },
];
const TONE: Record<Chip['tone'], string> = {
  amber: '#f59e0b',
  red: '#e5484d',
  blue: '#0e76ff',
  green: '#16a34a',
};

function skyTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 256;
  const g = c.getContext('2d')!;
  const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, '#8fbcec');
  gr.addColorStop(0.38, '#bdd7f1');
  gr.addColorStop(0.62, '#e2edf8');
  gr.addColorStop(1, '#f1f6fb');
  g.fillStyle = gr;
  g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function mistTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  for (let i = 0; i < 26; i++) {
    const x = 40 + ((i * 97) % 176);
    const y = 40 + ((i * 61) % 176);
    const r = 36 + ((i * 37) % 54);
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(255,255,255,0.5)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 256, 256);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function roadTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#5a6674';
  g.fillRect(0, 0, 128, 256);
  for (let i = 0; i < 900; i++) {
    const v = 80 + ((i * 53) % 40);
    g.fillStyle = `rgba(${v},${v + 6},${v + 14},0.35)`;
    g.fillRect((i * 37) % 128, (i * 91) % 256, 2, 2);
  }
  g.fillStyle = '#f4f7fa';
  g.fillRect(6, 0, 4, 256);
  g.fillRect(118, 0, 4, 256);
  g.fillStyle = '#ffd166';
  g.fillRect(62, 0, 4, 256);
  g.fillStyle = '#f4f7fa';
  for (const x of [34, 94]) for (let y = 0; y < 256; y += 64) g.fillRect(x - 1.5, y, 3, 34);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function Terrain({ lite }: { lite: boolean }) {
  const geo = useMemo(() => {
    const w = 700;
    const l = Z_MAX - Z_MIN;
    const sx = lite ? 70 : 120;
    const sz = lite ? 150 : 260;
    const g = new THREE.PlaneGeometry(w, l, sx, sz);
    g.rotateX(-Math.PI / 2);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const col = new Float32Array(pos.count * 3);
    const lo = new THREE.Color('#aec5d6');
    const mid = new THREE.Color('#cfdde9');
    const hi = new THREE.Color('#f6f9fc');
    const tint = new THREE.Color('#a9bdb8');
    const tmp = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) + 0;
      const z = pos.getZ(i) + (Z_MAX + Z_MIN) / 2;
      const h = heightAt(x, z);
      pos.setXYZ(i, x, h, z);
      const k = Math.min(1, Math.max(0, (h - 8) / 150));
      tmp
        .copy(lo)
        .lerp(mid, Math.min(1, k * 2.2))
        .lerp(hi, Math.max(0, k * 1.6 - 0.35));
      tmp.lerp(tint, (1 - k) * 0.35);
      col[i * 3] = tmp.r;
      col[i * 3 + 1] = tmp.g;
      col[i * 3 + 2] = tmp.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.computeVertexNormals();
    return g;
  }, [lite]);
  useEffect(() => () => geo.dispose(), [geo]);
  return (
    <mesh geometry={geo}>
      <meshLambertMaterial vertexColors />
    </mesh>
  );
}

function ribbon(width: number, offset: number, lift: number, repeat: number): THREE.BufferGeometry {
  const n = 360;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const p = ROAD_CURVE.getPointAt(u);
    const t = ROAD_CURVE.getTangentAt(u);
    const right = new THREE.Vector3().crossVectors(t, up).normalize();
    for (const s of [-1, 1]) {
      const q = p.clone().addScaledVector(right, offset + (s * width) / 2);
      pos.push(q.x, q.y + lift, q.z);
      uv.push(s < 0 ? 0 : 1, (u * ROAD_LEN) / repeat);
    }
    if (i < n) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function Highway({ lite }: { lite: boolean }) {
  const tex = useMemo(roadTexture, []);
  const deck = useMemo(() => ribbon(ROAD_W, 0, 0, 22), []);
  const under = useMemo(() => ribbon(ROAD_W + 1, 0, -1.3, 22), []);
  const rails = useMemo(
    () => [ribbon(0.5, -ROAD_W / 2, 0.9, 10), ribbon(0.5, ROAD_W / 2, 0.9, 10)],
    [],
  );
  const piers = useRef<THREE.InstancedMesh>(null);
  const poles = useRef<THREE.InstancedMesh>(null);
  const lamps = useMemo(() => {
    const step = lite ? 38 : 26;
    const pts: THREE.Vector3[] = [];
    const up = new THREE.Vector3(0, 1, 0);
    for (let s = 20, k = 0; s < ROAD_LEN - 10; s += step, k++) {
      const u = s / ROAD_LEN;
      const p = ROAD_CURVE.getPointAt(u);
      const right = new THREE.Vector3().crossVectors(ROAD_CURVE.getTangentAt(u), up).normalize();
      pts.push(p.addScaledVector(right, (k % 2 ? 1 : -1) * (ROAD_W / 2 + 0.6)));
    }
    return pts;
  }, [lite]);
  const lampGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(
        lamps.flatMap((p) => [p.x, p.y + 7.4, p.z]),
        3,
      ),
    );
    return g;
  }, [lamps]);
  const glow = glowTexture();

  useLayoutEffect(() => {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const sc = new THREE.Vector3();
    const ps = new THREE.Vector3();
    if (piers.current) {
      let k = 0;
      for (let s = 12; s < ROAD_LEN - 8 && k < 80; s += 30, k++) {
        const p = ROAD_CURVE.getPointAt(s / ROAD_LEN);
        const h = Math.max(1, p.y - 1.4 - heightAt(p.x, p.z));
        piers.current.setMatrixAt(
          k,
          m.compose(ps.set(p.x, p.y - 1.4 - h / 2, p.z), q, sc.set(1, h, 1)),
        );
      }
      piers.current.count = k;
      piers.current.instanceMatrix.needsUpdate = true;
    }
    if (poles.current) {
      lamps.forEach((p, i) => {
        poles.current!.setMatrixAt(i, m.compose(ps.set(p.x, p.y + 3.7, p.z), q, sc.set(1, 1, 1)));
      });
      poles.current.instanceMatrix.needsUpdate = true;
    }
  }, [lamps]);

  return (
    <group>
      <mesh geometry={deck}>
        <meshLambertMaterial map={tex} />
      </mesh>
      <mesh geometry={under}>
        <meshLambertMaterial color="#9aa8b6" />
      </mesh>
      {rails.map((r, i) => (
        <mesh key={i} geometry={r}>
          <meshLambertMaterial color="#e9eef3" />
        </mesh>
      ))}
      <instancedMesh ref={piers} args={[undefined, undefined, 80]} frustumCulled={false}>
        <cylinderGeometry args={[1.1, 1.5, 1, 10]} />
        <meshLambertMaterial color="#c7d2dc" />
      </instancedMesh>
      <instancedMesh ref={poles} args={[undefined, undefined, lamps.length]} frustumCulled={false}>
        <cylinderGeometry args={[0.08, 0.12, 7.4, 6]} />
        <meshLambertMaterial color="#9aa6b2" />
      </instancedMesh>
      <points geometry={lampGeo} frustumCulled={false}>
        <pointsMaterial
          map={glow}
          color="#ffe0a0"
          size={lite ? 16 : 20}
          sizeAttenuation
          transparent
          opacity={0.95}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          fog={false}
        />
      </points>
    </group>
  );
}

/** Slow moving lights on the road: white headlights one way, red tail lights the other. */
function Traffic({ n }: { n: number }) {
  const ref = useRef<THREE.Points>(null);
  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(n * 3), 3));
    const col: number[] = [];
    for (let i = 0; i < n; i++) col.push(...(i % 2 ? [1, 0.25, 0.25] : [1, 0.96, 0.8]));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    return g;
  }, [n]);
  const up = useMemo(() => new THREE.Vector3(0, 1, 0), []);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < n; i++) {
      const dir = i % 2 ? 1 : -1;
      const u = (((i * 0.0731 + dir * t * 0.0045) % 1) + 1) % 1;
      const p = ROAD_CURVE.getPointAt(u);
      const right = new THREE.Vector3().crossVectors(ROAD_CURVE.getTangentAt(u), up).normalize();
      p.addScaledVector(right, dir * 2.6);
      pos.setXYZ(i, p.x, p.y + 0.7, p.z);
    }
    pos.needsUpdate = true;
  });
  return (
    <points ref={ref} geometry={geo} frustumCulled={false}>
      <pointsMaterial
        map={glowTexture()}
        vertexColors
        size={9}
        sizeAttenuation
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        fog={false}
      />
    </points>
  );
}

function Mist({ count }: { count: number }) {
  const tex = useMemo(mistTexture, []);
  const refs = useRef<(THREE.Mesh | null)[]>([]);
  const seeds = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => {
        const u = (i + 0.5) / count;
        const p = ROAD_CURVE.getPointAt(u);
        return {
          p,
          y: p.y - 17 + (i % 4) * 9,
          size: 150 + (i % 3) * 50,
          rot: i * 1.7,
          ox: ((i * 37) % 60) - 30,
        };
      }),
    [count],
  );
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    seeds.forEach((s, i) => {
      const m = refs.current[i];
      if (!m) return;
      m.position.set(
        s.p.x + s.ox + Math.sin(t * 0.05 + i) * 14,
        s.y + Math.sin(t * 0.08 + i * 2) * 1.2,
        s.p.z,
      );
      m.rotation.z = s.rot + t * 0.01 * (i % 2 ? 1 : -1);
    });
  });
  return (
    <>
      {seeds.map((s, i) => (
        <mesh key={i} ref={(m) => void (refs.current[i] = m)} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[s.size, s.size]} />
          <meshBasicMaterial map={tex} transparent opacity={0.5} depthWrite={false} fog={false} />
        </mesh>
      ))}
    </>
  );
}

function Rig({
  progress,
  still,
  chips,
}: {
  progress: { current: number };
  still: boolean;
  chips: boolean;
}) {
  const { camera, scene, invalidate, gl } = useThree();
  const cam = camera as THREE.PerspectiveCamera;
  const cur = useRef(still ? 0.1 : progress.current);
  const chipEls = useRef<(HTMLDivElement | null)[]>([]);
  const sky = useMemo(skyTexture, []);
  const fog = useMemo(() => new THREE.Fog(HORIZON, 60, 640), []);
  const sun = useMemo(() => new THREE.Vector3(), []);
  useLayoutEffect(() => {
    scene.background = sky;
    scene.fog = fog;
  }, [scene, sky, fog]);

  useFrame(() => {
    const target = still ? 0.1 : progress.current;
    cur.current += (target - cur.current) * 0.075;
    if (Math.abs(target - cur.current) < 0.00005) cur.current = target;
    else invalidate();
    const u = 0.015 + cur.current * 0.9;
    const { pos, look } = cameraStop(u);
    gl.domElement.dataset.u = u.toFixed(3);
    cam.position.copy(pos);
    cam.lookAt(look);
    cam.fov = 58;
    cam.updateProjectionMatrix();
    sun.copy(look);
    chipEls.current.forEach((el, i) => {
      const c = CHIPS[i];
      if (!el || !c) return;
      const ahead = (c.u - u) * ROAD_LEN;
      const o =
        Math.min(1, Math.max(0, (ahead - 14) / 14)) * Math.min(1, Math.max(0, (150 - ahead) / 40));
      el.style.opacity = String(o * 0.95);
    });
  });

  return chips ? (
    <>
      {CHIPS.map((c, i) => {
        const p = ROAD_CURVE.getPointAt(c.u);
        const right = new THREE.Vector3()
          .crossVectors(ROAD_CURVE.getTangentAt(c.u), new THREE.Vector3(0, 1, 0))
          .normalize();
        p.addScaledVector(right, c.side * 17).setY(p.y + 20);
        return (
          <group key={i} position={p}>
            <Html center zIndexRange={[6, 2]} style={{ pointerEvents: 'none' }}>
              <div
                ref={(el) => void (chipEls.current[i] = el)}
                className="valley-chip"
                data-testid="valley-chip"
                style={{ opacity: 0 }}
              >
                <span className="valley-chip-dot" style={{ background: TONE[c.tone] }} />
                <span className="valley-chip-t">{c.text}</span>
                <span className="valley-chip-v">{c.value}</span>
              </div>
            </Html>
          </group>
        );
      })}
    </>
  ) : null;
}

export default function ValleyScene({ lite, still }: { lite: boolean; still: boolean }) {
  const progress = useRef(0);
  const invalidateRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const read = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      progress.current = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      invalidateRef.current?.();
    };
    read();
    if (still) return;
    window.addEventListener('scroll', read, { passive: true });
    window.addEventListener('resize', read);
    // A slow tick keeps the mist and the lights drifting while the page is idle.
    const tick = window.setInterval(
      () => {
        if (document.hidden) return;
        // Another 3D scene (the story) fills much of the viewport: leave the frame budget to it.
        const st = document.querySelector('[data-testid="story"]');
        if (st) {
          const r = st.getBoundingClientRect();
          const visible = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
          if (visible > window.innerHeight * 0.45) return;
        }
        invalidateRef.current?.();
      },
      lite ? 100 : 66,
    );
    return () => {
      window.removeEventListener('scroll', read);
      window.removeEventListener('resize', read);
      window.clearInterval(tick);
    };
  }, [lite, still]);

  return (
    <Canvas
      frameloop="demand"
      dpr={lite ? 1 : [1, 1.5]}
      camera={{ fov: 52, near: 0.5, far: 900 }}
      gl={{ antialias: !lite, powerPreference: 'default' }}
      style={{ position: 'absolute', inset: 0 }}
      onCreated={({ invalidate, gl }) => {
        invalidateRef.current = invalidate;
        gl.domElement.dataset.ready = 'true';
        // Lets the pale page gradient show through: a veil for readable text that leaves the chips crisp.
        gl.domElement.style.opacity = '0.72';
        invalidate();
      }}
    >
      <hemisphereLight args={['#f4f8ff', '#9fb2c4', 1.35]} />
      <directionalLight position={[-120, 160, -60]} intensity={1.1} color="#fff6e6" />
      <Terrain lite={lite} />
      <Highway lite={lite} />
      <Mist count={lite ? 7 : 14} />
      {!still && <Traffic n={lite ? 12 : 26} />}
      {/* The floating value chips are off: they drifted over section headings. */}
      <Rig progress={progress} still={still} chips={false} />
    </Canvas>
  );
}
