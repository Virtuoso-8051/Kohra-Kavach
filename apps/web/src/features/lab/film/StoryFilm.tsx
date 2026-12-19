/**
 * The Fog Lab "Play the story" film: one continuous 3D shot sequence (ground level in fog, a truck
 * stops, V2V alerts run back through the queue, the camera rises to an aerial view with risk halos
 * and info cards, then the comparison). The scene is a pure function of the shared playback clock,
 * so pausing, seeking and recording behave. Everything shown is SIMULATED.
 */
import { Html } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import './film.css';
import * as THREE from 'three';
import { Badge } from '../../../components/Badge';
import { Car, type LevelsRef } from '../../landing/scene/Car';
import { MODELS } from '../../landing/scene/vehicles';
import { glowTexture } from '../../landing/scene/glow';
import { fogDensityFor } from '../koschmieder';
import type { Playback } from '../playback';
import { installExponentialFog } from '../scene/fogShader';
import { filmPose, filmVisibility, ease, SHOT } from './filmCamera';
import { FilmEnv, OPP_LANES, S_MAX, S_MIN } from './FilmEnv';
import {
  FILM_END_S,
  FILM_VEHICLES,
  FIRST_FOLLOWER,
  FRONT_OF_YOU,
  RISK_COLOR,
  YOU,
  gapOf,
  laneX,
  riskOf,
  runFilm,
  sampleFilm,
  ttcOf,
  type FilmSample,
  type Risk,
} from './filmSim';

installExponentialFog();

const HAZE = '#d5dde6';
/** V2V links: [from, to, appears-at second]. The alert hops from the stopped truck back through the queue. */
const LINKS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 9.0],
  [1, 2, 9.7],
  [2, 3, 10.4],
  [3, 4, 11.1],
  [0, 5, 9.3],
  [5, 6, 10.2],
  [6, 7, 11.0],
  [7, 8, 11.8],
  [0, 9, 9.5],
  [9, 10, 10.4],
  [10, 11, 11.2],
  [11, 12, 12.0],
];
const OPPOSING = [
  { model: 'sedan', color: '#cfd4da', s0: 300, lane: 0 },
  { model: 'suv', color: '#46546a', s0: 640, lane: 1 },
  { model: 'taxi', color: '#f2c230', s0: 910, lane: 0 },
  { model: 'truck', color: '#d9dde2', s0: 1130, lane: 1 },
  { model: 'hatch', color: '#8a3b36', s0: 480, lane: 1 },
] as const;
const MODEL_Y = (m: keyof typeof MODELS) => MODELS[m].hei;
const UP = new THREE.Vector3(0, 1, 0);

interface Hud {
  youKmh: number;
  youTtc: number;
  youRisk: Risk;
  frontKmh: number;
  gap: number;
  avgKmh: number;
}
const HUD0: Hud = {
  youKmh: 62,
  youTtc: Infinity,
  youRisk: 'low',
  frontKmh: 62,
  gap: 100,
  avgKmh: 62,
};

const fade = (t: number, a: number, b: number, c: number, d: number): number =>
  ease((t - a) / (b - a)) * (1 - ease((t - c) / (d - c)));

function placeSegment(
  core: THREE.Mesh | null | undefined,
  a: THREE.Vector3,
  b: THREE.Vector3,
  p: number,
  r: number,
): void {
  if (!core) return;
  const len = a.distanceTo(b) * p;
  core.visible = p > 0.001;
  const dir = new THREE.Vector3().subVectors(b, a).normalize();
  core.position.copy(a).addScaledVector(dir, len / 2);
  core.quaternion.setFromUnitVectors(UP, dir);
  core.scale.set(r, Math.max(0.001, len), r);
}

function FilmWorld({ playback, onHud }: { playback: Playback; onHud: (h: Hud) => void }) {
  const run = useMemo(runFilm, []);
  const smp = useMemo<FilmSample>(
    () => ({ s: new Float32Array(run.n), v: new Float32Array(run.n), a: new Float32Array(run.n) }),
    [run],
  );
  const { camera, scene } = useThree();
  const cam = camera as THREE.PerspectiveCamera;

  const groups = useRef<(THREE.Group | null)[]>([]);
  const oppGroups = useRef<(THREE.Group | null)[]>([]);
  const levels = useMemo<LevelsRef[]>(
    () => FILM_VEHICLES.map(() => ({ current: { tail: 0, head: 0 } })),
    [],
  );
  const oppLevels = useMemo<LevelsRef[]>(
    () => OPPOSING.map(() => ({ current: { tail: 0, head: 0.9 } })),
    [],
  );
  const blink = useRef<THREE.MeshBasicMaterial[]>([]);
  const ringMats = useRef<(THREE.MeshBasicMaterial | null)[]>([]);
  const discMats = useRef<(THREE.MeshBasicMaterial | null)[]>([]);
  const haloGroups = useRef<(THREE.Group | null)[]>([]);
  const linkCore = useRef<(THREE.Mesh | null)[]>([]);
  const linkGlow = useRef<(THREE.Mesh | null)[]>([]);
  const pulses = useRef<(THREE.Mesh | null)[]>([]);
  const gapCore = useRef<THREE.Mesh>(null);
  const gapAnchor = useRef<THREE.Group>(null);
  const segmentAnchor = useRef<THREE.Group>(null);
  const youAnchor = useRef<THREE.Group>(null);
  const brakeAnchor = useRef<THREE.Group>(null);
  const frontAnchor = useRef<THREE.Group>(null);
  const tetherYou = useRef<THREE.Mesh>(null);
  const tetherFront = useRef<THREE.Mesh>(null);
  const card = useRef<Record<string, HTMLDivElement | null>>({});
  const lastHud = useRef(0);
  const tmpA = useMemo(() => new THREE.Vector3(), []);
  const tmpB = useMemo(() => new THREE.Vector3(), []);
  const tmpC = useMemo(() => new THREE.Vector3(), []);
  const glow = glowTexture();
  const fog = useMemo(() => new THREE.FogExp2(HAZE, 0.01), []);

  useFrame(() => {
    const t = Math.min(Math.max(playback.timeS, 0), FILM_END_S);
    sampleFilm(run, t, smp);

    // Vehicles, lamps.
    for (let i = 0; i < run.n; i++) {
      const g = groups.current[i];
      if (g) g.position.set(laneX(FILM_VEHICLES[i]!.lane), 0, smp.s[i]!);
      const stopped = smp.v[i]! < 0.25;
      const brake = stopped ? 1 : Math.min(1, Math.max(0, -smp.a[i]! / 1.8));
      levels[i]!.current.tail = i === 0 && stopped ? (Math.sin(t * 9) > 0 ? 1 : 0.2) : brake;
      levels[i]!.current.head = 0;
    }
    OPPOSING.forEach((o, k) => {
      const g = oppGroups.current[k];
      const span = S_MAX - S_MIN;
      const s = S_MIN + ((((o.s0 - S_MIN - t * 22) % span) + span) % span);
      if (g) {
        g.position.set(OPP_LANES[o.lane], 0, s);
        g.rotation.y = Math.PI;
      }
    });
    const bl = Math.sin(t * 6) > 0 ? 1 : 0.15;
    for (const m of blink.current) m.color.setRGB(1 * bl + 0.15, 0.69 * bl + 0.1, 0.12 * bl);

    // Camera and fog.
    const pose = filmPose(t, smp.s[FIRST_FOLLOWER]!);
    cam.position.set(pose.px, pose.py, pose.pz);
    cam.lookAt(pose.lx, pose.ly, pose.lz);
    if (Math.abs(cam.fov - pose.fov) > 0.01) {
      cam.fov = pose.fov;
      cam.updateProjectionMatrix();
    }
    fog.density = fogDensityFor(filmVisibility(t));
    scene.fog = fog;
    const camDist = (x: number, y: number, z: number) =>
      Math.hypot(pose.px - x, pose.py - y, pose.pz - z);

    // Risk halos: only in the aerial shot.
    const haloOp = fade(t, 15.5, 18, 35.8, 37);
    for (let i = 0; i < run.n; i++) {
      const risk = riskOf(ttcOf(run, smp, i));
      const g = haloGroups.current[i];
      const ring = ringMats.current[i];
      const disc = discMats.current[i];
      if (!g || !ring || !disc) continue;
      g.visible = haloOp > 0.01;
      if (!g.visible) continue;
      const k = Math.min(
        1.9,
        Math.max(1, camDist(laneX(FILM_VEHICLES[i]!.lane), 0, smp.s[i]!) / 55),
      );
      g.position.set(laneX(FILM_VEHICLES[i]!.lane), 0.08, smp.s[i]!);
      g.scale.setScalar(k);
      ring.color.set(RISK_COLOR[risk]);
      disc.color.set(RISK_COLOR[risk]);
      ring.opacity = 0.95 * haloOp;
      disc.opacity = (risk === 'high' ? 0.5 + 0.25 * Math.sin(t * 8) : 0.34) * haloOp;
    }

    // V2V links.
    const linkOp = fade(t, 8.8, 9.2, 36.5, 37.5);
    LINKS.forEach(([a, b, t0], k) => {
      const core = linkCore.current[k];
      const gl = linkGlow.current[k];
      const p = linkOp > 0.01 ? Math.min(1, Math.max(0, (t - t0) / 0.7)) : 0;
      const va = FILM_VEHICLES[a]!;
      const vb = FILM_VEHICLES[b]!;
      tmpA.set(laneX(va.lane), MODEL_Y(va.model) + 0.35, smp.s[a]!);
      tmpB.set(laneX(vb.lane), MODEL_Y(vb.model) + 0.35, smp.s[b]!);
      const dist = camDist((tmpA.x + tmpB.x) / 2, tmpA.y, (tmpA.z + tmpB.z) / 2);
      const r = 0.035 * Math.min(4.5, Math.max(1, dist / 30));
      placeSegment(core, tmpA, tmpB, p, r);
      placeSegment(gl, tmpA, tmpB, p, r * 3.4);
      if (core) (core.material as THREE.MeshBasicMaterial).opacity = linkOp;
      if (gl) (gl.material as THREE.MeshBasicMaterial).opacity = 0.22 * linkOp;
      for (let q = 0; q < 2; q++) {
        const pm = pulses.current[k * 2 + q];
        if (!pm) continue;
        pm.visible = p >= 1 && linkOp > 0.05;
        if (!pm.visible) continue;
        const u = (t * 0.9 + q * 0.5 + k * 0.13) % 1;
        pm.position.lerpVectors(tmpA, tmpB, u);
        pm.scale.setScalar(r * 3.4);
      }
    });

    // Distance tag between the "You" car and the one ahead.
    const gap = gapOf(run, smp, YOU) ?? 0;
    const tagOp = fade(t, 18.5, 20, 35.8, 37);
    const yo = FILM_VEHICLES[YOU]!;
    const fr = FILM_VEHICLES[FRONT_OF_YOU]!;
    tmpC.set(laneX(yo.lane), 2.1, smp.s[YOU]! + yo.len / 2 + 0.2);
    tmpA.set(laneX(fr.lane), 2.1, smp.s[FRONT_OF_YOU]! - fr.len / 2 - 0.2);
    placeSegment(
      gapCore.current,
      tmpC,
      tmpA,
      tagOp > 0.01 ? 1 : 0,
      0.1 * Math.min(4, Math.max(1, camDist(tmpC.x, 2, tmpC.z) / 28)),
    );
    if (gapCore.current)
      (gapCore.current.material as THREE.MeshBasicMaterial).opacity = 0.9 * tagOp;
    gapAnchor.current?.position.set(tmpC.x, 3.4, (tmpC.z + tmpA.z) / 2);
    segmentAnchor.current?.position.set(-1.2, 17, smp.s[FRONT_OF_YOU]! + 4);
    brakeAnchor.current?.position.set(laneX(1), 4.2, smp.s[FIRST_FOLLOWER]!);
    // Cards float beside the road and are tied to their vehicle by a thin line.
    const youTop = tmpA.set(laneX(yo.lane), MODEL_Y(yo.model) + 0.3, smp.s[YOU]!);
    youAnchor.current?.position.set(laneX(yo.lane) + 11, 5.5, smp.s[YOU]!);
    tmpB.set(laneX(yo.lane) + 11, 4.2, smp.s[YOU]!);
    const tr = 0.03 * Math.min(4, Math.max(1, camDist(tmpB.x, 4, tmpB.z) / 30));
    placeSegment(tetherYou.current, youTop, tmpB, tagOp > 0.01 ? 1 : 0, tr);
    const frTop = tmpA.set(laneX(fr.lane), MODEL_Y(fr.model) + 0.3, smp.s[FRONT_OF_YOU]!);
    frontAnchor.current?.position.set(-11.5, 5.5, smp.s[FRONT_OF_YOU]! + 6);
    tmpB.set(-11.5, 4.2, smp.s[FRONT_OF_YOU]! + 6);
    placeSegment(tetherFront.current, frTop, tmpB, tagOp > 0.01 ? 1 : 0, tr);
    for (const m of [tetherYou.current, tetherFront.current])
      if (m) (m.material as THREE.MeshBasicMaterial).opacity = 0.85 * tagOp;

    // DOM cards (opacity is written directly so the fades stay smooth).
    const op: Record<string, number> = {
      you: fade(t, 18.5, 20, 35.8, 37),
      front: fade(t, 19, 20.5, 35.8, 37),
      segment: fade(t, 19.8, 21.2, 35.8, 37),
      gap: tagOp,
      brake: fade(t, 9.6, 10.6, 16.5, 17.8),
    };
    for (const [key, el] of Object.entries(card.current)) {
      if (!el) continue;
      const v = op[key] ?? 0;
      el.style.opacity = String(v);
      el.style.visibility = v > 0.01 ? 'visible' : 'hidden';
    }

    const now = performance.now();
    if (now - lastHud.current > 120) {
      lastHud.current = now;
      let sum = 0;
      for (let i = 0; i < run.n; i++) sum += smp.v[i]! * 3.6;
      const ttc = ttcOf(run, smp, YOU);
      onHud({
        youKmh: smp.v[YOU]! * 3.6,
        youTtc: ttc,
        youRisk: riskOf(ttc),
        frontKmh: smp.v[FRONT_OF_YOU]! * 3.6,
        gap,
        avgKmh: sum / run.n,
      });
    }
  });

  const setCard = (key: string) => (el: HTMLDivElement | null) => {
    card.current[key] = el;
  };

  return (
    <>
      <color attach="background" args={[HAZE]} />
      <hemisphereLight args={['#eaf1f9', '#7b8591', 1.2]} />
      <directionalLight position={[-70, 100, 30]} intensity={1.25} color="#fff4e3" />
      <FilmEnv blink={blink} />

      {FILM_VEHICLES.map((v, i) => (
        <group key={v.id} ref={(g) => void (groups.current[i] = g)}>
          <Car model={v.model} color={v.color} levels={levels[i]!} />
        </group>
      ))}

      {OPPOSING.map((o, k) => (
        <group key={k} ref={(g) => void (oppGroups.current[k] = g)}>
          <Car model={o.model} color={o.color} lamps="head" levels={oppLevels[k]!} />
        </group>
      ))}

      {/* Risk halos: red TTC under 6 s, amber 6 to 12 s, green above 12 s. */}
      {FILM_VEHICLES.map((v, i) => (
        <group key={`h${v.id}`} ref={(g) => void (haloGroups.current[i] = g)} visible={false}>
          <mesh
            rotation={[-Math.PI / 2, 0, 0]}
            scale={[MODELS[v.model].wid * 0.95 + 1.1, v.len * 0.62 + 1.6, 1]}
          >
            <ringGeometry args={[0.9, 1, 64]} />
            <meshBasicMaterial
              ref={(m) => void (ringMats.current[i] = m)}
              transparent
              depthWrite={false}
              toneMapped={false}
              fog={false}
              side={THREE.DoubleSide}
            />
          </mesh>
          <mesh
            rotation={[-Math.PI / 2, 0, 0]}
            scale={[MODELS[v.model].wid * 0.95 + 1.1, v.len * 0.62 + 1.6, 1]}
          >
            <circleGeometry args={[0.92, 48]} />
            <meshBasicMaterial
              ref={(m) => void (discMats.current[i] = m)}
              map={glow}
              transparent
              depthWrite={false}
              toneMapped={false}
              fog={false}
              blending={THREE.AdditiveBlending}
            />
          </mesh>
        </group>
      ))}

      {/* Blue V2V connection lines with travelling pulses. */}
      {LINKS.map((_, k) => (
        <group key={`l${k}`}>
          <mesh ref={(m) => void (linkGlow.current[k] = m)} visible={false}>
            <cylinderGeometry args={[1, 1, 1, 10, 1, true]} />
            <meshBasicMaterial
              color="#2f8bff"
              transparent
              opacity={0.2}
              depthWrite={false}
              blending={THREE.AdditiveBlending}
              toneMapped={false}
              fog={false}
            />
          </mesh>
          <mesh ref={(m) => void (linkCore.current[k] = m)} visible={false}>
            <cylinderGeometry args={[1, 1, 1, 8, 1, true]} />
            <meshBasicMaterial
              color="#8cc8ff"
              transparent
              opacity={1}
              depthWrite={false}
              blending={THREE.AdditiveBlending}
              toneMapped={false}
              fog={false}
            />
          </mesh>
          {[0, 1].map((q) => (
            <mesh key={q} ref={(m) => void (pulses.current[k * 2 + q] = m)} visible={false}>
              <sphereGeometry args={[1, 10, 10]} />
              <meshBasicMaterial color="#e6f4ff" toneMapped={false} fog={false} />
            </mesh>
          ))}
        </group>
      ))}

      <mesh ref={gapCore} visible={false}>
        <cylinderGeometry args={[1, 1, 1, 8, 1, true]} />
        <meshBasicMaterial
          color="#ffffff"
          transparent
          depthWrite={false}
          toneMapped={false}
          fog={false}
        />
      </mesh>
      <group ref={gapAnchor}>
        <Html center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
          <div ref={setCard('gap')} className="film-gap" data-testid="film-gap">
            <GapTag />
          </div>
        </Html>
      </group>
      {[tetherYou, tetherFront].map((r, k) => (
        <mesh key={k} ref={r} visible={false}>
          <cylinderGeometry args={[1, 1, 1, 6, 1, true]} />
          <meshBasicMaterial
            color="#ffffff"
            transparent
            depthWrite={false}
            toneMapped={false}
            fog={false}
          />
        </mesh>
      ))}
      <group ref={brakeAnchor}>
        <Html center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
          <div ref={setCard('brake')} data-testid="film-brake">
            <div className="film-holo">
              <span className="film-holo-ico" aria-hidden>
                !
              </span>
              <div>
                <div className="film-holo-title">BRAKE AHEAD!</div>
                <div className="film-holo-sub">Truck stopped ahead · V2V alert</div>
              </div>
            </div>
          </div>
        </Html>
      </group>
      <group ref={youAnchor}>
        <Html center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
          <div ref={setCard('you')} className="film-card film-card-you" data-testid="film-card-you">
            <YouCard />
          </div>
        </Html>
      </group>
      <group ref={frontAnchor}>
        <Html center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
          <div ref={setCard('front')} className="film-card" data-testid="film-card-front">
            <FrontCard />
          </div>
        </Html>
      </group>
      <group ref={segmentAnchor}>
        <Html center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
          <div
            ref={setCard('segment')}
            className="film-card film-card-seg"
            data-testid="film-card-segment"
          >
            <SegmentCard />
          </div>
        </Html>
      </group>
    </>
  );
}

// The cards read the HUD through a tiny module-level store, so only the cards re-render at ~8 Hz.
let hudNow: Hud = HUD0;
const hudListeners = new Set<() => void>();
function setHud(h: Hud): void {
  hudNow = h;
  for (const l of hudListeners) l();
}
function useHud(): Hud {
  const [h, set] = useState(hudNow);
  useEffect(() => {
    const l = () => set(hudNow);
    hudListeners.add(l);
    return () => void hudListeners.delete(l);
  }, []);
  return h;
}

const pill: Record<Risk, string> = { high: 'HIGH RISK', medium: 'MEDIUM RISK', low: 'SAFE' };
function RiskPill({ risk, ttc }: { risk: Risk; ttc: number }) {
  return (
    <span className="film-pill" style={{ background: RISK_COLOR[risk] }}>
      {pill[risk]}
      {Number.isFinite(ttc) && ` · TTC ${ttc.toFixed(1)} s`}
    </span>
  );
}
function YouCard() {
  const h = useHud();
  return (
    <>
      <div className="film-card-h">V-104 (You)</div>
      <div className="film-card-big">
        {Math.round(h.youKmh)} <small>km/h</small>
      </div>
      <div className="film-card-r">Confidence 0.97</div>
      <RiskPill risk={h.youRisk} ttc={h.youTtc} />
    </>
  );
}
function FrontCard() {
  const h = useHud();
  return (
    <>
      <div className="film-card-h">V-103 · vehicle ahead</div>
      <div className="film-card-big">
        {Math.round(h.frontKmh)} <small>km/h</small>
      </div>
      <div className="film-card-r">{h.frontKmh < 1 ? 'Stopped · hazards on' : 'Slowing down'}</div>
    </>
  );
}
function SegmentCard() {
  const h = useHud();
  return (
    <>
      <div className="film-card-h">Road segment</div>
      <dl className="film-card-dl">
        <dt>Visibility</dt>
        <dd>98 m</dd>
        <dt>Avg speed</dt>
        <dd>{Math.round(h.avgKmh)} km/h</dd>
        <dt>Vehicles</dt>
        <dd>{FILM_VEHICLES.length}</dd>
        <dt>Data freshness</dt>
        <dd>1.2 s</dd>
      </dl>
    </>
  );
}
function GapTag() {
  const h = useHud();
  return (
    <>
      {h.gap.toFixed(h.gap < 10 ? 1 : 0)} m <small>gap</small>
    </>
  );
}

export interface FilmCompare {
  readonly withoutCollisions: number;
  readonly withCollisions: number;
  readonly withoutInvolved: number;
  readonly withInvolved: number;
}

export interface StoryFilmProps {
  playback: Playback;
  /** Film time in seconds, at UI rate (used for the overlay cards only). */
  timeS: number;
  compare: FilmCompare;
  done: boolean;
}

export default function StoryFilm({ playback, timeS, compare, done }: StoryFilmProps) {
  const showCompare = timeS >= SHOT.compare && !done;
  return (
    <div
      className="absolute inset-0 overflow-hidden rounded-[18px]"
      data-testid="story-film"
      data-shot={shotName(timeS)}
    >
      <div
        className="absolute inset-0"
        role="img"
        aria-label="Simulated 3D film: fog on a highway, a truck stops, nearby vehicles are warned and the queue is shown from above"
      >
        <Canvas
          dpr={[1, 1.75]}
          camera={{ fov: 58, near: 0.3, far: 1800, position: [0, 2, 480] }}
          gl={{ antialias: true, powerPreference: 'high-performance' }}
          onCreated={({ gl }) => {
            gl.domElement.dataset.ready = 'true';
          }}
        >
          <Suspense fallback={null}>
            <FilmWorld playback={playback} onHud={setHud} />
          </Suspense>
        </Canvas>
      </div>
      <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2">
        <Badge kind="SIMULATED" className="bg-white/90" />
        <span className="label-caps rounded-[2px] bg-ink-900/70 px-2 py-1.5 text-white">
          Illustrative scenario, not a measurement
        </span>
      </div>
      {showCompare && (
        <>
          <ComparePanel side="without" compare={compare} />
          <ComparePanel side="with" compare={compare} />
        </>
      )}
    </div>
  );
}

function ComparePanel({ side, compare }: { side: 'with' | 'without'; compare: FilmCompare }) {
  const w = side === 'with';
  return (
    <div
      data-testid={`film-compare-${side}`}
      className={`film-compare ${w ? 'film-compare-with right-5' : 'film-compare-without left-5'}`}
    >
      <p className="label-caps">{w ? 'With Kohra Kavach' : 'Without Kohra Kavach'}</p>
      <p className="tabular film-compare-n">
        {w ? compare.withCollisions : compare.withoutCollisions}
      </p>
      <p className="film-compare-t">collisions in the same fog, same seed</p>
      <p className="film-compare-t">
        {w ? compare.withInvolved : compare.withoutInvolved} vehicles involved
      </p>
      <span className="film-compare-b">SIMULATED</span>
    </div>
  );
}

export function shotName(t: number): 'ground' | 'truck' | 'v2v' | 'aerial' | 'compare' {
  if (t < SHOT.truck) return 'ground';
  if (t < SHOT.v2v) return 'truck';
  if (t < SHOT.aerial) return 'v2v';
  if (t < SHOT.compare) return 'aerial';
  return 'compare';
}
