import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRuntimeConfig, useConfigStore } from '../src/lib/config';

const VALID = {
  stage: 'dev',
  region: 'ap-south-1',
  iotEndpoint: 'a1b2c3d4e5f6g7-ats.iot.ap-south-1.amazonaws.com',
  identityPoolId: 'ap-south-1:12345678-1234-1234-1234-123456789012',
  apiBaseUrl: 'https://abc.execute-api.ap-south-1.amazonaws.com/v1',
  mapStyleUrl: 'https://maps.geo.ap-south-1.amazonaws.com/v2/styles/Standard/descriptor?key=k',
};

const respond = (body: string, init: ResponseInit) => async () => new Response(body, init);

describe('loadRuntimeConfig', () => {
  it('returns the validated config', async () => {
    const r = await loadRuntimeConfig(
      respond(JSON.stringify(VALID), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(r.status).toBe('ready');
    if (r.status === 'ready') expect(r.config.region).toBe('ap-south-1');
  });

  it('treats 404 as "not configured yet"', async () => {
    const r = await loadRuntimeConfig(respond('not found', { status: 404 }));
    expect(r.status).toBe('missing');
  });

  it('treats an SPA index.html fallback as "not configured yet"', async () => {
    const r = await loadRuntimeConfig(
      respond('<!doctype html><html></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
    expect(r.status).toBe('missing');
  });

  it('reports schema problems with their paths', async () => {
    const r = await loadRuntimeConfig(
      respond(JSON.stringify({ ...VALID, region: 'mumbai' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(r.status).toBe('invalid');
    if (r.status === 'invalid') expect(r.issues.join(' ')).toContain('region');
  });

  it('reports invalid JSON and network errors', async () => {
    expect((await loadRuntimeConfig(respond('{oops', { status: 200 }))).status).toBe('invalid');
    expect((await loadRuntimeConfig(respond('', { status: 500 }))).status).toBe('error');
    const r = await loadRuntimeConfig(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(r.status).toBe('error');
  });
});

describe('config store: a failed fetch is retried, a loaded config is kept', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('first fetch fails (no network at start-up), the next load() fetches again and succeeds once', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockImplementation(
        async () =>
          new Response(JSON.stringify(VALID), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const first = await useConfigStore.getState().load();
    expect(first.status).toBe('error');
    expect(useConfigStore.getState().state.status).toBe('error');
    const second = await useConfigStore.getState().load();
    expect(second.status).toBe('ready');
    expect(useConfigStore.getState().state.status).toBe('ready');
    // Loaded: later calls reuse it, no further requests.
    await useConfigStore.getState().load();
    await useConfigStore.getState().load();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
