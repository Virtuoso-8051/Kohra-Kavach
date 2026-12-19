/**
 * The board: a tilted plane with raised tiles, pipes in the gutters and particles that flow along
 * every pipe. Tiles and labels are DOM (crisp text, real buttons); particles are one canvas. All
 * motion is drawn from the shared clock, so a frame is a pure function of time.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { cn } from '../../lib/cn';
import {
  B,
  GRID,
  R,
  X,
  Y,
  buildTrack,
  cellRect,
  longestRun,
  portPoint,
  roundedPath,
  routePoints,
  trackAt,
  type Pt,
  type Track,
} from './geometry';
import {
  EDGES,
  LAYER_COLOR,
  NODES,
  NODE_BY_ID,
  TOTALS,
  ZONES,
  type ArchEdge,
  type LayerId,
} from './graph';
import { ArchIcon } from './icons';
import { cameraAt, edgeLevel, focusLevel, nodeLevel } from './playback';
import type { ArchClock } from './usePlayer';

const W = GRID.width;
const H = GRID.height;
/** Tilt of the board and the camera distance (CSS perspective). */
const TILT_DEG = 27;
const PERSPECTIVE = 2600;
const SIN = Math.sin((TILT_DEG * Math.PI) / 180);
const COS = Math.cos((TILT_DEG * Math.PI) / 180);
/** Pushed back so the near edge of the board keeps its true width. */
const BACK = (H / 2) * SIN;

/** Where a point of the board lands on screen (in board pixels, before the page scale). */
export function project(x: number, y: number): [number, number] {
  const dy = y - H / 2;
  const z = dy * SIN - BACK;
  const k = PERSPECTIVE / (PERSPECTIVE - z);
  return [W / 2 + (x - W / 2) * k, H / 2 + dy * COS * k];
}

const TOP = project(0, -30)[1] - 26;
const BOTTOM = project(0, H + 34)[1] + 46;
export const STAGE_ASPECT = (BOTTOM - TOP) / W;

interface EdgeGeo {
  edge: ArchEdge;
  pts: Pt[];
  d: string;
  track: Track;
  count: number;
  speed: number;
  label?: { x: number; y: number; vertical: boolean };
}

const LABEL_AT: Record<string, number> = {
  'iot-control': 0.3,
  'fleet-iot': 0.3,
  'steps-ops': 0.52,
  'ack-sfn': 0.66,
};

export const EDGE_GEO: readonly EdgeGeo[] = EDGES.map((edge) => {
  const a = portPoint(cellRect(NODE_BY_ID.get(edge.from.node)!.cell), edge.from);
  const b = portPoint(cellRect(NODE_BY_ID.get(edge.to.node)!.cell), edge.to);
  const pts = routePoints(a, edge.via ?? [], b);
  const track = buildTrack(pts);
  let label: EdgeGeo['label'];
  if (edge.label) {
    const run = longestRun(pts, edge.labelOnRow === true);
    const at = LABEL_AT[edge.id];
    if (at !== undefined) {
      // Slide the label along the longest run (two pipes share a gutter).
      const i = pts.findIndex(
        (p, k) =>
          k > 0 && (pts[k - 1]![0] + p[0]) / 2 === run.x && (pts[k - 1]![1] + p[1]) / 2 === run.y,
      );
      const p0 = pts[i - 1]!;
      const p1 = pts[i]!;
      label = {
        x: p0[0] + (p1[0] - p0[0]) * at,
        y: p0[1] + (p1[1] - p0[1]) * at,
        vertical: run.vertical,
      };
    } else {
      label = { x: run.x, y: run.y, vertical: run.vertical };
    }
  }
  return {
    edge,
    pts,
    d: roundedPath(pts),
    track,
    count: Math.max(1, Math.min(7, Math.round(track.length / (edge.hero ? 95 : 165)))),
    speed: edge.hero ? 210 : edge.layer === 'realtime' ? 150 : 92,
    ...(label ? { label } : {}),
  };
});

/** A soft glowing dot, drawn once per colour. */
function makeSprite(color: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const glow = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  glow.addColorStop(0, `${color}ff`);
  glow.addColorStop(0.28, `${color}cc`);
  glow.addColorStop(0.55, `${color}44`);
  glow.addColorStop(1, `${color}00`);
  g.fillStyle = glow;
  g.fillRect(0, 0, 64, 64);
  const core = g.createRadialGradient(32, 32, 0, 32, 32, 11);
  core.addColorStop(0, '#ffffffff');
  core.addColorStop(0.6, '#ffffffcc');
  core.addColorStop(1, '#ffffff00');
  g.fillStyle = core;
  g.fillRect(0, 0, 64, 64);
  return c;
}

export interface StageProps {
  clock: ArchClock;
  activeLayers: ReadonlySet<LayerId>;
  /** Tiles lifted because a service chip or a step is pointed at. */
  highlight: ReadonlySet<string>;
  selectedId: string | null;
  onHover: (id: string | null) => void;
  onSelect: (id: string) => void;
  /** Recording mode: fixed 1920-wide frame, camera follows the steps, no hover. */
  cinema?: boolean;
  /** Panel shown on the free corner of the board (or under it when the board is small). */
  hud?: ReactNode;
  testIds?: Record<string, string>;
  /** Called once the board is mounted and drawn. */
  onReady?: () => void;
}

/** Free corner of the board where the panel floats (columns 1-2, rows 3-5). */
const HUD_BOX = (() => {
  const [x0, y0] = project(X(1) - 6, Y(3) - 8);
  const [x1] = project(R(2) - 2, Y(3) - 8);
  const [, y1] = project(X(1), B(5) + 4);
  return { left: x0, top: y0, width: x1 - x0, height: y1 - y0 };
})();

export default function Stage3D({
  clock,
  activeLayers,
  highlight,
  selectedId,
  onHover,
  onSelect,
  cinema = false,
  hud,
  testIds,
  onReady,
}: StageProps) {
  const host = useRef<HTMLDivElement>(null);
  const cam = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const nodeEls = useRef(new Map<string, HTMLElement>());
  const edgeEls = useRef(
    new Map<
      string,
      { group: SVGGElement; glow: SVGPathElement; hot: SVGPathElement; label: HTMLElement | null }
    >(),
  );
  const [scale, setScale] = useState(cinema ? 1920 / W : 0.7);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => setScale(Math.max(0.2, el.clientWidth / W));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layersRef = useRef(activeLayers);
  layersRef.current = activeLayers;

  // ---------------------------------------------------------------- drawing
  const draw = useMemo(() => {
    const sprites = new Map<LayerId, HTMLCanvasElement>();
    const lastNode = new Map<string, number>();
    const lastEdge = new Map<string, number>();
    const p: [number, number] = [0, 0];
    let lastCam = '';
    return () => {
      const t = clock.play;
      const focus = t === null ? 0 : focusLevel(t);

      for (const n of NODES) {
        const el = nodeEls.current.get(n.id);
        if (!el) continue;
        const a = t === null ? 0 : nodeLevel(n.id, t);
        const key = Math.round(a * 250) + Math.round(focus * 250) * 1000;
        if (lastNode.get(n.id) === key) continue;
        lastNode.set(n.id, key);
        el.style.setProperty('--a', a.toFixed(3));
        el.style.opacity = (1 - 0.56 * focus * (1 - a)).toFixed(3);
      }

      if (cinema && cam.current) {
        const c = t === null ? { x: W / 2, y: H / 2, zoom: 1 } : cameraAt(t);
        const tr = `translate(${(W / 2 - c.x * c.zoom).toFixed(2)}px, ${(H / 2 - c.y * c.zoom).toFixed(2)}px) scale(${c.zoom.toFixed(4)})`;
        if (tr !== lastCam) {
          lastCam = tr;
          cam.current.style.transform = tr;
        }
      }

      const cv = canvas.current;
      const g = cv?.getContext('2d');
      if (!cv || !g) return;
      const pr = cv.width / W;
      g.setTransform(pr, 0, 0, pr, 0, 0);
      g.clearRect(0, 0, W, H);
      for (const geo of EDGE_GEO) {
        const { edge, track } = geo;
        const lvl = t === null ? 0 : edgeLevel(edge.id, t);
        const base = 1 - 0.74 * focus * (1 - lvl);
        const els = edgeEls.current.get(edge.id);
        const key = Math.round(lvl * 250) + Math.round(base * 250) * 1000;
        if (els && lastEdge.get(edge.id) !== key) {
          lastEdge.set(edge.id, key);
          els.group.style.opacity = base.toFixed(3);
          els.glow.style.opacity = (lvl * 0.3).toFixed(3);
          els.hot.style.opacity = lvl.toFixed(3);
          if (els.label) els.label.style.opacity = Math.max(0.12, base).toFixed(3);
        }
        if (!layersRef.current.has(edge.layer)) continue;
        let sprite = sprites.get(edge.layer);
        if (!sprite) {
          sprite = makeSprite(LAYER_COLOR[edge.layer]);
          sprites.set(edge.layer, sprite);
        }
        const len = track.length;
        const total = lvl > 0.02 ? geo.count * 2 : geo.count;
        const spacing = len / geo.count;
        for (let i = 0; i < total; i++) {
          const extra = i >= geo.count;
          const alpha = base * (extra ? lvl : 1);
          let s =
            (clock.ambient * geo.speed + (i % geo.count) * spacing + (extra ? spacing / 2 : 0)) %
            len;
          const back = edge.both === true && i % 2 === 1;
          if (back) s = len - s;
          const dir = back ? 1 : -1;
          const size = (edge.hero ? 14 : 10.5) + lvl * 6;
          for (let k = 4; k >= 0; k--) {
            const sk = s + dir * k * 7.5;
            if (sk < 0 || sk > len) continue;
            trackAt(track, sk, p);
            const r = size * (1 - k * 0.15);
            g.globalAlpha = alpha * (k === 0 ? 1 : 0.5 - k * 0.09);
            g.drawImage(sprite, p[0] - r, p[1] - r, r * 2, r * 2);
          }
        }
      }
      g.globalAlpha = 1;
    };
  }, [clock, cinema]);

  useEffect(() => {
    clock.listeners.add(draw);
    draw();
    return () => {
      clock.listeners.delete(draw);
    };
  }, [clock, draw]);

  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  useEffect(() => {
    readyRef.current?.();
  }, []);

  // Layer toggles change which pipes carry particles: redraw even when the clock is not running.
  useEffect(() => {
    draw();
  }, [activeLayers, draw, scale]);

  const pixelRatio = cinema
    ? 1.5
    : typeof window !== 'undefined' && window.devicePixelRatio > 1.2
      ? 1.5
      : 1;
  const hudFloats = !cinema && scale >= 0.8;

  return (
    <>
      <div
        ref={host}
        className="arch-stage"
        style={{ height: (BOTTOM - TOP) * scale }}
        data-testid="arch-stage"
      >
        <div
          className="arch-scale"
          style={{ width: W, height: H, top: -TOP * scale, transform: `scale(${scale})` }}
        >
          <div
            className="arch-tilt"
            style={
              { '--arch-tilt': `${TILT_DEG}deg`, '--arch-back': `${-BACK}px` } as CSSProperties
            }
          >
            <div ref={cam} className="arch-cam">
              <div className="arch-floor" />
              {ZONES.map((z) => {
                const [c0, r0, c1, r1] = z.cells;
                return (
                  <div
                    key={z.id}
                    className="arch-zone"
                    style={
                      {
                        left: X(c0) - 16,
                        top: Y(r0) - 30,
                        width: R(c1) - X(c0) + 32,
                        height: B(r1) - Y(r0) + 46,
                        '--c': LAYER_COLOR[z.layer],
                      } as CSSProperties
                    }
                  >
                    <span>{z.label}</span>
                  </div>
                );
              })}
              <div
                className="arch-strip"
                style={{
                  left: X(0) - 16,
                  top: GRID.stripTop - 14,
                  width: R(7) - X(0) + 32,
                  height: GRID.stripH + 32,
                }}
              />
              <p
                className="arch-strip__text"
                style={{ left: X(0) + 4, top: GRID.stripTop + 6, width: 400 }}
              >
                <b>Platform</b>
                Under every tile above: defined in code, least privilege, traced, on a budget.
              </p>
              <p
                className="arch-strip__text"
                style={{ left: X(6) - 6, top: GRID.stripTop + 6, width: 430 }}
              >
                <b>Deployed, in ap-south-1</b>
                <span className="tabular">
                  {TOTALS.stacks} stacks · {TOTALS.functions} functions · {TOTALS.tables} tables ·{' '}
                  {TOTALS.workflows} workflows · {TOTALS.iotRules} IoT rules · {TOTALS.routes}{' '}
                  routes
                </span>
              </p>

              <svg
                className="arch-pipes"
                width={W}
                height={H}
                viewBox={`0 0 ${W} ${H}`}
                aria-hidden
              >
                <defs>
                  {(Object.keys(LAYER_COLOR) as LayerId[]).map((id) => (
                    <marker
                      key={id}
                      id={`arch-arrow-${id}`}
                      viewBox="0 0 10 10"
                      refX="7.5"
                      refY="5"
                      markerWidth="11"
                      markerHeight="11"
                      markerUnits="userSpaceOnUse"
                      orient="auto-start-reverse"
                    >
                      <path
                        d="M1.5 1.5 L8 5 L1.5 8.5"
                        fill="none"
                        stroke={LAYER_COLOR[id]}
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </marker>
                  ))}
                </defs>
                {EDGE_GEO.map(({ edge, d }) => {
                  const color = LAYER_COLOR[edge.layer];
                  return (
                    <g
                      key={edge.id}
                      className={cn(
                        'arch-edge',
                        edge.hero && 'arch-edge--hero',
                        !activeLayers.has(edge.layer) && 'is-off',
                      )}
                      data-edge={edge.id}
                      ref={(el) => {
                        if (!el) return;
                        edgeEls.current.set(edge.id, {
                          group: el,
                          glow: el.querySelector('.arch-pipe-glow') as SVGPathElement,
                          hot: el.querySelector('.arch-pipe-hot') as SVGPathElement,
                          label: edgeEls.current.get(edge.id)?.label ?? null,
                        });
                      }}
                    >
                      <path className="arch-pipe-shadow" d={d} transform="translate(0 4)" />
                      <path className="arch-pipe-glow" d={d} stroke={color} />
                      <path
                        className="arch-pipe-tube"
                        d={d}
                        stroke={`color-mix(in srgb, ${color} 20%, white)`}
                      />
                      <path
                        className="arch-pipe-core"
                        d={d}
                        stroke={color}
                        markerEnd={`url(#arch-arrow-${edge.layer})`}
                        {...(edge.both ? { markerStart: `url(#arch-arrow-${edge.layer})` } : {})}
                      />
                      <path className="arch-pipe-hot" d={d} stroke={color} />
                    </g>
                  );
                })}
              </svg>

              <canvas
                ref={canvas}
                className="arch-particles"
                width={W * pixelRatio}
                height={H * pixelRatio}
                style={{ width: W, height: H }}
                aria-hidden
              />

              {EDGE_GEO.map(({ edge, label }) =>
                label ? (
                  <span
                    key={edge.id}
                    className={cn(
                      'arch-label',
                      label.vertical && 'arch-label--v',
                      !activeLayers.has(edge.layer) && 'is-off',
                    )}
                    style={
                      {
                        left: label.x,
                        top: label.y,
                        '--c': LAYER_COLOR[edge.layer],
                      } as CSSProperties
                    }
                    aria-hidden
                    ref={(el) => {
                      const cur = edgeEls.current.get(edge.id);
                      if (cur) cur.label = el;
                    }}
                  >
                    {edge.label}
                  </span>
                ) : null,
              )}

              {NODES.map((n) => {
                const r = cellRect(n.cell);
                const off = !n.layers.some((l) => activeLayers.has(l));
                return (
                  <button
                    key={n.id}
                    type="button"
                    ref={(el) => {
                      if (el) nodeEls.current.set(n.id, el);
                    }}
                    className={cn(
                      'arch-node',
                      `arch-node--${n.kind}`,
                      (n.cell.span ?? 1) > 1 && 'arch-node--hub',
                      n.cell.row >= GRID.rows && 'arch-node--strip',
                      off && 'is-off',
                      highlight.has(n.id) && 'is-hl',
                      selectedId === n.id && 'is-selected',
                    )}
                    style={
                      {
                        left: r.x,
                        top: r.y,
                        width: r.w,
                        height: r.h,
                        '--c': LAYER_COLOR[n.layer],
                      } as CSSProperties
                    }
                    data-testid={testIds?.[n.id] ?? `node-${n.id}`}
                    data-node={n.id}
                    aria-label={`${n.kicker}, ${n.name}: ${n.job}`}
                    aria-pressed={selectedId === n.id}
                    tabIndex={cinema ? -1 : 0}
                    onMouseEnter={() => onHover(n.id)}
                    onMouseLeave={() => onHover(null)}
                    onFocus={() => onHover(n.id)}
                    onBlur={() => onHover(null)}
                    onClick={() => onSelect(n.id)}
                  >
                    <span className="arch-node__shadow" />
                    <span className="arch-node__face">
                      <span className="arch-node__icon">
                        <ArchIcon id={n.icon} />
                      </span>
                      <span>
                        <span className="arch-node__kicker">{n.kicker}</span>
                        <span className="arch-node__name">{n.name}</span>
                        <span className="arch-node__job">{n.job}</span>
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          {hudFloats && hud ? (
            <div
              className="arch-hud"
              style={{
                left: HUD_BOX.left,
                top: HUD_BOX.top,
                width: HUD_BOX.width,
                minHeight: HUD_BOX.height * 0.55,
                maxHeight: HUD_BOX.height + 60,
              }}
            >
              {hud}
            </div>
          ) : null}
        </div>
      </div>
      {!hudFloats && !cinema && hud ? <div className="arch-hud arch-hud--flow">{hud}</div> : null}
    </>
  );
}
