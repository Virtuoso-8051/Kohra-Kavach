/**
 * MQTT topic layout. One place builds and parses every topic so publishers, subscribers,
 * IAM policies and IoT Rules can never drift apart.
 *
 *   kk/v1/rep/{corridor}/{cw}/{band}   hazard reports            (not retained)
 *   kk/v1/haz/{corridor}/{cw}/{band}   fused hazard snapshot     (RETAINED, MQTT 5 expiry)
 *   kk/v1/tel/{corridor}/{cw}/{band}   telemetry / batches       (not retained)
 *   kk/v1/flow/{corridor}/{cw}         traffic state             (RETAINED)
 *   kk/v1/fog/{corridor}               visibility                (RETAINED)
 *   kk/v1/ops/incidents                incident lifecycle        (not retained)
 *   kk/v1/lat/{sid}                    latency samples           (not retained)
 *
 * IoT Core delivers retained messages only to EXACT topic subscriptions (not wildcards), so
 * drivers subscribe to exact band topics; dashboards load current state from GET /v1/state.
 */
import { TOPIC_ROOT } from './ids.js';

/** Length of one band (topic granularity) in metres. Protocol constant: changing it changes topics. */
export const BAND_LENGTH_M = 2000;

/** Bands ahead of the current one a driver listens to (current + this many). 2 => about 4–6 km. */
export const LOOKAHEAD_BANDS = 2;

export type TopicKind = 'rep' | 'haz' | 'tel' | 'flow' | 'fog' | 'ops' | 'lat';

export function bandOf(chainageM: number): number {
  if (!Number.isFinite(chainageM) || chainageM < 0) return 0;
  return Math.floor(chainageM / BAND_LENGTH_M);
}

export const topics = {
  rep: (corridor: string, cw: string, band: number) => `${TOPIC_ROOT}/rep/${corridor}/${cw}/${band}`,
  haz: (corridor: string, cw: string, band: number) => `${TOPIC_ROOT}/haz/${corridor}/${cw}/${band}`,
  tel: (corridor: string, cw: string, band: number) => `${TOPIC_ROOT}/tel/${corridor}/${cw}/${band}`,
  flow: (corridor: string, cw: string) => `${TOPIC_ROOT}/flow/${corridor}/${cw}`,
  fog: (corridor: string) => `${TOPIC_ROOT}/fog/${corridor}`,
  ops: () => `${TOPIC_ROOT}/ops/incidents`,
  lat: (sid: string) => `${TOPIC_ROOT}/lat/${sid}`,
} as const;

/** Wildcard filters for dashboards and IoT Rules (no retained delivery on wildcards). */
export const topicFilters = {
  allRep: `${TOPIC_ROOT}/rep/#`,
  allHaz: `${TOPIC_ROOT}/haz/#`,
  allTel: `${TOPIC_ROOT}/tel/#`,
  allFlow: `${TOPIC_ROOT}/flow/#`,
  allFog: `${TOPIC_ROOT}/fog/#`,
  ops: `${TOPIC_ROOT}/ops/incidents`,
  allLat: `${TOPIC_ROOT}/lat/#`,
} as const;

export interface ParsedTopic {
  kind: TopicKind;
  corridor?: string;
  cw?: string;
  band?: number;
  sid?: string;
}

/** Parse a concrete topic. Returns null for anything that isn't a valid Kohra Kavach topic. */
export function parseTopic(topic: string): ParsedTopic | null {
  const prefix = `${TOPIC_ROOT}/`;
  if (!topic.startsWith(prefix)) return null;
  const parts = topic.slice(prefix.length).split('/');
  const [kind, a, b, c] = parts;
  const isBand = (s: string | undefined): s is string => s !== undefined && /^(0|[1-9]\d{0,3})$/.test(s);
  switch (kind) {
    case 'rep':
    case 'haz':
    case 'tel':
      if (parts.length !== 4 || !a || !b || !isBand(c)) return null;
      return { kind, corridor: a, cw: b, band: Number(c) };
    case 'flow':
      if (parts.length !== 3 || !a || !b) return null;
      return { kind, corridor: a, cw: b };
    case 'fog':
      if (parts.length !== 2 || !a) return null;
      return { kind, corridor: a };
    case 'ops':
      return parts.length === 2 && a === 'incidents' ? { kind } : null;
    case 'lat':
      if (parts.length !== 2 || !a) return null;
      return { kind, sid: a };
    default:
      return null;
  }
}

/**
 * Exact topics a driver subscribes to for hazards ahead: rep + haz for the current band and the
 * next `lookahead` bands, clipped to the carriageway's last band. 6 subscriptions by default
 * (IoT limits: 8 filters per SUBSCRIBE packet, 50 subscriptions per connection).
 */
export function driverHazardTopics(
  corridor: string,
  cw: string,
  currentBand: number,
  lastBand: number,
  lookahead: number = LOOKAHEAD_BANDS,
): string[] {
  const out: string[] = [];
  const end = Math.min(currentBand + lookahead, lastBand);
  for (let b = Math.max(0, currentBand); b <= end; b++) {
    out.push(topics.rep(corridor, cw, b), topics.haz(corridor, cw, b));
  }
  return out;
}
