/**
 * Browser sensor readings -> flight-recorder shapes (RecGps, RecMotionBatch rows). Pure, so the
 * exact conversion is unit-tested and identical in live use and replay.
 */
import type { RecordingLine } from '@kk/core/protocol';

export type RecGpsLine = Extract<RecordingLine, { type: 'gps' }>;
export type RecMotionLine = Extract<RecordingLine, { type: 'motion' }>;
/** [ax, ay, az (without gravity), gx, gy, gz (with gravity)], m/s², null when not provided. */
export type MotionValues = [
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
];

const EPOCH_MIN = 1_577_836_800_000;
const EPOCH_MAX = 4_102_444_800_000;

const finite = (x: number | null | undefined): x is number =>
  typeof x === 'number' && Number.isFinite(x);
const round = (x: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
};

export interface CoordsLike {
  latitude: number;
  longitude: number;
  accuracy: number;
  altitude: number | null;
  speed: number | null;
  heading: number | null;
}

/** One Geolocation fix as RecGps. `tMs` = device clock at the callback. */
export function gpsFromPosition(
  coords: CoordsLike,
  timestamp: number,
  tMs: number,
): RecGpsLine | null {
  if (!finite(coords.latitude) || !finite(coords.longitude)) return null;
  if (Math.abs(coords.latitude) > 90 || Math.abs(coords.longitude) > 180) return null;
  const t = Math.round(tMs);
  const fix = finite(timestamp) ? Math.round(timestamp) : t;
  return {
    type: 'gps',
    tMs: t,
    // Some browsers report a non-epoch timestamp: fall back to the callback time.
    fixMs: fix >= EPOCH_MIN && fix <= EPOCH_MAX ? fix : t,
    lat: coords.latitude,
    lon: coords.longitude,
    accuracyM: finite(coords.accuracy)
      ? Math.min(100_000, Math.max(0, round(coords.accuracy, 1)))
      : 100_000,
    altitudeM: finite(coords.altitude) ? round(coords.altitude, 1) : null,
    speedMps:
      finite(coords.speed) && coords.speed >= 0 ? Math.min(100, round(coords.speed, 3)) : null,
    headingDeg:
      finite(coords.heading) && coords.heading >= 0 && coords.heading <= 360
        ? round(coords.heading, 1)
        : null,
  };
}

interface Vec {
  x: number | null;
  y: number | null;
  z: number | null;
}

/** DeviceMotionEvent -> row values (3 decimals keeps the recording small, well below sensor noise). */
export function motionValues(acc: Vec | null, accG: Vec | null): MotionValues | null {
  const v = (x: number | null | undefined) => (finite(x) ? round(x, 3) : null);
  const row: MotionValues = [v(acc?.x), v(acc?.y), v(acc?.z), v(accG?.x), v(accG?.y), v(accG?.z)];
  return row.some((x) => x !== null) ? row : null;
}

/** Batches motion rows into RecMotionBatch lines of about `windowMs` (max 400 rows, the schema limit). */
export class MotionBatcher {
  private t0: number | null = null;
  private rows: RecMotionLine['rows'] = [];

  constructor(
    private readonly windowMs = 1000,
    private readonly maxRows = 400,
  ) {}

  /** Add one sample; returns a finished batch when the window is full. */
  add(tMs: number, values: MotionValues): RecMotionLine | null {
    let out: RecMotionLine | null = null;
    if (this.t0 !== null && (tMs - this.t0 >= this.windowMs || this.rows.length >= this.maxRows)) {
      out = this.flush();
    }
    if (this.t0 === null) this.t0 = Math.round(tMs);
    const dt = Math.max(0, Math.round(tMs - this.t0));
    this.rows.push([dt, ...values]);
    return out;
  }

  /** The pending batch (or null when empty). */
  flush(): RecMotionLine | null {
    if (this.t0 === null || this.rows.length === 0) {
      this.t0 = null;
      return null;
    }
    const rows = this.rows;
    const span = rows.length > 1 ? rows[rows.length - 1]![0] - rows[0]![0] : 0;
    const batch: RecMotionLine = {
      type: 'motion',
      t0Ms: this.t0,
      intervalMs: rows.length > 1 ? Math.min(1000, round(span / (rows.length - 1), 2)) : 0,
      rows,
    };
    this.t0 = null;
    this.rows = [];
    return batch;
  }
}
