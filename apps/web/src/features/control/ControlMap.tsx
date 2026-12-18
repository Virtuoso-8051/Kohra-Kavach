/**
 * MapLibre map (satellite or light), tilted along the corridor, with extruded 3D buildings from the
 * style and the deck.gl overlay (MapboxOverlay, interleaved) drawn by one animation loop. The loop
 * reads live data straight from the stores (no React renders per frame), drives the follow camera
 * and the replay clock, and tears everything down on unmount (also under StrictMode double mounts).
 */
import { MapboxOverlay } from '@deck.gl/mapbox';
import { carriagewayOf, destinationPoint, pointAtChainage } from '@kk/core/geo';
import type { Corridor, HazardState } from '@kk/core/protocol';
import {
  AttributionControl,
  Map as MapLibreMap,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
  type LngLatBoundsLike,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useEffect, useRef } from 'react';
import { usePrefersReducedMotion } from '../../lib/hooks';
import {
  corridorView,
  expandBbox,
  lerpAngleDeg,
  queueView,
  renderVehicleOf,
  smoothingK,
  type CameraView,
  type Wave,
  type RenderVehicle,
} from './geometry';
import { history, HISTORY_STEP_MS } from './history';
import { buildLayers } from './layers';
import { activeHazards, useControlStore, type CameraRequest } from './store';
import { vehicleBook } from './vehicles';

/**
 * MapLibre 6 loads its worker through `new URL(..., import.meta.url)`, which Vite does not follow
 * inside a pre-bundled or chunked dependency: point it at the emitted worker file explicitly.
 */
setWorkerUrl(workerUrl);

/** Tiles outside corridor bbox + this margin are never requested. */
export const BOUNDS_MARGIN_M = 3500;
const FOLLOW_CHECK_MS = 2500;
const PRUNE_MS = 2000;
const FLOW_MAX_AGE_MS = 10 * 60_000;
const BUILDINGS_LAYER = 'kk-buildings-3d';
/** Chase camera: how far ahead of the vehicle the view is centred, pitch and zoom. */
const CHASE = { aheadM: 45, pitch: 66, zoom: 17.4, tauS: 0.45, lostGraceMs: 4000 } as const;

interface Props {
  corridor: Corridor;
  /** Style descriptor URL, or an inline style object (blank style for offline tests). */
  styleUrl: string | StyleSpecification;
  onMapError(message: string | null): void;
}

export function viewForCorridor(corridor: Corridor, viewportPx: number): CameraView {
  const cw = corridor.carriageways[0]!;
  return corridorView(cw, cw.lengthM, (m) => pointAtChainage(cw, m), viewportPx);
}

function boundsFor(corridor: Corridor): LngLatBoundsLike {
  const [w, s, e, n] = expandBbox(corridor.bbox, BOUNDS_MARGIN_M);
  return [
    [w, s],
    [e, n],
  ];
}

export function ControlMap({ corridor, styleUrl, onMapError }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const corridorRef = useRef(corridor);
  const styleRef = useRef(styleUrl);
  const reduceMotion = usePrefersReducedMotion();
  const reduceRef = useRef(reduceMotion);
  const cb = useRef({ onMapError });
  const pending = useRef<CameraRequest | null>(null);

  useEffect(() => {
    reduceRef.current = reduceMotion;
    cb.current = { onMapError };
    styleRef.current = styleUrl;
  });

  // Create the map once; everything else is driven by the stores and by the effects below.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const startCorridor = corridorRef.current;
    const view = viewForCorridor(startCorridor, host.clientHeight || 700);
    let map: MapLibreMap;
    try {
      map = new MapLibreMap({
        container: host,
        style: styleRef.current,
        center: view.center,
        zoom: view.zoom,
        bearing: view.bearing,
        pitch: view.pitch,
        maxPitch: 75,
        maxBounds: boundsFor(startCorridor),
        attributionControl: false,
        pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
        canvasContextAttributes: { antialias: true },
      });
    } catch (err) {
      cb.current.onMapError(
        `The map could not start (${err instanceof Error ? err.message : String(err)}). WebGL is required.`,
      );
      return;
    }
    mapRef.current = map;
    shimMapTransform(map);
    if (import.meta.env.DEV || new URLSearchParams(location.search).has('mock')) {
      const w = window as unknown as { __kkControlMap?: MapLibreMap; __kkControlStore?: unknown };
      w.__kkControlMap = map;
      w.__kkControlStore = useControlStore;
    }
    map.addControl(
      new AttributionControl({
        compact: false,
        customAttribution: ['Road geometry © OpenStreetMap contributors (ODbL)'],
      }),
      'bottom-right',
    );
    map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');
    map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');

    const store = useControlStore;
    const overlay = new MapboxOverlay({
      interleaved: true,
      layers: [],
      onClick: (info) => {
        const obj = info.object as { sid?: string; hazardId?: string } | null | undefined;
        if (!obj) return;
        if (info.layer?.id === 'vehicles' && obj.sid) store.getState().selectVehicle(obj.sid);
        else if (info.layer?.id === 'hazard-core' && obj.hazardId) {
          const h = obj as unknown as {
            hazardId: string;
            corridor: string;
            cw: string;
            tailChainageM: number;
            headChainageM: number;
          };
          store.getState().selectHazard(h.hazardId);
          store.getState().requestCamera({
            kind: 'queue',
            corridor: h.corridor,
            cw: h.cw,
            tailM: h.tailChainageM,
            headM: h.headChainageM,
          });
        }
      },
      onHover: (info) => {
        map.getCanvas().style.cursor = info.object ? 'pointer' : '';
      },
    });
    map.addControl(overlay);

    let beforeId: string | undefined;
    const onStyleData = () => {
      // isStyleLoaded() is false whenever tiles are in flight, so don't gate on it.
      try {
        const layers = map.getStyle().layers;
        beforeId = layers.find((l) => l.type === 'symbol')?.id;
        addBuildings(map, beforeId);
      } catch {
        /* style not ready yet: the next styledata event retries */
      }
    };
    map.on('styledata', onStyleData);
    map.on('load', () => {
      onStyleData();
      host.dataset.ready = 'true';
      cb.current.onMapError(null);
    });
    map.on('error', (e) => {
      const err = e.error as (Error & { status?: number }) | undefined;
      // Single tile failures are normal on flaky links; style or auth failures are not.
      if ((e as { sourceId?: string }).sourceId === undefined || err?.status === 403) {
        cb.current.onMapError(
          err?.status === 403
            ? 'The map imagery key was rejected for this site (HTTP 403).'
            : `The map style could not be loaded${err?.message ? `: ${err.message}` : ''}.`,
        );
      }
    });
    const userStop = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return;
      const st = store.getState();
      if (st.followMode !== 'off') st.setFollowMode('off');
    };
    map.on('dragstart', userStop);
    map.on('rotatestart', userStop);
    map.on('pitchstart', userStop);
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(host);

    // Camera requests (incident cards, clicks on hazards): fly to the queue, looking down the road.
    const apply = (req: CameraRequest) => {
      const c = corridorRef.current;
      if (req.kind === 'point') {
        map.flyTo({
          center: [req.lon, req.lat],
          zoom: Math.max(map.getZoom(), 15.5),
          pitch: 60,
          essential: true,
        });
        return;
      }
      const cw = c.id === req.corridor ? carriagewayOf(c, req.cw) : undefined;
      if (!cw) {
        pending.current = req;
        return;
      }
      const v = queueView((m) => pointAtChainage(cw, m), req.tailM, req.headM);
      if (reduceRef.current) map.jumpTo(v);
      else
        map.flyTo({
          ...v,
          padding: { top: 120, bottom: 150, left: 20, right: 20 },
          duration: 2800,
          curve: 1.5,
          essential: true,
        });
    };
    let lastNonce = store.getState().cameraRequest?.nonce ?? 0;
    const unsubCam = store.subscribe((s) => {
      const r = s.cameraRequest;
      if (r && r.nonce !== lastNonce) {
        lastNonce = r.nonce;
        apply(r);
      }
    });

    // Animation loop.
    let raf = 0;
    let lastT = performance.now();
    let lastPrune = 0;
    let lastFollow = 0;
    let lastDom = 0;
    let lastCapture = 0;
    let lastCommit = 0;
    let localOffset: number | null = null;
    let committedOffset: number | null = null;
    let chase: { lon: number; lat: number; bearing: number; pitch: number; zoom: number } | null =
      null;
    let missingSince = 0;
    let frameMsEma = 0;
    const frame = (tNow: number) => {
      raf = requestAnimationFrame(frame);
      const t0 = performance.now();
      const dtS = Math.min(0.1, (tNow - lastT) / 1000);
      lastT = tNow;
      const now = Date.now();
      const st = store.getState();
      const c = corridorRef.current;
      if (now - lastPrune > PRUNE_MS) {
        lastPrune = now;
        vehicleBook.prune(now);
        st.pruneWaves(now);
      }

      // Live data of this corridor.
      const liveHazardsAll = activeHazards(st.bands, now);
      if (now - lastCapture >= HISTORY_STEP_MS) {
        lastCapture = now;
        const withRoad = [];
        for (const t of vehicleBook.values()) {
          const r = renderVehicleOf(t, now);
          withRoad.push({ ...r, corridor: t.corridor, cw: t.cw });
        }
        history.capture({ tMs: now, vehicles: withRoad, hazards: liveHazardsAll });
      }

      // Replay clock: the store holds the committed value, the loop advances it smoothly.
      if (st.replayOffsetS !== committedOffset) {
        localOffset = st.replayOffsetS;
        committedOffset = st.replayOffsetS;
      }
      if (localOffset !== null && st.replayPlaying) {
        localOffset -= dtS * st.replaySpeed;
        if (localOffset <= 0) {
          localOffset = null;
          committedOffset = null;
          st.setReplay(null);
        }
      }
      if (now - lastCommit > 100 && localOffset !== committedOffset) {
        lastCommit = now;
        committedOffset = localOffset;
        store.setState({ replayOffsetS: localOffset });
      }

      let vehicles: RenderVehicle[];
      let hazards: HazardState[];
      let waves: Wave[];
      if (localOffset === null) {
        vehicles = [];
        for (const t of vehicleBook.values())
          if (t.corridor === c.id) vehicles.push(renderVehicleOf(t, now));
        hazards = liveHazardsAll.filter((h) => h.corridor === c.id);
        waves = st.waves.filter((w) => w.corridor === c.id);
      } else {
        const sample = history.sample(now - localOffset * 1000, c.id);
        vehicles = sample?.vehicles ?? [];
        hazards = sample?.hazards ?? [];
        waves = [];
      }
      const flows = Object.values(st.flows).filter(
        (f) => f.corridor === c.id && now - f.tMs < FLOW_MAX_AGE_MS,
      );

      // Camera.
      const selected = st.selectedSid ? vehicles.find((v) => v.sid === st.selectedSid) : undefined;
      if (st.followMode === 'vehicle') {
        if (selected) {
          missingSince = 0;
          if (!chase) {
            const cen = map.getCenter();
            chase = {
              lon: cen.lng,
              lat: cen.lat,
              bearing: map.getBearing(),
              pitch: map.getPitch(),
              zoom: map.getZoom(),
            };
          }
          const ahead = destinationPoint(
            selected.lat,
            selected.lon,
            selected.headingDeg,
            CHASE.aheadM,
          );
          const k = smoothingK(dtS, reduceRef.current ? 0.05 : CHASE.tauS);
          chase.lon += (ahead.lon - chase.lon) * k;
          chase.lat += (ahead.lat - chase.lat) * k;
          chase.bearing = lerpAngleDeg(chase.bearing, selected.headingDeg, k);
          chase.pitch += (CHASE.pitch - chase.pitch) * k;
          chase.zoom += (CHASE.zoom - chase.zoom) * k;
          map.jumpTo({
            center: [chase.lon, chase.lat],
            bearing: chase.bearing,
            pitch: chase.pitch,
            zoom: chase.zoom,
          });
        } else {
          chase = null;
          missingSince ||= now;
          if (now - missingSince > CHASE.lostGraceMs) {
            missingSince = 0;
            st.setFollowMode('auto');
          }
        }
      } else {
        chase = null;
        missingSince = 0;
        if (st.followMode === 'auto' && now - lastFollow > FOLLOW_CHECK_MS && !map.isMoving()) {
          lastFollow = now;
          const target = followTarget(hazards, vehicles);
          if (target && !insideInnerBox(map, target)) {
            map.easeTo({
              center: target,
              duration: reduceRef.current ? 0 : 1600,
              essential: false,
            });
          }
        }
      }

      const center = map.getCenter();
      overlay.setProps({
        layers: buildLayers({
          corridor: c,
          styleKind: st.styleKind,
          nowMs: now,
          zoom: map.getZoom(),
          latDeg: center.lat,
          reducedMotion: reduceRef.current,
          beforeId: beforeId && map.getLayer(beforeId) ? beforeId : undefined,
          hazards,
          flows,
          fog: st.fog[c.id],
          waves,
          vehicles,
          selectedSid: st.selectedSid,
          selectedHazardId: st.selectedHazardId,
        }),
      });
      frameMsEma = frameMsEma * 0.9 + (performance.now() - t0) * 0.1;
      if (now - lastDom > 500) {
        host.dataset.frameMs = frameMsEma.toFixed(1);
        lastDom = now;
        host.dataset.vehicles = String(vehicles.length);
        host.dataset.hazards = String(hazards.length);
        host.dataset.waves = String(st.waves.length);
        host.dataset.mode = localOffset === null ? 'live' : 'replay';
        host.dataset.follow = st.followMode;
        host.dataset.building3d = map.getLayer(BUILDINGS_LAYER) ? 'true' : 'false';
      }
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      unsubCam();
      ro.disconnect();
      map.off('styledata', onStyleData);
      try {
        map.removeControl(overlay);
      } catch {
        /* map already torn down */
      }
      overlay.finalize();
      map.remove();
      mapRef.current = null;
      delete host.dataset.ready;
    };
  }, []);

  // Style toggle.
  const lastStyle = useRef(styleUrl);
  useEffect(() => {
    if (styleUrl === lastStyle.current) return;
    lastStyle.current = styleUrl;
    mapRef.current?.setStyle(styleUrl);
  }, [styleUrl]);

  // Corridor change: fly there, then confine tiles to the new area.
  useEffect(() => {
    const map = mapRef.current;
    const prev = corridorRef.current;
    corridorRef.current = corridor;
    if (!map || prev.id === corridor.id) return;
    const view = viewForCorridor(corridor, hostRef.current?.clientHeight ?? 700);
    map.setMaxBounds(null);
    const settle = () => map.setMaxBounds(boundsFor(corridorRef.current));
    map.once('moveend', settle);
    if (reduceRef.current) map.jumpTo(view);
    else map.flyTo({ ...view, speed: 1.6, curve: 1.4, essential: true });
    const p = pending.current;
    if (p && p.kind === 'queue' && p.corridor === corridor.id) {
      pending.current = null;
      const cw = carriagewayOf(corridor, p.cw);
      if (cw) {
        const v = queueView((m) => pointAtChainage(cw, m), p.tailM, p.headM);
        map.once('moveend', () => map.flyTo({ ...v, duration: 2400, essential: true }));
      }
    }
  }, [corridor]);

  // maplibre's own stylesheet sets `position: relative` on the container (and unlayered CSS beats
  // Tailwind's layers), so the absolutely positioned wrapper gives the map its size.
  return (
    <div className="absolute inset-0 bg-mist-100">
      <div
        ref={hostRef}
        data-testid="control-map"
        role="application"
        aria-label="Live corridor map. Drag to pan, scroll to zoom, right-drag to rotate and tilt. Click a vehicle to follow it."
        style={{ width: '100%', height: '100%' }}
      />
    </div>
  );
}

/** Extruded 3D buildings from the style's own vector source (when it has a buildings layer). */
function addBuildings(map: MapLibreMap, beforeId: string | undefined): void {
  try {
    if (map.getLayer(BUILDINGS_LAYER)) return;
    const style = map.getStyle();
    const ref = style.layers.find(
      (l) =>
        'source-layer' in l && (l as { 'source-layer'?: string })['source-layer'] === 'buildings',
    ) as { source?: string } | undefined;
    if (!ref?.source || !map.getSource(ref.source)) return;
    const satellite = Boolean(map.getSource('awsImagery'));
    map.addLayer(
      {
        id: BUILDINGS_LAYER,
        type: 'fill-extrusion',
        source: ref.source,
        'source-layer': 'buildings',
        minzoom: 14,
        filter: ['all', ['==', ['get', 'kind'], 'building'], ['==', ['geometry-type'], 'Polygon']],
        paint: {
          'fill-extrusion-color': satellite ? '#dfe5ee' : '#e4e9f1',
          'fill-extrusion-height': [
            'to-number',
            ['get', 'height'],
            ['to-number', ['get', 'render_height'], 8],
          ],
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': satellite ? 0.82 : 0.92,
          'fill-extrusion-vertical-gradient': true,
        },
      },
      beforeId && map.getLayer(beforeId) ? beforeId : undefined,
    );
  } catch {
    /* style without a usable buildings source: the flat map is fine */
  }
}

function followTarget(
  hazards: ReadonlyArray<{ lon: number; lat: number }>,
  vehicles: ReadonlyArray<{ lon: number; lat: number }>,
): [number, number] | null {
  const h = hazards[0];
  if (h) return [h.lon, h.lat];
  if (vehicles.length === 0) return null;
  let lon = 0;
  let lat = 0;
  for (const v of vehicles) {
    lon += v.lon;
    lat += v.lat;
  }
  return [lon / vehicles.length, lat / vehicles.length];
}

/** True when the point sits inside the middle 60% of the canvas (no need to recentre). */
function insideInnerBox(map: MapLibreMap, p: [number, number]): boolean {
  const s = map.project(p);
  const { clientWidth: w, clientHeight: h } = map.getCanvas();
  return s.x > w * 0.2 && s.x < w * 0.8 && s.y > h * 0.2 && s.y < h * 0.8;
}

/**
 * @deck.gl/mapbox 9.4 still reads `map.transform.height` (removed in MapLibre GL 6) to scale the
 * near and far clip planes. Provide the one value it needs, in CSS pixels, until deck.gl catches up.
 */
function shimMapTransform(map: MapLibreMap): void {
  if ((map as unknown as { transform?: unknown }).transform !== undefined) return;
  Object.defineProperty(map, 'transform', {
    configurable: true,
    get: () => {
      const canvas = map.getCanvas();
      return { width: canvas.clientWidth, height: canvas.clientHeight, elevation: undefined };
    },
  });
}
