/**
 * Glue between detection and the wire: build a validated HazardReport from a HazardEvent, and turn
 * a flight recording back into the exact detector input sequence for replay.
 */
import { HazardReport } from '../protocol/messages.js';
import type { RecordingLine } from '../protocol/recording.js';
import type { Source } from '../protocol/ids.js';
import { bandOf } from '../protocol/topics.js';
import type { DetectorInput, HazardEvent } from './detector.js';

export interface ReportContext {
  readonly sid: string;
  readonly src: Source;
  readonly corridor: string;
  readonly demo: boolean;
  readonly seq: number;
}

/** HazardReport for an event, validated against the schema; null when the event is not map-matched. */
export function buildHazardReport(ev: HazardEvent, ctx: ReportContext): HazardReport | null {
  const m = ev.match;
  if (!m) return null;
  return HazardReport.parse({
    v: 1,
    type: 'rep',
    eventId: ev.eventId,
    sid: ctx.sid,
    src: ctx.src,
    kind: ev.kind,
    corridor: ctx.corridor,
    cw: m.cw,
    band: bandOf(m.chainageM),
    chainageM: m.chainageM,
    lat: m.lat,
    lon: m.lon,
    speedBeforeMps: ev.speedBeforeMps,
    peakDecelMps2: ev.peakDecelMps2,
    matchConf: m.matchConf,
    eventConf: ev.eventConf,
    fogMode: ev.fogMode,
    demo: ctx.demo,
    tDetectMs: Math.round(ev.tDetectMs),
    seq: ctx.seq,
  });
}

/**
 * Detector inputs from recording lines, in the order the live app received them: motion batches
 * are split into single rows (each at t0Ms + dtMs) and merged with GPS fixes by arrival time
 * (RecGps.tMs). Other line types are ignored. Stable for equal times.
 */
export function detectorInputsFromRecording(lines: Iterable<RecordingLine>): DetectorInput[] {
  const out: Array<{ t: number; i: number; input: DetectorInput }> = [];
  let i = 0;
  for (const line of lines) {
    if (line.type === 'gps') out.push({ t: line.tMs, i: i++, input: line });
    else if (line.type === 'motion') {
      for (const row of line.rows) {
        const t0Ms = line.t0Ms + row[0];
        out.push({ t: t0Ms, i: i++, input: { type: 'motion', t0Ms, intervalMs: line.intervalMs, rows: [[0, row[1], row[2], row[3], row[4], row[5], row[6]]] } });
      }
    }
  }
  return out.sort((a, b) => a.t - b.t || a.i - b.i).map((x) => x.input);
}
