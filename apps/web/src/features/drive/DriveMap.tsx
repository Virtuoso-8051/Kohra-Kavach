/**
 * Navigation-style live map for Drive mode: light basemap, tilted camera that follows the phone's
 * position and heading, the corridor, my snapped position, the queue tail of the hazard ahead and
 * the stretch of road between us (coloured by alert level). Loaded lazily (MapLibre is large).
 */
import { carriagewayOf, pointAtChainage, slicePolyline } from '@kk/core/geo';
import type { AlertLevel, Corridor } from '@kk/core/protocol';
import {
  AttributionControl,
  Map as MapLibreMap,
  setWorkerUrl,
  type GeoJSONSource,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useEffect, useRef, useState } from 'react';
import { usePrefersReducedMotion } from '../../lib/hooks';

setWorkerUrl(workerUrl);

const BLANK: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef1ee' } }],
};

const LEVEL_COLOR: Record<AlertLevel, string> = {
  NONE: '#2f7d5b',
  ADVISORY: '#b7791f',
  WARNING: '#d9822b',
  CRITICAL: '#c53030',
};

export interface DriveMapProps {
  corridor: Corridor;
  styleUrl: string | null;
  /** Raw GPS position and heading (deg, null when unknown). */
  me: { lat: number; lon: number; headingDeg: number | null } | null;
  /** My matched carriageway and chainage (null off the road). */
  matched: { cw: string; chainageM: number; bearingDeg: number } | null;
  /** Queue tail ahead on my carriageway. */
  tailChainageM: number | null;
  level: AlertLevel;
  speedMps: number;
}

type Feature = GeoJSON.Feature<GeoJSON.Geometry>;
const fc = (features: Feature[]): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features,
});

export default function DriveMap(props: DriveMapProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const reduce = usePrefersReducedMotion();
  const lastCam = useRef(0);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const [w, s, e, n] = props.corridor.bbox;
    let map: MapLibreMap;
    try {
      map = new MapLibreMap({
        container: host,
        style: props.styleUrl ?? BLANK,
        center: [(w + e) / 2, (s + n) / 2],
        zoom: 15,
        pitch: 55,
        maxPitch: 70,
        interactive: false,
        attributionControl: false,
        pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
      });
    } catch {
      setFailed(true);
      return;
    }
    mapRef.current = map;
    map.addControl(
      new AttributionControl({ compact: true, customAttribution: ['Road © OpenStreetMap (ODbL)'] }),
    );
    let fellBack = false;
    map.on('error', (ev) => {
      const status = (ev.error as { status?: number } | undefined)?.status;
      // Style or key failure: keep working on a blank background with our own layers.
      if (!fellBack && !map.isStyleLoaded() && (status === 401 || status === 403 || !status)) {
        fellBack = true;
        map.setStyle(BLANK);
      }
    });
    const addLayers = () => {
      if (map.getSource('kk-corridor')) return;
      map.addSource('kk-corridor', {
        type: 'geojson',
        data: fc(
          props.corridor.carriageways.map((c) => ({
            type: 'Feature',
            properties: { cw: c.id },
            geometry: { type: 'LineString', coordinates: c.coords.map((p) => [p[0], p[1]]) },
          })),
        ),
      });
      map.addSource('kk-route', { type: 'geojson', data: fc([]) });
      map.addSource('kk-points', { type: 'geojson', data: fc([]) });
      map.addLayer({
        id: 'kk-corridor',
        type: 'line',
        source: 'kk-corridor',
        paint: { 'line-color': '#5b6b7a', 'line-width': 4, 'line-opacity': 0.45 },
      });
      map.addLayer({
        id: 'kk-route',
        type: 'line',
        source: 'kk-route',
        layout: { 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': 9, 'line-opacity': 0.9 },
      });
      map.addLayer({
        id: 'kk-points',
        type: 'circle',
        source: 'kk-points',
        paint: {
          'circle-radius': ['get', 'r'],
          'circle-color': ['get', 'color'],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 3,
        },
      });
      setReady(true);
    };
    map.on('style.load', () => {
      setReady(false);
      addLayers();
    });
    map.on('load', addLayers);
    return () => {
      map.remove();
      mapRef.current = null;
    };
    // The map is created once per corridor/style.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.corridor, props.styleUrl]);

  const { me, matched, tailChainageM, level, speedMps, corridor } = props;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !me) return;
    const cw = matched ? carriagewayOf(corridor, matched.cw) : undefined;
    const points: Feature[] = [];
    const route: Feature[] = [];
    if (cw && matched && tailChainageM !== null && tailChainageM > matched.chainageM) {
      const line = slicePolyline(cw, matched.chainageM, tailChainageM);
      route.push({
        type: 'Feature',
        properties: { color: LEVEL_COLOR[level] },
        geometry: { type: 'LineString', coordinates: line.coords.map((p) => [p[0], p[1]]) },
      });
      const tail = pointAtChainage(cw, tailChainageM);
      points.push({
        type: 'Feature',
        properties: { color: LEVEL_COLOR[level === 'NONE' ? 'ADVISORY' : level], r: 10 },
        geometry: { type: 'Point', coordinates: [tail.lon, tail.lat] },
      });
    }
    const snapped = cw && matched ? pointAtChainage(cw, matched.chainageM) : null;
    points.push({
      type: 'Feature',
      properties: { color: '#1d4ed8', r: 9 },
      geometry: {
        type: 'Point',
        coordinates: snapped ? [snapped.lon, snapped.lat] : [me.lon, me.lat],
      },
    });
    (map.getSource('kk-route') as GeoJSONSource | undefined)?.setData(fc(route));
    (map.getSource('kk-points') as GeoJSONSource | undefined)?.setData(fc(points));

    // Camera: follow, heading-up when the heading is trustworthy, otherwise the road's direction.
    const now = performance.now();
    if (now - lastCam.current < 900) return;
    lastCam.current = now;
    const bearing =
      me.headingDeg !== null && speedMps >= 1
        ? me.headingDeg
        : (matched?.bearingDeg ?? map.getBearing());
    map.easeTo({
      center: snapped ? [snapped.lon, snapped.lat] : [me.lon, me.lat],
      bearing,
      pitch: 55,
      zoom: speedMps > 5 ? 16 : 17.3,
      duration: reduce ? 0 : 900,
      padding: { top: 0, bottom: 80, left: 0, right: 0 },
    });
  }, [ready, me, matched, tailChainageM, level, speedMps, corridor, reduce]);

  return (
    <div
      className="relative mt-2 h-[clamp(150px,26svh,280px)] overflow-hidden rounded-[6px] border border-d-border bg-d-surface"
      data-testid="drive-map"
      data-ready={ready ? 'yes' : 'no'}
    >
      <div className="absolute inset-0">
        <div
          ref={hostRef}
          role="img"
          aria-label="Map of the road ahead with your position and the stopped traffic"
          style={{ width: '100%', height: '100%' }}
        />
      </div>
      {failed && (
        <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-[14px] text-d-muted">
          Map unavailable on this device (WebGL). Alerts work without it.
        </p>
      )}
    </div>
  );
}
