/**
 * deck.gl layers for the Control Room map. Static data (roads, zone outline and streets, flow and
 * fog strips) is cached per source object so deck only re-uploads what changed; vehicles, hazard
 * pulses and the warning wave are rebuilt every frame (small arrays).
 *
 * Vehicles are live dots: a soft glow, a heading cone, a pulse when braking / warned / stopped,
 * coloured by state. Real phones are solid dots; Ghost Fleet virtual vehicles are hollow rings, so
 * the two can never be confused. Close in (street zoom) the 3D vehicle models are drawn as well.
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
  DOT_COLORS,
  dotState,
  flowColor,
  fogStyle,
  formatChainageKm,
  hazardColor,
  isVirtual,
  metersPerPixel,
  partRing,
  pulseAlpha,
  pulseRadiusM,
  vehicleScale,
  vehicleSpecs,
  waveSegment,
  type DotState,
  type PartSpec,
  type RenderVehicle,
  type Rgba,
  type VehicleKind,
  type Wave,
} from './geometry';
import type { MapStyleKind } from './store';
import type { LonLat } from './zone';

export interface ZoneOverlay {
  ring: LonLat[];
  streets: LonLat[][];
  label: string;
}

export interface LayerContext {
  corridorOf(id: string): Corridor | undefined;
  /** Highlighted roads (the Yamuna demo road); zone streets come from `zone`. */
  roads: Corridor[];
  zone: ZoneOverlay | null;
  showKmTicks: boolean;
  styleKind: MapStyleKind;
  nowMs: number;
  zoom: number;
  latDeg: number;
  reducedMotion: boolean;
  /** Draw flat layers below this style layer (the first label), so place names stay readable. */
  beforeId: string | undefined;
  hazards: HazardState[];
  flows: FlowState[];
  fogs: FogState[];
  waves: Wave[];
  vehicles: RenderVehicle[];
  warned: ReadonlySet<string>;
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
/** A "km N" label along the first carriageway: orientation on the real road. */
export function kmTicks(corridor: Corridor): KmTick[] {
  let t = tickCache.get(corridor);
  if (!t) {
    t = [];
    const cw = corridor.carriageways[0];
    if (cw) {
      const step = cw.lengthM > 20_000 ? 1000 : 500;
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

const CORRIDOR_LABELS: Record<string, string> = {
  'yamuna-exp': 'Yamuna Expressway · Ghost Fleet demo road',
};

export function corridorLabel(corridor: Corridor): string {
  return CORRIDOR_LABELS[corridor.id] ?? corridor.name;
}

interface LabelDatum {
  position: [number, number];
  text: string;
}

const labelCache = new WeakMap<Corridor, LabelDatum[]>();

/** One label at 12% along the first carriageway: the road name and where each side leads. */
export function labelData(corridor: Corridor): LabelDatum[] {
  let d = labelCache.get(corridor);
  if (!d) {
    d = [];
    const cw = corridor.carriageways[0];
    if (cw) {
      try {
        const p = pointAtChainage(cw, Math.min(cw.lengthM * 0.5, 12_500));
        const ways = corridor.carriageways.map((c) => c.towards).join('  |  ');
        d.push({ position: [p.lon, p.lat], text: `${corridorLabel(corridor)}\n${ways}` });
      } catch {
        /* a degenerate carriageway has no point to label */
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
        if (path) d.push({ path, color: flowColor(b.meanSpeedMps, b.condition, 150), width: 11 });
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
  CONFIRMED: 'STOPPED TRAFFIC',
  GROWING: 'QUEUE GROWING',
  CLEARING: 'CLEARING',
  CLEARED: 'CLEARED',
};

export function vehicleColor(t: RenderVehicle, warned: ReadonlySet<string> = new Set()): Rgba {
  const [r, g, b] = DOT_COLORS[dotState(t, warned)];
  return [r, g, b, 255];
}

/** Close enough to show 3D vehicle models. */
const MODEL_ZOOM = 16.3;
const DETAIL_ZOOM = 17;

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

interface DotDatum {
  v: RenderVehicle;
  state: DotState;
  virtual: boolean;
  rgb: [number, number, number];
}

const M_PER_DEG = 111_320;

/** Heading cone (triangle ahead of the dot) in screen-constant size. */
function coneRing(
  v: RenderVehicle,
  mpp: number,
  lengthPx: number,
  halfPx: number,
): [number, number][] {
  const h = (v.headingDeg * Math.PI) / 180;
  const fx = Math.sin(h);
  const fy = Math.cos(h);
  const rx = Math.cos(h);
  const ry = -Math.sin(h);
  const cosLat = Math.max(0.01, Math.cos((v.lat * Math.PI) / 180));
  const at = (a: number, c: number): [number, number] => {
    const x = (a * fx + c * rx) * mpp;
    const y = (a * fy + c * ry) * mpp;
    return [v.lon + x / (M_PER_DEG * cosLat), v.lat + y / M_PER_DEG];
  };
  return [at(2, -halfPx), at(lengthPx, 0), at(2, halfPx)];
}

export function buildLayers(ctx: LayerContext): Layer[] {
  const { nowMs, zoom, latDeg } = ctx;
  const light = ctx.styleKind === 'light';
  const flat = ctx.beforeId ? { beforeId: ctx.beforeId } : {};
  const layers: Layer[] = [];
  const mpp = metersPerPixel(zoom, latDeg);
  const cwOf = (corridorId: string, cw: string) => {
    const c = ctx.corridorOf(corridorId);
    return c ? carriagewayOf(c, cw) : undefined;
  };

  // Nodal zone: soft fill, glowing boundary, and every street drawn faintly.
  if (ctx.zone) {
    const z = ctx.zone;
    layers.push(
      new SolidPolygonLayer<{ ring: LonLat[] }>({
        id: 'zone-fill',
        data: [{ ring: z.ring }],
        getPolygon: (d) => d.ring,
        getFillColor: [14, 118, 255, light ? 16 : 26],
        ...flat,
      }),
      new PathLayer<{ path: LonLat[] }>({
        id: 'zone-streets',
        data: z.streets.map((path) => ({ path })),
        getPath: (d) => d.path,
        getColor: light ? [14, 118, 255, 95] : [190, 220, 255, 150],
        getWidth: 2,
        widthUnits: 'pixels',
        capRounded: true,
        jointRounded: true,
        ...flat,
      }),
      new PathLayer<{ path: LonLat[] }>({
        id: 'zone-edge-glow',
        data: [{ path: z.ring }],
        getPath: (d) => d.path,
        getColor: [14, 118, 255, 45],
        getWidth: 12,
        widthUnits: 'pixels',
        jointRounded: true,
        ...flat,
      }),
      new PathLayer<{ path: LonLat[] }>({
        id: 'zone-edge',
        data: [{ path: z.ring }],
        getPath: (d) => d.path,
        getColor: [10, 99, 216, 230],
        getWidth: 2.5,
        widthUnits: 'pixels',
        jointRounded: true,
        ...flat,
      }),
    );
    const top = z.ring.reduce((a, b) => (b[1] > a[1] ? b : a), z.ring[0]!);
    layers.push(
      new TextLayer<{ position: LonLat; text: string }>({
        id: 'zone-label',
        data: [{ position: top, text: z.label }],
        getPosition: (d) => d.position,
        getText: (d) => d.text,
        getSize: 13,
        sizeUnits: 'pixels',
        getColor: [255, 255, 255, 255],
        fontFamily: 'Archivo Variable, Archivo, system-ui, sans-serif',
        fontWeight: 700,
        background: true,
        backgroundPadding: [10, 5, 10, 5],
        getBackgroundColor: [10, 99, 216, 235],
        getPixelOffset: [0, -14],
        getTextAnchor: 'middle',
        getAlignmentBaseline: 'bottom',
        parameters: { depthCompare: 'always' },
        characterSet: 'auto',
      }),
    );
  }

  // Fog bands: translucent mist under everything else on the road.
  const mist = ctx.fogs.flatMap((f) => {
    const c = ctx.corridorOf(f.corridor);
    return c ? fogData(c, f, light) : [];
  });
  if (mist.length > 0) {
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
          updateTriggers: { getColor: [mist.length], getWidth: [mist.length] },
          ...flat,
        }),
      );
    }
  }

  const roads = ctx.roads.flatMap(roadData);
  if (roads.length > 0) {
    layers.push(
      new PathLayer<PathDatum>({
        id: 'road-casing',
        data: roads,
        getPath: (d) => d.path as [number, number][],
        getColor: light ? [11, 15, 20, 60] : [255, 255, 255, 110],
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
        data: ctx.roads.flatMap(labelData),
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
  }

  if (ctx.showKmTicks && zoom >= 11.5) {
    const ticks = ctx.roads.flatMap(kmTicks).filter((_, i) => zoom >= 13 || i % 5 === 4);
    layers.push(
      new TextLayer<KmTick>({
        id: 'km-ticks',
        data: ticks,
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
        updateTriggers: { data: [zoom >= 13] },
      }),
    );
  }

  const flowSegs = ctx.flows.flatMap((f) => {
    const c = ctx.corridorOf(f.corridor);
    return c ? flowData(c, f) : [];
  });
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
    const cw = cwOf(h.corridor, h.cw);
    const path = cw
      ? sliceOf(cw, h.tailChainageM, Math.max(h.headChainageM, h.tailChainageM + 25))
      : null;
    if (path) spans.push({ path, color: hazardColor(h.status, 255) });
  }
  if (spans.length > 0) {
    layers.push(
      new PathLayer({
        id: 'hazard-span',
        data: spans,
        getPath: (d: (typeof spans)[number]) => d.path as [number, number][],
        getColor: (d: (typeof spans)[number]) => d.color,
        getWidth: 16,
        widthUnits: 'meters',
        widthMinPixels: 7,
        capRounded: true,
        jointRounded: true,
        ...flat,
      }),
    );
  }

  // The warning wave: a glowing band travelling upstream along the real carriageway.
  const glow: Array<{ path: LonLatTuple[]; alpha: number }> = [];
  for (const w of ctx.waves) {
    const cw = cwOf(w.corridor, w.cw);
    const seg = cw ? waveSegment(w, nowMs, ctx.reducedMotion) : null;
    const path = cw && seg ? sliceOf(cw, seg.fromM, seg.toM) : null;
    if (path && seg) glow.push({ path, alpha: seg.alpha });
  }
  if (glow.length > 0) {
    const tiers: Array<[string, number, [number, number, number], number, number]> = [
      ['wave-halo', 140, [255, 140, 0], 0.28, 26],
      ['wave-mid', 60, [255, 150, 20], 0.6, 12],
      ['wave-core', 20, [255, 214, 120], 1, 5],
    ];
    for (const [id, width, rgb, maxA, minPx] of tiers) {
      layers.push(
        new PathLayer({
          id,
          data: glow,
          getPath: (d: (typeof glow)[number]) => d.path as [number, number][],
          getColor: (d: (typeof glow)[number]) =>
            [rgb[0], rgb[1], rgb[2], Math.round(255 * maxA * d.alpha)] as Rgba,
          getWidth: width,
          widthUnits: 'meters',
          widthMinPixels: minPx,
          capRounded: true,
          jointRounded: true,
          updateTriggers: { getColor: [nowMs] },
          ...flat,
        }),
      );
    }
  }

  // Vehicles.
  if (ctx.vehicles.length > 0) {
    const dots: DotDatum[] = ctx.vehicles.map((v) => {
      const state = dotState(v, ctx.warned);
      return { v, state, virtual: isVirtual(v), rgb: DOT_COLORS[state] };
    });
    const models = zoom >= MODEL_ZOOM;
    // Dots stay readable from far out and shrink a little when there are hundreds of them.
    const crowd = dots.length > 120 ? 0.85 : 1;
    const core = (d: DotDatum) =>
      (d.virtual ? 4.4 : 7) * crowd * (d.v.sid === ctx.selectedSid ? 1.35 : 1);

    layers.push(
      new ScatterplotLayer<DotDatum>({
        id: 'veh-glow',
        data: dots,
        getPosition: (d) => [d.v.lon, d.v.lat],
        radiusUnits: 'pixels',
        getRadius: (d) => core(d) * (d.state === 'moving' ? 2.1 : 2.8),
        getFillColor: (d) => [d.rgb[0], d.rgb[1], d.rgb[2], d.state === 'moving' ? 45 : 70],
        updateTriggers: { getPosition: [nowMs], getRadius: [nowMs], getFillColor: [nowMs] },
        parameters: { depthCompare: 'always' },
      }),
    );

    const pulsing = ctx.reducedMotion ? [] : dots.filter((d) => d.state !== 'moving');
    if (pulsing.length > 0) {
      const phase = (nowMs % 1200) / 1200;
      layers.push(
        new ScatterplotLayer<DotDatum>({
          id: 'veh-pulse',
          data: pulsing,
          getPosition: (d) => [d.v.lon, d.v.lat],
          radiusUnits: 'pixels',
          getRadius: (d) => core(d) * (1.4 + 2.4 * phase),
          stroked: true,
          filled: false,
          lineWidthUnits: 'pixels',
          getLineWidth: 2,
          getLineColor: (d) => [d.rgb[0], d.rgb[1], d.rgb[2], Math.round(220 * (1 - phase))],
          updateTriggers: { getPosition: [nowMs], getRadius: [nowMs], getLineColor: [nowMs] },
          parameters: { depthCompare: 'always' },
        }),
      );
    }

    const movingDots = dots.filter((d) => d.v.speedMps >= 1);
    if (movingDots.length > 0 && !models) {
      const len = dots.length > 120 ? 13 : 17;
      layers.push(
        new SolidPolygonLayer<DotDatum>({
          id: 'veh-cone',
          data: movingDots,
          getPolygon: (d) => coneRing(d.v, mpp, len, d.virtual ? 4 : 5),
          getFillColor: (d) => [d.rgb[0], d.rgb[1], d.rgb[2], d.virtual ? 120 : 170],
          updateTriggers: { getPolygon: [nowMs, mpp], getFillColor: [nowMs] },
          parameters: { depthCompare: 'always' },
        }),
      );
    }

    if (models) {
      const scale = vehicleScale(zoom, latDeg);
      const detail = zoom >= DETAIL_ZOOM;
      const parts: VehiclePart[] = [];
      for (const d of dots) {
        const base: Rgba = d.virtual ? [236, 241, 248, 255] : [d.rgb[0], d.rgb[1], d.rgb[2], 255];
        for (const spec of specsFor(d.v.vclass, detail)) {
          parts.push({
            sid: d.v.sid,
            ring: partRing(d.v.lat, d.v.lon, d.v.headingDeg, spec, scale).map(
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
    }

    layers.push(
      new ScatterplotLayer<DotDatum>({
        id: 'veh-dot',
        data: dots,
        pickable: true,
        getPosition: (d) => [d.v.lon, d.v.lat],
        radiusUnits: 'pixels',
        getRadius: (d) => core(d),
        stroked: true,
        filled: true,
        lineWidthUnits: 'pixels',
        getLineWidth: (d) => (d.virtual ? 2.2 : 2),
        // Real phones: solid colour with a white rim. Virtual: white centre with a coloured ring.
        getFillColor: (d) =>
          d.virtual ? [255, 255, 255, 235] : [d.rgb[0], d.rgb[1], d.rgb[2], 255],
        getLineColor: (d) =>
          d.virtual ? [d.rgb[0], d.rgb[1], d.rgb[2], 255] : [255, 255, 255, 255],
        updateTriggers: {
          getPosition: [nowMs],
          getRadius: [nowMs, ctx.selectedSid],
          getFillColor: [nowMs],
          getLineColor: [nowMs],
        },
        parameters: { depthCompare: 'always' },
      }),
    );

    const marked = dots.filter((d) => d.v.sid === ctx.selectedSid);
    if (marked.length > 0) {
      layers.push(
        new ScatterplotLayer<DotDatum>({
          id: 'vehicle-ring',
          data: marked,
          getPosition: (d) => [d.v.lon, d.v.lat],
          radiusUnits: 'pixels',
          getRadius: 20 + 4 * Math.sin(nowMs / 220),
          stroked: true,
          filled: false,
          lineWidthUnits: 'pixels',
          getLineWidth: 3,
          getLineColor: [14, 118, 255, 255],
          updateTriggers: { getPosition: [nowMs], getRadius: [nowMs] },
          parameters: { depthCompare: 'always' },
        }),
      );
    }
  }

  // Hazards: pulsing ring, solid core, a beam of light, and a label.
  if (ctx.hazards.length > 0) {
    const beamRadius = Math.max(1.2, mpp * 1.6);
    const beamHeight = Math.max(120, mpp * 110);
    layers.push(
      new ScatterplotLayer<HazardState>({
        id: 'hazard-pulse',
        data: ctx.hazards,
        getPosition: (h) => [h.lon, h.lat],
        getRadius: (h) =>
          (ctx.reducedMotion ? 40 : pulseRadiusM(nowMs, 22)) *
          (h.hazardId === ctx.selectedHazardId ? 1.8 : 1),
        radiusUnits: 'meters',
        radiusMinPixels: 14,
        radiusMaxPixels: 90,
        stroked: true,
        filled: false,
        lineWidthUnits: 'pixels',
        getLineWidth: 3,
        getLineColor: (h) => hazardColor(h.status, ctx.reducedMotion ? 200 : pulseAlpha(nowMs)),
        updateTriggers: { getRadius: [nowMs, ctx.selectedHazardId], getLineColor: [nowMs] },
        parameters: { depthCompare: 'always' },
      }),
      new ScatterplotLayer<HazardState>({
        id: 'hazard-core',
        data: ctx.hazards,
        pickable: true,
        getPosition: (h) => [h.lon, h.lat],
        getRadius: 10,
        radiusUnits: 'meters',
        radiusMinPixels: 8,
        radiusMaxPixels: 16,
        stroked: true,
        lineWidthUnits: 'pixels',
        getLineWidth: 2,
        getLineColor: [255, 255, 255, 255],
        getFillColor: (h) => hazardColor(h.status),
        parameters: { depthCompare: 'always' },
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
          `${STATUS_LABEL[h.status]}  ${formatChainageKm(h.tailChainageM)}  ${h.vehicles} veh`,
        getSize: 13,
        sizeUnits: 'pixels',
        getColor: [11, 15, 20, 255],
        fontFamily: 'Archivo Variable, Archivo, system-ui, sans-serif',
        fontWeight: 600,
        background: true,
        backgroundPadding: [8, 4, 8, 4],
        getBackgroundColor: [255, 255, 255, 240],
        getBorderColor: (h) => hazardColor(h.status),
        getBorderWidth: 1.5,
        getPixelOffset: [0, -6],
        getTextAnchor: 'middle',
        getAlignmentBaseline: 'bottom',
        billboard: true,
        characterSet: 'auto',
        parameters: { depthCompare: 'always' },
        updateTriggers: {
          getText: [ctx.hazards.map((h) => `${h.updatedMs}:${h.vehicles}`).join(',')],
        },
      }),
    );
  }
  return layers;
}
