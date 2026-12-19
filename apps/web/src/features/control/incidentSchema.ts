/**
 * Incident events as the Control Room reads them: the shared IncidentEvent plus the optional
 * `accident` block the incident workflow adds when a hazard turns into a suspected accident.
 * The shared protocol schema strips unknown keys, so the ops topic and GET /v1/incidents are
 * parsed with this extended (web-local) schema instead.
 *
 * Accident stages (backend incident workflow):
 *   SUSPECTED   the accident rule matched (see the parameter registry, fusion.accident*)
 *   NOTIFIED    the nodal officer was emailed
 *   ACKED       the officer acknowledged in the Control Room
 *   DISPATCHED  the "emergency services notified" email went out (officer ack, or auto on timeout)
 */
import { IncidentEvent } from '@kk/core/protocol';
import { z } from 'zod';

export const AccidentStage = z.enum(['SUSPECTED', 'NOTIFIED', 'ACKED', 'DISPATCHED']);
export type AccidentStage = z.infer<typeof AccidentStage>;

export const AccidentInfo = z.object({
  stage: AccidentStage,
  suspectedMs: z.number(),
  notifiedMs: z.number().optional(),
  ackedMs: z.number().optional(),
  ackBy: z.string().max(64).optional(),
  dispatchedMs: z.number().optional(),
  dispatchBy: z.enum(['officer', 'auto']).optional(),
  vehicles: z.number().int().min(0),
  rule: z.string().max(200),
});
export type AccidentInfo = z.infer<typeof AccidentInfo>;

export const IncidentEventX = IncidentEvent.extend({ accident: AccidentInfo.optional() });
export type IncidentEventX = z.infer<typeof IncidentEventX>;

/** Lenient list parse: keeps every valid incident, drops malformed ones (never fails the list). */
export function parseIncidentList(body: unknown): IncidentEventX[] {
  const list =
    typeof body === 'object' &&
    body !== null &&
    Array.isArray((body as { incidents?: unknown }).incidents)
      ? ((body as { incidents: unknown[] }).incidents as unknown[])
      : null;
  if (!list) throw new Error('GET /v1/incidents: unexpected response shape');
  const out: IncidentEventX[] = [];
  for (const raw of list) {
    const p = IncidentEventX.safeParse(raw);
    if (p.success) out.push(p.data);
    else {
      // An accident block from a newer backend we do not understand must not hide the incident.
      const base = IncidentEvent.safeParse(raw);
      if (base.success) out.push(base.data);
    }
  }
  return out;
}

export type ChipState = 'done' | 'current' | 'pending';

export interface TimelineChip {
  key: string;
  label: string;
  state: ChipState;
  tMs?: number;
  tone: 'critical' | 'warning' | 'brand' | 'safe' | 'neutral';
}

/**
 * Status chips of an incident card. Accidents: Suspected accident -> Officer notified ->
 * Acknowledged (or "No answer - auto") -> Emergency services notified -> Cleared.
 * Normal incidents: Open -> Acknowledged / Escalated -> Cleared.
 */
export function timelineOf(inc: IncidentEventX): TimelineChip[] {
  const closed = inc.status === 'CLOSED';
  const a = inc.accident;
  const mark = (done: boolean, tMs?: number) =>
    ({ state: done ? 'done' : 'pending', ...(tMs !== undefined ? { tMs } : {}) }) as const;
  let chips: TimelineChip[];
  if (a) {
    const auto = a.dispatchBy === 'auto';
    const acked =
      a.ackedMs !== undefined || a.stage === 'ACKED' || (a.stage === 'DISPATCHED' && !auto);
    const dispatched = a.stage === 'DISPATCHED' || a.dispatchedMs !== undefined;
    const notified = acked || dispatched || a.stage === 'NOTIFIED' || a.notifiedMs !== undefined;
    chips = [
      {
        key: 'suspected',
        label: 'Suspected accident',
        tone: 'critical',
        ...mark(true, a.suspectedMs),
      },
      {
        key: 'notified',
        label: 'Officer notified',
        tone: 'warning',
        ...mark(notified, a.notifiedMs),
      },
      auto
        ? {
            key: 'acked',
            label: 'No answer – auto',
            tone: 'neutral',
            ...mark(true, a.dispatchedMs),
          }
        : { key: 'acked', label: 'Acknowledged', tone: 'brand', ...mark(acked, a.ackedMs) },
      {
        key: 'dispatched',
        label: 'Emergency services notified',
        tone: 'critical',
        ...mark(dispatched, a.dispatchedMs),
      },
      {
        key: 'cleared',
        label: 'Cleared',
        tone: 'safe',
        ...mark(closed, closed ? inc.updatedMs : undefined),
      },
    ];
  } else {
    const acked = inc.status === 'ACKED' || (closed && inc.ackBy !== undefined);
    const escalated = inc.status === 'ESCALATED';
    chips = [
      { key: 'open', label: 'Open', tone: 'warning', ...mark(true, inc.openedMs) },
      escalated
        ? { key: 'acked', label: 'Escalated', tone: 'critical', ...mark(true, inc.updatedMs) }
        : { key: 'acked', label: 'Acknowledged', tone: 'brand', ...mark(acked) },
      {
        key: 'cleared',
        label: 'Cleared',
        tone: 'safe',
        ...mark(closed, closed ? inc.updatedMs : undefined),
      },
    ];
  }
  // The first pending chip is where the incident is now.
  const firstPending = chips.findIndex((c) => c.state === 'pending');
  if (firstPending > 0 && !closed)
    chips[firstPending - 1] = { ...chips[firstPending - 1]!, state: 'current' };
  if (firstPending === -1 && !closed)
    chips[chips.length - 1] = { ...chips[chips.length - 1]!, state: 'current' };
  return chips;
}

/** May an officer acknowledge this incident now? */
export function canAcknowledge(inc: Pick<IncidentEventX, 'status' | 'accident'>): boolean {
  if (inc.status === 'CLOSED') return false;
  return inc.status === 'OPEN' || inc.status === 'ESCALATED' || inc.accident?.stage === 'NOTIFIED';
}

const IST = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** "14:03:21 IST" */
export function istTime(ms: number): string {
  return `${IST.format(new Date(ms))} IST`;
}
