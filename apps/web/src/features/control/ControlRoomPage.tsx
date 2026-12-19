/**
 * /control: the nodal officer's Control Room. A tilted 3D map with every protected vehicle as a live
 * dot (real phones solid, Ghost Fleet virtual vehicles hollow), hazards with their queue and the
 * warning wave, and a panel: vehicles protected now, KPIs, officer actions (Ghost Fleet), the
 * incidents timeline (accidents with their email chain) and fog.
 *
 * Two views: the nodal zone (outline + every street, from /zones/nodal-zone-1.json) and the Yamuna
 * Expressway (Ghost Fleet demo road). Data: GET /v1/state, GET /v1/incidents and live MQTT.
 *
 * Wire-up: lazy route 'control' -> (await import('./features/control/ControlRoomPage')).default
 */
import { TriangleAlert } from 'lucide-react';
import type { StyleSpecification } from 'maplibre-gl';
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { AmbientBackground } from '../../components/AmbientBackground';
import { useDocumentTitle, useRuntimeConfig } from '../../lib/hooks';
import { ConnectionChip } from './components/ConnectionChip';
import { FogReadout } from './components/FogReadout';
import { GhostFleetCard } from './components/GhostFleetCard';
import { IncidentFeed } from './components/IncidentFeed';
import { MapLegend } from './components/MapLegend';
import { MapToolbar } from './components/MapToolbar';
import { SelectedVehicleCard } from './components/SelectedVehicleCard';
import { Kpis, ProtectedTile } from './components/StatTiles';
import './control.css';
import { loadControlCorridor, useCorridor, useCorridorIndex } from './corridorSource';
import { isMockRequested, useControlFeed } from './feed';
import { OperatorChip, OperatorDialog } from './OperatorPanel';
import { useControlStore, type MapStyleKind } from './store';
import { YAMUNA_ID, useZone, useZoneName } from './zone';

// maplibre-gl and deck.gl are heavy: load them only when the Control Room opens.
const ControlMap = lazy(() => import('./ControlMap').then((m) => ({ default: m.ControlMap })));

/** Offline style for tests (?style=blank): no tiles, no key, deterministic pixels. */
const BLANK_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#e6ebf0' } }],
};

/** Most zone corridors loaded for hazards and waves (the streets themselves come from the zone file). */
const MAX_ZONE_CORRIDORS = 150;

/** Height of the site header (0 when absent), so the page fills exactly the rest of the screen. */
function useHeaderHeight(): number {
  const [h, setH] = useState(0);
  useEffect(() => {
    const measure = () =>
      setH(
        Math.round(document.querySelector('header.sticky')?.getBoundingClientRect().height ?? 0),
      );
    measure();
    window.addEventListener('resize', measure);
    const t = setTimeout(measure, 400);
    return () => {
      window.removeEventListener('resize', measure);
      clearTimeout(t);
    };
  }, []);
  return h;
}

export function ControlRoomPage() {
  useDocumentTitle('Control Room · Kohra Kavach');
  const mock = isMockRequested();
  const params =
    typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
  const blank = params.get('style') === 'blank';
  /** Tests: keep the test feed but drive the Ghost Fleet toggle through the (intercepted) API. */
  const fleetApi = params.has('fleetApi');
  useControlFeed(mock);

  const cfg = useRuntimeConfig();
  const view = useControlStore((s) => s.view);
  const styleKind = useControlStore((s) => s.styleKind);
  const snapshot = useControlStore((s) => s.snapshot);
  const index = useCorridorIndex();
  const zone = useZone(index);
  const zoneName = useZoneName(zone);
  const yamunaLoad = useCorridor(YAMUNA_ID);
  const yamuna = yamunaLoad.status === 'ready' ? yamunaLoad.corridor : null;
  const headerH = useHeaderHeight();

  // Zone corridors carry the hazards, waves and flow strips inside the zone.
  const zoneKey = zone?.corridorIds.join(',') ?? '';
  useEffect(() => {
    if (!zoneKey) return;
    for (const id of zoneKey.split(',').slice(0, MAX_ZONE_CORRIDORS))
      void loadControlCorridor(id).catch(() => undefined);
  }, [zoneKey]);

  const [mapError, setMapError] = useState<string | null>(null);
  const onMapError = useCallback((m: string | null) => setMapError(m), []);

  const config = cfg.status === 'ready' ? cfg.config : null;
  const hasSatellite = Boolean(config?.satelliteStyleUrl) || blank;
  const effectiveKind: MapStyleKind =
    styleKind === 'satellite' && !hasSatellite ? 'light' : styleKind;
  const styleUrl: string | StyleSpecification | null = blank
    ? BLANK_STYLE
    : config
      ? effectiveKind === 'satellite'
        ? config.satelliteStyleUrl!
        : config.mapStyleUrl
      : null;
  const ready = Boolean(styleUrl && (zone || yamuna));
  const viewCorridors = view === 'yamuna' ? [YAMUNA_ID] : (zone?.corridorIds ?? []);

  return (
    <main
      id="main"
      data-testid="control-page"
      data-view={view}
      data-corridor={view === 'yamuna' ? YAMUNA_ID : 'zone'}
      style={{ ['--hh' as string]: `${headerH}px` }}
      className="kk-control flex min-h-[calc(100dvh-var(--hh))] flex-col gap-3 p-3 lg:h-[calc(100dvh-var(--hh))] lg:flex-row"
    >
      <AmbientBackground lite />
      <section
        aria-label="Live map"
        className="kk-map-frame relative h-[64dvh] min-h-[420px] flex-1 overflow-hidden lg:h-auto"
      >
        {ready ? (
          <Suspense fallback={<MapPlaceholder text="Loading map" />}>
            <ControlMap
              zone={zone}
              yamuna={yamuna}
              zoneLabel={zoneName.name}
              styleUrl={styleUrl!}
              onMapError={onMapError}
            />
          </Suspense>
        ) : cfg.status === 'missing' || cfg.status === 'invalid' || cfg.status === 'error' ? (
          <MapPlaceholder text="The backend is not configured yet">
            <p className="mt-2 max-w-md text-[14px] text-ink-600">
              The map needs /config.json from a deployed backend.
            </p>
          </MapPlaceholder>
        ) : yamunaLoad.status === 'error' && !zone ? (
          <MapPlaceholder text="Road geometry is unavailable">
            <p className="mt-2 max-w-md text-[14px] text-ink-600">{yamunaLoad.message}</p>
            <button
              type="button"
              onClick={yamunaLoad.retry}
              data-testid="corridor-retry"
              className="btn3d btn3d-primary mt-4 min-h-11 rounded-[10px] px-5 text-[15px] font-semibold"
            >
              Try again
            </button>
          </MapPlaceholder>
        ) : (
          <MapPlaceholder text="Loading the map" />
        )}

        <MapToolbar
          zoneShort={zoneName.name}
          effectiveKind={effectiveKind}
          hasSatellite={hasSatellite}
        />

        <div className="pointer-events-none absolute bottom-8 left-3 z-10 hidden sm:block">
          <MapLegend />
        </div>

        {mapError && (
          <div
            role="alert"
            data-testid="map-error"
            className="kk-card absolute inset-x-3 top-16 z-10 mx-auto flex max-w-xl items-start gap-3 text-[14px] text-ink-900"
          >
            <TriangleAlert className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden />
            <span>{mapError} The overlays keep working; try the other map style or reload.</span>
          </div>
        )}
      </section>

      <aside
        aria-label="Nodal officer panel"
        className="kk-panel flex w-full shrink-0 flex-col gap-3.5 overflow-y-auto p-1 lg:w-[420px] xl:w-[450px] [&>*]:shrink-0"
      >
        <header className="px-1 pt-1">
          <p className="label-caps flex items-center gap-3 text-ink-600">
            <span aria-hidden className="size-1.5 bg-brand-500" />
            Control Room
            <span lang="hi" className="font-hindi normal-case tracking-normal text-ink-600">
              नियंत्रण कक्ष
            </span>
          </p>
          <h1
            className="mt-1.5 text-[25px] font-medium leading-tight tracking-tight text-ink-900"
            data-testid="zone-title"
          >
            Nodal officer · {zoneName.name}
          </h1>
          {zoneName.nameHi && (
            <p lang="hi" className="font-hindi text-[14px] text-ink-600">
              {zoneName.nameHi}
            </p>
          )}
          <p className="mt-1 text-[13px] text-ink-600" data-testid="view-caption">
            {view === 'yamuna'
              ? 'Viewing the Yamuna Expressway, the Ghost Fleet demo road'
              : 'Viewing your zone: every street where Kohra Kavach protects vehicles'}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <ConnectionChip mock={mock} />
            {!mock && <OperatorChip />}
          </div>
          {!mock && snapshot.state === 'error' && (
            <p className="mt-2 text-[13px] text-warning" data-testid="snapshot-error">
              Current state could not be loaded ({snapshot.error}). Live updates continue.
            </p>
          )}
        </header>
        <ProtectedTile />
        <Kpis />
        <SelectedVehicleCard />
        <div>
          <h2 className="label-caps mb-2 px-1 text-ink-600">Officer actions</h2>
          <GhostFleetCard
            mock={mock && !fleetApi}
            apiBaseUrl={mock && !fleetApi ? null : (config?.apiBaseUrl ?? null)}
          />
        </div>
        <IncidentFeed apiBaseUrl={mock ? null : (config?.apiBaseUrl ?? null)} />
        <FogReadout corridorIds={viewCorridors} />
        <p className="px-1 pb-2 text-[11.5px] leading-relaxed text-ink-600">
          Solid dots are real phones running Kohra Kavach; hollow rings are Ghost Fleet virtual
          vehicles. Click a vehicle to follow it. Road geometry © OpenStreetMap contributors (ODbL).
        </p>
      </aside>
      <OperatorDialog />
    </main>
  );
}

function MapPlaceholder({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div
      className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center"
      data-testid="map-placeholder"
    >
      <p className="text-[18px] font-medium text-ink-900">{text}</p>
      {children}
    </div>
  );
}

export default ControlRoomPage;
