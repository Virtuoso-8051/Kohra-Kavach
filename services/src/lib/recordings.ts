/**
 * Flight-recorder chunk uploads (plan §6.11): the phone asks for a presigned S3 POST per NDJSON
 * chunk and uploads it straight to S3. Limits come from the shared RecordingChunkRequest contract,
 * so the API and the S3 policy can never disagree with the client.
 */
import { RecordingChunkRequest } from '@kk/core/protocol';

/** NDJSON: one RecordingLine per line. */
export const RECORDING_CONTENT_TYPE = 'application/x-ndjson';

/** Presigned POSTs are short-lived: request one right before each upload. */
export const PRESIGN_EXPIRES_S = 300;

const seqMax = RecordingChunkRequest.shape.seq.maxValue;
const bytesMin = RecordingChunkRequest.shape.bytes.minValue;
const bytesMax = RecordingChunkRequest.shape.bytes.maxValue;
if (seqMax === null || bytesMin === null || bytesMax === null) {
  throw new Error('RecordingChunkRequest must bound seq and bytes');
}

/** Upload size range accepted by S3 (the contract's `bytes` bounds: 1 B to 5 MB). */
export const CHUNK_BYTES = { min: bytesMin, max: bytesMax } as const;

/** Zero-pad width so chunk keys sort in sequence order (100000 -> 6 digits). */
export const SEQ_DIGITS = String(seqMax).length;

/** `${prefix}${recordingId}/${seq:000000}.ndjson`; prefix ends with '/' (e.g. "recordings/"). */
export function chunkKey(prefix: string, recordingId: string, seq: number): string {
  return `${prefix}${recordingId}/${String(seq).padStart(SEQ_DIGITS, '0')}.ndjson`;
}
