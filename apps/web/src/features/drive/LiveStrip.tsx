import { carriagewayOf } from '@kk/core/geo';
import { MapPin, ShieldCheck } from 'lucide-react';
import { formatKm } from '../../lib/format';
import { t, type Lang } from '../../lib/i18n';
import { useLiveStore } from '../../live/session';
import { useTrafficStore } from '../../live/traffic';
import { ds } from './strings';

/**
 * One glanceable pill at the top: Kavach on (automatic road), the road direction and km I am
 * matched to. Phones in my own vehicle are counted in the beacon's status row, never drawn as
 * "Vehicle ahead".
 */
export function LiveStrip({
  lang,
  kavachOn = null,
}: {
  lang: Lang;
  /** Automatic road choice with a match: the shield shows Kavach is on for this road. */
  kavachOn?: { id: string; name: string } | null;
}) {
  const stats = useLiveStore((s) => s.stats);
  const corridor = useLiveStore((s) => s.corridor);
  const nearby = useTrafficStore((s) => s.vehicles.length);
  const roadNearby = useLiveStore((s) => s.roadNearby);
  if (!stats || !corridor) return null;
  const pos = stats.position;
  const cw = pos ? carriagewayOf(corridor, pos.cw) : undefined;
  return (
    <div
      className="kk-glass flex max-w-full items-center gap-2 self-start rounded-full px-3.5 py-2 text-[15px] font-semibold leading-tight"
      data-testid="live-strip"
      data-matched={pos ? 'yes' : 'no'}
      data-cw={pos?.cw ?? ''}
      data-chainage={pos ? Math.round(pos.chainageM) : ''}
      data-telemetry={stats.telemetrySent}
      data-reports={stats.reportsSent}
      data-nearby={nearby}
      data-road-nearby={roadNearby === false ? 'no' : 'yes'}
    >
      {kavachOn ? (
        <span
          data-testid="kavach-on"
          data-corridor={kavachOn.id}
          role="img"
          aria-label={ds(lang, 'kavachOn', { name: kavachOn.name })}
          title={ds(lang, 'kavachOn', { name: kavachOn.name })}
          className="inline-flex shrink-0"
        >
          <ShieldCheck className="size-4 text-d-safe" aria-hidden />
        </span>
      ) : (
        <MapPin className="size-4 shrink-0 text-d-accent" aria-hidden />
      )}
      <span className="min-w-0 truncate">
        {pos && cw
          ? `${cw.towards} · km ${formatKm(pos.chainageM)}${pos.manual ? ' (manual)' : ''}`
          : roadNearby === false
            ? ds(lang, 'noRoad')
            : stats.fixes === 0
              ? t(lang, 'drive.searchingRoad')
              : t(lang, 'drive.offRoad', { road: corridor.name })}
      </span>
    </div>
  );
}

/** Field-test counters (what the phone sent and heard), shown in the recordings sheet. */
export function LiveDiagnostics() {
  const stats = useLiveStore((s) => s.stats);
  const bands = useTrafficStore((s) => s.bands);
  if (!stats) return null;
  const pos = stats.position;
  return (
    <p className="tabular mb-4 text-[13px] text-d-muted" data-testid="live-diagnostics">
      {pos ? `${pos.cw} · ${Math.round(pos.matchConf * 100)}% match · ` : ''}TEL{' '}
      {stats.telemetrySent} · REP {stats.reportsSent}
      {stats.reportsQueued ? ` (+${stats.reportsQueued} queued)` : ''} · IN {stats.repsReceived}/
      {stats.hazBandsReceived} · {stats.detectMode === 'FUSED' ? 'GPS+motion' : 'GPS only'}
      {stats.lastLatency ? ` · ${stats.lastLatency.path} ${stats.lastLatency.ms} ms` : ''}
      {bands.length ? ` · tel bands ${bands.join(',')}` : ''}
    </p>
  );
}
