import { carriagewayOf } from '@kk/core/geo';
import { formatKm } from '../../lib/format';
import { t, type Lang } from '../../lib/i18n';
import { useLiveStore } from '../../live/session';

/** One glanceable line under the hazard card: where the phone is matched, and what it sent/heard. */
export function LiveStrip({ lang }: { lang: Lang }) {
  const stats = useLiveStore((s) => s.stats);
  const corridor = useLiveStore((s) => s.corridor);
  if (!stats || !corridor) return null;
  const pos = stats.position;
  const cw = pos ? carriagewayOf(corridor, pos.cw) : undefined;
  return (
    <div
      className="mt-2 rounded-[4px] border border-d-border bg-d-surface px-3 py-2 text-[15px] leading-snug"
      data-testid="live-strip"
      data-matched={pos ? 'yes' : 'no'}
      data-telemetry={stats.telemetrySent}
      data-reports={stats.reportsSent}
    >
      <p className="font-semibold">
        {pos && cw
          ? `${cw.towards} · km ${formatKm(pos.chainageM)}${pos.manual ? ' (manual)' : ` · ${Math.round(pos.matchConf * 100)}%`}`
          : stats.fixes === 0
            ? t(lang, 'drive.searchingRoad')
            : t(lang, 'drive.offRoad', { road: corridor.name })}
      </p>
      <p className="tabular text-[13px] text-d-muted">
        TEL {stats.telemetrySent} · REP {stats.reportsSent}
        {stats.reportsQueued ? ` (+${stats.reportsQueued} queued)` : ''} · IN {stats.repsReceived}/
        {stats.hazBandsReceived} · {stats.detectMode === 'FUSED' ? 'GPS+motion' : 'GPS only'}
        {stats.lastLatency ? ` · ${stats.lastLatency.path} ${stats.lastLatency.ms} ms` : ''}
      </p>
    </div>
  );
}
