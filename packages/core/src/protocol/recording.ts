/**
 * Flight recorder format: "record once, replay forever".
 *
 * Drive mode writes every input and output of a session as NDJSON lines (one RecordingLine per
 * line): raw GPS fixes, motion samples, every MQTT message sent and received, detections, alerts,
 * voice cues, clock-sync results and connection changes. Chunks are kept on the phone (IndexedDB),
 * uploaded to S3 when online, and can be exported as a file. Because the core pipeline is pure and
 * clock-injected, a recorded drive can be fed back through it (tools/replay) after a fix, without
 * driving again. A "sync" line marks the instant the screen flashed and beeped, so camera video can
 * be aligned to the log (clapperboard).
 */
import { z } from 'zod';
import { CorridorId, EpochMs, Latitude, Longitude, SessionId } from './ids.js';
import { AlertLevel } from './messages.js';

export const RecordingId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
export type RecordingId = z.infer<typeof RecordingId>;

/** LEAD = the vehicle that stops; FOLLOWER = the vehicle behind that must be warned. */
export const RecordingRole = z.enum(['LEAD', 'FOLLOWER', 'SOLO']);
export type RecordingRole = z.infer<typeof RecordingRole>;

/** First line of every recording. */
export const RecHeader = z.object({
  type: z.literal('header'),
  v: z.literal(1),
  recordingId: RecordingId,
  sid: SessionId,
  role: RecordingRole,
  label: z.string().max(80).optional(),
  appVersion: z.string().max(64),
  userAgent: z.string().max(512),
  startedMs: EpochMs,
  corridor: CorridorId.optional(),
  demo: z.boolean(),
});

/** One Geolocation fix exactly as the browser delivered it. tMs = device clock at callback. */
export const RecGps = z.object({
  type: z.literal('gps'),
  tMs: EpochMs,
  fixMs: EpochMs,
  lat: Latitude,
  lon: Longitude,
  accuracyM: z.number().min(0).max(100_000),
  altitudeM: z.number().nullable(),
  speedMps: z.number().min(0).max(100).nullable(),
  headingDeg: z.number().min(0).max(360).nullable(),
});

const nullableNum = z.number().nullable();

/**
 * DeviceMotion samples batched (about one batch per second). Each row:
 * [dtMs since t0Ms, ax, ay, az (acceleration without gravity, m/s²), gx, gy, gz (with gravity)].
 */
export const RecMotionBatch = z.object({
  type: z.literal('motion'),
  t0Ms: EpochMs,
  intervalMs: z.number().min(0).max(1000),
  rows: z
    .array(z.tuple([z.number().min(0), nullableNum, nullableNum, nullableNum, nullableNum, nullableNum, nullableNum]))
    .max(400),
});

export const RecMqtt = z.object({
  type: z.literal('mqtt'),
  dir: z.enum(['OUT', 'IN']),
  tMs: EpochMs,
  topic: z.string().max(256),
  payload: z.unknown(),
});

export const RecDetect = z.object({
  type: z.literal('detect'),
  tMs: EpochMs,
  event: z.record(z.string(), z.unknown()),
});

export const RecAlert = z.object({
  type: z.literal('alert'),
  tMs: EpochMs,
  level: AlertLevel,
  hazardId: z.string().max(64).optional(),
  distanceM: z.number().optional(),
  detail: z.record(z.string(), z.unknown()).optional(),
});

export const RecCue = z.object({
  type: z.literal('cue'),
  tMs: EpochMs,
  cueId: z.string().max(64),
  lang: z.enum(['hi', 'en']),
  played: z.boolean(),
});

export const RecClock = z.object({
  type: z.literal('clock'),
  tMs: EpochMs,
  offsetMs: z.number(),
  rttMs: z.number().min(0),
});

export const RecConn = z.object({
  type: z.literal('conn'),
  tMs: EpochMs,
  state: z.enum(['CONNECTING', 'CONNECTED', 'RECONNECTING', 'OFFLINE', 'ERROR']),
  detail: z.string().max(256).optional(),
});

/** Clapperboard: the screen flashed white and beeped at tMs (device clock); serverMs = tMs + offset. */
export const RecSync = z.object({
  type: z.literal('sync'),
  tMs: EpochMs,
  serverMs: EpochMs,
  label: z.string().max(40),
});

export const RecNote = z.object({
  type: z.literal('note'),
  tMs: EpochMs,
  text: z.string().max(500),
});

export const RecordingLine = z.discriminatedUnion('type', [
  RecHeader,
  RecGps,
  RecMotionBatch,
  RecMqtt,
  RecDetect,
  RecAlert,
  RecCue,
  RecClock,
  RecConn,
  RecSync,
  RecNote,
]);
export type RecordingLine = z.infer<typeof RecordingLine>;

/** POST /v1/recordings/{recordingId}/chunks: request a presigned S3 POST for one NDJSON chunk. */
export const RecordingChunkRequest = z.object({
  seq: z.number().int().min(0).max(100_000),
  bytes: z.number().int().min(1).max(5_000_000),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type RecordingChunkRequest = z.infer<typeof RecordingChunkRequest>;

export const RecordingChunkResponse = z.object({
  url: z.url(),
  fields: z.record(z.string(), z.string()),
  key: z.string().max(512),
  expiresMs: EpochMs,
});
export type RecordingChunkResponse = z.infer<typeof RecordingChunkResponse>;
