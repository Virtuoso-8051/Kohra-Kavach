/**
 * /control: the Control Room. A tilted satellite (or light) map of the real road with deck.gl 3D
 * vehicles, pulsing hazards, the upstream warning wave, flow-speed strip and fog bands, plus a
 * panel with KPIs, the incident feed and the fog readout. Data: GET /v1/state plus live MQTT (guest).
 *
 * Wire-up: lazy route 'control' -> (await import('./features/control/ControlRoomPage')).default
 */
import type { StyleSpecification } from 'maplibre-gl';
import { Crosshair, Layers, Map as MapIcon, TriangleAlert } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Card } from '../../components/Card';
import { cn } from '../../lib/cn';
import { useDocumentTitle, useRuntimeConfig } from '../../lib/hooks';
import { useCorridor, useCorridorIndex } from './corridorSource';
import { isMockRequested, useControlFeed } from './feed';
import type { FocusRequest } from './ControlMap';
import { ConnectionChip, FogReadout, IncidentFeed, Kpis, Legend, Provenance } from './Panel';
import { useControlStore, type FeedItem, type MapStyleKind } from './store';
import type { Corridor } from '@kk/core/protocol';

// maplibre-gl and deck.gl are heavy: load them only when the Control Room opens.
const ControlMap = lazy(() => import('./ControlMap').then((m) => ({ default: m.ControlMap })));

/** Offline style for tests (?style=blank): no tiles, no key, deterministic pixels. */
const BLANK_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#e6ebf0' } }],
};

function SegButton({
  active,
  onClick,
  children,
  testId,
  disabled,
  title,
}: {
  active: boolean;
  onClick(): void;
  children: React.ReactNode;
  testId: string;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      data-testid={testId}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={cn(
        'inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap px-4 text-[14px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        active ? 'bg-ink-900 text-white' : 'bg-white text-ink-900 hover:bg-mist-100',
      )}
    >
      {children}
    </button>
  );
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
  const follow = useControlStore((s) => s.follow);
  const setCorridor = useControlStore((s) => s.setCorridor);
  const setStyleKind = useControlStore((s) => s.setStyleKind);
  const setFollow = useControlStore((s) => s.setFollow);
  const snapshot = useControlStore((s) => s.snapshot);
  const index = useCorridorIndex();
  const load = useCorridor(corridorId);

  // Keep showing the last good corridor while another loads or fails.
  const [shown, setShown] = useState<Corridor | null>(null);
  useEffect(() => {
    if (load.status === 'ready') setShown(load.corridor);
  }, [load.status, load.corridor]);

  const [focus, setFocus] = useState<FocusRequest | null>(null);
  const nonce = useRef(0);
  const [mapError, setMapError] = useState<string | null>(null);

  const onFocus = useCallback(
    (item: FeedItem) => {
      if (item.corridor !== useControlStore.getState().corridorId) {
        setCorridor(item.corridor);
        return;
      }
      setFollow(false);
      setFocus({ lat: item.lat, lon: item.lon, nonce: ++nonce.current });
    },
    [setCorridor, setFollow],
  );
  const onUserMoved = useCallback(() => setFollow(false), [setFollow]);

  const config = cfg.status === 'ready' ? cfg.config : null;
  const hasSatellite = Boolean(config?.satelliteStyleUrl);
  const effectiveKind: MapStyleKind =
    styleKind === 'satellite' && !hasSatellite ? 'light' : styleKind;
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
      className="flex min-h-[calc(100dvh-4rem)] flex-col bg-mist-50 lg:h-[calc(100dvh-4rem)] lg:flex-row"
    >
      <section
        aria-label="Live map"
        className="relative h-[64dvh] min-h-[420px] flex-1 overflow-hidden lg:h-auto"
      >
        {shown && styleUrl ? (
          <Suspense fallback={<MapPlaceholder text="Loading map" />}>
            <ControlMap
              corridor={shown}
              styleUrl={styleUrl}
              focus={focus}
              onUserMoved={onUserMoved}
              onMapError={setMapError}
            />
          </Suspense>
        ) : load.status === 'error' ? (
          <MapPlaceholder text="Corridor geometry is unavailable">
            <p className="mt-2 max-w-md text-[14px] text-ink-600">{load.message}</p>
            <button
              type="button"
              onClick={load.retry}
              data-testid="corridor-retry"
              className="mt-4 min-h-11 rounded-[2px] bg-ink-900 px-5 text-[15px] font-medium text-white"
            >
              Try again
            </button>
          </MapPlaceholder>
        ) : cfg.status === 'missing' || cfg.status === 'invalid' || cfg.status === 'error' ? (
          <MapPlaceholder text="The backend is not configured yet">
            <p className="mt-2 max-w-md text-[14px] text-ink-600">
              The map needs /config.json from a deployed backend. Open the page with
              ?mock=1&amp;style=blank to see the scripted scenario without one.
            </p>
          </MapPlaceholder>
        ) : (
          <MapPlaceholder text="Loading corridor" />
        )}

        {/* Controls */}
        <div
          data-testid="control-toolbar"
          className="pointer-events-none absolute left-3 top-3 z-10 flex max-w-[calc(100%-5.5rem)] flex-wrap items-start gap-2"
        >
          <div
            role="radiogroup"
            aria-label="Corridor"
            className="pointer-events-auto flex max-w-full overflow-x-auto rounded-[2px] border border-ink-900 shadow-card [scrollbar-width:none]"
          >
            {index.map((c) => (
              <SegButton
                key={c.id}
                testId={`corridor-${c.id}`}
                active={c.id === corridorId}
                onClick={() => setCorridor(c.id)}
              >
                {c.name.replace(/\s*\(.*\)$/, '')}
              </SegButton>
            ))}
          </div>
          <div
            role="radiogroup"
            aria-label="Map style"
            className="pointer-events-auto flex shrink-0 overflow-hidden rounded-[2px] border border-ink-900 shadow-card"
          >
            <SegButton
              testId="style-satellite"
              active={effectiveKind === 'satellite'}
              disabled={!hasSatellite && !blank}
              {...(!hasSatellite ? { title: 'Satellite style is not configured' } : {})}
              onClick={() => setStyleKind('satellite')}
            >
              <Layers className="size-4" aria-hidden />
              Satellite
            </SegButton>
            <SegButton
              testId="style-light"
              active={effectiveKind === 'light'}
              onClick={() => setStyleKind('light')}
            >
              <MapIcon className="size-4" aria-hidden />
              Map
            </SegButton>
          </div>
          <button
            type="button"
            aria-pressed={follow}
            data-testid="follow-toggle"
            onClick={() => setFollow(!follow)}
            className={cn(
              'pointer-events-auto inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-[2px] border border-ink-900 px-4 text-[14px] font-medium shadow-card transition-colors',
              follow ? 'bg-brand-500 text-white' : 'bg-white text-ink-900 hover:bg-mist-100',
            )}
          >
            <Crosshair className="size-4" aria-hidden />
            Follow activity
          </button>
        </div>

        <div className="pointer-events-none absolute bottom-9 left-3 z-10 hidden sm:block">
          <Legend />
        </div>

        {mapError && (
          <div
            role="alert"
            data-testid="map-error"
            className="absolute inset-x-3 bottom-16 z-10 mx-auto flex max-w-xl items-start gap-3 rounded-[6px] border border-warning bg-white p-3 text-[14px] text-ink-900 shadow-lift"
          >
            <TriangleAlert className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden />
            <span>{mapError} The overlays keep working; try the other map style or reload.</span>
          </div>
        )}
      </section>

      <aside
        aria-label="Corridor status"
        className="flex w-full shrink-0 flex-col gap-5 overflow-y-auto border-t border-mist-200 bg-mist-50 p-4 lg:w-[400px] lg:border-l lg:border-t-0 xl:w-[430px]"
      >
        <header>
          <p className="label-caps flex items-center gap-3 text-ink-600">
            <span aria-hidden className="size-1.5 bg-brand-500" />
            Control Room
            <span lang="hi" className="font-hindi normal-case tracking-normal text-ink-400">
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
        <Kpis />
        <IncidentFeed corridor={shown} onFocus={onFocus} />
        <FogReadout corridorId={corridorId} />
        <Card className="p-4 text-[12px] leading-relaxed text-ink-600">
          Road geometry © OpenStreetMap contributors (ODbL). Vehicles marked SIMULATED come from the
          Ghost Fleet or the scripted demo, not from real phones.
        </Card>
      </aside>
    </main>
  );
}

function MapPlaceholder({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div
      className="absolute inset-0 flex flex-col items-center justify-center bg-mist-100 p-6 text-center"
      data-testid="map-placeholder"
    >
      <p className="text-[18px] font-medium text-ink-900">{text}</p>
      {children}
    </div>
  );
}

export default ControlRoomPage;
