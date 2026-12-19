/**
 * The explanation layer of the film: phones above the vehicles, GPS satellites, the beam up to the
 * AWS IoT Core node, the Lambda side node, the warning fanning down to the phones behind on the same
 * carriageway, speaker waves, the wave running back along the road, and the dust and sparks of the
 * pile-up. Each visual carries one tiny label. Everything is driven by film time through FX windows.
 */
import { Html } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { Lang } from '../../lib/i18n';
import { OPPOSING, opposingZ } from './opposing';
import { OPP_LANES } from './roadDims';
import { FILM_VEHICLES, HERO, N, TRUCK, hash01, laneX, runFilm } from './filmSim';
import type { Frame } from './frame';
import { LABELS, type LabelId } from './strings';
import {
  chevronTexture,
  glowTexture,
  phoneTexture,
  ringTexture,
  satelliteTexture,
  type PhoneLook,
} from './textures';
import { FX, SWAP_S, drawOn, filmTimeOfWithoutSim, presence, type Window4 } from './timeline';
import { sizeOf } from './vehicleGeo';

const BLUE = '#0e6bff';
const AMBER = '#f08c00';
const NODE = new THREE.Vector3(0, 72, -24);
const LAMBDA = new THREE.Vector3(17, 70, -30);
const SATS: readonly THREE.Vector3[] = [
  new THREE.Vector3(-5.6, 9.3, 3.5),
  new THREE.Vector3(0.4, 10.0, -4),
  new THREE.Vector3(5.6, 9.0, 1.5),
];
const SEGS = 40;

/** A fat line along a quadratic curve that can be drawn on and moved every frame without garbage. */
class Beam {
  readonly line: Line2;
  private readonly arr: Float32Array;
  private readonly geo: LineGeometry;
  readonly mat: LineMaterial;
  readonly a = new THREE.Vector3();
  readonly c = new THREE.Vector3();
  readonly b = new THREE.Vector3();

  /** Line width in pixels on a 1920 px wide frame. */
  readonly width: number;

  constructor(color: string, width: number) {
    this.width = width;
    this.geo = new LineGeometry();
    this.geo.setPositions(new Float32Array((SEGS + 1) * 3));
    const start = this.geo.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute;
    this.arr = start.data.array as Float32Array;
    this.mat = new LineMaterial({
      color,
      linewidth: width,
      transparent: true,
      depthWrite: false,
      fog: false,
    });
    this.line = new Line2(this.geo, this.mat);
    this.line.frustumCulled = false;
    this.line.visible = false;
    this.line.renderOrder = 6;
  }

  at(u: number, out: THREE.Vector3): THREE.Vector3 {
    const v = 1 - u;
    return out.set(
      v * v * this.a.x + 2 * v * u * this.c.x + u * u * this.b.x,
      v * v * this.a.y + 2 * v * u * this.c.y + u * u * this.b.y,
      v * v * this.a.z + 2 * v * u * this.c.z + u * u * this.b.z,
    );
  }

  /** Line widths follow the frame size, so a phone does not get poster-thick beams. */
  static scale = 1;

  /** Rebuilds the curve from a, c, b; shows the first `progress` of it at `opacity`. */
  update(progress: number, opacity: number): void {
    const on = progress > 0.004 && opacity > 0.01;
    this.line.visible = on;
    if (!on) return;
    const p = Beam.tmp;
    let px = this.a.x;
    let py = this.a.y;
    let pz = this.a.z;
    for (let i = 0; i < SEGS; i++) {
      this.at((i + 1) / SEGS, p);
      const o = i * 6;
      this.arr[o] = px;
      this.arr[o + 1] = py;
      this.arr[o + 2] = pz;
      this.arr[o + 3] = p.x;
      this.arr[o + 4] = p.y;
      this.arr[o + 5] = p.z;
      px = p.x;
      py = p.y;
      pz = p.z;
    }
    (this.geo.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute).data.needsUpdate =
      true;
    this.geo.instanceCount = Math.max(1, Math.round(Math.min(1, progress) * SEGS));
    this.mat.opacity = opacity;
    this.mat.linewidth = this.width * Beam.scale;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }

  private static readonly tmp = new THREE.Vector3();
}

const FOLLOWERS: readonly number[] = FILM_VEHICLES.map((v, i) => (v.brake ? -1 : i)).filter(
  (i) => i >= 0,
);
const OTHER_LEADERS: readonly number[] = FILM_VEHICLES.map((v, i) =>
  v.brake && i !== TRUCK ? i : -1,
).filter((i) => i >= 0);

/** Followers nearest the truck are reached first; the fan sweeps back along the queue. */
function fanDelay(rank: number): number {
  return rank * 0.09;
}

interface LabelSpec {
  id: string;
  title: LabelId;
  sub?: LabelId;
  win: Window4;
  side: 'left' | 'right' | 'top' | 'bottom';
  tone: 'blue' | 'amber' | 'ink' | 'green';
}

const LABEL_SPECS: readonly LabelSpec[] = [
  {
    id: 'detect',
    title: 'detect',
    sub: 'detectSub',
    win: FX.labelDetect,
    side: 'right',
    tone: 'blue',
  },
  { id: 'gps', title: 'gps', win: FX.gps, side: 'right', tone: 'blue' },
  { id: 'iot', title: 'iot', sub: 'iotSub', win: FX.labelIot, side: 'left', tone: 'blue' },
  {
    id: 'latency',
    title: 'latency',
    sub: 'latencySub',
    win: FX.labelLatency,
    side: 'right',
    tone: 'blue',
  },
  {
    id: 'lambda',
    title: 'lambda',
    sub: 'lambdaSub',
    win: FX.labelLambda,
    side: 'right',
    tone: 'amber',
  },
  { id: 'same', title: 'same', win: FX.labelSame, side: 'right', tone: 'amber' },
  { id: 'other', title: 'other', win: FX.labelOther, side: 'left', tone: 'ink' },
  { id: 'gap', title: 'gap', win: [36.3, 36.8, 37.8, 38.0], side: 'top', tone: 'green' },
];

export function FilmFx({ frame, lang }: { frame: Frame; lang: Lang }) {
  const glow = glowTexture();
  const ring = ringTexture();
  const withRun = useMemo(() => runFilm('with'), []);
  const withoutRun = useMemo(() => runFilm('without'), []);

  // Followers ordered by their distance from the truck when the alert goes out.
  const rankOf = useMemo(() => {
    const order = [...FOLLOWERS].sort((p, q) => withRun.alertDistM[p]! - withRun.alertDistM[q]!);
    const out = new Map<number, number>();
    order.forEach((i, k) => out.set(i, k));
    return out;
  }, [withRun]);

  const beams = useMemo(
    () => ({
      gps: SATS.map(() => new Beam('#3c8dff', 1.6)),
      uplink: new Beam(BLUE, 4.5),
      extra: OTHER_LEADERS.map(() => new Beam(BLUE, 2.2)),
      link: new Beam(AMBER, 3),
      down: FOLLOWERS.map(() => new Beam(AMBER, 3)),
    }),
    [],
  );
  useEffect(
    () => () => {
      for (const b of [...beams.gps, beams.uplink, ...beams.extra, beams.link, ...beams.down])
        b.dispose();
    },
    [beams],
  );

  const phones = useRef<(THREE.Sprite | null)[]>([]);
  const phoneLook = useRef<PhoneLook[]>([]);
  const oppPhones = useRef<(THREE.Sprite | null)[]>([]);
  const sats = useRef<(THREE.Sprite | null)[]>([]);
  const pulses = useRef<(THREE.Sprite | null)[]>([]);
  const rings = useRef<(THREE.Sprite | null)[]>([]);
  const node = useRef<THREE.Group>(null);
  const nodeSpin = useRef<THREE.Group>(null);
  const lambda = useRef<THREE.Group>(null);
  const wave = useRef<THREE.Mesh>(null);
  const flashes = useRef<(THREE.Sprite | null)[]>([]);
  const puffs = useRef<(THREE.Sprite | null)[]>([]);
  const anchors = useRef<Record<string, THREE.Group | null>>({});
  const labelEls = useRef<Record<string, HTMLDivElement | null>>({});
  const chevrons = useMemo(() => {
    const t = chevronTexture().clone();
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(1, 420 / 20);
    t.needsUpdate = true;
    return t;
  }, []);

  const impacts = useMemo(
    () => withoutRun.impacts.filter((m) => filmTimeOfWithoutSim(m.t) < SWAP_S && m.dv > 3),
    [withoutRun],
  );

  const tmp = useMemo(() => new THREE.Vector3(), []);
  const tmpB = useMemo(() => new THREE.Vector3(), []);
  const phonePos = useMemo(() => FILM_VEHICLES.map(() => new THREE.Vector3()), []);
  const PULSES_UP = 3;

  useFrame((state) => {
    const { t, pose, simT } = frame;
    const isWith = frame.run.kind === 'with';
    Beam.scale = Math.min(1.25, Math.max(0.4, state.size.width / 1700));
    const tanHalf = Math.tan((pose.fov * Math.PI) / 360);
    const distTo = (v: THREE.Vector3): number =>
      Math.hypot(pose.px - v.x, pose.py - v.y, pose.pz - v.z);
    /** World height of something that should cover `frac` of the frame height at distance d. */
    const sized = (d: number, frac: number): number => frac * 2 * d * tanHalf;
    const phoneH = (d: number): number =>
      Math.max(0.8, sized(d, 0.066 * Math.pow(40 / Math.max(40, d), 0.36)));

    // ---- Phones above the vehicles ------------------------------------------------------------
    const pTruck = isWith ? presence(FX.truckPhone, t) : 0;
    const pFollow = isWith ? presence(FX.followerPhones, t) : 0;
    const pLambda = isWith ? presence(FX.lambdaNode, t) : 0;
    const speak = isWith ? presence(FX.speak, t) : 0;
    for (let i = 0; i < N; i++) {
      const s = phones.current[i];
      if (!s) continue;
      const spec = FILM_VEHICLES[i]!;
      const hei = sizeOf(spec.kind).hei;
      tmp.set(frame.x[i]!, hei, frame.z[i]! + (spec.kind === 'truck' ? 3.4 : 0));
      const d = distTo(tmp);
      const h = phoneH(d);
      const pos = phonePos[i]!.set(tmp.x, hei + h * 0.72 + 0.3, tmp.z);
      let op: number;
      let look: PhoneLook = 'idle';
      let pop = 1;
      if (i === TRUCK) {
        op = pTruck;
        if (t >= FX.uplink[0]) look = 'sending';
        pop = 1 + 0.25 * Math.max(0, 1 - Math.abs(t - FX.truckPhone[1]) * 2.4);
      } else if (spec.brake) {
        op = Math.min(pLambda, 1) * 0.95;
        look = 'sending';
      } else {
        op = pFollow;
        const arrive = FX.downlinks[0] + fanDelay(rankOf.get(i) ?? 0) + 1.0;
        if (t >= arrive) {
          look = 'alert';
          pop = 1 + 0.45 * Math.max(0, 1 - (t - arrive) * 2.2);
          // The spoken warning: the phone keeps pulsing while it talks.
          if (speak > 0) pop += 0.07 * speak * (0.5 + 0.5 * Math.sin(t * 9 + i));
        }
      }
      // From the road only the phones nearby are shown; the overview shows them all.
      if (pose.py < 14) op *= Math.min(1, Math.max(0, (95 - d) / 30));
      s.visible = op > 0.01;
      if (!s.visible) continue;
      if (phoneLook.current[i] !== look) {
        phoneLook.current[i] = look;
        s.material.map = phoneTexture(look);
        s.material.needsUpdate = true;
      }
      s.position.copy(pos);
      s.scale.set(h * 0.5556 * pop, h * pop, 1);
      s.material.opacity = op;
    }
    // The other carriageway's phones stay grey.
    const pOther = isWith ? presence(FX.labelOther, t) : 0;
    for (let k = 0; k < OPPOSING.length; k++) {
      const s = oppPhones.current[k];
      if (!s) continue;
      s.visible = pOther > 0.01;
      if (!s.visible) continue;
      const o = OPPOSING[k]!;
      const z = opposingZ(k, frame);
      const hei = sizeOf(o.kind).hei;
      tmp.set(OPP_LANES[o.lane], hei, z);
      const h = phoneH(distTo(tmp)) * 0.82;
      s.position.set(tmp.x, hei + h * 0.72 + 0.3, z);
      s.scale.set(h * 0.5556, h, 1);
      s.material.opacity = pOther * 0.9;
    }

    // ---- GPS satellites and the truck phone ---------------------------------------------------
    const pGps = isWith ? presence(FX.gps, t) : 0;
    const truckPhone = phonePos[TRUCK]!;
    let pi = 0;
    SATS.forEach((sat, k) => {
      const sp = sats.current[k];
      if (sp) {
        sp.visible = pGps > 0.01;
        sp.material.opacity = pGps;
        const hs = sized(distTo(sat), 0.07);
        sp.scale.set(hs * 1.5, hs, 1);
      }
      const b = beams.gps[k]!;
      b.a.copy(sat);
      b.b.copy(truckPhone);
      b.c.lerpVectors(sat, truckPhone, 0.5);
      b.update(drawOn([FX.gps[0] + k * 0.12, FX.gps[1] + k * 0.12, 0, 0], t), pGps * 0.9);
      const pu = pulses.current[pi++];
      if (pu) {
        pu.visible = pGps > 0.3;
        if (pu.visible) {
          b.at((t * 0.9 + k * 0.33) % 1, pu.position);
          pu.scale.setScalar(sized(distTo(pu.position), 0.016));
          pu.material.opacity = pGps;
        }
      }
    });
    // Motion-sensor ripples around the truck phone.
    for (let k = 0; k < 2; k++) {
      const r = rings.current[k];
      if (!r) continue;
      const on = isWith ? presence(FX.labelDetect, t) : 0;
      r.visible = on > 0.01;
      if (!r.visible) continue;
      const u = (t * 0.8 + k * 0.5) % 1;
      r.position.copy(truckPhone);
      r.scale.setScalar(phoneH(distTo(truckPhone)) * (0.9 + u * 1.5));
      r.material.opacity = on * (1 - u) * 0.9;
    }

    // ---- AWS IoT Core node, uplink, Lambda ----------------------------------------------------
    const pNode = isWith ? presence(FX.iotNode, t) : 0;
    if (node.current) {
      node.current.visible = pNode > 0.01;
      node.current.scale.setScalar(0.6 + 0.4 * pNode);
      node.current.position.set(NODE.x, NODE.y + Math.sin(t * 0.8) * 0.35, NODE.z);
    }
    if (nodeSpin.current) nodeSpin.current.rotation.set(t * 0.35, t * 0.5, 0);
    if (lambda.current) {
      lambda.current.visible = pLambda > 0.01;
      lambda.current.scale.setScalar(0.5 + 0.5 * pLambda);
      lambda.current.rotation.y = t * 0.6;
    }
    const pUp = isWith ? presence(FX.uplink, t) : 0;
    const up = beams.uplink;
    up.a.copy(truckPhone);
    up.b.copy(NODE);
    up.c.set(truckPhone.x - 2, (truckPhone.y + NODE.y) / 2 + 4, truckPhone.z + 10);
    up.update(drawOn(FX.uplink, t), pUp);
    for (let k = 0; k < PULSES_UP; k++) {
      const pu = pulses.current[pi++];
      if (!pu) continue;
      pu.visible = pUp > 0.3 && t > FX.uplink[1];
      if (!pu.visible) continue;
      up.at((t * 0.55 + k / PULSES_UP) % 1, pu.position);
      pu.scale.setScalar(sized(distTo(pu.position), 0.024));
      pu.material.opacity = pUp;
    }
    OTHER_LEADERS.forEach((i, k) => {
      const b = beams.extra[k]!;
      const from = phonePos[i]!;
      b.a.copy(from);
      b.b.copy(NODE);
      b.c.set(from.x + (from.x > 0 ? 9 : -9), (from.y + NODE.y) / 2, from.z + 6);
      b.update(drawOn([FX.lambdaNode[0], FX.lambdaNode[0] + 0.9, 0, 0], t), pLambda * 0.85);
    });
    const link = beams.link;
    link.a.copy(NODE);
    link.b.copy(LAMBDA);
    link.c.lerpVectors(NODE, LAMBDA, 0.5).setY((NODE.y + LAMBDA.y) / 2 + 1.2);
    link.update(drawOn([FX.lambdaNode[0] + 0.2, FX.lambdaNode[1] + 0.3, 0, 0], t), pLambda);

    // ---- The warning fans down to every phone behind on this carriageway -----------------------
    const pDown = isWith ? presence(FX.downlinks, t) : 0;
    FOLLOWERS.forEach((i, k) => {
      const b = beams.down[k]!;
      const to = phonePos[i]!;
      const start = FX.downlinks[0] + fanDelay(rankOf.get(i) ?? 0);
      // The blue car's beam stays for its close-up.
      const hold = i === HERO ? Math.max(pDown, presence([0, 0, 34.6, 35.2], t)) : pDown;
      b.a.copy(NODE);
      b.b.copy(to);
      b.c.set(
        (NODE.x + to.x) / 2,
        NODE.y + 6 + Math.abs(to.z - NODE.z) * 0.05,
        NODE.z + (to.z - NODE.z) * 0.62,
      );
      b.update(drawOn([start, start + 1.0, 0, 0], t), hold);
      const pu = pulses.current[pi++];
      if (pu) {
        pu.visible = hold > 0.3 && t > start + 0.2;
        if (pu.visible) {
          b.at(Math.min(1, ((t - start) * 0.7) % 1.25), pu.position);
          pu.scale.setScalar(sized(distTo(pu.position), 0.02));
          pu.material.opacity = hold;
        }
      }
      // Speaker waves while the phone talks (only near the camera, where they can be read).
      for (let q = 0; q < 2; q++) {
        const r = rings.current[2 + k * 2 + q];
        if (!r) continue;
        const d = distTo(to);
        r.visible = speak > 0.01 && d < 90;
        if (!r.visible) continue;
        const u = (t * 0.9 + q * 0.5) % 1;
        r.position.copy(to);
        r.scale.setScalar(phoneH(d) * (0.8 + u * 1.9));
        r.material.opacity = speak * (1 - u) * 0.95;
      }
    });

    // ---- The warning wave running back along the road ------------------------------------------
    if (wave.current) {
      const pw = isWith ? presence(FX.wave, t) : 0;
      wave.current.visible = pw > 0.01;
      (wave.current.material as THREE.MeshBasicMaterial).opacity = pw * 0.42;
      chevrons.offset.y = (t * 1.6) % 1;
    }

    // ---- Pile-up: sparks at the contact, dust that hangs in the fog ----------------------------
    impacts.forEach((m, k) => {
      const dt = isWith ? -1 : simT - m.t;
      const x = laneX(FILM_VEHICLES[m.hit]!.lane);
      const fl = flashes.current[k];
      if (fl) {
        fl.visible = dt >= 0 && dt < 0.22;
        if (fl.visible) {
          const u = dt / 0.22;
          fl.position.set(x, 0.75, m.s);
          fl.scale.setScalar(1.2 + u * 3.2 * Math.min(1, m.dv / 9));
          fl.material.opacity = (1 - u) * 0.95;
        }
      }
      for (let q = 0; q < 2; q++) {
        const pf = puffs.current[k * 2 + q];
        if (!pf) continue;
        pf.visible = dt >= 0 && dt < 3.4;
        if (!pf.visible) continue;
        const u = dt / 3.4;
        const side = q === 0 ? -1 : 1;
        pf.position.set(
          x + side * (0.5 + u * 1.3) + (hash01(k * 5 + q) - 0.5),
          0.7 + u * 2.2,
          m.s - 0.5 - u * 1.4,
        );
        pf.scale.setScalar(1.6 + u * 5.5);
        pf.material.opacity = Math.min(1, dt * 6) * (1 - u) * 0.5 * Math.min(1, m.dv / 8);
      }
    });

    // ---- Labels ---------------------------------------------------------------------------------
    const A = anchors.current;
    A.detect?.position.copy(truckPhone);
    A.gps?.position.copy(SATS[2]!);
    A.iot?.position.set(NODE.x - 7.5, NODE.y, NODE.z);
    up.at(0.76, tmpB);
    A.latency?.position.copy(tmpB);
    A.lambda?.position.set(LAMBDA.x + 4, LAMBDA.y, LAMBDA.z);
    A.same?.position.set(10, 1.5, -215);
    A.other?.position.set(-23, 1.5, -120);
    A.gap?.position.set(0, 3.2, -9.5);
    for (const spec of LABEL_SPECS) {
      const el = labelEls.current[spec.id];
      if (!el) continue;
      const p = isWith ? presence(spec.win, t) : 0;
      el.style.opacity = p.toFixed(3);
      el.style.visibility = p > 0.01 ? 'visible' : 'hidden';
    }
  });

  const pulseCount = SATS.length + PULSES_UP + FOLLOWERS.length;
  const ringCount = 2 + FOLLOWERS.length * 2;
  const pulseColor = (k: number): string =>
    k < SATS.length ? '#3c8dff' : k < SATS.length + PULSES_UP ? BLUE : AMBER;

  return (
    <group>
      {FILM_VEHICLES.map((v, i) => (
        <sprite
          key={v.id}
          ref={(s) => void (phones.current[i] = s)}
          visible={false}
          renderOrder={8}
        >
          <spriteMaterial
            map={phoneTexture('idle')}
            transparent
            depthWrite={false}
            depthTest={false}
            fog={false}
          />
        </sprite>
      ))}
      {OPPOSING.map((_, k) => (
        <sprite
          key={k}
          ref={(s) => void (oppPhones.current[k] = s)}
          visible={false}
          renderOrder={8}
        >
          <spriteMaterial
            map={phoneTexture('off')}
            transparent
            depthWrite={false}
            depthTest={false}
            fog={false}
          />
        </sprite>
      ))}
      {SATS.map((p, k) => (
        <sprite
          key={k}
          ref={(s) => void (sats.current[k] = s)}
          position={p}
          visible={false}
          renderOrder={8}
        >
          <spriteMaterial map={satelliteTexture()} transparent depthWrite={false} fog={false} />
        </sprite>
      ))}
      {Array.from({ length: pulseCount }, (_, k) => (
        <sprite key={k} ref={(s) => void (pulses.current[k] = s)} visible={false} renderOrder={9}>
          <spriteMaterial
            map={glow}
            color={pulseColor(k)}
            transparent
            depthWrite={false}
            depthTest={false}
            fog={false}
          />
        </sprite>
      ))}
      {Array.from({ length: ringCount }, (_, k) => (
        <sprite key={k} ref={(s) => void (rings.current[k] = s)} visible={false} renderOrder={7}>
          <spriteMaterial
            map={ring}
            color={k < 2 ? BLUE : AMBER}
            transparent
            depthWrite={false}
            depthTest={false}
            fog={false}
          />
        </sprite>
      ))}

      {[...beams.gps, beams.uplink, ...beams.extra, beams.link, ...beams.down].map((b, k) => (
        <primitive key={k} object={b.line} />
      ))}

      {/* AWS IoT Core: a glass core in a wire shell with two orbiting rings. */}
      <group ref={node} visible={false}>
        <sprite scale={[30, 30, 1]} renderOrder={5}>
          <spriteMaterial
            map={glow}
            color="#cfe2ff"
            transparent
            opacity={0.85}
            depthWrite={false}
            fog={false}
          />
        </sprite>
        <mesh>
          <icosahedronGeometry args={[4.2, 1]} />
          <meshPhysicalMaterial
            color={BLUE}
            emissive={BLUE}
            emissiveIntensity={0.55}
            roughness={0.18}
            metalness={0.1}
            clearcoat={1}
            flatShading
            fog={false}
          />
        </mesh>
        <group ref={nodeSpin}>
          <mesh>
            <icosahedronGeometry args={[6, 1]} />
            <meshBasicMaterial color="#ffffff" wireframe transparent opacity={0.75} fog={false} />
          </mesh>
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[8.4, 0.16, 8, 72]} />
            <meshBasicMaterial color={BLUE} fog={false} />
          </mesh>
          <mesh rotation={[0.5, 0.8, 0]}>
            <torusGeometry args={[9.8, 0.11, 8, 72]} />
            <meshBasicMaterial color="#7fb2ff" fog={false} />
          </mesh>
        </group>
      </group>
      {/* AWS Lambda: the side node that fuses reports into a confirmed hazard. */}
      <group ref={lambda} position={LAMBDA} visible={false}>
        <sprite scale={[17, 17, 1]} renderOrder={5}>
          <spriteMaterial
            map={glow}
            color="#ffe3bd"
            transparent
            opacity={0.85}
            depthWrite={false}
            fog={false}
          />
        </sprite>
        <mesh>
          <octahedronGeometry args={[3.1, 0]} />
          <meshPhysicalMaterial
            color={AMBER}
            emissive={AMBER}
            emissiveIntensity={0.5}
            roughness={0.2}
            clearcoat={1}
            flatShading
            fog={false}
          />
        </mesh>
        <mesh rotation={[Math.PI / 2, 0, 0]}>
          <torusGeometry args={[5, 0.13, 8, 48]} />
          <meshBasicMaterial color={AMBER} fog={false} />
        </mesh>
      </group>

      {/* Warning wave: chevrons running back along the main carriageway. */}
      <mesh
        ref={wave}
        rotation={[-Math.PI / 2, 0, Math.PI]}
        position={[0, 0.03, -218]}
        visible={false}
        renderOrder={2}
      >
        <planeGeometry args={[11.1, 420]} />
        <meshBasicMaterial
          map={chevrons}
          color={AMBER}
          transparent
          opacity={0}
          depthWrite={false}
        />
      </mesh>

      {impacts.map((_, k) => (
        <group key={k}>
          <sprite ref={(s) => void (flashes.current[k] = s)} visible={false} renderOrder={7}>
            <spriteMaterial
              map={glow}
              color={new THREE.Color('#ffd9a0').multiplyScalar(3)}
              transparent
              depthWrite={false}
              fog={false}
            />
          </sprite>
          {[0, 1].map((q) => (
            <sprite
              key={q}
              ref={(s) => void (puffs.current[k * 2 + q] = s)}
              visible={false}
              renderOrder={6}
            >
              <spriteMaterial map={glow} color="#8d949b" transparent depthWrite={false} />
            </sprite>
          ))}
        </group>
      ))}

      {LABEL_SPECS.map((spec) => (
        <group key={spec.id} ref={(g) => void (anchors.current[spec.id] = g)}>
          <Html zIndexRange={[30, 10]} style={{ pointerEvents: 'none' }}>
            <div
              ref={(el) => void (labelEls.current[spec.id] = el)}
              className={`film-label film-label-${spec.side} film-tone-${spec.tone}`}
              data-testid={`film-label-${spec.id}`}
              style={{ opacity: 0, visibility: 'hidden' }}
            >
              <span className="film-label-dot" aria-hidden />
              <span className="film-label-text">
                <b lang={lang}>{LABELS[spec.title][lang]}</b>
                {spec.sub && <small lang={lang}>{LABELS[spec.sub][lang]}</small>}
              </span>
            </div>
          </Html>
        </group>
      ))}
    </group>
  );
}
