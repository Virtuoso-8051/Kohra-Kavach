/** Pure helpers for the diagnostics page (unit-tested). */

/** Events per second from a list of ascending timestamps (ms), using the last `window` intervals. */
export function rateHz(timestampsMs: readonly number[], window = 10): number | null {
  const ts = timestampsMs.slice(-(window + 1));
  if (ts.length < 2) return null;
  const span = (ts[ts.length - 1]! - ts[0]!) / 1000;
  return span > 0 ? (ts.length - 1) / span : null;
}

export interface RttSummary {
  sent: number;
  received: number;
  lost: number;
  minMs: number | null;
  medianMs: number | null;
  maxMs: number | null;
}

export function summarizeRtt(sent: number, rttsMs: readonly number[]): RttSummary {
  if (rttsMs.length === 0)
    return { sent, received: 0, lost: sent, minMs: null, medianMs: null, maxMs: null };
  const sorted = [...rttsMs].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return {
    sent,
    received: sorted.length,
    lost: sent - sorted.length,
    minMs: sorted[0]!,
    medianMs: median,
    maxMs: sorted[sorted.length - 1]!,
  };
}

/** NTP-style clock offset: server time minus the midpoint of the request, and the round trip. */
export function clockOffset(
  sentMs: number,
  receivedMs: number,
  serverMs: number,
): { offsetMs: number; rttMs: number } {
  const rttMs = Math.max(0, receivedMs - sentMs);
  return { offsetMs: serverMs - (sentMs + rttMs / 2), rttMs };
}

export type CheckState = 'ok' | 'warn' | 'bad' | 'idle';

export interface CheckRow {
  id: string;
  label: string;
  value: string;
  state: CheckState;
  hint?: string;
}

/** Plain-text report for the "Copy results" button. */
export function formatReport(
  rows: readonly CheckRow[],
  meta: { when: string; userAgent: string; build: string },
): string {
  const mark: Record<CheckState, string> = { ok: 'OK  ', warn: 'WARN', bad: 'FAIL', idle: '--  ' };
  const lines = rows.map(
    (r) => `[${mark[r.state]}] ${r.label}: ${r.value}${r.hint ? ` (${r.hint})` : ''}`,
  );
  return [
    'Kohra Kavach diagnostics',
    `Time: ${meta.when}`,
    `Build: ${meta.build}`,
    `Browser: ${meta.userAgent}`,
    '',
    ...lines,
  ].join('\n');
}
