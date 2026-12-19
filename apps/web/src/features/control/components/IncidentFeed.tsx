/**
 * Incidents timeline: one card per incident (or hazard not yet an incident), newest first, open
 * accidents pinned on top. Accident cards walk through status chips
 *   Suspected accident -> Officer notified -> Acknowledged -> Emergency services notified -> Cleared
 * and normal incidents through Open -> Acknowledged / Escalated -> Cleared. Tap a card to fly to it.
 */
import { CheckCircle2, Siren, TriangleAlert } from 'lucide-react';
import { motion } from 'motion/react';
import { useMemo, useState } from 'react';
import { tiltHandlers } from '../../../components/Button';
import { cn } from '../../../lib/cn';
import { usePool } from '../OperatorPanel';
import { formatAgo, formatChainageKm, hazardColor } from '../geometry';
import { canAcknowledge, istTime, timelineOf, type TimelineChip } from '../incidentSchema';
import {
  AckError,
  acknowledgeIncident,
  currentIdToken,
  isOperator,
  useOperatorStore,
} from '../operator';
import { buildFeed, useControlStore, viewOfCorridor, type FeedItem } from '../store';
import { STATUS_TEXT } from '../summary';
import { corridorOf } from '../vehicles';
import { useNow } from './hooks';

function roadText(corridorId: string, cw: string): string {
  const c = corridorOf(corridorId);
  if (!c) return cw.toUpperCase();
  const w = c.carriageways.find((x) => x.id === cw);
  const name = c.name.replace(/\s*\(.*\)$/, '');
  return w ? `${name} · ${w.towards}` : name;
}

function itemColor(item: FeedItem): [number, number, number] {
  if (item.incident?.accident && item.status !== 'CLOSED') return [220, 38, 38];
  const s =
    item.status === 'OPEN' || item.status === 'ESCALATED'
      ? 'GROWING'
      : item.status === 'ACKED'
        ? 'CONFIRMED'
        : item.status === 'CLOSED'
          ? 'CLEARED'
          : (item.status as 'CANDIDATE');
  const [r, g, b] = hazardColor(s);
  return [r, g, b];
}

/** Acknowledge button (signed-in operators) or a sign-in hint. */
function AckControl({ item, apiBaseUrl }: { item: FeedItem; apiBaseUrl: string | null }) {
  const pool = usePool();
  const session = useOperatorStore((s) => s.session);
  const openDialog = useOperatorStore((s) => s.openDialog);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({
    busy: false,
    error: null,
  });
  if (!pool || !apiBaseUrl || !item.incidentId) return null;
  const accident = Boolean(item.incident?.accident);
  if (!isOperator(session)) {
    return (
      <button
        type="button"
        data-testid="ack-signin"
        onClick={() => openDialog(true)}
        className="text-[12px] font-semibold text-brand-700 underline-offset-2 hover:underline"
      >
        Sign in as the nodal officer to acknowledge
      </button>
    );
  }
  const ack = async () => {
    setState({ busy: true, error: null });
    try {
      const token = await currentIdToken(pool);
      if (!token) {
        openDialog(true);
        setState({ busy: false, error: 'Sign in again to acknowledge.' });
        return;
      }
      const inc = await acknowledgeIncident(apiBaseUrl, item.incidentId!, token);
      useControlStore.getState().applyIncident(inc);
      setState({ busy: false, error: null });
    } catch (err) {
      if (err instanceof AckError && err.status === 401)
        useOperatorStore.getState().setSession(null);
      setState({ busy: false, error: err instanceof Error ? err.message : 'Acknowledge failed.' });
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        data-testid="ack-button"
        disabled={state.busy}
        onClick={() => void ack()}
        className={cn(
          'btn3d inline-flex min-h-10 items-center gap-1.5 rounded-[10px] px-3.5 text-[13px] font-semibold disabled:opacity-60',
          accident ? 'kk-btn-stop' : 'btn3d-primary',
        )}
        {...tiltHandlers}
      >
        <CheckCircle2 className="size-4" aria-hidden />
        {state.busy ? 'Acknowledging…' : accident ? 'Acknowledge & dispatch' : 'Acknowledge'}
      </button>
      {state.error && (
        <span role="alert" className="text-[12px] text-critical-strong">
          {state.error}
        </span>
      )}
    </div>
  );
}

function Chips({ chips }: { chips: TimelineChip[] }) {
  return (
    <ol className="kk-chips" aria-label="Incident timeline">
      {chips.map((c) => (
        <li
          key={c.key}
          className="kk-chip"
          data-state={c.state}
          data-tone={c.tone}
          data-testid={`chip-${c.key}`}
        >
          <span className="kk-chip-dot" aria-hidden />
          <span className="kk-chip-label">{c.label}</span>
          {c.tMs !== undefined && c.state !== 'pending' && (
            <span className="kk-chip-time tabular">{istTime(c.tMs)}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

function FeedCard({
  item,
  now,
  apiBaseUrl,
  picked,
}: {
  item: FeedItem;
  now: number;
  apiBaseUrl: string | null;
  picked: boolean;
}) {
  const [r, g, b] = itemColor(item);
  const inc = item.incident;
  const accident = inc?.accident;
  const open = item.status !== 'CLOSED' && item.status !== 'CLEARED';
  const chips = inc ? timelineOf(inc) : null;
  const title = accident
    ? 'Suspected accident'
    : item.kind === 'incident'
      ? 'Stopped traffic'
      : (STATUS_TEXT[item.status] ?? item.status);
  const focus = () => {
    const st = useControlStore.getState();
    st.setView(viewOfCorridor(item.corridor));
    st.selectHazard(item.hazardId);
    st.requestCamera({
      kind: 'queue',
      corridor: item.corridor,
      cw: item.cw,
      tailM: item.chainageM,
      headM: item.headM,
    });
  };
  return (
    <div
      className={cn(
        'kk-incident',
        accident && open && 'kk-incident-accident',
        picked && 'kk-incident-picked',
        !open && 'kk-incident-closed',
      )}
      style={{ ['--tone' as string]: `${r} ${g} ${b}` }}
    >
      <button
        type="button"
        data-testid="incident-item"
        data-status={item.status}
        data-accident={accident ? accident.stage : undefined}
        data-selected={picked}
        onClick={focus}
        className="flex w-full items-start gap-3 text-left"
        aria-label={`${title} at ${formatChainageKm(item.chainageM)}. Fly the camera there.`}
      >
        <span aria-hidden className="kk-incident-icon">
          {accident ? <Siren className="size-4" /> : <TriangleAlert className="size-4" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-2">
            <span className="text-[15px] font-semibold text-ink-900">
              {title}
              {item.kind === 'incident' && !accident && (
                <span className="font-normal text-ink-600">
                  {' '}
                  · {STATUS_TEXT[item.status] ?? item.status}
                </span>
              )}
            </span>
            {item.demo && (
              <span className="kk-virtual-tag" data-testid="virtual-tag">
                virtual
              </span>
            )}
          </span>
          <span className="mt-0.5 block truncate text-[12.5px] text-ink-700">
            {roadText(item.corridor, item.cw)}
          </span>
          <span className="tabular mt-0.5 block text-[12.5px] text-ink-700">
            {formatChainageKm(item.chainageM)} · {accident?.vehicles ?? item.vehicles}{' '}
            {(accident?.vehicles ?? item.vehicles) === 1 ? 'vehicle' : 'vehicles'} ·{' '}
            {formatAgo(now, item.tMs)}
          </span>
        </span>
      </button>
      {chips && <Chips chips={chips} />}
      {accident?.stage === 'DISPATCHED' && (
        <p className="mt-1.5 text-[11.5px] text-ink-600" data-testid="dispatch-note">
          Dispatch request emailed (demo routing)
          {accident.dispatchBy === 'auto' ? ' · sent automatically, no answer in time' : ''}
        </p>
      )}
      {item.ackBy && !accident && item.status === 'ACKED' && (
        <p className="mt-1 text-[11.5px] text-ink-600">Acknowledged by {item.ackBy}</p>
      )}
      {accident?.ackBy && (
        <p className="mt-1 text-[11.5px] text-ink-600">Acknowledged by {accident.ackBy}</p>
      )}
      {inc && canAcknowledge(inc) && (
        <div className="mt-2">
          <AckControl item={item} apiBaseUrl={apiBaseUrl} />
        </div>
      )}
    </div>
  );
}

export function IncidentFeed({ apiBaseUrl = null }: { apiBaseUrl?: string | null }) {
  const now = useNow();
  const history = useControlStore((s) => s.hazardHistory);
  const incidents = useControlStore((s) => s.incidents);
  const selectedHazard = useControlStore((s) => s.selectedHazardId);
  const feed = useMemo(() => buildFeed(history, incidents), [history, incidents]);
  const openCount = feed.filter((i) => i.status !== 'CLOSED' && i.status !== 'CLEARED').length;
  return (
    <section aria-labelledby="feed-h" className="min-h-0">
      <h2
        id="feed-h"
        className="label-caps mb-2 flex items-center justify-between px-1 text-ink-600"
      >
        <span>Incidents</span>
        <span className="tabular text-ink-400">
          {openCount} open · {feed.length} total
        </span>
      </h2>
      {feed.length === 0 ? (
        <div className="kk-card text-[14px] text-ink-600" data-testid="feed-empty">
          No incidents. When a protected vehicle stops in the fog it appears here within a second.
        </div>
      ) : (
        <ul className="kk-timeline" data-testid="incident-feed" role="log" aria-live="polite">
          {feed.map((item) => (
            <motion.li
              key={item.key}
              layout="position"
              initial={{ opacity: 0, y: -10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
              data-testid="incident-row"
              data-status={item.status}
            >
              <FeedCard
                item={item}
                now={now}
                apiBaseUrl={apiBaseUrl}
                picked={item.hazardId === selectedHazard}
              />
            </motion.li>
          ))}
        </ul>
      )}
    </section>
  );
}
