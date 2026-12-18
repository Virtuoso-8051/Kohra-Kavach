import { describe, expect, it } from 'vitest';
import { ApiError, TimeResponse } from '@kk/core/protocol';
import { NO_STORE, OutputValidationError, apiError, json, ok, withRequest } from '../src/lib/http.js';
import { context, httpEvent, parseBody } from './fixtures.js';

describe('http helpers', () => {
  it('json sets content type, cache control and nosniff', () => {
    const res = json(200, { a: 1 }, 'public, max-age=60');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(parseBody(res)).toEqual({ a: 1 });
  });

  it('apiError produces a valid ApiError body, truncating long fields', () => {
    const res = apiError(400, 'x'.repeat(100), 'm'.repeat(2000), 'req-1');
    expect(res.statusCode).toBe(400);
    expect(res.headers['cache-control']).toBe(NO_STORE);
    const body = ApiError.parse(parseBody(res));
    expect(body.error).toHaveLength(64);
    expect(body.message).toHaveLength(1024);
    expect(body.requestId).toBe('req-1');
  });

  it('ok validates output and strips unknown keys', () => {
    const res = ok(TimeResponse, { serverMs: 1_797_552_000_000, extra: true });
    expect(parseBody(res)).toEqual({ serverMs: 1_797_552_000_000 });
  });

  it('ok throws OutputValidationError on a contract violation', () => {
    expect(() => ok(TimeResponse, { serverMs: 'now' })).toThrow(OutputValidationError);
  });

  it('withRequest turns unexpected errors into a 500 ApiError without internals', async () => {
    const handler = withRequest('boom', async () => {
      throw new Error('secret internal detail');
    });
    const res = await handler(httpEvent(), context);
    expect(res.statusCode).toBe(500);
    const body = ApiError.parse(parseBody(res));
    expect(body).toEqual({ error: 'internal_error', message: expect.any(String), requestId: context.awsRequestId });
    expect(res.body).not.toContain('secret internal detail');
  });

  it('withRequest turns an output contract violation into a 500', async () => {
    const handler = withRequest('bad-output', async () => ok(TimeResponse, { serverMs: -1 }));
    const res = await handler(httpEvent(), context);
    expect(res.statusCode).toBe(500);
  });
});
