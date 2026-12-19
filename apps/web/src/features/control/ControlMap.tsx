/**
 * MapLibre map (light or satellite), tilted in 3D, with extruded buildings from the style and the
 * deck.gl overlay (MapboxOverlay, interleaved) drawn by one animation loop. The loop reads live data
 * straight from the stores (no React renders per frame), drives the camera (vehicle chase,
 * auto-follow of new hazards, the Ghost Fleet focus) and tears everything down on unmount.
 *
 * Two views: the nodal zone (outline + every street) and the Yamuna Expressway (Ghost Fleet road).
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
  bboxView,
  expandBbox,
  fleetRange,
  isVirtual,
  lerpAngleDeg,
  queueView,
  renderVehicleOf,
  smoothingK,
  stretchView,
  warnedSids,
  type CameraView,
  type RenderVehicle,
} from './geometry';
import { GHOST_CORRIDOR, GHOST_CW, GHOST_WINDOW_M } from './ghostFleet';
import { buildLayers, type ZoneOverlay } from './layers';
import { activeHazards, useControlStore, type CameraRequest, type ViewId } from './store';
import { corridorOf, vehicleBook } from './vehicles';
import { inZone, type Zone } from './zone';

/**
 * MapLibre 6 loads its worker through `new URL(..., import.meta.url)`, which Vite does not follow
 * inside a pre-bundled or chunked dependency: point it at the emitted worker file explicitly.
 */
setWorkerUrl(workerUrl);

/** Tiles outside the view's bbox + this margin are never requested. */
export const BOUNDS_MARGIN_M = 4000;
const PRUNE_MS = 2000;
const FLOW_MAX_AGE_MS = 10 * 60_000;
const BUILDINGS_LAYER = 'kk-buildings-3d';
/** Ghost Fleet focus: fit the camera to the fleet once this many virtual vehicles are on the map. */
const FLEET_FOCUS_MIN = 20;
/** Chase camera: how far ahead of the vehicle the view is centred, pitch and zoom. */
const CHASE = { aheadM: 45, pitch: 66, zoom: 17.4, tauS: 0.45, lostGraceMs: 4000 } as const;

interface Props {
  zone: Zone | null;
  yamuna: Corridor | null;
  zoneLabel: string;
  /** Style descriptor URL, or an inline style object (blank style for offline tests). */
  styleUrl: string | StyleSpecification;
  onMapError(message: string | null): void;
}

interface ViewGeo {
  id: ViewId;
  bbox: [number, number, number, number];
  camera(w: number, h: number): CameraView;
}

function viewGeo(view: ViewId, zone: Zone | null, yamuna: Corridor | null): ViewGeo | null {
  if (view === 'zone' && zone) {
    return { id: 'zone', bbox: zone.bbox, camera: (w, h) => bboxView(zone.bbox, w, h, 52, -14) };
  }
  if (view === 'yamuna' && yamuna) {
    const cw = carriagewayOf(yamuna, GHOST_CW) ?? yamuna.carriageways[0]!;
    return {
      id: 'yamuna',
      bbox: yamuna.bbox,
      camera: (_w, h) =>
        stretchView(
          (m) => pointAtChainage(cw, m),
          GHOST_WINDOW_M[0] - 1500,
          GHOST_WINDOW_M[1] + 1000,
          h,
        ),
    };
  }
  return null;
}

function boundsFor(bbox: [number, number, number, number]): LngLatBoundsLike {
  const [w, s, e, n] = expandBbox(bbox, BOUNDS_MARGIN_M);
  return [
    [w, s],
    [e, n],
  ];
}

export function ControlMap({ zone, yamuna, zoneLabel, styleUrl, onMapError }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const geo = useRef({ zone, yamuna, zoneLabel });
  const styleRef = useRef(styleUrl);
  const reduceMotion = usePrefersReducedMotion();
  const reduceRef = useRef(reduceMotion);
  const cb = useRef({ onMapError });
  const shownView = useRef<ViewId | null>(null);

  useEffect(() => {
    reduceRef.current = reduceMotion;
    cb.current = { onMapError };
    styleRef.current = styleUrl;
    geo.current = { zone, yamuna, zoneLabel };
  });

  // Create the map once; everything else is driven by the stores and by the effects below.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const store = useControlStore;
    const startView =
      viewGeo(store.getState().view, geo.current.zone, geo.current.yamuna) ??
      viewGeo('zone', geo.current.zone, geo.current.yamuna) ??
      viewGeo('yamuna', geo.current.zone, geo.current.yamuna);
    if (!startView) return;
    shownView.current = startView.id;
    const cam = startView.camera(host.clientWidth || 1000, host.clientHeight || 700);
    let map: MapLibreMap;
    try {
      map = new MapLibreMap({
        container: host,
        style: styleRef.current,
        center: cam.center,
        zoom: cam.zoom,
        bearing: cam.bearing,
        pitch: cam.pitch,
        maxPitch: 75,
        maxBounds: boundsFor(startView.bbox),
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
        compact: true,
        customAttribution: ['Road geometry © OpenStreetMap contributors (ODbL)'],
      }),
      'bottom-right',
    );
    map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');
    map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-right');

    const overlay = new MapboxOverlay({
      interleaved: true,
      layers: [],
      onClick: (info) => {
        const obj = info.object as
          { sid?: string; v?: { sid: string }; hazardId?: string } | null | undefined;
        if (!obj) return;
        const sid =
          info.layer?.id === 'veh-dot'
            ? obj.v?.sid
            : info.layer?.id === 'vehicles'
              ? obj.sid
              : undefined;
        if (sid) store.getState().selectVehicle(sid);
        else if (info.layer?.id === 'hazard-core' && obj.hazardId) {
          const h = obj as unknown as HazardState;
          store.getState().selectHazard(h.hazardId);
          store
            .getState()
            .requestCamera({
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
      if (st.followMode === 'vehicle') st.setFollowMode('off');
    };
    map.on('dragstart', userStop);
    map.on('rotatestart', userStop);
    map.on('pitchstart', userStop);
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(host);

    const fly = (
      v: CameraView | { center: [number, number]; zoom: number; bearing?: number; pitch?: number },
      durationMs = 2600,
    ) => {
      if (reduceRef.current) map.jumpTo(v);
      else map.flyTo({ ...v, duration: durationMs, curve: 1.42, essential: true });
    };

    // Tiles are confined to the current view's area once a flight ends (only the latest flight).
    let flightTok = 0;
    const confineAfterFlight = () => {
      const tok = ++flightTok;
      map.setMaxBounds(null);
      map.once('moveend', () => {
        if (tok !== flightTok) return;
        const g = viewGeo(store.getState().view, geo.current.zone, geo.current.yamuna);
        if (g) map.setMaxBounds(boundsFor(g.bbox));
      });
    };

    /** Switch views: fly there, then confine tiles to the new area. */
    const showView = (id: ViewId) => {
      const g = viewGeo(id, geo.current.zone, geo.current.yamuna);
      if (!g) return false;
      shownView.current = id;
      confineAfterFlight();
      const far =
        map.getZoom() < 8 ||
        !insideBox(map.getCenter().toArray() as [number, number], expandBbox(g.bbox, 20_000));
      fly(g.camera(host.clientWidth, host.clientHeight), far ? 3600 : 2200);
      return true;
    };

    // Camera requests (incident cards, clicks on hazards, Ghost Fleet): fly to the target.
    let pending: CameraRequest | null = null;
    const apply = (req: CameraRequest): boolean => {
      if (req.kind === 'view') return showView(store.getState().view);
      if (req.kind === 'point') {
        fly({ center: [req.lon, req.lat], zoom: Math.max(map.getZoom(), 15.5), pitch: 60 });
        return true;
      }
      const c = corridorOf(req.corridor);
      const cw = c ? carriagewayOf(c, req.cw) : undefined;
      if (!cw) return false;
      const pointAt = (m: number) => pointAtChainage(cw, Math.min(cw.lengthM, Math.max(0, m)));
      shownView.current = store.getState().view;
      confineAfterFlight();
      if (req.kind === 'queue') fly(queueView(pointAt, Math.max(0, req.tailM), req.headM), 2800);
      else fly(stretchView(pointAt, req.fromM, req.toM, host.clientHeight), 3000);
      return true;
    };
    let lastNonce = store.getState().cameraRequest?.nonce ?? 0;
    const onCamera = (r: CameraRequest | null) => {
      if (r && r.nonce !== lastNonce) {
        lastNonce = r.nonce;
        pending = apply(r) ? null : r;
      }
    };
    let lastView = store.getState().view;
    const unsub = store.subscribe((s) => {
      if (s.view !== lastView) {
        lastView = s.view;
        // A camera request in the same update (e.g. Ghost Fleet focus) wins over the view's default.
        if (!(s.cameraRequest && s.cameraRequest.nonce !== lastNonce)) showView(s.view);
      }
      onCamera(s.cameraRequest);
    });
    onCamera(store.getState().cameraRequest);

    // Animation loop.
    let raf = 0;
    let lastT = performance.now();
    let lastPrune = 0;
    let lastDom = 0;
    let chase: { lon: number; lat: number; bearing: number; pitch: number; zoom: number } | null =
      null;
    let missingSince = 0;
    let frameMsEma = 0;
    const seenHazards = new Set<string>();
    let hazardsPrimed = false;
    const frame = (tNow: number) => {
      raf = requestAnimationFrame(frame);
      const t0 = performance.now();
      const dtS = Math.min(0.1, (tNow - lastT) / 1000);
      lastT = tNow;
      const now = Date.now();
      const st = store.getState();
      const { zone: z, yamuna: y, zoneLabel: label } = geo.current;
      if (now - lastPrune > PRUNE_MS) {
        lastPrune = now;
        vehicleBook.prune(now);
        st.pruneWaves(now);
      }
      if (pending) {
        const p = pending;
        pending = null;
        if (!apply(p)) pending = p;
      }
      // The view's geometry may arrive after the map: show it once it does.
      if (shownView.current !== st.view && viewGeo(st.view, z, y) && !map.isMoving())
        showView(st.view);

      const inView = (corridor: string, lon: number, lat: number) =>
        st.view === 'yamuna'
          ? corridor === GHOST_CORRIDOR
          : z
            ? inZone(z, corridor, lon, lat)
            : corridor !== GHOST_CORRIDOR;

      const vehicles: RenderVehicle[] = [];
      for (const t of vehicleBook.values()) {
        const r = renderVehicleOf(t, now);
        if (inView(t.corridor, r.lon, r.lat)) vehicles.push(r);
      }
      const hazards = activeHazards(st.bands, now).filter((h) => inView(h.corridor, h.lon, h.lat));
      const waves = st.waves.filter((w) =>
        st.view === 'yamuna' ? w.corridor === GHOST_CORRIDOR : w.corridor !== GHOST_CORRIDOR,
      );
      const flows = Object.values(st.flows).filter(
        (f) =>
          now - f.tMs < FLOW_MAX_AGE_MS &&
          (st.view === 'yamuna' ? f.corridor === GHOST_CORRIDOR : f.corridor !== GHOST_CORRIDOR),
      );
      const fogs = Object.values(st.fog).filter((f) =>
        st.view === 'yamuna' ? f.corridor === GHOST_CORRIDOR : z?.corridorIds.includes(f.corridor),
      );
      const warned = warnedSids(vehicles, hazards);

      // Camera: vehicle chase.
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
      }

      // Ghost Fleet focus: once the fleet is on the map, fit the camera to it (once per start).
      if (st.fleetFocusPending && st.view === 'yamuna' && st.followMode !== 'vehicle') {
        const fleet = vehicles.filter(
          (v) => isVirtual(v) && v.corridor === GHOST_CORRIDOR && v.cw === GHOST_CW,
        );
        const range =
          fleet.length >= FLEET_FOCUS_MIN ? fleetRange(fleet.map((v) => v.chainageM)) : null;
        if (range) {
          st.setFleetFocusPending(false);
          st.requestCamera(
            {
              kind: 'stretch',
              corridor: GHOST_CORRIDOR,
              cw: GHOST_CW,
              fromM: range[0],
              toM: range[1],
            },
            true,
          );
        }
      }

      // Auto-follow incidents: fly to each NEW hazard (hazards already there on load don't move the camera).
      const fresh = hazards.filter((h) => !seenHazards.has(h.hazardId));
      for (const h of fresh) seenHazards.add(h.hazardId);
      if (!hazardsPrimed) {
        if (st.snapshot.state === 'ok' || st.lastMessageMs !== null) hazardsPrimed = true;
      } else if (fresh.length > 0 && st.followMode === 'auto' && !st.fleetFocusPending) {
        const h = fresh[fresh.length - 1]!;
        st.selectHazard(h.hazardId);
        st.requestCamera(
          {
            kind: 'queue',
            corridor: h.corridor,
            cw: h.cw,
            tailM: h.tailChainageM - 400,
            headM: h.headChainageM + 100,
          },
          true,
        );
      }

      const center = map.getCenter();
      const zoneOverlay: ZoneOverlay | null =
        st.view === 'zone' && z
          ? {
              ring: z.ring,
              streets:
                z.streets.length > 0
                  ? z.streets
                  : z.corridorIds.flatMap(
                      (id) =>
                        corridorOf(id)?.carriageways.map((c) => c.coords as [number, number][]) ??
                        [],
                    ),
              label,
            }
          : null;
      overlay.setProps({
        layers: buildLayers({
          corridorOf,
          roads: st.view === 'yamuna' && y ? [y] : [],
          zone: zoneOverlay,
          showKmTicks: st.view === 'yamuna',
          styleKind: st.styleKind,
          nowMs: now,
          zoom: map.getZoom(),
          latDeg: center.lat,
          reducedMotion: reduceRef.current,
          beforeId: beforeId && map.getLayer(beforeId) ? beforeId : undefined,
          hazards,
          flows,
          fogs,
          waves,
          vehicles,
          warned,
          selectedSid: st.selectedSid,
          selectedHazardId: st.selectedHazardId,
        }),
      });
      frameMsEma = frameMsEma * 0.9 + (performance.now() - t0) * 0.1;
      if (now - lastDom > 500) {
        lastDom = now;
        host.dataset.frameMs = frameMsEma.toFixed(1);
        host.dataset.vehicles = String(vehicles.length);
        host.dataset.hazards = String(hazards.length);
        host.dataset.waves = String(waves.length);
        host.dataset.view = st.view;
        host.dataset.follow = st.followMode;
        host.dataset.building3d = map.getLayer(BUILDINGS_LAYER) ? 'true' : 'false';
      }
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      unsub();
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

  return (
    <div className="absolute inset-0 bg-mist-100">
      <div
        ref={hostRef}
        data-testid="control-map"
        role="application"
        aria-label="Live map of protected vehicles. Drag to pan, scroll to zoom, right-drag to rotate and tilt. Click a vehicle to follow it."
        style={{ width: '100%', height: '100%' }}
      />
    </div>
  );
}

function insideBox(p: [number, number], b: [number, number, number, number]): boolean {
  return p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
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
