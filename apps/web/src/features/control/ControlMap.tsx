/**
 * MapLibre map (satellite or light), tilted along the corridor, with the deck.gl overlay
 * (MapboxOverlay, interleaved) drawn by one animation loop. The loop reads live data straight from
 * the stores (no React renders per frame) and tears everything down on unmount.
 */
import { MapboxOverlay } from '@deck.gl/mapbox';
import { pointAtChainage } from '@kk/core/geo';
import type { Corridor } from '@kk/core/protocol';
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
import { corridorView, expandBbox, type CameraView } from './geometry';
import { buildLayers } from './layers';
import { activeHazards, useControlStore } from './store';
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

export interface FocusRequest {
  lat: number;
  lon: number;
  nonce: number;
}

interface Props {
  corridor: Corridor;
  /** Style descriptor URL, or an inline style object (blank style for offline tests). */
  styleUrl: string | StyleSpecification;
  focus: FocusRequest | null;
  onUserMoved(): void;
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

export function ControlMap({ corridor, styleUrl, focus, onUserMoved, onMapError }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const corridorRef = useRef(corridor);
  const reduceMotion = usePrefersReducedMotion();
  const reduceRef = useRef(reduceMotion);
  const initialStyle = useRef(styleUrl);
  const cb = useRef({ onUserMoved, onMapError });

  useEffect(() => {
    reduceRef.current = reduceMotion;
    cb.current = { onUserMoved, onMapError };
  });

  // Create the map once; everything else is driven by props through the effects below.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const startCorridor = corridorRef.current;
    const view = viewForCorridor(startCorridor, host.clientHeight || 700);
    let map: MapLibreMap;
    try {
      map = new MapLibreMap({
        container: host,
        style: initialStyle.current,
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
      (window as unknown as { __kkControlMap?: MapLibreMap }).__kkControlMap = map;
    }
    map.addControl(
      new AttributionControl({ compact: false, customAttribution: corridorAttribution() }),
      'bottom-right',
    );
    map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');
    map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');

    const overlay = new MapboxOverlay({ interleaved: true, layers: [] });
    map.addControl(overlay);

    let beforeId: string | undefined;
    const findLabelLayer = () => {
      if (!map.isStyleLoaded()) return;
      beforeId = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
    };
    map.on('styledata', findLabelLayer);
    map.on('load', () => {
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
      if (e.originalEvent) cb.current.onUserMoved();
    };
    map.on('dragstart', userStop);
    map.on('rotatestart', userStop);
    map.on('pitchstart', userStop);

    // Animation loop.
    let raf = 0;
    let lastPrune = 0;
    let lastFollow = 0;
    let lastDom = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const now = Date.now();
      const st = useControlStore.getState();
      const c = corridorRef.current;
      if (now - lastPrune > PRUNE_MS) {
        lastPrune = now;
        vehicleBook.prune(now);
        st.pruneWaves(now);
      }
      const vehicles = [];
      for (const t of vehicleBook.values()) if (t.corridor === c.id) vehicles.push(t);
      const hazards = activeHazards(st.bands, now, c.id);
      const flows = Object.values(st.flows).filter(
        (f) => f.corridor === c.id && now - f.tMs < FLOW_MAX_AGE_MS,
      );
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
          waves: st.waves.filter((w) => w.corridor === c.id),
          vehicles,
        }),
      });
      if (now - lastDom > 500) {
        lastDom = now;
        host.dataset.vehicles = String(vehicles.length);
        host.dataset.hazards = String(hazards.length);
        host.dataset.waves = String(st.waves.length);
      }
      if (st.follow && now - lastFollow > FOLLOW_CHECK_MS && !map.isMoving()) {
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
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      map.off('styledata', findLabelLayer);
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
  }, [corridor]);

  // Focus request from the incident feed.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focus) return;
    const target = {
      center: [focus.lon, focus.lat] as [number, number],
      zoom: Math.max(map.getZoom(), 15.2),
    };
    if (reduceRef.current) map.jumpTo(target);
    else map.flyTo({ ...target, speed: 1.4, essential: true });
  }, [focus]);

  // maplibre's own stylesheet sets `position: relative` on the container (and unlayered CSS beats
  // Tailwind's layers), so the absolutely positioned wrapper gives the map its size.
  return (
    <div className="absolute inset-0 bg-mist-100">
      <div
        ref={hostRef}
        data-testid="control-map"
        role="application"
        aria-label="Live corridor map. Drag to pan, scroll to zoom, right-drag to rotate and tilt."
        style={{ width: '100%', height: '100%' }}
      />
    </div>
  );
}

function corridorAttribution(): string[] {
  return ['Road geometry © OpenStreetMap contributors (ODbL)'];
}

function followTarget(
  hazards: ReadonlyArray<{ lon: number; lat: number }>,
  vehicles: ReadonlyArray<{ to: { lon: number; lat: number } }>,
): [number, number] | null {
  const h = hazards[0];
  if (h) return [h.lon, h.lat];
  if (vehicles.length === 0) return null;
  let lon = 0;
  let lat = 0;
  for (const v of vehicles) {
    lon += v.to.lon;
    lat += v.to.lat;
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
