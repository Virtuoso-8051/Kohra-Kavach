/**
 * Full-screen navigation map for Drive mode (v3, map-first). Light basemap (night: dark scheme)
 * with a satellite toggle, the corridor with my carriageway highlighted, a tilted heading-up camera
 * that follows my vehicle every animation frame, my vehicle as a 3D arrow, other Kohra Kavach
 * vehicles from live telemetry as dots (dead-reckoned along the road between 1 Hz updates), the
 * queue tail of the hazard ahead as a pulsing red sphere and the road between us coloured by alert
 * level. Loaded lazily (MapLibre is large). All geometry comes from @kk/core.
 */
import { carriagewayOf, pointAtChainage, slicePolyline } from '@kk/core/geo';
import type { AlertLevel, Corridor } from '@kk/core/protocol';
import { Layers, LocateFixed } from 'lucide-react';
import {
  AttributionControl,
  Map as MapLibreMap,
  Marker,
  setWorkerUrl,
  type GeoJSONSource,
  type PaddingOptions,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useEffect, useRef, useState } from 'react';
import { distanceParts } from '../../lib/format';
import type { Lang } from '../../lib/i18n';
import { useTrafficStore } from '../../live/traffic';
import { ds } from './strings';
import './drive.css';

setWorkerUrl(workerUrl);

const blank = (color: string): StyleSpecification => ({
  version: 8,
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': color } }],
});
const BLANK = blank('#e9eef0');
const BLANK_NIGHT = blank('#121821');

export const LEVEL_COLOR: Record<AlertLevel, string> = {
  NONE: '#16a34a',
  ADVISORY: '#2563eb',
  WARNING: '#f08c00',
  CRITICAL: '#e5484d',
};

const MY_ROAD = '#2f6fed';
const OTHER_ROAD = '#9aa6b5';
/** Pitch of the navigation camera (degrees). */
const NAV_PITCH = 60;

export interface DriveMapProps {
  corridor: Corridor;
  /** Basemap style (null: blank background with our own layers, e.g. the offline loopback mode). */
  styleUrl: string | null;
  satelliteUrl: string | null;
  running: boolean;
  /** Raw GPS position and heading (deg, null when unknown). */
  me: { lat: number; lon: number; headingDeg: number | null } | null;
  /** My matched carriageway and (extrapolated) chainage; null off the road. */
  matched: { cw: string; chainageM: number; bearingDeg: number } | null;
  speedMps: number;
  /** Queue tail ahead on my carriageway. */
  tailChainageM: number | null;
  gapM: number | null;
  level: AlertLevel;
  lang: Lang;
  /** Overlay footprint, for the camera padding and the auto-zoom that keeps the queue in view. */
  obstruct: Obstruction;
  night: boolean;
}

type Feature = GeoJSON.Feature<GeoJSON.Geometry>;
const fc = (features: Feature[]): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features,
});
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const angleDiff = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

function el(html: string): HTMLDivElement {
  const d = document.createElement('div');
  d.innerHTML = html.trim();
  return d.firstElementChild as HTMLDivElement;
}

const ME_HTML = `
<div class="kk-me" data-testid="map-me" aria-hidden="true">
  <span class="kk-me-halo"></span>
  <span class="kk-me-shadow"></span>
  <svg class="kk-me-arrow" viewBox="0 0 64 64" width="56" height="56">
    <defs>
      <linearGradient id="kk-me-l" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#7cb6ff"/><stop offset="1" stop-color="#2f6fed"/>
      </linearGradient>
      <linearGradient id="kk-me-r" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#2a5fd6"/><stop offset="1" stop-color="#14389a"/>
      </linearGradient>
    </defs>
    <path d="M32 3 L56 58 L32 45 L8 58 Z" fill="#fff" stroke="#fff" stroke-width="7" stroke-linejoin="round"/>
    <path d="M32 3 L32 45 L8 58 Z" fill="url(#kk-me-l)"/>
    <path d="M32 3 L56 58 L32 45 Z" fill="url(#kk-me-r)"/>
  </svg>
</div>`;

const VEH_HTML = `
<div class="kk-veh" data-testid="map-vehicle" data-kind="ahead">
  <span class="kk-veh-shadow"></span>
  <span class="kk-veh-ring"></span>
  <span class="kk-veh-ball"></span>
  <span class="kk-veh-label"></span>
</div>`;

const TAIL_HTML = `
<div class="kk-veh kk-tail" data-testid="map-tail" data-kind="stopped">
  <span class="kk-veh-shadow"></span>
  <span class="kk-veh-ring"></span>
  <span class="kk-veh-ring kk-veh-ring-2"></span>
  <span class="kk-veh-ball"></span>
  <span class="kk-veh-label"></span>
</div>`;

interface VehState {
  marker: Marker;
  el: HTMLDivElement;
  label: HTMLSpanElement;
  r: number | null;
  lat: number;
  lon: number;
  kind: string;
  text: string;
}

/** Screen space (px) covered by the overlays: banner above (or on the left in landscape), strip below. */
export interface Obstruction {
  top: number;
  bottom: number;
  left: number;
}

/**
 * Camera padding that puts my arrow low in the clear part of the screen (between the banner and
 * the bottom strip), so most of the visible road is the road ahead.
 */
function navPadding(w: number, h: number, o: Obstruction): PaddingOptions {
  const top = clamp(o.top, 0, h * 0.7);
  const bottom = clamp(o.bottom, 0, h * 0.5);
  const clear = Math.max(40, h - top - bottom);
  const desiredY = top + clear * 0.74;
  const padBottom = bottom;
  const padTop = clamp(2 * desiredY - h + padBottom, 0, h - padBottom - 20);
  return {
    top: Math.round(padTop),
    bottom: Math.round(padBottom),
    left: Math.round(clamp(o.left, 0, w * 0.6)),
    right: 0,
  };
}

function overviewPadding(w: number, h: number, o?: Obstruction): PaddingOptions {
  if (!o || (o.top === 0 && o.bottom === 0))
    return {
      top: Math.round(h * 0.28),
      bottom: Math.round(h * 0.26),
      left: Math.round(w * 0.12),
      right: Math.round(w * 0.12),
    };
  // Fit the road into the clear area between the overlays (keep at least 80 px of map).
  const top = Math.min(o.top + 24, h * 0.6);
  const bottom = Math.min(o.bottom + 24, Math.max(0, h - top - 80));
  const left = Math.min(o.left + 24, w * 0.6);
  const right = Math.min(72, Math.max(0, w - left - 80));
  return {
    top: Math.round(top),
    bottom: Math.round(bottom),
    left: Math.round(left),
    right: Math.round(right),
  };
}

export default function DriveMap(props: DriveMapProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [follow, setFollow] = useState(true);
  const followRef = useRef(true);
  followRef.current = follow;
  const [satellite, setSatellite] = useState(false);
  const styleFor =
    (satellite && props.satelliteUrl ? props.satelliteUrl : props.styleUrl) ??
    (props.night ? 'blank:night' : 'blank:day');
  const styleRef = useRef(styleFor);
  const { corridor, lang } = props;

  // ---- map instance (once per corridor)
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const [w, s, e, n] = corridor.bbox;
    let m: MapLibreMap;
    try {
      m = new MapLibreMap({
        container: host,
        style: styleRef.current.startsWith('blank:')
          ? styleRef.current === 'blank:night'
            ? BLANK_NIGHT
            : BLANK
          : styleRef.current,
        bounds: [w, s, e, n],
        fitBoundsOptions: { padding: overviewPadding(host.clientWidth, host.clientHeight) },
        maxPitch: 75,
        attributionControl: false,
        pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
        fadeDuration: 0,
      });
    } catch {
      setFailed(true);
      return;
    }
    m.addControl(
      new AttributionControl({ compact: true, customAttribution: ['Road © OpenStreetMap (ODbL)'] }),
      'bottom-right',
    );
    let fellBack = false;
    m.on('error', (ev) => {
      const status = (ev.error as { status?: number } | undefined)?.status;
      // Style or key failure: keep working on a blank background with our own layers.
      if (!fellBack && !m.isStyleLoaded() && (status === 401 || status === 403 || !status)) {
        fellBack = true;
        m.setStyle(propsRef.current.night ? BLANK_NIGHT : BLANK);
      }
    });
    const stopFollow = (ev: { originalEvent?: unknown }) => {
      if (ev.originalEvent && propsRef.current.running) setFollow(false);
    };
    m.on('dragstart', stopFollow);
    m.on('rotatestart', stopFollow);
    m.on('pitchstart', stopFollow);
    m.on('zoomstart', stopFollow);

    const addLayers = () => {
      if (m.getSource('kk-corridor')) return;
      m.addSource('kk-corridor', {
        type: 'geojson',
        data: fc(
          corridor.carriageways.map((c) => ({
            type: 'Feature',
            properties: { cw: c.id },
            geometry: { type: 'LineString', coordinates: c.coords.map((p) => [p[0], p[1]]) },
          })),
        ),
      });
      m.addSource('kk-route', { type: 'geojson', data: fc([]) });
      const widths = (a: number, b: number, c: number) =>
        ['interpolate', ['linear'], ['zoom'], 8, a, 14, b, 18, c] as unknown as number;
      m.addLayer({
        id: 'kk-corridor-casing',
        type: 'line',
        source: 'kk-corridor',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': widths(4, 12, 30), 'line-opacity': 0.95 },
      });
      m.addLayer({
        id: 'kk-corridor',
        type: 'line',
        source: 'kk-corridor',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': OTHER_ROAD,
          'line-width': widths(2, 7, 20),
          'line-opacity': 0.9,
        },
      });
      m.addLayer({
        id: 'kk-route-glow',
        type: 'line',
        source: 'kk-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': widths(8, 22, 44),
          'line-blur': 10,
          'line-opacity': 0.45,
        },
      });
      m.addLayer({
        id: 'kk-route',
        type: 'line',
        source: 'kk-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': widths(3, 9, 22) },
      });
      try {
        m.setSky({
          'sky-color': '#cdd9e6',
          'horizon-color': '#eef2f5',
          'fog-color': '#eef2f5',
          'fog-ground-blend': 0.55,
          'horizon-fog-blend': 0.7,
          'sky-horizon-blend': 0.6,
          'atmosphere-blend': 0,
        });
      } catch {
        /* older style spec: no sky */
      }
      setReady(true);
    };
    m.on('style.load', () => {
      setReady(false);
      addLayers();
    });
    m.on('load', addLayers);
    setMap(m);
    if (import.meta.env.DEV || new URLSearchParams(location.search).has('transport'))
      (window as unknown as { __kkDriveMap?: MapLibreMap }).__kkDriveMap = m;
    return () => {
      setMap(null);
      setReady(false);
      m.remove();
    };
  }, [corridor]);

  // ---- basemap switch (light / dark / satellite)
  useEffect(() => {
    if (!map || styleRef.current === styleFor) return;
    styleRef.current = styleFor;
    setReady(false);
    map.setStyle(
      styleFor.startsWith('blank:') ? (styleFor === 'blank:night' ? BLANK_NIGHT : BLANK) : styleFor,
      { diff: false },
    );
  }, [map, styleFor]);

  // ---- my carriageway highlighted
  const myCw = props.matched?.cw ?? null;
  useEffect(() => {
    if (!map || !ready) return;
    map.setPaintProperty('kk-corridor', 'line-color', [
      'case',
      ['==', ['get', 'cw'], myCw ?? ''],
      MY_ROAD,
      OTHER_ROAD,
    ]);
  }, [map, ready, myCw]);

  // ---- start / stop: follow while driving, overview when idle
  const running = props.running;
  const { top: oTop, bottom: oBottom, left: oLeft } = props.obstruct;
  useEffect(() => {
    if (!map) return;
    if (running) {
      setFollow(true);
      return;
    }
    const c = map.getContainer();
    const [w, s, e, n] = corridor.bbox;
    map.fitBounds([w, s, e, n], {
      padding: overviewPadding(c.clientWidth, c.clientHeight, {
        top: oTop,
        bottom: oBottom,
        left: oLeft,
      }),
      pitch: 0,
      bearing: 0,
      duration: 800,
    });
  }, [map, running, corridor, oTop, oBottom, oLeft]);

  // ---- the animation loop: interpolation, markers, camera
  useEffect(() => {
    if (!map) return;
    const meEl = el(ME_HTML);
    const meMarker = new Marker({
      element: meEl,
      rotationAlignment: 'map',
      pitchAlignment: 'viewport',
    })
      .setLngLat(map.getCenter())
      .addTo(map);
    meEl.style.visibility = 'hidden';
    const tailEl = el(TAIL_HTML);
    const tailLabel = tailEl.querySelector('.kk-veh-label') as HTMLSpanElement;
    const tailMarker = new Marker({ element: tailEl, pitchAlignment: 'viewport' })
      .setLngLat(map.getCenter())
      .addTo(map);
    tailEl.style.visibility = 'hidden';
    const vehicles = new Map<string, VehState>();
    const st = {
      r: null as number | null,
      cw: null as string | null,
      lat: null as number | null,
      lon: null as number | null,
      bearing: null as number | null,
      zoom: 16.5,
      matchedKey: '',
      matchedAt: 0,
      routeAt: 0,
      routeShown: false,
      tailText: '',
      tailLevel: '',
      fitZoom: 20,
    };
    let raf = 0;
    let last = performance.now();

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const p = propsRef.current;
      const dt = clamp((now - last) / 1000, 0, 0.1);
      last = now;
      const k = 1 - Math.exp(-dt / 0.22);
      const kb = 1 - Math.exp(-dt / 0.45);
      const cw = p.matched ? carriagewayOf(p.corridor, p.matched.cw) : undefined;

      // My position: along the road when matched (dead-reckoned between frames), else raw GPS.
      let roadBearing: number | null = null;
      if (p.matched && cw) {
        const key = `${p.matched.cw}:${p.matched.chainageM}`;
        if (key !== st.matchedKey) {
          st.matchedKey = key;
          st.matchedAt = now;
        }
        const age = Math.min(0.5, (now - st.matchedAt) / 1000);
        const target = p.matched.chainageM + p.speedMps * age;
        if (st.cw !== p.matched.cw || st.r === null || Math.abs(target - st.r) > 150) st.r = target;
        else st.r += (target - st.r) * k;
        st.cw = p.matched.cw;
        const pt = pointAtChainage(cw, clamp(st.r, 0, cw.lengthM));
        st.lat = pt.lat;
        st.lon = pt.lon;
        roadBearing = pt.bearingDeg;
      } else if (p.me) {
        st.r = null;
        st.cw = null;
        if (st.lat === null || st.lon === null) {
          st.lat = p.me.lat;
          st.lon = p.me.lon;
        } else {
          st.lat += (p.me.lat - st.lat) * k;
          st.lon += (p.me.lon - st.lon) * k;
        }
        if (p.me.headingDeg !== null && p.speedMps >= 1) roadBearing = p.me.headingDeg;
      }
      const hasMe = st.lat !== null && st.lon !== null;
      if (roadBearing !== null)
        st.bearing =
          st.bearing === null ? roadBearing : st.bearing + angleDiff(st.bearing, roadBearing) * kb;

      if (hasMe) {
        meMarker.setLngLat([st.lon!, st.lat!]);
        meMarker.setRotation(st.bearing ?? 0);
        if (meEl.style.visibility !== 'visible') meEl.style.visibility = 'visible';
      }

      // Queue tail and the road between us, coloured by alert level.
      const tail = p.tailChainageM;
      if (tail !== null && cw) {
        const pt = pointAtChainage(cw, clamp(tail, 0, cw.lengthM));
        tailMarker.setLngLat([pt.lon, pt.lat]);
        const d = p.gapM !== null ? distanceParts(p.gapM) : null;
        const text = `${ds(p.lang, 'queueTail')}${d ? ` · ${d.value} ${d.unit}` : ''}`;
        if (text !== st.tailText) {
          st.tailText = text;
          tailLabel.textContent = text;
        }
        if (st.tailLevel !== p.level) {
          st.tailLevel = p.level;
          tailEl.dataset.level = p.level;
        }
        if (tailEl.style.visibility !== 'visible') tailEl.style.visibility = 'visible';
      } else if (tailEl.style.visibility !== 'hidden') tailEl.style.visibility = 'hidden';

      if (now - st.routeAt > 100) {
        st.routeAt = now;
        const src = map.getSource('kk-route') as GeoJSONSource | undefined;
        if (src && tail !== null && cw && st.r !== null && tail > st.r + 2) {
          const line = slicePolyline(cw, clamp(st.r, 0, cw.lengthM), clamp(tail, 0, cw.lengthM));
          src.setData(
            fc([
              {
                type: 'Feature',
                properties: { color: LEVEL_COLOR[p.level === 'NONE' ? 'ADVISORY' : p.level] },
                geometry: {
                  type: 'LineString',
                  coordinates: line.coords.map((c) => [c[0], c[1]]),
                },
              },
            ]),
          );
          st.routeShown = true;
        } else if (src && st.routeShown) {
          src.setData(fc([]));
          st.routeShown = false;
        }
      }

      // Other Kohra Kavach vehicles from live telemetry.
      const list = useTrafficStore.getState().vehicles;
      const seen = new Set<string>();
      const wall = Date.now();
      let nearestAhead: { s: VehState; d: number } | null = null;
      let nearestBehind: { s: VehState; d: number } | null = null;
      for (const v of list) {
        seen.add(v.sid);
        let s = vehicles.get(v.sid);
        if (!s) {
          const e = el(VEH_HTML);
          s = {
            marker: new Marker({ element: e, pitchAlignment: 'viewport' })
              .setLngLat([v.lon, v.lat])
              .addTo(map),
            el: e,
            label: e.querySelector('.kk-veh-label') as HTMLSpanElement,
            r: null,
            lat: v.lat,
            lon: v.lon,
            kind: 'ahead',
            text: '',
          };
          e.dataset.sid = v.sid;
          vehicles.set(v.sid, s);
        }
        const vcw = carriagewayOf(p.corridor, v.cw);
        if (vcw) {
          const age = clamp((wall - v.receivedMs) / 1000, 0, 2);
          const target = clamp(v.chainageM + v.speedMps * age, 0, vcw.lengthM);
          if (s.r === null || Math.abs(target - s.r) > 200) s.r = target;
          else s.r += (target - s.r) * k;
          const pt = pointAtChainage(vcw, s.r);
          s.lat = pt.lat;
          s.lon = pt.lon;
        } else {
          s.r = null;
          s.lat += (v.lat - s.lat) * k;
          s.lon += (v.lon - s.lon) * k;
        }
        s.marker.setLngLat([s.lon, s.lat]);
        const same = st.cw !== null && st.r !== null && v.cw === st.cw && s.r !== null;
        const delta = same ? s.r! - st.r! : 0;
        let kind: string;
        if (same && tail !== null && v.speedMps < 1.5 && s.r! >= tail - 60) kind = 'stopped';
        else if (!same) kind = 'other';
        else kind = delta >= 0 ? 'ahead' : 'behind';
        if (kind !== s.kind) {
          s.kind = kind;
          s.el.dataset.kind = kind;
        }
        if (kind === 'ahead' && (!nearestAhead || delta < nearestAhead.d))
          nearestAhead = { s, d: delta };
        if (kind === 'behind' && (!nearestBehind || -delta < nearestBehind.d))
          nearestBehind = { s, d: -delta };
      }
      for (const [sid, s] of vehicles)
        if (!seen.has(sid)) {
          s.marker.remove();
          vehicles.delete(sid);
        }
      for (const s of vehicles.values()) {
        let text = '';
        if (nearestAhead?.s === s) {
          const d = distanceParts(nearestAhead.d);
          text = `${ds(p.lang, 'ahead')} · ${d.value} ${d.unit}`;
        } else if (nearestBehind?.s === s) {
          const d = distanceParts(nearestBehind.d);
          text = `${ds(p.lang, 'behind')} · ${d.value} ${d.unit}`;
        }
        if (text !== s.text) {
          s.text = text;
          s.label.textContent = text;
          s.el.dataset.labelled = text ? 'yes' : 'no';
        }
      }
      const wrap = wrapRef.current;
      if (wrap && wrap.dataset.vehicles !== String(vehicles.size))
        wrap.dataset.vehicles = String(vehicles.size);

      // Camera: heading-up navigation view that follows me every frame.
      if (p.running && followRef.current && hasMe) {
        const c = map.getContainer();
        const o = p.obstruct;
        let targetZoom = p.speedMps > 14 ? 16.2 : p.speedMps > 5 ? 16.8 : 17.5;
        // Keep the queue tail on screen below the banner: zoom out while it is hidden.
        if (tail !== null && cw && st.r !== null && tail > st.r) {
          const pt = pointAtChainage(cw, clamp(tail, 0, cw.lengthM));
          const y = map.project([pt.lon, pt.lat]).y;
          const minY = o.left > 0 ? 90 : o.top + 40;
          if (y < minY) st.fitZoom = Math.max(14, Math.min(st.fitZoom, st.zoom) - dt * 1.2);
          else if (y > minY + 120) st.fitZoom = Math.min(targetZoom, st.fitZoom + dt * 0.25);
          targetZoom = Math.min(targetZoom, st.fitZoom);
        } else st.fitZoom = 20;
        st.zoom += (targetZoom - st.zoom) * (1 - Math.exp(-dt / 0.8));
        map.jumpTo({
          center: [st.lon!, st.lat!],
          bearing: st.bearing ?? map.getBearing(),
          pitch: NAV_PITCH,
          zoom: st.zoom,
          padding: navPadding(c.clientWidth, c.clientHeight, o),
        });
      }
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      meMarker.remove();
      tailMarker.remove();
      for (const s of vehicles.values()) s.marker.remove();
      vehicles.clear();
    };
  }, [map]);

  const canSatellite = Boolean(props.satelliteUrl) && props.styleUrl !== null;
  return (
    <div
      ref={wrapRef}
      className="kk-drive-map absolute inset-0 overflow-hidden"
      data-testid="drive-map"
      data-ready={ready ? 'yes' : 'no'}
      data-follow={follow ? 'yes' : 'no'}
      data-satellite={satellite ? 'yes' : 'no'}
      data-vehicles="0"
    >
      <div
        ref={hostRef}
        role="img"
        aria-label={ds(lang, 'mapLabel')}
        // Inline size: maplibre-gl.css sets `position: relative` on the container (unlayered CSS
        // beats Tailwind's layered utilities), so `absolute inset-0` would collapse it to 0 px.
        style={{ width: '100%', height: '100%' }}
      />
      {failed && (
        <p className="absolute inset-0 flex items-center justify-center p-6 text-center text-[16px] text-d-muted">
          {ds(lang, 'noWebgl')}
        </p>
      )}
      <div className="kk-map-tools pointer-events-none absolute right-3 flex flex-col gap-2">
        {canSatellite && (
          <button
            type="button"
            onClick={() => setSatellite((v) => !v)}
            aria-pressed={satellite}
            aria-label={ds(lang, satellite ? 'mapView' : 'satellite')}
            data-testid="map-satellite"
            className="kk-glass-btn pointer-events-auto"
          >
            <Layers className="size-6" aria-hidden />
          </button>
        )}
        {running && !follow && (
          <button
            type="button"
            onClick={() => setFollow(true)}
            aria-label={ds(lang, 'recentre')}
            data-testid="map-recentre"
            className="kk-glass-btn pointer-events-auto"
          >
            <LocateFixed className="size-6" aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}
