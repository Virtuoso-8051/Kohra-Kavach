import type { IncidentEvent } from '@kk/core/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AckError,
  acknowledgeIncident,
  completeNewPassword,
  currentIdToken,
  decodeJwt,
  fetchIncidents,
  isOperator,
  poolFrom,
  sessionFromTokens,
  signIn,
  useOperatorStore,
} from './operator';
import { buildFeed } from './store';

const POOL = { region: 'ap-south-1', userPoolId: 'ap-south-1_abc', userPoolClientId: 'client123' };
const NOW = 1_797_552_000_000;

function jwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) =>
    Buffer.from(JSON.stringify(o))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`;
}
const ID_TOKEN = jwt({
  sub: 'u-1',
  email: 'ops@example.com',
  name: 'Duty Officer 1',
  'cognito:groups': ['operators'],
  exp: NOW / 1000 + 3600,
});

function response(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const incident = (over: Partial<IncidentEvent> = {}): IncidentEvent => ({
  v: 1,
  type: 'inc',
  incidentId: 'hz-0001',
  hazardId: 'hz-0001',
  corridor: 'yamuna-exp',
  cw: 'nb',
  status: 'OPEN',
  chainageM: 1200,
  lat: 27.6,
  lon: 77.6,
  vehicles: 3,
  openedMs: NOW,
  updatedMs: NOW,
  demo: true,
  ...over,
});

beforeEach(() => useOperatorStore.setState({ session: null, dialogOpen: false }));

describe('operator tokens', () => {
  it('decodes the ID token for name, groups and expiry', () => {
    expect(decodeJwt(ID_TOKEN).sub).toBe('u-1');
    const s = sessionFromTokens(ID_TOKEN, 'refresh');
    expect(s).toMatchObject({
      name: 'Duty Officer 1',
      groups: ['operators'],
      expiresMs: NOW + 3600_000,
      refreshToken: 'refresh',
    });
    expect(isOperator(s, NOW)).toBe(true);
    expect(isOperator(s, NOW + 3700_000)).toBe(false);
    expect(isOperator({ ...s, groups: [] }, NOW)).toBe(false);
  });

  it('needs both pool ids in the runtime config', () => {
    expect(poolFrom({ region: 'ap-south-1' })).toBeNull();
    expect(poolFrom({ region: 'ap-south-1', userPoolId: 'p', userPoolClientId: 'c' })).toEqual({
      region: 'ap-south-1',
      userPoolId: 'p',
      userPoolClientId: 'c',
    });
  });
});

describe('Cognito sign-in over fetch', () => {
  it('calls InitiateAuth with USER_PASSWORD_AUTH and returns a session', async () => {
    const f = vi.fn(async () =>
      response(200, { AuthenticationResult: { IdToken: ID_TOKEN, RefreshToken: 'r1' } }),
    );
    const r = await signIn(POOL, ' ops@example.com ', 'pw', f as unknown as typeof fetch);
    expect(r.kind).toBe('signed-in');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://cognito-idp.ap-south-1.amazonaws.com/');
    expect((init.headers as Record<string, string>)['x-amz-target']).toBe(
      'AWSCognitoIdentityProviderService.InitiateAuth',
    );
    expect(JSON.parse(String(init.body))).toEqual({
      AuthFlow: 'USER_PASSWORD_AUTH',
      ClientId: 'client123',
      AuthParameters: { USERNAME: 'ops@example.com', PASSWORD: 'pw' },
    });
  });

  it('handles the first-sign-in NEW_PASSWORD_REQUIRED challenge', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(
        response(200, {
          ChallengeName: 'NEW_PASSWORD_REQUIRED',
          Session: 'sess',
          ChallengeParameters: { USER_ID_FOR_SRP: 'uuid-1' },
        }),
      )
      .mockResolvedValueOnce(response(200, { AuthenticationResult: { IdToken: ID_TOKEN } }));
    const first = await signIn(POOL, 'ops@example.com', 'Temp!', f as unknown as typeof fetch);
    expect(first).toEqual({ kind: 'new-password', session: 'sess', username: 'uuid-1' });
    if (first.kind !== 'new-password') throw new Error('unreachable');
    const done = await completeNewPassword(
      POOL,
      first,
      'New-Password-123',
      f as unknown as typeof fetch,
    );
    expect(done.kind).toBe('signed-in');
    const body = JSON.parse(
      String((f.mock.calls[1] as unknown as [string, RequestInit])[1].body),
    ) as Record<string, unknown>;
    expect(body).toMatchObject({
      ChallengeName: 'NEW_PASSWORD_REQUIRED',
      Session: 'sess',
      ChallengeResponses: { USERNAME: 'uuid-1', NEW_PASSWORD: 'New-Password-123' },
    });
  });

  it('turns Cognito errors into plain messages', async () => {
    const f = vi.fn(async () =>
      response(400, {
        __type: 'NotAuthorizedException',
        message: 'Incorrect username or password.',
      }),
    );
    await expect(signIn(POOL, 'a@b.c', 'x', f as unknown as typeof fetch)).rejects.toThrow(
      'Email or password is not correct.',
    );
  });

  it('refreshes an ID token that is about to expire, and signs out when refresh fails', async () => {
    useOperatorStore
      .getState()
      .setSession({ ...sessionFromTokens(ID_TOKEN, 'r1'), expiresMs: NOW + 30_000 });
    const fresh = jwt({
      sub: 'u-1',
      name: 'Duty Officer 1',
      'cognito:groups': ['operators'],
      exp: NOW / 1000 + 7200,
    });
    const ok = vi.fn(async () => response(200, { AuthenticationResult: { IdToken: fresh } }));
    expect(await currentIdToken(POOL, NOW, ok as unknown as typeof fetch)).toBe(fresh);
    expect(useOperatorStore.getState().session?.refreshToken).toBe('r1');

    useOperatorStore
      .getState()
      .setSession({ ...sessionFromTokens(ID_TOKEN, 'r1'), expiresMs: NOW + 30_000 });
    const bad = vi.fn(async () =>
      response(400, { __type: 'NotAuthorizedException', message: 'Refresh Token has expired' }),
    );
    expect(await currentIdToken(POOL, NOW, bad as unknown as typeof fetch)).toBeNull();
    expect(useOperatorStore.getState().session).toBeNull();
  });
});

describe('incident API calls', () => {
  it('acknowledges with the ID token as a Bearer token', async () => {
    const f = vi.fn(async () =>
      response(200, incident({ status: 'ACKED', ackBy: 'Duty Officer 1' })),
    );
    const inc = await acknowledgeIncident(
      'https://api.example.com/',
      'hz-0001',
      ID_TOKEN,
      undefined,
      f as unknown as typeof fetch,
    );
    expect(inc.status).toBe('ACKED');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.example.com/v1/incidents/hz-0001/ack');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${ID_TOKEN}`);
  });

  it('explains 403 and 409 responses', async () => {
    const f403 = vi.fn(async () => response(403, { error: 'forbidden', message: 'x' }));
    await expect(
      acknowledgeIncident('https://a', 'hz-0001', 't', undefined, f403 as unknown as typeof fetch),
    ).rejects.toThrow('This account is not in the operators group.');
    const f409 = vi.fn(async () =>
      response(409, { error: 'incident_closed', message: 'Incident hz-0001 is CLOSED.' }),
    );
    const err = await acknowledgeIncident(
      'https://a',
      'hz-0001',
      't',
      undefined,
      f409 as unknown as typeof fetch,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AckError);
    expect((err as AckError).status).toBe(409);
  });

  it('loads and validates the incident list', async () => {
    const f = vi.fn(async () => response(200, { incidents: [incident()] }));
    expect(await fetchIncidents('https://a', undefined, f as unknown as typeof fetch)).toHaveLength(
      1,
    );
    const bad = vi.fn(async () => response(200, { nope: true }));
    await expect(
      fetchIncidents('https://a', undefined, bad as unknown as typeof fetch),
    ).rejects.toThrow(/unexpected/);
  });
});

describe('incident feed', () => {
  it('carries the incident id and who acknowledged it', () => {
    const feed = buildFeed(
      {},
      { 'hz-0001': incident({ status: 'ACKED', ackBy: 'Duty Officer 1' }) },
    );
    expect(feed[0]).toMatchObject({
      kind: 'incident',
      incidentId: 'hz-0001',
      ackBy: 'Duty Officer 1',
      status: 'ACKED',
    });
  });
});
