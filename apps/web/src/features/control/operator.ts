/**
 * Operator sign-in for the Control Room (Cognito User Pool, KkIncidents) and the operator actions.
 *
 * No SDK: the Cognito Identity Provider JSON API is called with fetch (InitiateAuth with
 * USER_PASSWORD_AUTH, RespondToAuthChallenge for the first-sign-in NEW_PASSWORD_REQUIRED challenge,
 * REFRESH_TOKEN_AUTH). Tokens live in sessionStorage only (gone when the tab closes). The ID token
 * goes to POST /v1/incidents/{id}/ack, whose JWT authorizer checks it; the API also requires the
 * "operators" group.
 */
import { IncidentEventX, parseIncidentList } from './incidentSchema';
import { create } from 'zustand';

export const OPERATORS_GROUP = 'operators';
const STORAGE_KEY = 'kk.operator.v1';
/** Refresh the ID token this long before it expires. */
const REFRESH_MARGIN_MS = 2 * 60_000;

export interface OperatorSession {
  idToken: string;
  refreshToken?: string;
  /** Epoch ms when the ID token expires. */
  expiresMs: number;
  email: string;
  name: string;
  groups: string[];
}

export interface PoolConfig {
  region: string;
  userPoolId: string;
  userPoolClientId: string;
}

export type SignInResult =
  | { kind: 'signed-in'; session: OperatorSession }
  | { kind: 'new-password'; session: string; username: string };

export class CognitoError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CognitoError';
  }
}

/** Decode a JWT payload (no verification: the API verifies; the UI only reads names and expiry). */
export function decodeJwt(token: string): Record<string, unknown> {
  const part = token.split('.')[1];
  if (!part) throw new Error('not a JWT');
  const b64 = part
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(part.length / 4) * 4, '=');
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
}

export function sessionFromTokens(idToken: string, refreshToken?: string): OperatorSession {
  const claims = decodeJwt(idToken);
  const groups = Array.isArray(claims['cognito:groups'])
    ? (claims['cognito:groups'] as unknown[]).filter((g): g is string => typeof g === 'string')
    : [];
  const exp = typeof claims.exp === 'number' ? claims.exp * 1000 : Date.now() + 3600_000;
  const email = typeof claims.email === 'string' ? claims.email : '';
  const name =
    typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : 'Operator';
  return {
    idToken,
    ...(refreshToken ? { refreshToken } : {}),
    expiresMs: exp,
    email,
    name,
    groups,
  };
}

/** Problems Cognito reports, in words an operator can act on. */
export function friendlyCognitoError(code: string, message: string): string {
  switch (code) {
    case 'NotAuthorizedException':
      return /expired/i.test(message)
        ? 'Your temporary password has expired. Ask an administrator to send a new one.'
        : 'Email or password is not correct.';
    case 'UserNotFoundException':
      return 'Email or password is not correct.';
    case 'InvalidPasswordException':
      return 'The new password must be at least 12 characters with upper and lower case letters, a number and a symbol.';
    case 'PasswordResetRequiredException':
      return 'A password reset is required. Ask an administrator.';
    case 'TooManyRequestsException':
    case 'LimitExceededException':
      return 'Too many attempts. Wait a minute and try again.';
    default:
      return message || 'Sign-in failed. Please try again.';
  }
}

async function cognito(
  region: string,
  target: string,
  body: unknown,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown>> {
  const res = await fetchImpl(`https://cognito-idp.${region}.amazonaws.com/`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-amz-json-1.1',
      'x-amz-target': `AWSCognitoIdentityProviderService.${target}`,
    },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code =
      String(json.__type ?? 'Error')
        .split('#')
        .pop() ?? 'Error';
    const message = typeof json.message === 'string' ? json.message : `HTTP ${res.status}`;
    throw new CognitoError(code, friendlyCognitoError(code, message));
  }
  return json;
}

function resultOf(
  json: Record<string, unknown>,
  username: string,
  prevRefresh?: string,
): SignInResult {
  const auth = json.AuthenticationResult as { IdToken?: string; RefreshToken?: string } | undefined;
  if (auth?.IdToken)
    return {
      kind: 'signed-in',
      session: sessionFromTokens(auth.IdToken, auth.RefreshToken ?? prevRefresh),
    };
  if (json.ChallengeName === 'NEW_PASSWORD_REQUIRED' && typeof json.Session === 'string') {
    const params = (json.ChallengeParameters ?? {}) as Record<string, string>;
    return {
      kind: 'new-password',
      session: json.Session,
      username: params.USER_ID_FOR_SRP ?? username,
    };
  }
  throw new CognitoError(
    String(json.ChallengeName ?? 'Unsupported'),
    'This account needs a sign-in step the Control Room does not support yet.',
  );
}

export async function signIn(
  pool: PoolConfig,
  email: string,
  password: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SignInResult> {
  const json = await cognito(
    pool.region,
    'InitiateAuth',
    {
      AuthFlow: 'USER_PASSWORD_AUTH',
      ClientId: pool.userPoolClientId,
      AuthParameters: { USERNAME: email.trim(), PASSWORD: password },
    },
    fetchImpl,
  );
  return resultOf(json, email.trim());
}

export async function completeNewPassword(
  pool: PoolConfig,
  challenge: { session: string; username: string },
  newPassword: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SignInResult> {
  const json = await cognito(
    pool.region,
    'RespondToAuthChallenge',
    {
      ChallengeName: 'NEW_PASSWORD_REQUIRED',
      ClientId: pool.userPoolClientId,
      Session: challenge.session,
      ChallengeResponses: { USERNAME: challenge.username, NEW_PASSWORD: newPassword },
    },
    fetchImpl,
  );
  return resultOf(json, challenge.username);
}

export async function refreshSession(
  pool: PoolConfig,
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OperatorSession> {
  const json = await cognito(
    pool.region,
    'InitiateAuth',
    {
      AuthFlow: 'REFRESH_TOKEN_AUTH',
      ClientId: pool.userPoolClientId,
      AuthParameters: { REFRESH_TOKEN: refreshToken },
    },
    fetchImpl,
  );
  const r = resultOf(json, '', refreshToken);
  if (r.kind !== 'signed-in') throw new CognitoError('RefreshFailed', 'Please sign in again.');
  return r.session;
}

// ---------------------------------------------------------------------------------------------
// Session store
// ---------------------------------------------------------------------------------------------

function loadStored(): OperatorSession | null {
  try {
    const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return null;
    const s = JSON.parse(raw) as OperatorSession;
    return typeof s.idToken === 'string' && typeof s.expiresMs === 'number' ? s : null;
  } catch {
    return null;
  }
}

function store(session: OperatorSession | null): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (session) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private mode: the session just won't survive a reload */
  }
}

interface OperatorState {
  session: OperatorSession | null;
  dialogOpen: boolean;
  setSession(s: OperatorSession | null): void;
  openDialog(open: boolean): void;
}

export const useOperatorStore = create<OperatorState>((set) => ({
  session: loadStored(),
  dialogOpen: false,
  setSession(session) {
    store(session);
    set({ session });
  },
  openDialog: (dialogOpen) => set({ dialogOpen }),
}));

export function isOperator(s: OperatorSession | null, nowMs = Date.now()): boolean {
  return Boolean(s && s.expiresMs > nowMs && s.groups.includes(OPERATORS_GROUP));
}

export function poolFrom(
  cfg: {
    region: string;
    userPoolId?: string | undefined;
    userPoolClientId?: string | undefined;
  } | null,
): PoolConfig | null {
  if (!cfg?.userPoolId || !cfg.userPoolClientId) return null;
  return { region: cfg.region, userPoolId: cfg.userPoolId, userPoolClientId: cfg.userPoolClientId };
}

/** A valid ID token, refreshed when close to expiry; null when the operator must sign in again. */
export async function currentIdToken(
  pool: PoolConfig,
  nowMs = Date.now(),
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const { session, setSession } = useOperatorStore.getState();
  if (!session) return null;
  if (session.expiresMs - REFRESH_MARGIN_MS > nowMs) return session.idToken;
  if (!session.refreshToken) {
    setSession(null);
    return null;
  }
  try {
    const next = await refreshSession(pool, session.refreshToken, fetchImpl);
    setSession(next);
    return next.idToken;
  } catch {
    setSession(null);
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// API calls
// ---------------------------------------------------------------------------------------------

const base = (apiBaseUrl: string) => apiBaseUrl.replace(/\/$/, '');

export async function fetchIncidents(
  apiBaseUrl: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<IncidentEventX[]> {
  const res = await fetchImpl(`${base(apiBaseUrl)}/v1/incidents`, {
    headers: { accept: 'application/json' },
    cache: 'no-store',
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw new Error(`GET /v1/incidents: HTTP ${res.status}`);
  return parseIncidentList(await res.json());
}

export class AckError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'AckError';
  }
}

export async function acknowledgeIncident(
  apiBaseUrl: string,
  incidentId: string,
  idToken: string,
  note?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<IncidentEventX> {
  const res = await fetchImpl(
    `${base(apiBaseUrl)}/v1/incidents/${encodeURIComponent(incidentId)}/ack`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(note ? { note } : {}),
    },
  );
  const json = (await res.json().catch(() => ({}))) as unknown;
  if (!res.ok) {
    const message =
      res.status === 401
        ? 'Your sign-in has expired. Sign in again.'
        : res.status === 403
          ? 'This account is not in the operators group.'
          : typeof (json as { message?: unknown }).message === 'string'
            ? (json as { message: string }).message
            : `Acknowledge failed (HTTP ${res.status}).`;
    throw new AckError(res.status, message);
  }
  return IncidentEventX.parse(json);
}
