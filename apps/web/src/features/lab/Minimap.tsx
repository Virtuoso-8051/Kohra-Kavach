/**
 * Top-down strip map of one side: every vehicle on the stretch behind the stopped truck, coloured
 * by what it is doing, with a flash at each collision. It reads the same recording and the same
 * playback clock as the 3D view above it, so the two are always in step. Canvas 2D, redrawn only
 * when the clock ticks or the size changes.
 */
import { VEHICLE_FLAG } from '@kk/core/sim';
import { useEffect, useRef } from 'react';
import { frameAt, type Playback } from './playback';
import { FRAME_DT_S, type SideRecording } from './protocol';

export type VehicleState = 'crashed' | 'hazard' | 'stopped' | 'warned' | 'braking' | 'moving';

/** Colours of the strip map (also used by the legend). */
export const STATE_COLOR: Record<VehicleState, string> = {
  moving: '#e8edf4',
  braking: '#ff8a3d',
  warned: '#3d9bff',
  stopped: '#35d07f',
  hazard: '#ffd21f',
  crashed: '#ff3b47',
};

export const STATE_LABEL: Record<VehicleState, string> = {
  moving: 'Moving',
  braking: 'Braking',
  warned: 'Warned by Kavach',
  stopped: 'Stopped safely',
  hazard: 'Stopped truck',
  crashed: 'Crashed',
};

/** Deceleration above which a vehicle is drawn as braking, m/s². */
export const BRAKING_DECEL_MPS2 = 1;
const STOPPED_SPEED_MPS = 0.5;

/** What one vehicle is doing, most important first. */
export function vehicleState(flags: number, speedMps: number, decelMps2: number): VehicleState {
  if (flags & VEHICLE_FLAG.CRASHED) return 'crashed';
  if (flags & VEHICLE_FLAG.STALLED) return 'hazard';
  if (speedMps < STOPPED_SPEED_MPS) return 'stopped';
  if (flags & (VEHICLE_FLAG.ALERTED | VEHICLE_FLAG.COMPLYING)) return 'warned';
  if (decelMps2 > BRAKING_DECEL_MPS2) return 'braking';
  return 'moving';
}

/** The stretch of road the strip shows, for a strip of the given width in CSS pixels. */
export function mapWindow(triggerM: number, widthPx: number): { lo: number; hi: number } {
  const ahead = 60;
  const back = Math.min(360, Math.max(230, widthPx / 1.65 - ahead));
  return { lo: triggerM - back, hi: triggerM + ahead };
}

const FLASH_S = 3.2;
const WAVE_SPEED_MPS = 90;
const WAVE_MAX_M = 700;
const FONT = '600 10.5px "Archivo Variable", system-ui, sans-serif';

interface DrawInput {
  readonly rec: SideRecording;
  readonly timeS: number;
  readonly visibilityM: number;
  readonly showWave: boolean;
}

function draw(ctx: CanvasRenderingContext2D, w: number, h: number, input: DrawInput): void {
  const { rec, timeS, visibilityM, showWave } = input;
  const n = rec.vehicleCount;
  const { lo, hi } = mapWindow(rec.triggerM, w);
  const sx = w / (hi - lo);
  const X = (xm: number): number => (xm - lo) * sx;
  const top = 22;
  const laneH = Math.max(8, Math.min(14, (h - top - 20) / rec.lanes));
  const roadH = laneH * rec.lanes;
  // Lane 0 is the leftmost lane in the direction of travel: the top of the strip.
  const laneY = (lane: number): number => top + lane * laneH;

  ctx.clearRect(0, 0, w, h);
  ctx.font = FONT;
  ctx.textBaseline = 'middle';

  // Road.
  ctx.fillStyle = '#2c343f';
  ctx.beginPath();
  ctx.roundRect(0, top, w, roadH, 6);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.3)';
  ctx.lineWidth = 1;
  ctx.setLineDash([6, 7]);
  for (let l = 1; l < rec.lanes; l++) {
    ctx.beginPath();
    ctx.moveTo(0, laneY(l) + 0.5);
    ctx.lineTo(w, laneY(l) + 0.5);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  const { f0, f1, a } = frameAt(rec.frameCount, FRAME_DT_S, timeS);
  const prevF = Math.max(0, f0 - 1);
  const dtPrev = (f1 - prevF) * FRAME_DT_S;

  // Kavach alert wave: the zone already told about the hazard.
  if (showWave) {
    const tail = rec.hazardTailM[f0]!;
    const first = rec.hazardFirstReportS[f0]!;
    if (!Number.isNaN(tail) && !Number.isNaN(first) && timeS >= first) {
      const dist = Math.min(WAVE_MAX_M, (timeS - first) * WAVE_SPEED_MPS);
      const x0 = Math.max(0, X(tail - dist));
      const x1 = Math.min(w, X(tail));
      if (x1 > x0) {
        const g = ctx.createLinearGradient(x0, 0, x1, 0);
        g.addColorStop(0, 'rgba(61,155,255,0.5)');
        g.addColorStop(0.12, 'rgba(61,155,255,0.24)');
        g.addColorStop(1, 'rgba(61,155,255,0.16)');
        ctx.fillStyle = g;
        ctx.fillRect(x0, top, x1 - x0, roadH);
      }
    }
  }

  // Vehicles.
  let hazardX = NaN;
  let hazardLane = 0;
  for (let i = 0; i < n; i++) {
    const o0 = f0 * n + i;
    const o1 = f1 * n + i;
    const flags = a < 0.5 ? rec.flags[o0]! : rec.flags[o1]!;
    if (flags & VEHICLE_FLAG.EXITED) continue;
    const xf = rec.x[o0]! * (1 - a) + rec.x[o1]! * a;
    const info = rec.vehicles[i]!;
    if (xf < lo || xf - info.lengthM > hi) continue;
    const speed = rec.speed[o0]! * (1 - a) + rec.speed[o1]! * a;
    const decel = dtPrev > 0 ? (rec.speed[prevF * n + i]! - rec.speed[o1]!) / dtPrev : 0;
    const state = vehicleState(flags, speed, decel);
    const len = Math.max(6, info.lengthM * sx);
    const x1 = X(xf);
    const y = laneY(info.lane) + 2;
    const hh = laneH - 4;
    if (state === 'hazard' && i === rec.triggerId) {
      hazardX = x1 - len / 2;
      hazardLane = info.lane;
    }
    ctx.fillStyle = STATE_COLOR[state];
    ctx.beginPath();
    ctx.roundRect(x1 - len, y, len, hh, 2);
    ctx.fill();
    if (state === 'crashed' || state === 'hazard') {
      ctx.strokeStyle = state === 'crashed' ? '#ffffff' : '#111827';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  // Collision flashes.
  let elsewhere = 0;
  for (const e of rec.collisions) {
    const age = timeS - e.tS;
    if (age < 0) continue;
    if (e.xM < lo || e.xM > hi) {
      elsewhere++;
      continue;
    }
    if (age >= FLASH_S) continue;
    const u = age / FLASH_S;
    const cx = X(e.xM);
    const cy = laneY(e.lane) + laneH / 2;
    ctx.strokeStyle = `rgba(255,59,71,${(1 - u).toFixed(3)})`;
    ctx.lineWidth = 2.5 * (1 - u) + 0.5;
    ctx.beginPath();
    ctx.arc(cx, cy, 4 + 18 * u, 0, Math.PI * 2);
    ctx.stroke();
    if (u < 0.25) {
      ctx.fillStyle = `rgba(255,255,255,${(1 - u * 4).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(cx, cy, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Top row: what a driver can see, to scale; the stopped truck's label.
  const rulerW = Math.max(3, visibilityM * sx);
  ctx.strokeStyle = '#0b0f14';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(1, 5);
  ctx.lineTo(1, 15);
  ctx.moveTo(1, 10);
  ctx.lineTo(1 + rulerW, 10);
  ctx.moveTo(1 + rulerW, 5);
  ctx.lineTo(1 + rulerW, 15);
  ctx.stroke();
  ctx.fillStyle = '#1b222c';
  ctx.textAlign = 'left';
  let text = `a driver sees ${Math.round(visibilityM)} m`;
  if (elsewhere > 0)
    text += `  ·  +${elsewhere} ${elsewhere === 1 ? 'collision' : 'collisions'} off this map`;
  const textX = 1 + rulerW + 7;
  ctx.fillText(text, textX, 10.5);
  const textEnd = textX + ctx.measureText(text).width;

  if (!Number.isNaN(hazardX)) {
    const label = 'STOPPED TRUCK';
    const lw = ctx.measureText(label).width + 14;
    const lx = Math.min(w - lw - 1, Math.max(textEnd + 10, hazardX - lw / 2));
    const pulse = 0.5 + 0.5 * Math.sin(timeS * 5);
    ctx.fillStyle = '#0b0f14';
    ctx.beginPath();
    ctx.roundRect(lx, 2, lw, 16, 8);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(hazardX - 4, 18);
    ctx.lineTo(hazardX + 4, 18);
    ctx.lineTo(hazardX, 23);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffd21f';
    ctx.textAlign = 'center';
    ctx.fillText(label, lx + lw / 2, 10.5);
    ctx.strokeStyle = `rgba(255,210,31,${(0.35 + 0.5 * pulse).toFixed(3)})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(hazardX, laneY(hazardLane) + laneH / 2, 11 + 3 * pulse, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Bottom row: distance behind the truck, and the stretch the 3D view shows.
  const by = top + roadH;
  ctx.fillStyle = '#4b5563';
  ctx.strokeStyle = 'rgba(11,15,20,0.35)';
  ctx.lineWidth = 1;
  ctx.textAlign = 'center';
  for (let d = 100; rec.triggerM - d > lo; d += 100) {
    const x = X(rec.triggerM - d);
    if (x < 26) break;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, by + 2);
    ctx.lineTo(x + 0.5, by + 6);
    ctx.stroke();
    ctx.fillText(`${d} m`, x, by + 13);
  }
  const focus = rec.focusX[f0]! * (1 - a) + rec.focusX[f1]! * a;
  const v0 = Math.max(0, X(focus - 22));
  const v1 = Math.min(w, X(focus + 110));
  if (v1 > v0) {
    ctx.strokeStyle = '#0e76ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(v0, by + 3);
    ctx.lineTo(v0, by + 1);
    ctx.lineTo(v1, by + 1);
    ctx.lineTo(v1, by + 3);
    ctx.stroke();
  }
}

export function Minimap({
  recording,
  playback,
  visibilityM,
  showWave,
  label,
  testId,
}: {
  recording: SideRecording;
  playback: Playback;
  visibilityM: number;
  showWave: boolean;
  label: string;
  testId: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let cssW = 0;
    let cssH = 0;
    const paint = (): void => {
      if (cssW <= 0 || cssH <= 0) return;
      draw(ctx, cssW, cssH, { rec: recording, timeS: playback.timeS, visibilityM, showWave });
    };
    const resize = (): void => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      cssW = Math.round(rect.width);
      cssH = Math.round(rect.height);
      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paint();
    };
    resize();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);
    const off = playback.subscribe(paint);
    return () => {
      off();
      ro?.disconnect();
    };
  }, [recording, playback, visibilityM, showWave]);
  return (
    <canvas
      ref={ref}
      role="img"
      aria-label={label}
      data-testid={testId}
      className="block h-[84px] w-full"
    />
  );
}

/** The colour key of the strip map. */
export function MinimapLegend({ className }: { className?: string }) {
  const order: VehicleState[] = ['moving', 'braking', 'warned', 'stopped', 'hazard', 'crashed'];
  return (
    <ul className={className} aria-label="Strip map colours" data-testid="map-legend">
      {order.map((s) => (
        <li key={s} className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span
            aria-hidden
            className="inline-block h-2.5 w-4 rounded-[3px] ring-1 ring-ink-900/25"
            style={{ background: STATE_COLOR[s] }}
          />
          {STATE_LABEL[s]}
        </li>
      ))}
    </ul>
  );
}
