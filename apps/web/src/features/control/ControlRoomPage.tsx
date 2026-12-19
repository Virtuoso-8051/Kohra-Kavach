/**
 * /control: the Control Room, an ops wall. A tilted satellite (or light) map of the real road with
 * extruded 3D buildings, 3D vehicles you can click to chase, pulsing hazards, the upstream warning
 * wave, flow-speed strip and fog bands, and a panel with the Ghost
 * Fleet launcher, KPIs, the incident feed and the fog readout. Data: GET /v1/state plus live MQTT.
 *
 * Wire-up: lazy route 'control' -> (await import('./features/control/ControlRoomPage')).default
 */
import type { Corridor } from '@kk/core/protocol';
import { Crosshair, Layers, Map as MapIcon, TriangleAlert } from 'lucide-react';
import type { StyleSpecification } from 'maplibre-gl';
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { AmbientBackground } from '../../components/AmbientBackground';
import { tiltHandlers } from '../../components/Button';
import { cn } from '../../lib/cn';
import { useDocumentTitle, useRuntimeConfig } from '../../lib/hooks';
import { useCorridor, useCorridorIndex } from './corridorSource';
import { isMockRequested, useControlFeed } from './feed';
import {
  ConnectionChip,
  FogReadout,
  GhostFleetCard,
  IncidentFeed,
  Kpis,
  Legend,
  Provenance,
  SelectedVehicleCard,
} from './Panel';
import { PREFERRED_CORRIDORS, useControlStore, type MapStyleKind } from './store';

// maplibre-gl and deck.gl are heavy: load them only when the Control Room opens.
const ControlMap = lazy(() => import('./ControlMap').then((m) => ({ default: m.ControlMap })));

/** Offline style for tests (?style=blank): no tiles, no key, deterministic pixels. */
const BLANK_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#e6ebf0' } }],
};

function ToolButton({
  active,
  onClick,
  children,
  testId,
  role,
  pressed,
  disabled,
  title,
}: {
  active: boolean;
  onClick(): void;
  children: ReactNode;
  testId: string;
  role?: 'radio';
  pressed?: boolean;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      title={title}
      onClick={onClick}
      {...(role ? { role, 'aria-checked': active } : { 'aria-pressed': pressed ?? active })}
      className={cn(
        'btn3d inline-flex min-h-10 items-center gap-2 rounded-[10px] px-3.5 text-[14px] font-semibold disabled:cursor-not-allowed disabled:opacity-40',
        active ? 'btn3d-primary' : 'btn3d-glass',
      )}
      {...tiltHandlers}
    >
      {children}
    </button>
  );
}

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
  const blank =
    typeof location !== 'undefined' &&
    new URLSearchParams(location.search).get('style') === 'blank';
  useControlFeed(mock);

  const cfg = useRuntimeConfig();
  const corridorId = useControlStore((s) => s.corridorId);
  const styleKind = useControlStore((s) => s.styleKind);
  const followMode = useControlStore((s) => s.followMode);
  const setCorridor = useControlStore((s) => s.setCorridor);
  const setStyleKind = useControlStore((s) => s.setStyleKind);
  const setFollowMode = useControlStore((s) => s.setFollowMode);
  const snapshot = useControlStore((s) => s.snapshot);
  const index = useCorridorIndex();
  const load = useCorridor(corridorId);

  // The selected corridor must exist in the served index; otherwise use the first preferred one that does.
  useEffect(() => {
    if (index.some((c) => c.id === corridorId)) return;
    const next = PREFERRED_CORRIDORS.find((id) => index.some((c) => c.id === id)) ?? index[0]?.id;
    if (next) setCorridor(next);
  }, [index, corridorId, setCorridor]);
  const headerH = useHeaderHeight();

  // Keep showing the last good corridor while another loads or fails.
  const [shown, setShown] = useState<Corridor | null>(null);
  useEffect(() => {
    if (load.status === 'ready') setShown(load.corridor);
  }, [load.status, load.corridor]);

  const [mapError, setMapError] = useState<string | null>(null);
  const onMapError = useCallback((m: string | null) => setMapError(m), []);

  const config = cfg.status === 'ready' ? cfg.config : null;
  const hasSatellite = Boolean(config?.satelliteStyleUrl);
  const effectiveKind: MapStyleKind =
    styleKind === 'satellite' && !hasSatellite && !blank ? 'light' : styleKind;
  const styleUrl: string | StyleSpecification | null = blank
    ? BLANK_STYLE
    : config
      ? effectiveKind === 'satellite'
        ? config.satelliteStyleUrl!
        : config.mapStyleUrl
      : null;

  return (
    <main
      id="main"
      data-testid="control-page"
      data-corridor={corridorId}
      style={{ ['--hh' as string]: `${headerH}px` }}
      className="flex min-h-[calc(100dvh-var(--hh))] flex-col gap-3 p-3 lg:h-[calc(100dvh-var(--hh))] lg:flex-row"
    >
      <AmbientBackground lite />
      <section
        aria-label="Live map"
        className="relative h-[66dvh] min-h-[440px] flex-1 overflow-hidden rounded-[18px] border border-white/80 bg-white/40 shadow-[0_24px_50px_-24px_rgb(40_70_130/0.45)] lg:h-auto"
      >
        {shown && styleUrl ? (
          <Suspense fallback={<MapPlaceholder text="Loading map" />}>
            <ControlMap corridor={shown} styleUrl={styleUrl} onMapError={onMapError} />
          </Suspense>
        ) : load.status === 'error' ? (
          <MapPlaceholder text="Corridor geometry is unavailable">
            <p className="mt-2 max-w-md text-[14px] text-ink-600">{load.message}</p>
            <button
              type="button"
              onClick={load.retry}
              data-testid="corridor-retry"
              className="btn3d btn3d-primary mt-4 min-h-11 rounded-[10px] px-5 text-[15px] font-semibold"
              {...tiltHandlers}
            >
              Try again
            </button>
          </MapPlaceholder>
        ) : cfg.status === 'missing' || cfg.status === 'invalid' || cfg.status === 'error' ? (
          <MapPlaceholder text="The backend is not configured yet">
            <p className="mt-2 max-w-md text-[14px] text-ink-600">
              The map needs /config.json from a deployed backend.
            </p>
          </MapPlaceholder>
        ) : (
          <MapPlaceholder text="Loading corridor" />
        )}

        {/* Toolbar: one wrapping row, clear of the zoom control in the corner. */}
        <div className="pointer-events-none absolute left-3 right-14 top-3 z-10 flex flex-wrap items-start gap-2">
          <div
            role="radiogroup"
            aria-label="Corridor"
            className="pointer-events-auto flex flex-wrap gap-2"
          >
            {index.map((c) => (
              <ToolButton
                key={c.id}
                testId={`corridor-${c.id}`}
                role="radio"
                active={c.id === corridorId}
                onClick={() => setCorridor(c.id)}
              >
                {c.name.replace(/\s*\(.*\)$/, '')}
              </ToolButton>
            ))}
          </div>
          <div role="radiogroup" aria-label="Map style" className="pointer-events-auto flex gap-2">
            <ToolButton
              testId="style-satellite"
              role="radio"
              active={effectiveKind === 'satellite'}
              disabled={!hasSatellite && !blank}
              {...(!hasSatellite ? { title: 'Satellite style is not configured' } : {})}
              onClick={() => setStyleKind('satellite')}
            >
              <Layers className="size-4" aria-hidden />
              Satellite
            </ToolButton>
            <ToolButton
              testId="style-light"
              role="radio"
              active={effectiveKind === 'light'}
              onClick={() => setStyleKind('light')}
            >
              <MapIcon className="size-4" aria-hidden />
              Map
            </ToolButton>
          </div>
          <div className="pointer-events-auto">
            <ToolButton
              testId="follow-toggle"
              active={followMode === 'auto'}
              pressed={followMode !== 'off'}
              onClick={() => setFollowMode(followMode === 'off' ? 'auto' : 'off')}
            >
              <Crosshair className="size-4" aria-hidden />
              {followMode === 'vehicle' ? 'Chasing vehicle' : 'Follow activity'}
            </ToolButton>
          </div>
        </div>

        <div className="pointer-events-none absolute inset-x-3 bottom-9 z-10 flex flex-col items-start gap-2">
          <div className="hidden sm:block">
            <Legend />
          </div>
        </div>

        {mapError && (
          <div
            role="alert"
            data-testid="map-error"
            className="border border-white/80 bg-white/90 shadow-[0_1px_0_rgb(255_255_255/0.95)_inset,0_14px_30px_-14px_rgb(40_70_130/0.45)] absolute inset-x-3 top-16 z-10 mx-auto flex max-w-xl items-start gap-3 rounded-[12px] p-3 text-[14px] text-ink-900"
          >
            <TriangleAlert className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden />
            <span>{mapError} The overlays keep working; try the other map style or reload.</span>
          </div>
        )}
      </section>

      <aside
        aria-label="Corridor status"
        className="flex w-full shrink-0 flex-col gap-4 overflow-y-auto rounded-[18px] p-1 lg:w-[400px] xl:w-[430px] [&>*]:shrink-0"
      >
        <header className="px-1 pt-1">
          <p className="label-caps flex items-center gap-3 text-ink-600">
            <span aria-hidden className="size-1.5 bg-brand-500" />
            Control Room
            <span lang="hi" className="font-hindi normal-case tracking-normal text-ink-600">
              नियंत्रण कक्ष
            </span>
          </p>
          <h1 className="mt-2 text-[28px] font-medium leading-tight tracking-tight text-ink-900">
            {shown?.name ?? 'Corridor watch'}
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <ConnectionChip mock={mock} />
            <Provenance />
          </div>
          {!mock && snapshot.state === 'error' && (
            <p className="mt-2 text-[13px] text-warning" data-testid="snapshot-error">
              Current state could not be loaded ({snapshot.error}). Live updates continue.
            </p>
          )}
        </header>
        <GhostFleetCard apiBaseUrl={config?.apiBaseUrl ?? null} />
        <SelectedVehicleCard />
        <Kpis />
        <IncidentFeed corridor={shown} />
        <FogReadout corridorId={corridorId} />
        <p className="px-1 pb-2 text-[12px] leading-relaxed text-ink-600">
          Road geometry © OpenStreetMap contributors (ODbL). Vehicles marked SIMULATED come from the
          Ghost Fleet, not from real phones. Click a vehicle to chase it.
        </p>
      </aside>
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
