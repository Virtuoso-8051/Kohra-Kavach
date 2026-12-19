/**
 * The walk-through as a pure function of time: which step is on, how lit each tile and pipe is,
 * and where the recording camera looks. The page and the rendered clip share it, so a frame is
 * the same whether it is played live or captured one frame at a time.
 */
import { GRID, cellRect } from './geometry';
import { NODE_BY_ID, STEPS, type FlowStep } from './graph';

/** Overview before the first step and after the last one (seconds). */
export const INTRO_S = 0.9;
export const OUTRO_S = 1.9;
/** The narration of a step starts this long after the step does. */
export const VOICE_LEAD_S = 0.1;
/** Cross-fade between steps. */
export const FADE_S = 0.42;
/** Camera travel at the start of a step. */
export const MOVE_S = 1.05;

export interface Timeline {
  starts: number[];
  ends: number[];
  /** Whole walk-through, intro and outro included. */
  total: number;
}

export function buildTimeline(steps: readonly FlowStep[] = STEPS): Timeline {
  const starts: number[] = [];
  const ends: number[] = [];
  let t = INTRO_S;
  for (const s of steps) {
    starts.push(t);
    t += s.dwellS;
    ends.push(t);
  }
  return { starts, ends, total: t + OUTRO_S };
}

export const TIMELINE = buildTimeline();

/** -1 during the intro, STEPS.length during the outro. */
export function stepIndexAt(t: number, tl: Timeline = TIMELINE): number {
  if (t < tl.starts[0]!) return -1;
  for (let i = 0; i < tl.ends.length; i++) if (t < tl.ends[i]!) return i;
  return tl.ends.length;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const smooth = (x: number) => {
  const c = clamp01(x);
  return c * c * (3 - 2 * c);
};
const easeInOut = (x: number) => {
  const c = clamp01(x);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
};

/** How lit step `i` is at time t (0..1): fades in at its start and out at its end. */
export function stepLevel(i: number, t: number, tl: Timeline = TIMELINE): number {
  const a = smooth((t - tl.starts[i]!) / FADE_S + 0.5);
  const b = 1 - smooth((t - tl.ends[i]!) / FADE_S + 0.5);
  return Math.min(a, b);
}

/** 0 while the overview is shown, 1 while a step is: everything outside the step is dimmed by this. */
export function focusLevel(t: number, tl: Timeline = TIMELINE): number {
  const a = smooth((t - tl.starts[0]!) / FADE_S + 0.5);
  const b = 1 - smooth((t - tl.ends[tl.ends.length - 1]!) / FADE_S + 0.5);
  return Math.min(a, b);
}

const NODE_STEPS = new Map<string, number[]>();
const EDGE_STEPS = new Map<string, number[]>();
STEPS.forEach((s, i) => {
  for (const n of s.nodes) NODE_STEPS.set(n, [...(NODE_STEPS.get(n) ?? []), i]);
  for (const e of s.edges) EDGE_STEPS.set(e, [...(EDGE_STEPS.get(e) ?? []), i]);
});

function level(steps: number[] | undefined, t: number): number {
  if (!steps) return 0;
  let best = 0;
  for (const i of steps) best = Math.max(best, stepLevel(i, t));
  return best;
}
export const nodeLevel = (id: string, t: number) => level(NODE_STEPS.get(id), t);
export const edgeLevel = (id: string, t: number) => level(EDGE_STEPS.get(id), t);

export interface Camera {
  /** Point of the plane to look at. */
  x: number;
  y: number;
  zoom: number;
}

export const OVERVIEW: Camera = { x: GRID.width / 2, y: GRID.height / 2, zoom: 1 };

/** Camera that frames the tiles of a step. */
export function stepCamera(step: FlowStep, maxZoom = 1.5): Camera {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const id of step.nodes) {
    const n = NODE_BY_ID.get(id);
    if (!n) continue;
    const r = cellRect(n.cell);
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  const w = x1 - x0 + 260;
  const h = y1 - y0 + 240;
  const zoom = Math.max(1, Math.min(maxZoom, GRID.width / w, GRID.height / h));
  // Keep the plane inside the frame: do not look past its edges.
  const halfW = GRID.width / (2 * zoom);
  const halfH = GRID.height / (2 * zoom);
  const cx = Math.min(GRID.width - halfW, Math.max(halfW, (x0 + x1) / 2));
  const cy = Math.min(GRID.height - halfH + 60, Math.max(halfH - 40, (y0 + y1) / 2));
  return { x: cx, y: cy, zoom };
}

const STEP_CAMS = STEPS.map((s) => stepCamera(s));

/** Camera at time t: overview, then a smooth move to each step's tiles, then back out. */
export function cameraAt(t: number, tl: Timeline = TIMELINE): Camera {
  let from = OVERVIEW;
  let to = OVERVIEW;
  let start = -Infinity;
  for (let i = 0; i < STEP_CAMS.length; i++) {
    if (t >= tl.starts[i]! - MOVE_S * 0.35) {
      from = i === 0 ? OVERVIEW : STEP_CAMS[i - 1]!;
      to = STEP_CAMS[i]!;
      start = tl.starts[i]! - MOVE_S * 0.35;
    }
  }
  const outroStart = tl.ends[tl.ends.length - 1]! - MOVE_S * 0.55;
  if (t >= outroStart) {
    from = STEP_CAMS[STEP_CAMS.length - 1]!;
    to = OVERVIEW;
    start = outroStart;
  }
  const k = easeInOut((t - start) / MOVE_S);
  return {
    x: from.x + (to.x - from.x) * k,
    y: from.y + (to.y - from.y) * k,
    zoom: from.zoom + (to.zoom - from.zoom) * k,
  };
}
