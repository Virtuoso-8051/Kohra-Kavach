/**
 * POST /v1/recordings/{recordingId}/chunks
 * Returns a presigned S3 POST for one flight-recorder chunk (plan §6.11). The Lambda never touches
 * the data: the phone uploads directly to S3, limited by the signed policy to one exact key,
 * Content-Type application/x-ndjson, 1 B..5 MB and 5 minutes.
 * Signed with the function's execution-role credentials (Lambda environment), whose only S3
 * permission is s3:PutObject on the recordings prefix.
 */
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { RecordingChunkRequest, RecordingChunkResponse, RecordingId } from '@kk/core/protocol';
import { requireEnv } from '../lib/env.js';
import { NO_STORE, apiError, ok, withRequest } from '../lib/http.js';
import { logger } from '../lib/log.js';
import { CHUNK_BYTES, PRESIGN_EXPIRES_S, RECORDING_CONTENT_TYPE, chunkKey } from '../lib/recordings.js';
import { presignPost } from '../lib/s3-post.js';

/** The request body is a few dozen bytes; anything larger is not a chunk request. */
const MAX_BODY_BYTES = 2048;

export const handler = withRequest('recording-chunk', async (event, context) => {
  const bucket = requireEnv('RECORDINGS_BUCKET');
  const prefix = requireEnv('RECORDINGS_PREFIX');
  const region = requireEnv('AWS_REGION');

  const id = RecordingId.safeParse(event.pathParameters?.recordingId);
  if (!id.success) {
    return apiError(400, 'invalid_recording_id', 'recordingId must be 8-64 characters: letters, digits, _ or -.', context.awsRequestId);
  }

  const body = readJsonBody(event);
  if (!body.ok) return apiError(body.status, body.error, body.message, context.awsRequestId);

  const req = RecordingChunkRequest.safeParse(body.value);
  if (!req.success) {
    const detail = req.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
      .join('; ');
    return apiError(400, 'invalid_request', `Invalid chunk request. ${detail}`, context.awsRequestId);
  }

  const key = chunkKey(prefix, id.data, req.data.seq);
  const post = presignPost({
    bucket,
    region,
    key,
    contentType: RECORDING_CONTENT_TYPE,
    minBytes: CHUNK_BYTES.min,
    maxBytes: CHUNK_BYTES.max,
    expiresInS: PRESIGN_EXPIRES_S,
    nowMs: Date.now(),
    credentials: {
      accessKeyId: requireEnv('AWS_ACCESS_KEY_ID'),
      secretAccessKey: requireEnv('AWS_SECRET_ACCESS_KEY'),
      ...(process.env.AWS_SESSION_TOKEN ? { sessionToken: process.env.AWS_SESSION_TOKEN } : {}),
    },
    // The client's hash travels with the object, so tools/replay can verify chunk integrity.
    metadata: { sha256: req.data.sha256 },
  });

  logger.info('recording chunk presigned', { recordingId: id.data, seq: req.data.seq, bytes: req.data.bytes });
  return ok(RecordingChunkResponse, { url: post.url, fields: post.fields, key, expiresMs: post.expiresMs }, NO_STORE);
});

type BodyResult = { ok: true; value: unknown } | { ok: false; status: number; error: string; message: string };

function readJsonBody(event: APIGatewayProxyEventV2): BodyResult {
  if (event.body === undefined || event.body === '') {
    return { ok: false, status: 400, error: 'missing_body', message: 'A JSON body is required.' };
  }
  const text = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) {
    return { ok: false, status: 413, error: 'body_too_large', message: `The JSON body must be at most ${MAX_BODY_BYTES} bytes.` };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400, error: 'invalid_json', message: 'The body is not valid JSON.' };
  }
}
