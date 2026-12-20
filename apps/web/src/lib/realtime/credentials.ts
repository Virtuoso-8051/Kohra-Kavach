/**
 * Anonymous guest credentials from the Cognito Identity Pool (unauthenticated identities).
 * The provider caches the identity id per TAB (sessionStorage) and refreshes the temporary
 * credentials before they expire. Drivers never sign in and never give a name or phone number.
 *
 * Why per tab and not the SDK's default (IndexedDB, shared by the whole browser): the MQTT client id
 * is the identity id, and AWS IoT Core keeps one connection per client id. Two tabs of the site
 * (Home and Control Room, or Drive and anything else) with one shared identity disconnected each
 * other, and the older tab stayed disconnected for good ("session taken over").
 */
import { fromCognitoIdentityPool } from '@aws-sdk/credential-provider-cognito-identity';

export interface GuestCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string | undefined;
  expiration?: Date | undefined;
  /** Cognito identity id, also used as the MQTT client id (the IoT policy can lock it). */
  identityId: string;
}

export type GuestCredentialProvider = () => Promise<GuestCredentials>;

/** The three calls the SDK makes on its identity cache. */
export interface IdentityCache {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Identity cache of this tab, or undefined when sessionStorage is not usable (then the SDK's own
 * default is used, as before). Storage errors (quota, blocked storage) are swallowed: the identity is
 * then simply not remembered, never a failed connection.
 */
export function tabIdentityCache(
  storage: () => IdentityCache | undefined = () =>
    typeof window !== 'undefined' ? window.sessionStorage : undefined,
): IdentityCache | undefined {
  let store: IdentityCache | undefined;
  try {
    store = storage();
    store?.getItem('kk.probe');
  } catch {
    return undefined;
  }
  if (!store) return undefined;
  const s = store;
  return {
    getItem: (key) => {
      try {
        return s.getItem(key);
      } catch {
        return null;
      }
    },
    setItem: (key, value) => {
      try {
        s.setItem(key, value);
      } catch {
        /* not cached: a new identity next time */
      }
    },
    removeItem: (key) => {
      try {
        s.removeItem(key);
      } catch {
        /* ignore */
      }
    },
  };
}

export function createGuestCredentialProvider(
  region: string,
  identityPoolId: string,
): GuestCredentialProvider {
  const cache = tabIdentityCache();
  const provider = fromCognitoIdentityPool({
    identityPoolId,
    clientConfig: { region },
    ...(cache ? { cache } : {}),
  });
  return async () => {
    const c = await provider();
    return {
      accessKeyId: c.accessKeyId,
      secretAccessKey: c.secretAccessKey,
      sessionToken: c.sessionToken,
      expiration: c.expiration,
      identityId: c.identityId,
    };
  };
}
