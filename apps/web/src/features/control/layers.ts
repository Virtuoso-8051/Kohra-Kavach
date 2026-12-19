/**
 * deck.gl layers for the Control Room map. Static data (road lines, flow and fog strips) is cached
 * per source object so deck only re-uploads what changed; vehicles, hazard pulses and the warning
 * wave are rebuilt every frame (small arrays).
 */
import { carriagewayOf, pointAtChainage, slicePolyline, type LonLatTuple } from '@kk/core/geo';
import type { Carriageway, Corridor, FlowState, FogState, HazardState } from '@kk/core/protocol';
import type { Layer } from '@deck.gl/core';
import {
  ColumnLayer,
  PathLayer,
  ScatterplotLayer,
  SolidPolygonLayer,
  TextLayer,
} from '@deck.gl/layers';
import {
  COLORS,
  flowColor,
  fogStyle,
  formatChainageKm,
  hazardColor,
  metersPerPixel,
  partRing,
  vehicleSpecs,
  type PartSpec,
  type RenderVehicle,
  type VehicleKind,
  pulseAlpha,
  pulseRadiusM,
  vehicleScale,
  waveSegment,
  type Rgba,
  type Wave,
} from './geometry';
import type { MapStyleKind } from './store';

export interface LayerContext {
  corridor: Corridor;
  styleKind: MapStyleKind;
  nowMs: number;
  zoom: number;
  latDeg: number;
  reducedMotion: boolean;
  /** Draw flat layers below this style layer (the first label), so place names stay readable. */
  beforeId: string | undefined;
  hazards: HazardState[];
  flows: FlowState[];
  fog: FogState | undefined;
  waves: Wave[];
  vehicles: RenderVehicle[];
  selectedSid: string | null;
  selectedHazardId: string | null;
}

interface PathDatum {
  path: LonLatTuple[];
  color: Rgba;
  width: number;
}

const roadCache = new WeakMap<Corridor, PathDatum[]>();
const flowCache = new WeakMap<FlowState, PathDatum[]>();
const fogCache = new WeakMap<FogState, PathDatum[]>();

const DIRECTION_COLORS: Rgba[] = [
  [COLORS.brand[0], COLORS.brand[1], COLORS.brand[2], 235],
  [COLORS.violet[0], COLORS.violet[1], COLORS.violet[2], 235],
  [20, 184, 166, 235],
  [236, 72, 153, 235],
];

interface KmTick {
  position: [number, number];
  text: string;
}
const tickCache = new WeakMap<Corridor, KmTick[]>();
/** A "km N" label every kilometre along the first carriageway: orientation on the real road. */
export function kmTicks(corridor: Corridor): KmTick[] {
  let t = tickCache.get(corridor);
  if (!t) {
    t = [];
    const cw = corridor.carriageways[0];
    if (cw) {
      const step = cw.lengthM > 20_000 ? 5000 : 500;
      for (let m = step; m < cw.lengthM; m += step) {
        try {
          const p = pointAtChainage(cw, m);
          t.push({
            position: [p.lon, p.lat],
            text: `km ${(m / 1000).toFixed(m % 1000 === 0 ? 0 : 1)}`,
          });
        } catch {
          /* skip */
        }
      }
    }
    tickCache.set(corridor, t);
  }
  return t;
}

export function roadData(corridor: Corridor): PathDatum[] {
  let d = roadCache.get(corridor);
  if (!d) {
    d = corridor.carriageways.map((cw, i) => ({
      path: cw.coords as LonLatTuple[],
      color: DIRECTION_COLORS[i % DIRECTION_COLORS.length]!,
      width: 7,
    }));
    roadCache.set(corridor, d);
  }
  return d;
}

/** Display names for the roads we ship; anything else falls back to the corridor's own name. */
const CORRIDOR_LABELS: Record<string, string> = {
  'test-highway-a': 'Highway A · Locality–Locality — test route',
  'test-highway-b': 'Highway A · Locality–Locality — test route',
  'zone-street': 'Locality Road · Locality — test route',
  'yamuna-exp': 'Yamuna Expressway — demo corridor',
};

export function corridorLabel(corridor: Corridor): string {
  return CORRIDOR_LABELS[corridor.id] ?? corridor.name;
}

interface LabelDatum {
  position: [number, number];
  text: string;
}

const labelCache = new WeakMap<Corridor, LabelDatum[]>();

/** One label at the first carriageway's midpoint: the corridor name and where each side leads. */
export function labelData(corridor: Corridor): LabelDatum[] {
  let d = labelCache.get(corridor);
  if (!d) {
    d = [];
    const cw = corridor.carriageways[0];
    if (cw) {
      try {
        const p = pointAtChainage(cw, cw.lengthM * 0.5);
        const ways = corridor.carriageways.map((c) => c.towards).join('  |  ');
        d.push({ position: [p.lon, p.lat], text: `${corridorLabel(corridor)}\n${ways}` });
      } catch {
        /* a degenerate carriageway has no midpoint to label */
      }
    }
    labelCache.set(corridor, d);
  }
  return d;
}

function sliceOf(cw: Carriageway, fromM: number, toM: number): LonLatTuple[] | null {
  if (!(toM > fromM)) return null;
  try {
    return slicePolyline(cw, fromM, toM).coords;
  } catch {
    return null;
  }
}

export function flowData(corridor: Corridor, flow: FlowState): PathDatum[] {
  let d = flowCache.get(flow);
  if (!d) {
    d = [];
    const cw = carriagewayOf(corridor, flow.cw);
    if (cw) {
      for (const b of flow.bands) {
        if (b.n <= 0) continue;
        const path = sliceOf(cw, b.band * 2000, Math.min(cw.lengthM, (b.band + 1) * 2000));
        if (path) d.push({ path, color: flowColor(b.meanSpeedMps, b.condition), width: 11 });
      }
    }
    flowCache.set(flow, d);
  }
  return d;
}

export function fogData(corridor: Corridor, fog: FogState, light: boolean): PathDatum[] {
  let d = fogCache.get(fog);
  if (!d) {
    d = [];
    for (const b of fog.bands) {
      const style = fogStyle(b.category);
      const cw = carriagewayOf(corridor, b.cw);
      if (!style || !cw) continue;
      const path = sliceOf(cw, b.band * 2000, Math.min(cw.lengthM, (b.band + 1) * 2000));
      if (path) {
        const tone: [number, number, number] = light ? [150, 165, 185] : [238, 243, 249];
        d.push({ path, color: [tone[0], tone[1], tone[2], style.alpha], width: style.widthM });
      }
    }
    fogCache.set(fog, d);
  }
  return d;
}

const STATUS_LABEL: Record<HazardState['status'], string> = {
  CANDIDATE: 'POSSIBLE',
  CONFIRMED: 'CONFIRMED',
  GROWING: 'QUEUE GROWING',
  CLEARING: 'CLEARING',
  CLEARED: 'CLEARED',
};

export function vehicleColor(t: RenderVehicle, light = false): Rgba {
  if (t.crashed) return [190, 30, 40, 255];
  if (t.speedMps < 1) return [229, 72, 77, 255];
  if (t.speedMps < 8) return [240, 140, 0, 255];
  if (t.src === 'phone') return [14, 118, 255, 255];
  if (t.src === 'telematics') return [124, 92, 255, 255];
  if (t.vclass === 'TRUCK') return light ? [70, 84, 108, 255] : [226, 232, 240, 255];
  if (t.vclass === 'BUS') return [20, 184, 166, 255];
  return light ? [58, 70, 90, 255] : [236, 241, 248, 255];
}

/** Close enough to show wheels and lamps. */
const DETAIL_ZOOM = 15.3;

interface VehiclePart {
  sid: string;
  ring: [number, number, number][];
  height: number;
  color: Rgba;
}

const specCache = new Map<string, PartSpec[]>();
function specsFor(kind: VehicleKind, detail: boolean): PartSpec[] {
  const key = `${kind}:${detail}`;
  let v = specCache.get(key);
  if (!v) {
    v = vehicleSpecs(kind, detail);
    specCache.set(key, v);
  }
  return v;
}

function partColor(name: PartSpec['name'], base: Rgba): Rgba {
  switch (name) {
    case 'cabin':
      return [38, 52, 76, 255];
    case 'cargo':
      return [232, 236, 242, 255];
    case 'roof':
      return [
        Math.min(255, base[0] + 30),
        Math.min(255, base[1] + 30),
        Math.min(255, base[2] + 30),
        255,
      ];
    case 'wheel':
      return [18, 20, 24, 255];
    case 'head':
      return [255, 246, 196, 255];
    case 'tail':
      return [235, 40, 52, 255];
    default:
      return base;
  }
}

export function buildLayers(ctx: LayerContext): Layer[] {
  const { corridor, nowMs, zoom, latDeg } = ctx;
  const light = ctx.styleKind === 'light';
  const flat = ctx.beforeId ? { beforeId: ctx.beforeId } : {};
  const layers: Layer[] = [];
  const mpp = metersPerPixel(zoom, latDeg);

  // Fog bands: translucent mist under everything else on the road (a wide faint pass under a
  // narrower denser one, so the edge reads as soft).
  if (ctx.fog) {
    const mist = fogData(corridor, ctx.fog, light);
    for (const [id, widthK, alphaK] of [
      ['fog-outer', 1.5, 0.4],
      ['fog-inner', 1, 0.8],
    ] as const) {
      layers.push(
        new PathLayer<PathDatum>({
          id,
          data: mist,
          getPath: (d) => d.path as [number, number][],
          getColor: (d) => [d.color[0], d.color[1], d.color[2], d.color[3] * alphaK],
          getWidth: (d) => d.width * widthK,
          widthUnits: 'meters',
          widthMinPixels: 8,
          capRounded: true,
          jointRounded: true,
          updateTriggers: { getColor: [mist], getWidth: [mist] },
          ...flat,
        }),
      );
    }
  }

  const roads = roadData(corridor);
  layers.push(
    new PathLayer<PathDatum>({
      id: 'road-casing',
      data: roads,
      getPath: (d) => d.path as [number, number][],
      getColor: light ? [11, 15, 20, 70] : [255, 255, 255, 110],
      getWidth: 15,
      widthUnits: 'meters',
      widthMinPixels: 5,
      capRounded: true,
      jointRounded: true,
      ...flat,
    }),
    new PathLayer<PathDatum>({
      id: 'road-line',
      data: roads,
      getPath: (d) => d.path as [number, number][],
      getColor: (d) => d.color,
      getWidth: (d) => d.width,
      widthUnits: 'meters',
      widthMinPixels: 2.5,
      capRounded: true,
      jointRounded: true,
      ...flat,
    }),
    new TextLayer<LabelDatum>({
      id: 'road-name',
      data: labelData(corridor),
      getPosition: (d) => d.position,
      getText: (d) => d.text,
      getSize: 12,
      sizeUnits: 'pixels',
      getColor: [11, 15, 20, 255],
      fontFamily: 'Archivo Variable, Archivo, system-ui, sans-serif',
      fontWeight: 600,
      lineHeight: 1.25,
      background: true,
      backgroundPadding: [8, 4, 8, 4],
      getBackgroundColor: [255, 255, 255, 225],
      getBorderColor: [11, 15, 20, 90],
      getBorderWidth: 1,
      getPixelOffset: [0, -20],
      getTextAnchor: 'middle',
      getAlignmentBaseline: 'bottom',
      parameters: { depthCompare: 'always' },
      billboard: true,
      characterSet: 'auto',
    }),
  );

  if (zoom >= 12.8) {
    layers.push(
      new TextLayer<KmTick>({
        id: 'km-ticks',
        data: kmTicks(corridor),
        getPosition: (d) => d.position,
        getText: (d) => d.text,
        getSize: 11,
        sizeUnits: 'pixels',
        getColor: light ? [11, 15, 20, 230] : [255, 255, 255, 240],
        outlineWidth: 3,
        outlineColor: light ? [255, 255, 255, 230] : [10, 20, 40, 220],
        fontSettings: { sdf: true },
        fontFamily: 'Archivo Variable, Archivo, system-ui, sans-serif',
        fontWeight: 600,
        characterSet: 'auto',
        billboard: true,
        getPixelOffset: [0, 0],
      }),
    );
  }

  const flowSegs = ctx.flows.flatMap((f) => flowData(corridor, f));
  if (flowSegs.length > 0) {
    layers.push(
      new PathLayer<PathDatum>({
        id: 'flow',
        data: flowSegs,
        getPath: (d) => d.path as [number, number][],
        getColor: (d) => d.color,
        getWidth: (d) => d.width,
        widthUnits: 'meters',
        widthMinPixels: 4,
        capRounded: true,
        jointRounded: true,
        ...flat,
      }),
    );
  }

  // Queue extent: tail to head along the road.
  const spans: Array<{ path: LonLatTuple[]; color: Rgba }> = [];
  for (const h of ctx.hazards) {
    const cw = carriagewayOf(corridor, h.cw);
    const path = cw ? sliceOf(cw, h.tailChainageM, h.headChainageM) : null;
    if (path) spans.push({ path, color: hazardColor(h.status, 255) });
  }
  if (spans.length > 0) {
    layers.push(
      new PathLayer({
        id: 'hazard-span',
        data: spans,
        getPath: (d) => d.path as [number, number][],
        getColor: (d) => d.color,
        getWidth: 16,
        widthUnits: 'meters',
        widthMinPixels: 6,
        capRounded: true,
        jointRounded: true,
        ...flat,
      }),
    );
  }

  // The warning wave: a glowing band travelling upstream along the real carriageway.
  const glow: Array<{ path: LonLatTuple[]; alpha: number }> = [];
  for (const w of ctx.waves) {
    const cw = carriagewayOf(corridor, w.cw);
    const seg = cw ? waveSegment(w, nowMs, ctx.reducedMotion) : null;
    const path = cw && seg ? sliceOf(cw, seg.fromM, seg.toM) : null;
    if (path && seg) glow.push({ path, alpha: seg.alpha });
  }
  if (glow.length > 0) {
    const tiers: Array<[string, number, [number, number, number], number]> = [
      ['wave-halo', 120, [255, 140, 0], 0.3],
      ['wave-mid', 50, [255, 150, 20], 0.6],
      ['wave-core', 18, [255, 214, 120], 1],
    ];
    for (const [id, width, rgb, maxA] of tiers) {
      layers.push(
        new PathLayer({
          id,
          data: glow,
          getPath: (d: (typeof glow)[number]) => d.path as [number, number][],
          getColor: (d: (typeof glow)[number]) =>
            [rgb[0], rgb[1], rgb[2], Math.round(255 * maxA * d.alpha)] as Rgba,
          getWidth: width,
          widthUnits: 'meters',
          widthMinPixels: id === 'wave-core' ? 4 : id === 'wave-mid' ? 10 : 22,
          capRounded: true,
          jointRounded: true,
          updateTriggers: { getColor: [nowMs] },
          ...flat,
        }),
      );
    }
  }

  // Vehicles: composite 3D shapes (chassis, cabin, cargo box, lamps, wheels), enlarged so they read
  // from far out, true size at street level.
  if (ctx.vehicles.length > 0) {
    const scale = vehicleScale(zoom, latDeg);
    const detail = zoom >= DETAIL_ZOOM;
    const parts: VehiclePart[] = [];
    for (const v of ctx.vehicles) {
      const base = vehicleColor(v, light);
      for (const spec of specsFor(v.vclass, detail)) {
        parts.push({
          sid: v.sid,
          ring: partRing(v.lat, v.lon, v.headingDeg, spec, scale).map(
            ([x, y]) => [x, y, spec.z0 * scale] as [number, number, number],
          ),
          height: (spec.z1 - spec.z0) * scale,
          color: partColor(spec.name, base),
        });
      }
    }
    layers.push(
      new SolidPolygonLayer<VehiclePart>({
        id: 'vehicles',
        data: parts,
        getPolygon: (d) => d.ring,
        getFillColor: (d) => d.color,
        getElevation: (d) => d.height,
        extruded: true,
        pickable: true,
        material: { ambient: 0.55, diffuse: 0.75, shininess: 60, specularColor: [90, 96, 110] },
        updateTriggers: {
          getPolygon: [nowMs],
          getFillColor: [nowMs],
          getElevation: [scale, detail],
        },
      }),
    );
    const marked = ctx.vehicles.filter((t) => t.src === 'phone' || t.sid === ctx.selectedSid);
    if (marked.length > 0) {
      layers.push(
        new ScatterplotLayer<RenderVehicle>({
          id: 'vehicle-ring',
          data: marked,
          getPosition: (t) => [t.lon, t.lat],
          radiusUnits: 'pixels',
          getRadius: (t) => (t.sid === ctx.selectedSid ? 22 + 4 * Math.sin(nowMs / 220) : 13),
          stroked: true,
          filled: false,
          lineWidthUnits: 'pixels',
          getLineWidth: (t) => (t.sid === ctx.selectedSid ? 3.5 : 2.5),
          getLineColor: (t) =>
            t.sid === ctx.selectedSid ? [14, 118, 255, 255] : [255, 255, 255, 230],
          updateTriggers: { getPosition: [nowMs], getRadius: [nowMs, ctx.selectedSid] },
        }),
      );
    }
  }

  // Hazards: pulsing ring, solid core, a beam of light, and a label.
  if (ctx.hazards.length > 0) {
    const beamRadius = Math.max(1.2, mpp * 1.1);
    const beamHeight = Math.max(120, mpp * 90);
    layers.push(
      new ScatterplotLayer<HazardState>({
        id: 'hazard-pulse',
        data: ctx.hazards,
        getPosition: (h) => [h.lon, h.lat],
        getRadius: (h) =>
          (ctx.reducedMotion ? 40 : pulseRadiusM(nowMs, 22)) *
          (h.hazardId === ctx.selectedHazardId ? 1.8 : 1),
        radiusUnits: 'meters',
        radiusMinPixels: 10,
        stroked: true,
        filled: false,
        lineWidthUnits: 'pixels',
        getLineWidth: 3,
        getLineColor: (h) => hazardColor(h.status, ctx.reducedMotion ? 200 : pulseAlpha(nowMs)),
        updateTriggers: { getRadius: [nowMs, ctx.selectedHazardId], getLineColor: [nowMs] },
      }),
      new ScatterplotLayer<HazardState>({
        id: 'hazard-core',
        data: ctx.hazards,
        pickable: true,
        getPosition: (h) => [h.lon, h.lat],
        getRadius: 14,
        radiusUnits: 'meters',
        radiusMinPixels: 7,
        stroked: true,
        lineWidthUnits: 'pixels',
        getLineWidth: 2,
        getLineColor: [255, 255, 255, 255],
        getFillColor: (h) => hazardColor(h.status),
      }),
      new ColumnLayer<HazardState>({
        id: 'hazard-beam',
        data: ctx.hazards,
        getPosition: (h) => [h.lon, h.lat],
        diskResolution: 12,
        radius: beamRadius,
        extruded: true,
        getElevation: beamHeight,
        getFillColor: (h) => hazardColor(h.status, 120),
        material: false,
        updateTriggers: { getFillColor: [nowMs] },
      }),
      new TextLayer<HazardState>({
        id: 'hazard-label',
        data: ctx.hazards,
        getPosition: (h) => [h.lon, h.lat, beamHeight + 10],
        getText: (h) =>
          `${STATUS_LABEL[h.status]}  ${formatChainageKm(h.tailChainageM)}  ${h.vehicles} veh${h.demo ? '  SIM' : ''}`,
        getSize: 13,
        sizeUnits: 'pixels',
        getColor: [11, 15, 20, 255],
        fontFamily: 'Archivo Variable, Archivo, system-ui, sans-serif',
        fontWeight: 600,
        background: true,
        backgroundPadding: [8, 4, 8, 4],
        getBackgroundColor: [255, 255, 255, 235],
        getBorderColor: (h) => hazardColor(h.status),
        getBorderWidth: 1.5,
        getPixelOffset: [0, -6],
        getTextAnchor: 'middle',
        getAlignmentBaseline: 'bottom',
        billboard: true,
        characterSet: 'auto',
        updateTriggers: { getText: [ctx.hazards.map((h) => h.updatedMs).join(',')] },
      }),
    );
  }
  return layers;
}
