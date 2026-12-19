/** Map toolbar: the two views, the map style, and auto-follow of new incidents. */
import { Crosshair, Layers, Map as MapIcon, MapPinned, Route } from 'lucide-react';
import type { ReactNode } from 'react';
import { tiltHandlers } from '../../../components/Button';
import { cn } from '../../../lib/cn';
import { useControlStore, type MapStyleKind, type ViewId } from '../store';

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
        'btn3d inline-flex min-h-10 items-center gap-2 rounded-[10px] px-3.5 text-[13.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-40',
        active ? 'btn3d-primary' : 'btn3d-glass',
      )}
      {...tiltHandlers}
    >
      {children}
    </button>
  );
}

export function MapToolbar({
  zoneShort,
  effectiveKind,
  hasSatellite,
}: {
  zoneShort: string;
  effectiveKind: MapStyleKind;
  hasSatellite: boolean;
}) {
  const view = useControlStore((s) => s.view);
  const setView = useControlStore((s) => s.setView);
  const followMode = useControlStore((s) => s.followMode);
  const setFollowMode = useControlStore((s) => s.setFollowMode);
  const setStyleKind = useControlStore((s) => s.setStyleKind);
  const views: Array<[ViewId, string, ReactNode, string]> = [
    [
      'zone',
      zoneShort,
      <MapPinned key="z" className="size-4" aria-hidden />,
      'Your nodal zone: every street where Kohra Kavach protects vehicles',
    ],
    [
      'yamuna',
      'Yamuna Expressway',
      <Route key="y" className="size-4" aria-hidden />,
      'Ghost Fleet demo road',
    ],
  ];
  return (
    <div
      className="pointer-events-none absolute left-3 right-14 top-3 z-10 flex flex-wrap items-start gap-2"
      data-testid="control-toolbar"
    >
      <div role="radiogroup" aria-label="View" className="kk-segment pointer-events-auto">
        {views.map(([id, label, icon, title]) => (
          <ToolButton
            key={id}
            testId={`view-${id}`}
            role="radio"
            active={view === id}
            onClick={() => setView(id)}
            title={title}
          >
            {icon}
            <span className="max-w-[18ch] truncate">{label}</span>
          </ToolButton>
        ))}
      </div>
      <div role="radiogroup" aria-label="Map style" className="kk-segment pointer-events-auto">
        <ToolButton
          testId="style-satellite"
          role="radio"
          active={effectiveKind === 'satellite'}
          disabled={!hasSatellite}
          {...(!hasSatellite ? { title: 'Satellite style is not configured' } : {})}
          onClick={() => setStyleKind('satellite')}
        >
          <Layers className="size-4" aria-hidden />
          <span className="hidden sm:inline">Satellite</span>
        </ToolButton>
        <ToolButton
          testId="style-light"
          role="radio"
          active={effectiveKind === 'light'}
          onClick={() => setStyleKind('light')}
        >
          <MapIcon className="size-4" aria-hidden />
          <span className="hidden sm:inline">Map</span>
        </ToolButton>
      </div>
      <div className="pointer-events-auto">
        <ToolButton
          testId="follow-toggle"
          active={followMode === 'auto'}
          pressed={followMode === 'auto'}
          title="Camera flies to each new hazard"
          onClick={() => setFollowMode(followMode === 'auto' ? 'off' : 'auto')}
        >
          <Crosshair className="size-4" aria-hidden />
          <span className="hidden sm:inline">
            {followMode === 'vehicle' ? 'Chasing vehicle' : 'Auto-follow incidents'}
          </span>
        </ToolButton>
      </div>
    </div>
  );
}
