import { Navigation, X } from 'lucide-react';
import { tiltHandlers } from '../../../components/Button';
import { formatAgo, formatChainageKm } from '../geometry';
import { useControlStore } from '../store';
import { vehicleBook } from '../vehicles';
import { useNow } from './hooks';

export function SelectedVehicleCard() {
  const sid = useControlStore((s) => s.selectedSid);
  const mode = useControlStore((s) => s.followMode);
  const stop = useControlStore((s) => s.setFollowMode);
  const now = useNow(500);
  if (!sid || mode !== 'vehicle') return null;
  const t = vehicleBook.get(sid);
  const kmh = t ? Math.round(t.speedMps * 3.6) : null;
  const virtual = t ? t.src === 'ghost' || t.demo : false;
  return (
    <section
      aria-label="Followed vehicle"
      data-testid="vehicle-card"
      className="kk-card kk-card-focus"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="label-caps flex items-center gap-2 text-brand-700">
          <Navigation className="size-4" aria-hidden /> Following
        </p>
        <button
          type="button"
          onClick={() => stop('off')}
          data-testid="vehicle-stop"
          className="btn3d btn3d-glass inline-flex min-h-9 items-center gap-1.5 rounded-[8px] px-3 text-[13px] font-semibold"
          {...tiltHandlers}
        >
          <X className="size-4" aria-hidden /> Stop
        </button>
      </div>
      <p className="mt-1 text-[19px] font-medium text-ink-900">
        {virtual ? 'Ghost Fleet vehicle' : t?.src === 'phone' ? 'Protected phone' : 'Vehicle'}{' '}
        <span className="tabular text-[13px] text-ink-600">{sid.slice(-6)}</span>
        {virtual && <span className="kk-virtual-tag ml-2">virtual</span>}
      </p>
      <p className="tabular mt-1 text-[14px] text-ink-800" data-testid="vehicle-speed">
        {kmh === null
          ? 'Signal lost'
          : `${kmh} km/h · ${formatChainageKm(t!.chainageM)} · ${formatAgo(now, t!.recvMs)}`}
      </p>
      <p className="mt-1 text-[12px] text-ink-600">
        The camera chases this vehicle, heading-up. Drag the map to stop.
      </p>
    </section>
  );
}
