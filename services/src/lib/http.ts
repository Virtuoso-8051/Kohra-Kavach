/**
 * HTTP helpers for API Gateway HTTP API (payload format 2.0) Lambda handlers: JSON responses,
 * uniform ApiError bodies, output validation against the shared contracts, and a wrapper that
 * attaches the Lambda context to logs and turns any unhandled error into a clean 500.
 * CORS headers are added by API Gateway (configured in CDK), not here.
 */
import type { APIGatewayProxyEventV2, Context } from 'aws-lambda';
import { ApiError } from '@kk/core/protocol';
import { logger } from './log.js';

export interface HttpResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

export type HttpHandler = (event: APIGatewayProxyEventV2, context: Context) => Promise<HttpResult>;

/** Responses that must never be cached (clock sync, live state, errors). */
export const NO_STORE = 'no-store';

/** Minimal structural view of a zod schema, so callers can pass any core contract. */
interface OutputSchema<T> {
  safeParse(data: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } };
}

/** Thrown when a handler's own output breaks the shared contract (a server bug, never the client's). */
export class OutputValidationError extends Error {
  constructor(readonly issues: unknown[]) {
    super('response failed contract validation');
    this.name = 'OutputValidationError';
  }
}

export function json(statusCode: number, body: unknown, cacheControl: string = NO_STORE): HttpResult {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': cacheControl,
      'x-content-type-options': 'nosniff',
    },
    body: JSON.stringify(body),
  };
}

/** Error response with the shared ApiError body. `error` is a short machine-readable code. */
export function apiError(statusCode: number, error: string, message: string, requestId?: string): HttpResult {
  const body = ApiError.parse({
    error: error.slice(0, 64),
    message: message.slice(0, 1024),
    ...(requestId ? { requestId: requestId.slice(0, 128) } : {}),
  });
  return json(statusCode, body, NO_STORE);
}

/** 200 response whose body is validated against a shared contract before it leaves the server. */
export function ok<T>(schema: OutputSchema<T>, data: unknown, cacheControl: string = NO_STORE): HttpResult {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new OutputValidationError(parsed.error.issues.slice(0, 10));
  return json(200, parsed.data, cacheControl);
}

/**
 * Wrap a handler: adds Lambda context to every log line, logs failures with the request id and
 * returns an ApiError (never a stack trace) for anything unexpected.
 */
export function withRequest(route: string, fn: HttpHandler): HttpHandler {
  return async (event, context) => {
    logger.addContext(context);
    logger.appendKeys({ route });
    try {
      return await fn(event, context);
    } catch (err) {
      if (err instanceof OutputValidationError) {
        logger.error('response failed contract validation', { issues: err.issues });
      } else {
        logger.error('unhandled error', err instanceof Error ? err : new Error(String(err)));
      }
      return apiError(500, 'internal_error', 'Unexpected server error. Please retry.', context.awsRequestId);
    }
  };
}

export type BodyResult = { ok: true; value: unknown } | { ok: false; status: number; error: string; message: string };

/**
 * Parse a JSON request body of at most `maxBytes`. `allowEmpty` returns `undefined` for a missing
 * or blank body (routes with a demo preset) instead of a 400.
 */
export function readJsonBody(event: APIGatewayProxyEventV2, maxBytes: number, allowEmpty = false): BodyResult {
  const raw = event.body ?? '';
  const text = event.isBase64Encoded ? Buffer.from(raw, 'base64').toString('utf8') : raw;
  if (text.trim() === '') {
    return allowEmpty ? { ok: true, value: undefined } : { ok: false, status: 400, error: 'missing_body', message: 'A JSON body is required.' };
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    return { ok: false, status: 413, error: 'body_too_large', message: `The JSON body must be at most ${maxBytes} bytes.` };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400, error: 'invalid_json', message: 'The body is not valid JSON.' };
  }
}

/** Header value by case-insensitive name (HTTP API lower-cases them, tests may not). */
export function headerOf(event: APIGatewayProxyEventV2, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [k, v] of Object.entries(event.headers ?? {})) if (k.toLowerCase() === wanted) return v;
  return undefined;
}

/** First few zod issues as one readable line. */
export function issuesText(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): string {
  return issues
    .slice(0, 3)
    .map((i) => `${i.path.map(String).join('.') || 'body'}: ${i.message}`)
    .join('; ');
}
